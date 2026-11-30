/* The seat a join frame carries is the answer, and it is applied last.
 *
 * Issue #182. The `joined` branch applied this page's own seat off `msg.admit`
 * and then, nineteen statements later, called `resetAdmission()` and set
 * `state.waiting = true`. The clear wiped the seat and the door, and the default
 * held the page — so a guest that joined a room whose door was open stayed in
 * the waiting room: no chat, no files, and no knock either, because
 * `holdsDoor()` was false with `doorId` emptied.
 *
 * What this file pins, driving the real `handle()` with a recording DOM:
 *
 *   open door      a join frame carrying `in: true` leaves the page inside,
 *                  with the door it was named, and chat goes out on the wire
 *   shut door      a join frame carrying `in: false` leaves the page held and
 *                  still able to ask: the seat's door is kept, so the page can
 *                  knock (admit itself, or open the door) instead of waiting
 *                  for a member to notice it
 *   no seat        a frame that carries no seat at all leaves the page held,
 *                  which is the same word as `in: false`
 *   let in later   an `admit` frame about this page puts it inside afterwards
 *   one writer     after `joined` the page reads the frame and not a default:
 *                  the seat and the door are the server's two fields, and the
 *                  branch writes `state.waiting` only before the frame
 *
 * Run against the tree before the fix, with JOIN_SEAT_SRC pointing at a copy of
 * the sources, and the open-door block fails on the very first check.
 *
 *   node client/tools/join-seat-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// JOIN_SEAT_SRC points the bundle at another copy of the sources, which is how
// this file is run against the code before the fix and shown to fail on it.
const srcDir = process.env.JOIN_SEAT_SRC
  ? path.resolve(process.env.JOIN_SEAT_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

// ---------------------------------------------------------------- the page
//
// The modules are loaded whole, the way the page loads them: `signaling.ts`
// pulls in the room, the gate and every panel, so the browser globals a
// module-level read touches are stubbed and nothing else is faked. The element
// map is memoised, so a box a paint disabled can be read back afterwards, which
// is what a person sees.

const noop = () => {};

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
    hidden: false,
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
    // The panels a pair paints into are asked for by class and always exist in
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
      children.push({ textContent: String(text) });
    },
  };
  return node;
}

const byId = new Map();

function element(id) {
  if (!byId.has(id)) {
    const node = fakeNode(id === 'chat-log' ? 'ol' : 'div');
    node.id = String(id);
    byId.set(id, node);
  }
  return byId.get(id);
}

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
  currentScript: { src: 'http://seats/app.js?v=test' },
  readyState: 'complete',
};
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
Object.defineProperty(globalThis, 'localStorage', {
  value: globalThis.localStorage,
  configurable: true,
  writable: true,
});
globalThis.location = {
  href: 'http://seats/',
  origin: 'http://seats',
  protocol: 'http:',
  host: 'seats',
  pathname: '/',
  search: '',
  hash: '',
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
// Nothing here reaches the network: a probe that asks is answered with a
// refusal, which is the offline case the modules already handle.
globalThis.fetch = (url) => {
  probes.push(String(url));
  return Promise.reject(new Error('no network in this test'));
};
const probes = [];

// The socket is a recorder plus a switch: a frame the page sends is read back
// here, and `up` is the readyState `send` checks.
const frames = [];
const socket = {
  readyState: 1,
  send(raw) {
    frames.push(JSON.parse(raw));
  },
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
    createBufferSource: () => ({ connect: noop, start: noop, stop: noop }),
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
// The sealing module answers a fixed blob: what is under test is which frame the
// page sends, not what it decrypts.
globalThis.stanzePQ = {
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  open: () => JSON.stringify({ pt: '' }),
  spakeverify: () => JSON.stringify({ ok: true }),
};

// ---------------------------------------------------------------- the client

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'joinseat-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'joinseat.mjs');
fs.writeFileSync(
  entry,
  [
    `export * as signaling from ${JSON.stringify(srcFile('p2p/signaling.ts'))};`,
    `export * as gate from ${JSON.stringify(srcFile('p2p/gate.ts'))};`,
    `export * as peers from ${JSON.stringify(srcFile('p2p/peers.ts'))};`,
    `export * as state from ${JSON.stringify(srcFile('state/state.ts'))};`,
    `export * as metrics from ${JSON.stringify(srcFile('state/metrics.ts'))};`,
    `export * as sealed from ${JSON.stringify(srcFile('state/sealed.ts'))};`,
    `export * as splice from ${JSON.stringify(srcFile('base/wire.ts'))};`,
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
// The modules are bundled without boot, so the page's one wiring call is made
// here: the host slots the gate asks are filled by the same functions the page
// fills them with.
client.splice.wirePage();
const { signaling, gate } = client;
const counters = client.metrics.counters;
const state = client.state.state;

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
const MEMBER = '222222222222';
const DOOR = '333333333333';

// reset puts the page in the state a reconnect leaves it in: this page's id and
// room, a socket that records, and no pairs.
function reset() {
  state.self = SELF;
  state.room = 'seats';
  state.name = 'alpha';
  state.peers.clear();
  state.waiting = true;
  state.waitingRoom = false;
  state.admins.clear();
  state.ws = socket;
  state.leaving = false;
  frames.length = 0;
  element('chat-log').replaceChildren();
  element('chat-text').value = '';
}

// joined hands the page one server frame through the real handler, which is the
// code the socket's `onmessage` calls.
function joined(admit) {
  const msg = { t: 'joined', self: SELF, mode: 'world' };
  if (admit) msg.admit = admit;
  signaling.handle(msg);
}

// pair builds one pair far enough along that it is reachable: keys installed and
// the room proof done, which is the state a peer is in once the handshake has
// finished.
function pair(id) {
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
  peer.waiting = false;
  return peer;
}

// chat types one line and sends it, the way the chat form does.
function chat(text) {
  element('chat-text').value = text;
  gate.sendSealedChat();
  return {
    lines: element('chat-log').children.map((li) => li.textContent),
    wire: frames.filter((frame) => frame.t === 'enc'),
    sent: counters.chatSent || 0,
  };
}

// ----------------------------------------------------- an open door: inside
//
// The frame is the server's whole answer for this page: it is let in, and the
// room's door is this page. Nothing else is sent about its seat, so what this
// branch leaves is what the guest has for the call.
{
  reset();
  pair(MEMBER);
  const before = counters.chatSent || 0;
  joined({ of: SELF, right: SELF, in: true });

  check('an open door leaves the page inside', gate.insideOf(SELF) === true, {
    inside: gate.insideOf(SELF),
  });
  check('and it does not read as waiting', state.waiting === false, { waiting: state.waiting });
  check('the seat names this page the door', gate.holdsDoor() === true, {
    door: gate.doorHolder(),
  });
  check('the door is the page the server named', gate.doorHolder() === SELF, gate.doorHolder());
  check('the chat box is not locked', element('chat-text').disabled === false);
  check('the file button is not locked', element('file-btn').disabled === false);
  check('the waiting banner is down', element('waiting-banner').hidden === true);

  const said = chat('hello room');
  check('an inside guest can send chat', said.sent === before + 1, said.sent);
  check(
    'and the line is in the log',
    said.lines.some((line) => line.includes('hello room')),
    said.lines,
  );
  check('and it went out sealed to the pair', said.wire.length >= 1, said.wire.length);
}

// ----------------------------------------------------- a shut door: held
//
// The room holds this page out. That is the seat's `in`, and it is the only
// thing that says so: the page must not be held by a default written after the
// frame. What it keeps is the door, because a held page that knows who may
// admit is a page that can ask, and the whole finding was a page that could not.
{
  reset();
  const held = pair(MEMBER);
  pair(DOOR);
  joined({ of: SELF, right: DOOR, in: false });

  check('a shut door leaves the page held', state.waiting === true, { waiting: state.waiting });
  check('and its own seat is outside', gate.insideOf(SELF) === false, {
    inside: gate.insideOf(SELF),
  });
  check('the seat still names the page that may admit', gate.doorHolder() === DOOR, {
    door: gate.doorHolder(),
  });
  check('this page does not hold that door', gate.holdsDoor() === false);
  check('the chat box is locked', element('chat-text').disabled === true);

  const before = counters.chatSent || 0;
  frames.length = 0;
  const said = chat('let me in');
  check('a held guest sends no chat', said.sent === before, said.sent);
  check('and nothing goes on the wire for it', said.wire.length === 0, said.wire.length);
  check('and no line is drawn', !said.lines.some((line) => line.includes('let me in')), said.lines);

  // The knock. A held page does not admit anybody, so what it does with the
  // door is hold the addressee: when a pair tells it that guest is still
  // outside, it passes the note to the page the seat named. With `doorId`
  // emptied there is nobody to address and the knock goes to the wrong pair,
  // which is the second half of #182.
  held.waiting = true;
  frames.length = 0;
  gate.sealedOnHeld(held);
  await new Promise((done) => setTimeout(done, 2200));
  const knock = frames.filter((frame) => frame.t === 'enc');
  check(
    'a held page knocks at the door its seat named',
    knock.length === 1 && knock[0].to === DOOR,
    knock,
  );
}

// The same seat, held, on the page that holds the door: the last resort of a
// room nobody is left inside of. It is only reachable if `doorId` survives the
// frame, so this is the check that #182 was really about.
{
  reset();
  frames.length = 0;
  joined({ of: SELF, right: SELF, in: false });

  check('a held page keeps the door its seat named', gate.holdsDoor() === true, {
    door: gate.doorHolder(),
  });
  check('it is still held', state.waiting === true, { waiting: state.waiting });
  frames.length = 0;
  check('a held door holder may let itself in', gate.askAdmit(SELF) === true);
  check(
    'and the frame names this page',
    frames.some((f) => f.t === 'admit' && f.to === SELF),
    frames,
  );
  frames.length = 0;
  check('and it may open the door for the room', gate.askHold(false) === true);
  check(
    'and the switch frame is a server frame',
    frames.some((f) => f.t === 'hold' && f.on === false),
    frames,
  );
}

// --------------------------------------------------- no seat: the same word
//
// A frame with no seat at all is the held case and never a repaired "inside":
// the defaults written before the frame stand.
{
  reset();
  joined(undefined);
  check('a join frame with no seat holds the page', state.waiting === true, {
    waiting: state.waiting,
  });
  check('and it is outside by the record', gate.insideOf(SELF) === false);
  check('and it holds no door', gate.holdsDoor() === false, { door: gate.doorHolder() });
}

// ------------------------------------------------------- let in afterwards
//
// The server admits this page later, with one frame about it. That frame is the
// same writer, and it is what the held page was waiting for.
{
  reset();
  pair(MEMBER);
  joined({ of: SELF, right: MEMBER, in: false });
  check('the page starts held', state.waiting === true, { waiting: state.waiting });

  signaling.handle({ t: 'admit', admit: { of: SELF, right: MEMBER, in: true } });
  check('a later seat puts the page inside', gate.insideOf(SELF) === true, {
    inside: gate.insideOf(SELF),
  });
  check('and it stops reading as waiting', state.waiting === false, { waiting: state.waiting });

  const before = counters.chatSent || 0;
  const said = chat('thanks');
  check('and chat goes out now', said.sent === before + 1, said.sent);
  check(
    'and the line is drawn',
    said.lines.some((line) => line.includes('thanks')),
    said.lines,
  );
}

// ------------------------------------------------------------- one writer
//
// The bug of #182 in one line: the branch must not clear the record or hold the
// page after the frame it just applied. The source is read, because the order is
// the invariant and a later edit could restore the old one without failing any
// check above if it also moved the apply.
{
  const src = fs.readFileSync(srcFile('p2p/signaling.ts'), 'utf8');
  const apply = src.indexOf('applySeat(msg.admit.of');
  check('the joined branch applies the seat its frame carries', apply > 0);
  const cleared = src.indexOf('resetAdmission()', src.indexOf("case 'joined'"));
  check('the record is cleared inside the joined branch', cleared > 0);
  check('the clear comes before the seat, not after it', cleared < apply, { cleared, apply });
  // The held default is one call now: the gate's `seatSelf` is the one writer of
  // `state.waiting`, so the branch asks it for a held page and never assigns.
  const held = src.indexOf('seatSelf(true)', src.indexOf("case 'joined'"));
  check('the held default comes before the seat too', held > 0 && held < apply, { held, apply });
  const branch = src.slice(src.indexOf("case 'joined'"), src.indexOf("case 'peer-joined'"));
  check(
    'the branch never resets the record after the seat',
    branch.indexOf('resetAdmission()') < branch.indexOf('applySeat('),
  );
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
