/* A room made by typing its name takes the kind picked in the lobby.
 *
 * Issue #160. The join card used to ask whether the FIELD was empty:
 *
 *   const opened = !named;
 *
 * so a name typed into the field was a room that "already existed", the lobby's
 * kind pick was dropped, and the join went out with `mode: ''` — which the
 * server reads as "no kind asked for" and answers with the default. Type
 * `teamstandup`, pick `call`, and the room came up a walkable world, forever,
 * because the kind is written once, when the room is made.
 *
 * The predicate is now "is this a room I am making", and this file pins the
 * three cases the issue names against the code that actually runs, not against
 * a copy of the expression:
 *
 *   empty field + pick    the page names a room: that kind travels
 *   typed new name + pick the page names a room: that kind travels
 *   typed joined name     a room this browser has been inside: no kind travels,
 *                         and the room's own answer decides
 *
 * What is read is the `join` frame the real `signaling.ts` puts on the socket,
 * with the real `room.ts` collecting it, so a change to any link of that chain
 * — the predicate in `boot.ts`, `noteRoomMaking`, `roomJoinMode`, the frame
 * itself — is caught here. The three frames are then checked for shape: a mode
 * is one of the two words when it is sent, and it is the empty string when it is
 * not, because that is what `hub.joinMode` reads as "nothing asked for".
 *
 * The server's half is `roommode_test.go` (a join of an existing room is seated
 * whatever its mode field said), so nothing here asserts the server's rule: it
 * asserts what the client sends, which is the client's job.
 *
 *   node client/tools/room-kind-test.mjs
 */
'use strict';

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// SRC points the bundle at another copy of the sources, which is how this test
// is run against the code before the fix and shown to fail on it.
const srcDir = process.env.ROOM_KIND_SRC
  ? path.resolve(process.env.ROOM_KIND_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

// ---------------------------------------------------------------- the page
//
// The modules are loaded whole, the way the page loads them: `room.ts` pulls in
// the join, the lobby and the map, so the few browser globals a module-level
// read touches are stubbed and nothing else is faked. Storage is a real map, so
// `roomBeenNote` and `beenRead` are exercised as stored state and not as a
// stubbed function.

const noop = () => {};
const disk = new Map();

globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: (key) => disk.delete(key),
  key: (i) => [...disk.keys()][i] ?? null,
  get length() {
    return disk.size;
  },
  clear: () => disk.clear(),
};
// A modern node has its own `localStorage` that throws without a backing file,
// and `prefs.ts` checks `window.localStorage` then calls the bare global.
Object.defineProperty(globalThis, 'localStorage', {
  value: globalThis.localStorage,
  configurable: true,
  writable: true,
});
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: () => ({
    style: { setProperty: noop },
    classList: { add: noop, remove: noop },
    dataset: {},
    setAttribute: noop,
    appendChild: noop,
    addEventListener: noop,
    querySelector: () => null,
  }),
  createDocumentFragment: () => ({ appendChild: noop }),
  createTextNode: (text) => ({ textContent: String(text) }),
  documentElement: { style: { setProperty: noop }, classList: { add: noop, remove: noop } },
  body: {},
  head: {},
  readyState: 'complete',
};
globalThis.location = {
  href: 'http://roomkind/',
  origin: 'http://roomkind',
  protocol: 'http:',
  host: 'roomkind',
  pathname: '/',
  search: '',
  hash: '',
};
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));

// The socket is a recorder: what a test reads is the frame `connectWS` wrote
// into `onopen`, which is the one thing under test.
const frames = [];

class FakeSocket {
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;
  constructor(url) {
    this.url = url;
    this.readyState = FakeSocket.CONNECTING;
    FakeSocket.last = this;
  }
  send(raw) {
    frames.push(JSON.parse(raw));
  }
  close() {
    this.readyState = FakeSocket.CLOSED;
  }
  addEventListener() {}
  removeEventListener() {}
}

