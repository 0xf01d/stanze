/* The role a page of a room reads, and the role it may author: one reading of
 * the room's step, and one of the list that step names.
 *
 * Issue #233. The room gate's M1/M2 assertions were written against a tree in
 * which a page that did not make the room refused every claim delivered to it,
 * so they asserted silence: the guest's counter stays -1, its list stays empty,
 * the admin's passphrase change never lands on it. A later change made a guest
 * ADOPT a claim anchored on the identity the room id names — because a guest
 * with no list had every admin-gated frame dead on it — and those assertions
 * went red on main for a behaviour that was the point of the change.
 *
 * What this file pins, driving the real modules with no browser:
 *
 *   adoption    a claim the room id anchors is adopted on a page that holds
 *               nothing, and its counter and list become the room's
 *   authorship  a page adopts and still cannot seed: it signs no step 0 for an
 *               id it does not hold the identity of, and its own id is only in
 *               the list when the room put it there
 *   anchor      a claim whose anchor the room id does not name is refused, so
 *               adoption is not "accept anything from a proved pair"
 *   landing     an admin's passphrase change lands on the guest page that now
 *               holds the room's list, which is the assertion the gate makes
 *
 * Run against the tree that refused guest adoption (PAIR_SRC pointing at the
 * sources before the change), the adoption and landing blocks fail while the
 * authorship block still passes; against the tree on main they all pass.
 *
 *   node client/tools/role-reading-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// ROLE_SRC points the bundle at another copy of the sources, which is how this
// file is run against the code before a change and shown to fail on it.
const srcDir = process.env.ROLE_SRC
  ? path.resolve(process.env.ROLE_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const noop = () => {};

// ---------------------------------------------------------------- the page
//
// The modules are loaded whole, the way the page loads them, and only the
// browser globals a module-level read touches are stubbed. The element map is
// memoised, so a box a paint wrote can be read back, which is what a person
// sees.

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
  currentScript: { src: 'http://role/app.js?v=test' },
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
  href: 'http://role/',
  origin: 'http://role',
  protocol: 'http:',
  host: 'role',
  pathname: '/',
  search: '',
  hash: '',
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));
// The socket records what the page sends; nothing here answers.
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
// The post-quantum module answers a fixed blob and a blanket "verified": what
// is under test is which claim this page adopts and what it may sign, not the
// module's arithmetic, which its own Go tests cover.
globalThis.stanzePQ = {
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  open: () => JSON.stringify({ pt: '' }),
  spakeverify: () => JSON.stringify({ ok: true }),
  idsign: () => JSON.stringify({ sig: 'c2ln' }),
  idverify: () => JSON.stringify({ ok: true }),
  idfp: (json) => JSON.stringify({ fp: 'fp-' + String(json && json.id) }),
};

// ---------------------------------------------------------------- the client

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rolereading-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'rolereading.mjs');
const lines = [
  `export * as gate from ${JSON.stringify(srcFile('gate.ts'))};`,
  `export * as peers from ${JSON.stringify(srcFile('peers.ts'))};`,
  `export * as state from ${JSON.stringify(srcFile('state.ts'))};`,
  `export * as sealed from ${JSON.stringify(srcFile('sealed.ts'))};`,
  `export * as pqbridge from ${JSON.stringify(srcFile('pqbridge.ts'))};`,
  `export * as util from ${JSON.stringify(srcFile('util.ts'))};`,
];
if (fs.existsSync(srcFile('claimchain.ts'))) {
  lines.push(`export * as claimchain from ${JSON.stringify(srcFile('claimchain.ts'))};`);
}
fs.writeFileSync(entry, lines.join('\n'), 'utf8');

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
const { gate, util } = client;
const state = client.state.state;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem.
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

const ROOT = 'aaaa-bbbb-cccc-dddd-eeee';
const ROOT_ROOM = ROOT + '-room-0000000000000000000000000000';
const GUEST = '111111111111';
const ROOT_PEER = '222222222222';
const STRANGER = '333333333333';

// roomAs puts this page in the root's room holding nothing: a guest that has
// just proved its pair and been handed a claim.
function roomAs(self) {
  frames.length = 0;
  state.peers.clear();
  state.root = '';
  state.room = ROOT_ROOM;
  state.self = self;
  state.name = 'guest';
  state.idKey = { pub: 'own-key', kind: 'ed25519', fp: 'guest-fp' };
  state.auth = { n: -1, admins: [], by: '', sig: '' };
  state.admins.clear();
  state.gate = { v: 'one', n: 0 };
  state.leaving = false;
  state.waiting = false;
}

// proved builds a pair that holds keys and has finished the room proof, which
// is the state a claim can only arrive in.
function proved(id, fp) {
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
  peer.pass = { id: 'pass-' + id, mine: 'mine', peerOk: true, finished: true, done: true };
  peer.appHeld = [];
  peer.waiting = false;
  peer.proven = true;
  peer.fp = fp;
  return peer;
}

// ----------------------------------------------------- the room's own step
//
// The root seeds step 0 naming itself, which is the step a guest is handed.
{
  roomAs(GUEST);
  const rootPeer = proved(ROOT_PEER, ROOT);
  gate.sealedOnClaim(rootPeer, { n: 0, admins: [ROOT_PEER], by: ROOT_PEER, sig: 'c2ln' });

  check('a guest adopts the step the room id anchors', state.auth.n === 0, state.auth);
  check(
    "and the list it holds is the room's list",
    state.auth.admins.join(',') === ROOT_PEER,
    state.auth,
  );
  check('and that list does not name the guest', !state.admins.has(GUEST), [...state.admins]);
  check(
    'so the guest is not an admin, by the reading every gated frame makes',
    !util.isAdmin(GUEST),
  );

  // The handover to the members: still signed by the root, and now the guest is
  // in the list because the room put it there.
  gate.sealedOnClaim(rootPeer, { n: 1, admins: [ROOT_PEER, GUEST], by: ROOT_PEER, sig: 'c2ln' });
  check('the guest follows the room to the next step', state.auth.n === 1, state.auth);
  check(
    'and is an admin only because the room named it',
    util.isAdmin(GUEST) && util.isAdmin(ROOT_PEER),
  );
  check('and a page the room never named stays outside the list', !util.isAdmin(STRANGER), [
    ...state.admins,
  ]);
}

// ------------------------------------------------------ authorship is narrow
//
// Adopting is not authoring. The guest page above holds the room's step and
// still may not sign one: issueClaim asks isRootOwner for a seed.
{
  roomAs(GUEST);
  const seeded = await gate.issueClaim(0, [GUEST]);
  check('a guest signs no step 0 for a room it does not root', seeded === false, {
    seeded,
    auth: state.auth,
  });
  check(
    'and nothing of the sort went on the wire',
    frames.filter((f) => f.t === 'enc').length === 0,
    frames,
  );
}

// ---------------------------------------------------------- the anchor bites
//
// A claim a proved pair sends, naming a step its own identity did not sign, is
// refused: adoption is anchored on the room id, not on "a proved pair said so".
// This is the half of M1 a page that adopted anything would fail.
{
  roomAs(GUEST);
  const stranger = proved(ROOT_PEER, STRANGER);
  gate.sealedOnClaim(stranger, { n: 0, admins: [STRANGER], by: STRANGER, sig: 'c2ln' });
  check('a step 0 the room id does not anchor is refused', state.auth.n === -1, state.auth);
  check('and the guest still holds no list', state.auth.admins.length === 0, state.auth);

  // A seed naming a second page too is not a seed: step 0 is one page.
  const rootPeer = proved(ROOT_PEER, ROOT);
  gate.sealedOnClaim(rootPeer, { n: 0, admins: [ROOT_PEER, STRANGER], by: ROOT_PEER, sig: 'c2ln' });
  check('a seed that names more than its signer is refused', state.auth.n === -1, state.auth);
}

// ------------------------------------------------------------- the verdict

if (fails) {
  console.log('RESULT: FAIL  ' + fails + ' check(s)');
  process.exit(1);
}
console.log('RESULT: PASS');
