/* The fixture two pair-proof tests share: a DOM, a peer connection, and the
 * client's own modules bundled by esbuild.
 *
 * The state these tests are about lives on a peer object that no module
 * exports, so the modules are loaded whole, exactly as the page loads them, and
 * only the browser globals a module-level read touches are stubbed. The sealed
 * module answers plain text instead of ciphertext: what is under test is the
 * order the page imposes on a pair, not what it decrypts.
 *
 *   prepare-gate-test.mjs   the media path behind the proof
 *   dispatch-gate-test.mjs  the dispatcher's hold behind the proof
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// PAIR_SRC points the bundle at another copy of the sources, which is how a
// test is run against the code before a change and shown to fail on it.
export const SRC_DIR = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(SRC_DIR, name);
// Print the source path. A transcript then shows which tree ran. The variable is
// PART_SRC in part-test, PAINT_SRC in paint-row-part-test, DOOR_PASS_SRC in
// door-pass-test, and ROOMMODE_PATH_SRC in roommode-path-test.
console.log("TREE " + SRC_DIR + ' (' + (process.env.PAIR_SRC ? 'PAIR_SRC' : 'default') + ')');

const noop = () => {};

// ---------------------------------------------------------------- the DOM
//
// A node with the shape the painting code walks, with a real child list so a
// chat line can be read back the way a person reads it. Only the two selector
// forms the code asks for are answered: a class and a tag name.

function fakeNode(tag = 'div') {
  const children = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    style: { setProperty: noop, removeProperty: noop },
    classList: { add: noop, remove: noop, toggle: noop, replace: noop, contains: () => false },
    dataset: {},
    children,
    childNodes: children,
    value: '',
    hidden: false,
    scrollTop: 0,
    scrollHeight: 0,
    width: 0,
    height: 0,
    videoWidth: 0,
    currentTime: 0,
    readyState: 'live',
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
    insertBefore(child) {
      children.unshift(child);
      return child;
    },
    append(...next) {
      children.push(...next);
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
    querySelector: (selector) => findIn(node, selector),
    querySelectorAll: (selector) => collectIn(node, selector),
    closest: () => null,
    focus: noop,
    // An input's text edit, which the lobby's room field makes on a leave.
    setRangeText(text) {
      this.value = String(text);
    },
    select: noop,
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

function matchesAll(node, selector) {
  return String(selector)
    .split(',')
    .map((part) => part.trim())
    .some((part) => {
      if (part.startsWith('.'))
        return String(node.className || '')
          .split(/\s+/)
          .includes(part.slice(1));
      return node.tagName === part.toUpperCase();
    });
}

function walkFrom(node, visit) {
  for (const child of node.children || []) {
    if (visit(child)) return true;
    if (walkFrom(child, visit)) return true;
  }
  return false;
}

function findIn(root, selector) {
  let found = null;
  walkFrom(root, (node) => {
    if (!matchesAll(node, selector)) return false;
    found = node;
    return true;
  });
  return found;
}

function collectIn(root, selector) {
  const out = [];
  walkFrom(root, (node) => {
    if (matchesAll(node, selector)) out.push(node);
    return false;
  });
  return out;
}

// The element lookup is memoised, so a painted line is still readable after the
// call that wrote it returned. That is what a test reads back.
const byId = new Map();

export function element(id) {
  if (!byId.has(id)) byId.set(id, fakeNode(id === 'chat-log' ? 'ol' : 'div'));
  return byId.get(id);
}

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
  body: fakeNode(),
  head: fakeNode(),
  currentScript: { src: 'http://pairproof/app.js?v=test' },
  readyState: 'complete',
};
globalThis.localStorage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  clear: noop,
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'http://pairproof/',
  origin: 'http://pairproof',
  search: '',
  hash: '',
  pathname: '/',
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));

// ------------------------------------------------------ the peer connection
//
// It never negotiates: it counts what the page does to it, which is the whole
// question. `signalingState` is what the description queue checks before it
// applies anything, so a test sets it to the state a browser would be in.

export function fakePc() {
  const transceivers = [];
  const pc = {
    signalingState: 'stable',
    connectionState: 'new',
    iceConnectionState: 'new',
    localDescription: { sdp: 'v=0' },
    added: 0,
    closed: false,
    getTransceivers: () => transceivers.slice(),
    addTransceiver(kind) {
      pc.added++;
      const tr = {
        direction: '',
        mid: String(transceivers.length),
        stopped: false,
        sender: {
          track: null,
          replaceTrack: () => Promise.resolve(),
          getParameters: () => ({ encodings: [] }),
        },
        receiver: { track: { kind } },
      };
      transceivers.push(tr);
      return tr;
    },
    getSenders: () => [],
    createDataChannel: () => ({ readyState: 'open', label: 'file', addEventListener: noop }),
    setLocalDescription: () => Promise.resolve(),
    setRemoteDescription: () => Promise.resolve(),
    addIceCandidate: () => Promise.resolve(),
    restartIce: noop,
    close() {
      pc.closed = true;
      pc.signalingState = 'closed';
    },
  };
  return pc;
}

globalThis.RTCPeerConnection = function () {
  return fakePc();
};
globalThis.RTCRtpScriptTransform = function (worker, options) {
  this.options = options;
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
    // A browser's close() answers a promise, and `leave` awaits it.
    close: () => Promise.resolve(),
  };
};
// A worker answers through `onmessage`, one turn later, with the scalar of the
// word it was handed. `terminate` stops the answer, as a killed thread does.
export function fakeWorker() {
  return {
    terminated: false,
    onmessage: null,
    onerror: null,
    postMessage(msg) {
      setTimeout(() => {
        if (this.terminated || !this.onmessage) return;
        this.onmessage({
          data: { w: 'scalar:' + String(msg.pass) },
        });
      }, 5);
    },
    terminate() {
      this.terminated = true;
    },
    addEventListener: noop,
  };
}
globalThis.Worker = function () {
  return fakeWorker();
};

// ---------------------------------------------------------- the client
//
// esbuild is the client's own devDependency: the bundler the page is built
// with, so the code under test is the code that ships.

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pairproof-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundle = path.join(bundleDir, 'pairproof.mjs');

const entries = [
  `export * as handshake from ${JSON.stringify(srcFile('p2p/handshake.ts'))};`,
  `export * as peers from ${JSON.stringify(srcFile('p2p/peers.ts'))};`,
  `export * as devices from ${JSON.stringify(srcFile('audio/devices.ts'))};`,
  `export * as sealed from ${JSON.stringify(srcFile('state/sealed.ts'))};`,
  `export * as clientState from ${JSON.stringify(srcFile('state/state.ts'))};`,
  `export * as host from ${JSON.stringify(srcFile('room/host.ts'))};`,
  `export * as presence from ${JSON.stringify(srcFile('room/presence.ts'))};`,
  `export * as chat from ${JSON.stringify(srcFile('ui/chat.ts'))};`,
  `export * as whisper from ${JSON.stringify(srcFile('ui/whisper.ts'))};`,

  `export * as positions from ${JSON.stringify(srcFile('state/positions.ts'))};`,
  `export * as tiles from ${JSON.stringify(srcFile('video/tiles.ts'))};`,
  `export * as look from ${JSON.stringify(srcFile('video/look.ts'))};`,
  `export * as backdrop from ${JSON.stringify(srcFile('video/backdrop.ts'))};`,
  `export * as gate from ${JSON.stringify(srcFile('p2p/gate.ts'))};`,
  `export * as mapstate from ${JSON.stringify(srcFile('worky/mapstate.ts'))};`,
  `export * as events from ${JSON.stringify(srcFile('worky/events.ts'))};`,
  `export * as volume from ${JSON.stringify(srcFile('state/volume.ts'))};`,
  `export * as audio from ${JSON.stringify(srcFile('audio/audio.ts'))};`,
  `export * as screen from ${JSON.stringify(srcFile('audio/screen.ts'))};`,
  `export * as media from ${JSON.stringify(srcFile('audio/media.ts'))};`,
  `export * as status from ${JSON.stringify(srcFile('state/status.ts'))};`,
  `export * as files from ${JSON.stringify(srcFile('room/files.ts'))};`,
  `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
  `export * as signaling from ${JSON.stringify(srcFile('p2p/signaling.ts'))};`,
  `export * as wire from ${JSON.stringify(srcFile('base/wire.ts'))};`,
  `export * as metrics from ${JSON.stringify(srcFile('state/metrics.ts'))};`,
  `export * as flags from ${JSON.stringify(srcFile('ui/flags.ts'))};`,
  `export * as room from ${JSON.stringify(srcFile('room/room.ts'))};`,
  `export * as roommode from ${JSON.stringify(srcFile('room/roommode.ts'))};`,
  `export * as roomworld from ${JSON.stringify(srcFile('room/roomworld.ts'))};`,
];

// A module this harness knows about may not exist in the sources under test --
// PAIR_SRC can point at an older tree, which is how a test is shown to fail on
// the code before its change. Only those optional ones are conditional.
if (fs.existsSync(srcFile('p2p/claimchain.ts'))) {
  entries.push(`export * as claimchain from ${JSON.stringify(srcFile('p2p/claimchain.ts'))};`);
}

// curtain.ts arrives with issue #226, so the tree before it has no such file.
if (fs.existsSync(srcFile('p2p/curtain.ts'))) {
  entries.push(`export * as curtain from ${JSON.stringify(srcFile('p2p/curtain.ts'))};`);
}

fs.writeFileSync(bundleEntry, entries.join('\n'), 'utf8');

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [bundleEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

export const client = await import(bundle);

// The harness bundles the modules and not boot.ts, so the page's one wiring call
// is made here: the slots a lower module calls upwards through are filled
// exactly as the page fills them, by the same function.
client.wire.wirePage();

export const state = client.clientState.state;

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ------------------------------------------------------------- the fixture

export const SELF = '111111111111';

// The worker and the module are stubs. `posted` is what the page asks the
// worker for, which is how a test sees a key-frame request. `answer` is the
// plaintext the sealing module is told to return.
export const posted = [];

let answer = null;

export function answerWith(obj) {
  answer = obj;
}

globalThis.stanzePQ = {
  open: () =>
    JSON.stringify({
      pt: client.sealed.b64e(client.sealed.sealUtf8.encode(JSON.stringify(answer))),
    }),
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  spakeverify: () => JSON.stringify({ ok: true }),
};

export function useState() {
  state.self = SELF;
  state.room = 'pairproof';
  state.name = 'alpha';
  state.sid = 'sid-shadow';
  state.idKey = { pub: 'idkey-shadow', kind: 'ed25519', fp: 'fp-shadow' };
  state.worker = {
    postMessage: (msg) => posted.push(msg),
    terminate: noop,
    addEventListener: noop,
  };
}

// pair builds one pair in the state the handshake leaves it in before the room
// proof: keys installed in the page, a connection for the initiator, and no
// passphrase result.
export function pair(id) {
  const { peers } = client;
  state.peers.delete(id);
  const peer = peers.connectPeer(id, true);
  peer.pub = { id: 'peerkey-' + id, m: 'peer-m', sid: 'peer-sid' };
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
  peer.pass = null;
  peer.appHeld = [];
  peer.tx = null;
  return peer;
}

// deliver hands the dispatcher one sealed application frame, as the socket
// would, with a plaintext the stub answers.
export function deliver(id, seq, obj) {
  answerWith(obj);
  client.handshake.sealedHandleOpaque(
    id,
    client.sealed.encOpaque({ k: 'app', q: seq, b: 'c2VhbGVk' }),
  );
}

// lines reads the room log back the way a person does.
export function lines() {
  return element('chat-log').children.map((li) => li.textContent);
}

// ------------------------------------------------------------- reporting

let fails = 0;

export function check(name, ok, detail) {
  if (!ok) fails++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

export function report() {
  if (fails) {
    console.log(fails + ' check(s) failed');
    process.exitCode = 1;
    return;
  }
  console.log('all checks passed');
}