globalThis.WebSocket = FakeSocket;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomkind-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'roomkind.mjs');
fs.writeFileSync(
  entry,
  [
    `export * as room from ${JSON.stringify(srcFile('room/room.ts'))};`,
    `export * as signaling from ${JSON.stringify(srcFile('p2p/signaling.ts'))};`,
    `export * as state from ${JSON.stringify(srcFile('state/state.ts'))};`,
    `export * as roommode from ${JSON.stringify(srcFile('room/roommode.ts'))};`,
  ].join('\n'),
  'utf8',
);

// esbuild is the client's own devDependency: the bundler the page ships with,
// out of the source that ships.
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [
    entry,
    '--bundle',
    '--format=esm',
    '--platform=neutral',
    '--log-level=error',
    '--outfile=' + bundle,
  ],
  { stdio: 'inherit' },
);

const client = await import(bundle);
const { room, signaling, roommode } = client;
const state = client.state.state;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ---------------------------------------------------------------- the join
//
// `join` is one submit of the join card, in the order `boot.ts` does it: the
// predicate decides whether this page is making the room, the kind the lobby
// picked is taken only when it is, `enterRoom`'s two calls record what the join
// frame needs, and the frame goes out on the socket. `pick` is
// `$('room-mode').value` and `field` is the room field as the guest left it.
//
// `madeNow` and `modeFor` fall back to the expression this file replaces — the
// bug of #160 in one line — when the tree under test predates the fix. That is
// what lets the same file be run against the old sources (ROOM_KIND_SRC) and be
// seen to fail on the typed-name case, instead of dying on a missing export.
const madeNow = room.roomMadeNow || ((typed) => !typed);
const modeFor = room.roomModeFor || ((typed, pick) => (typed ? '' : pick));

function join({ field, pick }) {
  const been = room.roomsBeen ? room.roomsBeen() : [];
  const opened = madeNow(field, been);
  const id = field || 'suggested-by-new';
  const mode = modeFor(field, pick, been);
  state.room = id;
  state.ws = null;
  roommode.requestRoomMode(mode);
  if (room.noteRoomMaking) room.noteRoomMaking(id, mode);
  frames.length = 0;
  signaling.connectWS();
  FakeSocket.last.readyState = FakeSocket.OPEN;
  FakeSocket.last.onopen();
  const sent = frames.find((frame) => frame.t === 'join');
  assert.ok(sent, 'a join frame went out');
  assert.equal(sent.room, id, 'the join names the room the field held');
  return { opened, mode: sent.mode };
}

const MODES = ['world', 'call'];

// ---- empty field + pick: the room is made with that kind
{
  disk.clear();
  for (const pick of MODES) {
    const sent = join({ field: '', pick });
    assert.equal(sent.opened, true, 'an empty field is a room this click makes');
    assert.equal(sent.mode, pick, `empty field + ${pick} sends ${pick}`);
  }
}

// ---- typed new name + pick: the bug of #160, and it is a room made now
{
  disk.clear();
  for (const pick of MODES) {
    const sent = join({ field: 'teamstandup', pick });
    assert.equal(sent.opened, true, 'a typed name this browser has never been in is made now');
    assert.equal(sent.mode, pick, `typed new name + ${pick} sends ${pick}`);
  }
  // The name in the field is normalised the way `boot.ts` does it, so a name
  // typed with capitals or pasted from a link is the same room here.
  const sent = join({ field: 'TeamStandup'.toLowerCase(), pick: 'call' });
  assert.equal(sent.mode, 'call', 'a name typed in another case is the same room');
}

