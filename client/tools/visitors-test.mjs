/* Who is in the room now, and nothing else (#40, on #145's decision).
 *
 * #40 asked for WorkAdventure's visitor list with consent and a privacy policy
 * per world. #145 decided the shape: "the *present* visitor list only — who is
 * in the room now, which the client already knows and can show to a host.
 * Nothing written down, nothing survives the room." #41 (analytics) is refused
 * in the same breath, because a durable record of attendance has no shape that
 * is not one.
 *
 * So the panel in `client/src/room/host.ts` is a *projection* and never a record:
 * `visitorsHere()` walks the pairs the page already holds, `peer.waiting` is the
 * guest's own admission from the server's record (`gate.ts` `applySeat`), and
 * `paintVisitors()` rewrites the list from that on every paint. This file drives
 * the shipped modules — `peers.ts` really makes the pairs, `gate.ts` really
 * paints the seats, `host.ts` really draws the panel — and pins what the shape
 * has to hold:
 *
 *   1. the panel names exactly the guests that are present, each once, and this
 *      page itself;
 *   2. a guest that leaves drops off, and the rest of the list is unchanged;
 *   3. a guest the record holds outside is not present, so it is not a row — a
 *      knock is not a visitor, and the count beside the title is where waiting
 *      is said;
 *   4. nothing is written down: no `localStorage` write and no `indexedDB` open
 *      on this path, so a reload starts a new list and a room that ended leaves
 *      nothing behind. There is no log to read back, and no clock in the rows;
 *   5. a page that is neither the door nor the role sees the panel hidden and
 *      names nobody: the list is a host's, not a roster handed round the room.
 *
 * What this can not see, and a browser still has to: that the box sits where the
 * stylesheet puts it and that `.visitors[hidden]` really draws nothing.
 *
 *   node client/tools/visitors-test.mjs
 *   VISITORS_SRC=/path/to/old/client/src node client/tools/visitors-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// VISITORS_SRC points the bundle at another copy of the sources, which is how
// this file is run against the tree before the change and shown to fail on it.
const srcDir = process.env.VISITORS_SRC
  ? path.resolve(process.env.VISITORS_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const noop = () => {};

// ---------------------------------------------------------------- the page
//
// The modules are loaded whole, the way the page loads them: `host.ts` pulls in
// the panels, `peers.ts` the mesh, `gate.ts` the seats. Only the browser globals
// a module-level read touches are stubbed, and the element map is memoised so a
// list a paint rebuilt can be read back afterwards, which is what a person sees.

function fakeNode(tag = 'div') {
  const children = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    id: '',
    style: { setProperty: noop, removeProperty: noop },
    classList: { add: noop, remove: noop, toggle: noop, replace: noop, contains: () => false },
    dataset: {},
    children,
    childNodes: children,
    value: '',
    checked: false,
    disabled: false,
    hidden: true,
    scrollTop: 0,
    scrollHeight: 0,
    width: 0,
    height: 0,
    setAttribute(name, value) {
      if (name === 'class') this.className = String(value);
      else if (name === 'id') this.id = String(value);
      else this.dataset[name] = String(value);
    },
    getAttribute(name) {
      if (name === 'class') return this.className;
      if (name === 'id') return this.id || null;
      return this.dataset[name] === undefined ? null : this.dataset[name];
    },
    removeAttribute: noop,
    appendChild(child) {
      children.push(child);
      return child;
    },
    append(...next) {
      children.push(...next);
    },
    insertBefore(child) {
      children.unshift(child);
      return child;
    },
    prepend(...next) {
      children.unshift(...next);
    },
    removeChild(child) {
      const at = children.indexOf(child);
      if (at >= 0) children.splice(at, 1);
    },
    replaceChildren(...next) {
      children.length = 0;
      children.push(...next);
    },
    remove: noop,
    replaceWith: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    // The panels a tile paints into are asked for by class and always exist in
    // the markup, so a lookup that misses makes the node rather than returning
    // null: a tile's name, its state chip and its menu are three of these.
    querySelector(selector) {
      const key = String(selector);
      if (!this._found) this._found = new Map();
      if (!this._found.has(key)) {
        const found = fakeNode('span');
        found.className = key.replace(/^\./, '').split(/[\s,]+/)[0] || '';
        children.push(found);
        this._found.set(key, found);
      }
      return this._found.get(key);
    },
    querySelectorAll: () => [],
    closest: () => null,
    focus: noop,
    click: noop,
    play: () => Promise.resolve(),
    pause: noop,
    canPlayType: () => '',
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 }),
    cloneNode: () => fakeNode(tag),
    get textContent() {
      return children.map((child) => child.textContent || '').join('');
    },
    set textContent(text) {
      children.length = 0;
      if (text !== '') children.push({ textContent: String(text) });
    },
  };
  return node;
}

const byId = new Map();

function element(id) {
  if (!byId.has(id)) {
    const node = fakeNode(id === 'chat-log' || id === 'visitors-list' ? 'ol' : 'div');
    node.id = String(id);
    byId.set(id, node);
  }
  return byId.get(id);
}

// ------------------------------------------------------------- the two stores
//
// Every write a page can make to this browser is recorded here, and the list of
// them is what check 4 reads. `indexedDB` is present and refuses: a path that
// opens it at all fails loudly instead of quietly keeping a row.
const stored = [];
const idbOpened = [];

const disk = new Map();

globalThis.window = globalThis;
globalThis.document = {
  getElementById: element,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode(),
  createTextNode: (text) => ({ textContent: String(text) }),
  documentElement: { style: { setProperty: noop }, classList: { add: noop, remove: noop } },
  body: fakeNode('body'),
  head: fakeNode('head'),
  currentScript: { src: 'http://visitors/app.js?v=test' },
  readyState: 'complete',
};
globalThis.localStorage = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => {
    stored.push(String(key));
    disk.set(key, String(value));
  },
  removeItem: (key) => {
    stored.push(String(key));
    disk.delete(key);
  },
  key: (i) => [...disk.keys()][i] ?? null,
  get length() {
    return disk.size;
  },
  clear: () => disk.clear(),
};
Object.defineProperty(globalThis, 'localStorage', {
  value: globalThis.localStorage,
  configurable: true,
  writable: true,
});
globalThis.indexedDB = {
  open(name) {
    idbOpened.push(String(name));
    throw new Error('no indexedDB in this test');
  },
};
globalThis.location = {
  href: 'http://visitors/',
  origin: 'http://visitors',
  protocol: 'http:',
  host: 'visitors',
  pathname: '/',
  search: '',
  hash: '',
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));

const socket = {
  readyState: 1,
  send: noop,
  close: noop,
};
globalThis.WebSocket = function () {
  return socket;
};
globalThis.WebSocket.OPEN = 1;

globalThis.RTCPeerConnection = function () {
  const trs = [];
  return {
    signalingState: 'stable',
    connectionState: 'new',
    localDescription: { sdp: 'v=0' },
    getTransceivers: () => trs.slice(),
    addTransceiver(kind) {
      const tr = {
        direction: '',
        mid: String(trs.length),
        sender: {
          track: null,
          replaceTrack: () => Promise.resolve(),
          getParameters: () => ({ encodings: [] }),
        },
        receiver: { track: { kind } },
      };
      trs.push(tr);
      return tr;
    },
    getSenders: () => [],
    createDataChannel: () => ({
      readyState: 'open',
      label: 'file',
      addEventListener: noop,
      close: noop,
    }),
    setConfiguration: noop,
    setLocalDescription: () => Promise.resolve(),
    setRemoteDescription: () => Promise.resolve(),
    addIceCandidate: () => Promise.resolve(),
    restartIce: noop,
    close: noop,
  };
};
globalThis.AudioContext = function () {
  return {
    state: 'running',
    currentTime: 0,
    createGain: () => ({ gain: { value: 1 }, connect: noop }),
    createAnalyser: () => ({ connect: noop, fftSize: 0, getByteFrequencyData: noop }),
    createBufferSource: () => ({ buffer: null, connect: noop, start: noop, stop: noop }),
    createMediaStreamSource: () => ({ connect: noop }),
    createMediaStreamDestination: () => ({ stream: {} }),
    destination: {},
    resume: () => Promise.resolve(),
    close: noop,
  };
};
globalThis.Worker = function () {
  return { postMessage: noop, terminate: noop, addEventListener: noop };
};
// The sealing module answers a fixed blob: what is under test is the list, not
// what a pair decrypts.
globalThis.stanzePQ = {
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  open: () => JSON.stringify({ pt: '' }),
  spakeverify: () => JSON.stringify({ ok: true }),
};

// ---------------------------------------------------------------- the client

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visitors-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'visitors.mjs');
fs.writeFileSync(
  entry,
  [
    `export * as gate from ${JSON.stringify(srcFile('p2p/gate.ts'))};`,
    `export * as host from ${JSON.stringify(srcFile('room/host.ts'))};`,
    `export * as peers from ${JSON.stringify(srcFile('p2p/peers.ts'))};`,
    `export * as signaling from ${JSON.stringify(srcFile('p2p/signaling.ts'))};`,
    `export * as state from ${JSON.stringify(srcFile('state/state.ts'))};`,
  ].join('\n'),
  'utf8',
);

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
const { gate, host } = client;
const state = client.state.state;

// The tree before this change has no panel at all, which is how the file is
// shown to fail on it: a missing export is a failed check, not a crash.
if (typeof host.paintVisitors !== 'function' || typeof host.visitorsHere !== 'function') {
  console.log(
    'FAIL  client/src/room/host.ts exports no visitors panel (paintVisitors, visitorsHere)',
  );
  console.log('1 check(s) failed');
  process.exit(1);
}

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ------------------------------------------------------------- reporting

let fails = 0;

function check(name, ok, detail) {
  if (!ok) fails++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// ------------------------------------------------------------- the fixture

const SELF = '111111111111';
const ALPHA = '222222222222';
const BETA = '333333333333';
const GAMMA = '444444444444';

// reset puts the page where a join leaves it: an id and a name, no pairs, no
// seats, and no role. Every check below starts from that and then moves one
// thing, so a row it did not move is a row the panel invented.
function reset(waiting = false) {
  state.self = SELF;
  state.room = 'visitors';
  state.name = 'delta';
  state.waiting = waiting;
  state.waitingRoom = false;
  state.peers.clear();
  state.admins = new Set();
  state.ws = socket;
  state.leaving = false;
  gate.resetAdmission();
  stored.length = 0;
  idbOpened.length = 0;
  element('visitors').hidden = true;
  element('visitors').replaceChildren();
  element('visitors-list').replaceChildren();
  host.paintVisitors();
}

// pair makes one rescued guest: a real pair through the shipped `connectPeer`,
// far enough along to be listed, with the name the sealed frame would have
// painted. It is inside unless the test says otherwise, which is what
// `applySeat` below decides.
function pair(id, name) {
  state.peers.delete(id);
  const peer = client.peers.connectPeer(id, true);
  peer.pub = { id: 'key-' + id, m: 'm', sid: 'sid' };
  peer.transcript = 'transcript';
  peer.keys = {
    sendMedia: new Uint8Array(32),
    recvMedia: new Uint8Array(32),
    sendChat: new Uint8Array(32),
    recvChat: new Uint8Array(32),
  };
  peer.keysInstalled = true;
  peer.seqIn = 0;
  peer.seqOut = 0;
  peer.pass = { done: true };
  peer.appHeld = [];
  gate.sealedSetName(peer, name);
  return peer;
}

// seat installs one seat off the record, which is the only writer of
// `peer.waiting` for a remote guest: `true` is inside, `false` is held outside.
// `right` is the door the same frame names, which is the server's answer about
// who may admit; it defaults to this page.
function seat(id, inside, right = SELF) {
  gate.applySeat(id, right, inside);
}

// rows reads the panel back the way a person does: one name per line, and the
// ids behind them.
function rows() {
  const list = element('visitors-list');
  return list.children.map((li) => ({
    id: li.dataset ? li.dataset['visitor'] : '',
    text: String(li.textContent || ''),
  }));
}

const ids = () => rows().map((row) => row.id);
const texts = () => rows().map((row) => row.text);

// ------------------------------------------------------------- 1. who is here
//
// A host with three guests inside. The panel is the list of exactly those three
// and this page, each once, and nothing else: no id this page has no pair for,
// no row for a guest the record never seated.
{
  reset();
  // The server named this page the door of the room, and let it in: that alone
  // is a host here, with no role list at all.
  seat(SELF, true);
  pair(ALPHA, 'alpha');
  pair(BETA, 'beta');
  pair(GAMMA, 'gamma');
  seat(ALPHA, true);
  seat(BETA, true);
  seat(GAMMA, true);
  host.paintVisitors();

  check('the panel is shown to the page that holds the door', element('visitors').hidden === false);
  check(
    'the list names exactly the three guests present and this page',
    JSON.stringify(ids()) === JSON.stringify([ALPHA, BETA, GAMMA, SELF]),
    ids(),
  );
  check(
    'and the names are the ones the guests gave, this page marked as you',
    JSON.stringify(texts()) === JSON.stringify(['alpha', 'beta', 'gamma', 'delta (you)']),
    texts(),
  );
  check('no id appears twice', new Set(ids()).size === ids().length, ids());
  check('and the held count is not part of a row', !texts().some((t) => /wait/.test(t)), texts());
}

// ------------------------------------------------------------- 2. a leave
//
// One guest goes. The row goes with it and the rest of the list is the rest of
// the list: no gap, no tombstone, and nothing left that names the guest.
{
  const before = ids();
  client.peers.dropPeer(BETA);
  host.paintVisitors();

  check('a guest that leaves is off the list', !ids().includes(BETA), ids());
  check(
    'the guests that stayed are the ones that stayed',
    JSON.stringify(ids()) === JSON.stringify(before.filter((id) => id !== BETA)),
    ids(),
  );
  check('and its name is gone from the panel', !texts().some((t) => t === 'beta'), texts());
}

// ------------------------------------------------------------- 3. held
//
// A guest the record holds outside is not in the room, so it is not a visitor.
// It keeps its pair — the room still sees and hears it, which is what the
// waiting room is for — and the panel leaves it out.
{
  reset();
  seat(SELF, true);
  pair(ALPHA, 'alpha');
  pair(GAMMA, 'gamma');
  seat(ALPHA, true);
  // A held guest, in the record as outside and on the page as waiting.
  seat(GAMMA, false);
  host.paintVisitors();

  check('a held guest is not listed as present', !ids().includes(GAMMA), ids());
  check('and the guest that is inside still is', ids().includes(ALPHA), ids());
  check(
    'the pair of the held guest is still there, so the room carries it',
    state.peers.has(GAMMA) && state.peers.get(GAMMA).waiting === true,
    { pair: state.peers.has(GAMMA), waiting: state.peers.get(GAMMA)?.waiting },
  );

  // The seat moves to inside: the same guest, admitted, is a visitor now.
  seat(GAMMA, true);
  host.paintVisitors();
  const after = ids();
  check('a guest let in during the call joins the list', after.includes(GAMMA), after);
  check(
    'and it is added once, this page still last',
    after.filter((id) => id === GAMMA).length === 1 && after[after.length - 1] === SELF,
    after,
  );
}

// ------------------------------------------------------------- 4. nothing kept
//
// The panel is a projection: it writes the node and no store. A page that drew
// it a hundred times over a room of three has put no `rooms.` key anywhere and
// opened no database, so there is nothing to read back after the room is gone.
// The rows themselves carry a name and an id: no clock, no arrival time.
{
  reset();
  seat(SELF, true);
  pair(ALPHA, 'alpha');
  pair(BETA, 'beta');
  pair(GAMMA, 'gamma');
  seat(ALPHA, true);
  seat(BETA, true);
  seat(GAMMA, false);

  for (let i = 0; i < 100; i++) host.paintVisitors();
  client.peers.dropPeer(ALPHA);
  for (let i = 0; i < 100; i++) host.paintVisitors();
  seat(BETA, false);
  host.paintVisitors();

  check('no localStorage write on the visitors path', stored.length === 0, stored);
  check('and no indexedDB open', idbOpened.length === 0, idbOpened);
  check(
    'no rooms. key was left behind at all',
    [...disk.keys()].filter((key) => String(key).startsWith('rooms.')).length === 0,
    [...disk.keys()],
  );
  const stamps = rows().filter((row) => Object.keys(row).length > 2);
  check('a row is an id and a name, and carries no time', stamps.length === 0, rows());

  // Everything is held or gone: the list is this page, still inside.
  check(
    'a room with nobody left inside lists only this page',
    JSON.stringify(ids()) === JSON.stringify([SELF]),
    ids(),
  );
}

// ------------------------------------------------------------- 5. not a host
//
// The list is a host's. A page that is neither the door nor the role sees the
// panel hidden and names nobody — and the guests are still pairs here, so the
// hiding is the panel's answer and not an empty room.
{
  reset();
  // The door is somebody else's and there is no role list: an ordinary guest.
  gate.applySeat(SELF, GAMMA, true);
  pair(ALPHA, 'alpha');
  pair(BETA, 'beta');
  seat(ALPHA, true, GAMMA);
  seat(BETA, true, GAMMA);
  host.paintVisitors();

  check('an ordinary guest sees the panel hidden', element('visitors').hidden === true);
  check('and the panel names nobody', rows().length === 0, rows());
  check('while the pairs are still there', state.peers.size === 2, state.peers.size);

  // The role arrives, which is the other half of being a host.
  state.admins = new Set([SELF]);
  host.paintVisitors();
  check('the role shows the same list', element('visitors').hidden === false);
  check(
    'and the names are the room as it stands',
    ids().includes(ALPHA) && ids().includes(BETA),
    ids(),
  );
}

// ------------------------------------------------------------- 6. a held page
//
// A page the room holds is not in the room, so it does not describe it: no row
// at all, not even itself. It reaches the panel through the same paint, because
// every path that moves a seat lands there.
{
  reset(true);
  seat(SELF, false);
  pair(ALPHA, 'alpha');
  seat(ALPHA, true);
  state.admins = new Set([SELF]);
  host.paintVisitors();

  check('a held page names nobody, not even itself', rows().length === 0, rows());
  check('and the box is hidden rather than drawn empty', element('visitors').hidden === true);
  check(
    'and it does not claim the room it can not see',
    host.visitorsHere().length === 0,
    host.visitorsHere(),
  );
}

console.log(fails ? `${fails} check(s) failed` : 'all checks passed');
process.exitCode = fails ? 1 : 0;