// ---- typed name of a room this browser has been in: no kind travels
{
  disk.clear();
  // The record is written by the `joined` frame, which is the only place a room
  // is known to exist and to have seated this browser.
  room.roomBeenNote('teamstandup');
  assert.deepEqual(room.roomsBeen(), ['teamstandup'], 'the room is recorded');
  for (const pick of MODES) {
    const sent = join({ field: 'teamstandup', pick });
    assert.equal(sent.opened, false, 'a room this browser has been in is not made again');
    assert.equal(sent.mode, '', `typed joined name + ${pick} sends no kind`);
  }
  // The pick is still in the lobby and still legal: what is dropped is the
  // sending of it, not the value.
  assert.equal(roommode.legalRoomMode('call'), true);
}

// ---- a reconnect asks for nothing, whatever the page was making
{
  disk.clear();
  const sent = join({ field: 'brandnew', pick: 'call' });
  assert.equal(sent.mode, 'call', 'the first join asks for the pick');
  // The room answers, and the answer ends the making.
  room.roomMakingDone();
  state.ws = null;
  frames.length = 0;
  signaling.connectWS();
  FakeSocket.last.readyState = FakeSocket.OPEN;
  FakeSocket.last.onopen();
  const again = frames.find((frame) => frame.t === 'join');
  assert.equal(again.mode, '', 'a join after the room answered sends no kind');
}

// ---- a room this browser has been in stays that way, and the list is bounded
{
  disk.clear();
  for (let i = 0; i < 45; i += 1) room.roomBeenNote('room-' + i);
  const been = room.roomsBeen();
  assert.equal(been.length, 40, `the list is bounded to 40, held ${been.length}`);
  assert.equal(been[0], 'room-44', 'the most recent room is first');
  // A room that fell off the end is treated as new again, which is the safe
  // direction: the server ignores a kind for a room that exists.
  assert.equal(room.roomMadeNow('room-0', been), true, 'a room off the list reads as new');
  // A record that is not a list of room ids is no record, and never a throw.
  disk.set('rooms.been', '{"not":"a list"}');
  assert.deepEqual(room.roomsBeen(), [], 'a stored value of the wrong shape is empty');
  disk.set('rooms.been', 'not json');
  assert.deepEqual(room.roomsBeen(), [], 'a stored value that is not json is empty');
  disk.delete('rooms.been');
  assert.deepEqual(room.roomsBeen(), [], 'nothing stored is an empty list');
}

// ---- the sources say what the code does, which the old comment did not
{
  // The lie of #160, pinned so it cannot come back: the field's emptiness was
  // the test for "am I making a room", so a typed name dropped the pick.
  const boot = fs.readFileSync(srcFile('base/boot.ts'), 'utf8');
  assert.ok(!/const opened = !named/.test(boot), 'boot.ts no longer tests the field for emptiness');
  assert.ok(/roomModeFor\(named,/.test(boot), 'boot.ts asks the predicate for the kind');
  assert.ok(/roomsBeen\(\)/.test(boot), 'boot.ts asks which rooms this browser has been in');
  // And the page still roots only a room it named itself: a typed name may be
  // somebody else's room, and the kind's fix must not have widened that.
  assert.ok(!/if \(opened && !rootFingerprint/.test(boot), 'a typed name is still not rooted here');

  // The join frame carries the kind only for a room this page is making.
  const signalingSrc = fs.readFileSync(srcFile('p2p/signaling.ts'), 'utf8');
  assert.ok(/roomJoinMode\(\)/.test(signalingSrc), 'the join frame reads roomJoinMode');
  assert.ok(
    !/send\(\{ t: 'join', room: state\.room, mode: roomModeWanted\(\) \}\)/.test(signalingSrc),
    'the join frame no longer sends the believed mode for every join',
  );

  // And nothing about a room's kind is stored: the list this file adds is the
  // rooms, not their kinds, so a stored kind can never fight the room.
  const roomSrc = fs.readFileSync(srcFile('room/room.ts'), 'utf8');
  assert.ok(/store\('been'/.test(roomSrc), 'the rooms this browser entered are recorded');
  assert.ok(!/store\('roommode'|load\('roommode'/.test(roomSrc), 'no kind is stored');
}

console.log('all checks passed');
