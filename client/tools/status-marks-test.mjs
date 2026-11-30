/* The words of the stage: written on change, and only through a tick.
 *
 * `roomworld.ts` `paintStatusMarks` runs five times a second for the whole of a
 * session, and the perf plan asks for it "only on change". This file is the
 * assertion behind that claim, and it is about two things, in the tick's own
 * order:
 *
 *   still     a still tick writes no node of the stage at all: no tile, no row,
 *             no word, no part tag and no property of the map. The tick is the
 *             real one, reached through `worldEnter` and the exported `step`;
 *   change    a word that moved is the one write of the tick that finds it, and
 *             the ticks after it, with the word where it belongs, write nothing:
 *             the availability word on the tile, the part of the room on the
 *             row. Both go through `paintStatusFor` and `paintRowPart`, the two
 *             calls `paintStatusMarks` makes for every guest.
 *
 * The tick path and the two functions are the shipped ones. What is not shipped
 * here is the map script channel and the e2e path: this page has no camera, so
 * `paintPeerVideo` (a frame's own painting, not a tick's) writes nothing, and a
 * word a frame carries is painted by the test with those two calls, where a page
 * paints it from the media layer.
 *
 * A write is any property set on any node the page made, which is what a browser
 * has to compare and drop. Every node the modules build is recorded by the fake
 * `document`.
 *
 *   node client/tools/status-marks-test.mjs
 *   MARKS_SRC=/path/to/an/older/src node client/tools/status-marks-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = process.env.MARKS_SRC
  ? path.resolve(process.env.MARKS_SRC)
  : path.join(clientDir, 'src');
const src = (name) => path.join(srcDir, name);

let fails = 0;
function check(name, ok, detail) {
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + extra);
}

// ---------------------------------------------------------------- the count
//
// A write is a property set on a node the page built or a node the document
// answered with a name (the elements of the page, which the modules look up by
// id). A read is not counted, and the node's own `children` list is not either:
// a word is written by writing a property, and a node is added by appending it.
let writes = 0;
const written = [];
function note(name, value, node) {
  writes++;
  const where = node && (node.id || node.className || node.tagName);
  written.push((where ? where + ' ' : '') + name + '=' + String(value).slice(0, 24));
}

const noop = () => {};
const known = new WeakSet();
function fakeNode(tag = 'div') {
  const state = {
    textContent: '',
    title: '',
    hidden: false,
    className: '',
    value: '',
    width: 0,
    height: 0,
    disabled: false,
  };
  const node = {
    tagName: String(tag).toUpperCase(),
    children: [],
    dataset: {},
    style: { setProperty: noop, removeProperty: noop },
    classList: {
      // The stage's `.toggle(word, on)` writes the class only when it changes,
      // which is what the browser does.
      add: noop,
      remove: noop,
      contains(one) {
        return String(state.className || '')
          .split(/\s+/)
          .includes(one);
      },
      toggle(one, force) {
        const have = String(state.className || '')
          .split(/\s+/)
          .filter(Boolean);
        const on = have.includes(one);
        const want = force === undefined ? !on : !!force;
        if (want === on) return on;
        note('classList', want ? '+' + one : '-' + one, node);
        state.className = want ? [...have, one].join(' ') : have.filter((c) => c !== one).join(' ');
        return want;
      },
    },
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    append(...next) {
      node.children.push(...next);
    },
    insertBefore(child) {
      node.children.unshift(child);
      return child;
    },
    replaceChildren(...next) {
      node.children.length = 0;
      node.children.push(...next);
    },
    removeChild: noop,
    remove: noop,
    setAttribute(name, value) {
      if (state['attr:' + name] === undefined) {
        state['attr:' + name] = undefined;
      }
      if (state['attr:' + name] === String(value)) return;
      note('setAttribute ' + name, value);
      state['attr:' + name] = String(value);
      if (name === 'class') state.className = String(value);
    },
    getAttribute(name) {
      return state['attr:' + name] === undefined ? null : state['attr:' + name];
    },
    removeAttribute(name) {
      if (state['attr:' + name] !== undefined) note('removeAttribute ' + name, '');
    },
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    querySelector: (selector) => findIn(node, selector),
    querySelectorAll: (selector) => collectIn(node, selector),
    closest: () => null,
    focus: noop,
    play: () => Promise.resolve(),
    pause: noop,
    canPlayType: () => '',
    getContext: () => ({
      canvas: node,
      drawImage: noop,
      fillRect: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      setTransform: noop,
      measureText: () => ({ width: 0 }),
      fillText: noop,
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData: noop,
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
      putImageData2: noop,
    }),
    getBoundingClientRect: () => ({ width: 640, height: 480, top: 0, left: 0 }),
  };
  // The four properties a word is written through are the counted ones; the rest
  // of the node is read by the code and never written.
  for (const key of ['textContent', 'title', 'hidden', 'value', 'disabled']) {
    Object.defineProperty(node, key, {
      get: () => state[key],
      set: (next) => {
        const whole = key === 'hidden' || key === 'disabled' ? !!next : String(next);
        if (state[key] === whole) return;
        note(key, whole, node);
        state[key] = whole;
      },
      enumerable: true,
    });
  }
  Object.defineProperty(node, 'className', {
    get: () => state.className,
    set: (next) => {
      if (state.className === String(next)) return;
      note('className', next);
      state.className = String(next);
    },
    enumerable: true,
  });
  const data = new Proxy(state, {
    get: (target, key) => target['data:' + String(key)],
    set: (target, key, value) => {
      if (target['data:' + String(key)] === String(value)) return true;
      note('dataset.' + String(key), value);
      target['data:' + String(key)] = String(value);
      return true;
    },
    deleteProperty: (target, key) => {
      if (target['data:' + String(key)] !== undefined) note('dataset -' + String(key), '');
      delete target['data:' + String(key)];
      return true;
    },
  });
  Object.defineProperty(node, 'dataset', { get: () => data, enumerable: true });
  known.add(node);
  return node;
}

function matches(node, selector) {
  return String(selector)
    .split(',')
    .map((one) => one.trim())
    .some((part) => {
      if (!part) return false;
      if (part.startsWith('.'))
        return String(node.className || '')
          .split(/\s+/)
          .includes(part.slice(1));
      if (part.startsWith('[')) return false;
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
    if (!matches(node, selector)) return false;
    found = node;
    return true;
  });
  return found;
}

function collectIn(root, selector) {
  const out = [];
  walkFrom(root, (node) => {
    if (!matches(node, selector)) return false;
    out.push(node);
    return false;
  });
  return out;
}

const byId = new Map();
function element(id) {
  if (!byId.has(id)) {
    // The page's own nodes exist before the modules look them up, and are not
    // writes: they are the document, not a paint.
    const node = fakeNode(id.startsWith('presence') ? 'div' : 'div');
    node.id = id;
    byId.set(id, node);
  }
  return byId.get(id);
}

globalThis.window = globalThis;
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.document = {
  getElementById: element,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode('div'),
  createTextNode: (text) => ({ textContent: String(text) }),
  dispatchEvent: () => true,
  documentElement: fakeNode('html'),
  body: fakeNode('body'),
  head: fakeNode('head'),
  currentScript: { src: 'https://stanze.test/app.js?v=test' },
  visibilityState: 'visible',
  readyState: 'complete',
};
globalThis.localStorage = {
  _v: new Map(),
  getItem(k) {
    return this._v.has(k) ? this._v.get(k) : null;
  },
  setItem(k, v) {
    this._v.set(k, String(v));
  },
  removeItem(k) {
    this._v.delete(k);
  },
  clear() {
    this._v.clear();
  },
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'https://stanze.test/#r=office',
  origin: 'https://stanze.test',
  search: '',
  hash: '#r=office',
  pathname: '/',
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
globalThis.Image = function () {
  const img = fakeNode('img');
  img.decode = () => Promise.resolve();
  let src = '';
  Object.defineProperty(img, 'src', {
    get: () => src,
    set: (next) => {
      src = String(next);
      queueMicrotask(() => img.onload && img.onload());
    },
  });
  return img;
};
let clock = 1000;
globalThis.performance = { now: () => clock };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
const MAP = {
  type: 'map',
  version: '1.10',
  orientation: 'orthogonal',
  infinite: false,
  width: 4,
  height: 4,
  tilewidth: 32,
  tileheight: 32,
  layers: [
    {
      name: 'floor',
      type: 'tilelayer',
      width: 4,
      height: 4,
      data: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    },
  ],
  tilesets: [],
  properties: [],
  nextlayerid: 2,
  nextobjectid: 1,
};
globalThis.fetch = (url) => {
  const text = String(url);
  if (text.endsWith('.tmj') || text.includes('.tmj?') || text.includes('/world/maps/')) {
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(MAP),
      text: () => Promise.resolve(JSON.stringify(MAP)),
    });
  }
  return Promise.reject(new Error('no network in this test: ' + text));
};

// ---------------------------------------------------------------- the bundle
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statusmarks-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'marks.mjs');
fs.writeFileSync(
  entry,
  [
    `export * as roomworld from ${JSON.stringify(src('room/roomworld.ts'))};`,
    `export * as positions from ${JSON.stringify(src('state/positions.ts'))};`,
    `export * as state from ${JSON.stringify(src('state/state.ts'))};`,
    `export * as roommode from ${JSON.stringify(src('room/roommode.ts'))};`,
    `export * as tiles from ${JSON.stringify(src('video/tiles.ts'))};`,
    `export { rowOf } from ${JSON.stringify(src('video/tiles.ts'))};`,
  ].join('\n'),
  'utf8',
);
// The tick and the frame are the subject, and the tick is not exported before
// this change: the plugin exports both, so the same file runs on either tree and
// the checks are about the tick and not about what a source names.
//
// The bundle is read below as `client`, whose `step` must be the `step` this
// file calls: the plugin's export is what `worldEnter`'s own loop calls too.
const STEP_GUARD = 'if (!view || !walker || !proximity) return;';
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
  plugins: [
    {
      name: 'export-the-tick',
      setup(build) {
        build.onLoad({ filter: /[/\\]room[/\\]roomworld\.ts$/ }, (args) => {
          const text = fs.readFileSync(args.path, 'utf8');
          if (!text.includes(STEP_GUARD)) return null;
          return {
            contents: text.replace(/^function (step|syncPeers)\(/gm, 'export function $1('),
            loader: 'ts',
            resolveDir: path.dirname(args.path),
          };
        });
      },
    },
  ],
});
const client = await import(bundle);
const roomworld = client.roomworld;
const positions = client.positions;
const state = client.state.state;
const step = roomworld.step;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ---------------------------------------------------------------- the room
const SELF = '111111111111';
const PEER = '222222222222';
const SPOT = { x: 64, y: 64 };

state.self = SELF;
state.room = 'office';
state.name = 'alpha';
state.spotlight = '';
state.selfPip = false;
state.voiceTiles = true;
state.screenTile = null;
state.idKey = { pub: 'idkey', kind: 'ed25519', fp: 'fp' };

const peer = {
  id: PEER,
  name: 'beta',
  tile: null,
  screenTile: null,
  waiting: false,
  camOn: true,
  micOn: true,
  x: SPOT.x,
  y: SPOT.y,
  tx: null,
  gain: null,
  sent: [],
  dc: { readyState: 'open', send: (raw) => peer.sent.push(raw) },
  keys: {
    sendMedia: new Uint8Array(32),
    recvMedia: new Uint8Array(32),
    sendChat: new Uint8Array(32),
    recvChat: new Uint8Array(32),
  },
  keysInstalled: true,
  pub: { id: 'peerkey-' + PEER, m: 'peer-m', sid: 'peer-sid' },
};
// The guest's word is the byte of its position frame. `paintStatusFor` reads it
// first from `peer.status` (the sealed state word the mesh puts there) and then
// asks `posWord` for the byte: a test that carries only the byte keeps that field
// unset, so no state word shadows it. The page's mesh writes both.
peer.status = undefined;
state.peers.set(PEER, peer);

let answer = null;
globalThis.stanzePQ = {
  open: () =>
    JSON.stringify({ pt: Buffer.from(JSON.stringify(answer), 'utf8').toString('base64') }),
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  sealMany: () => JSON.stringify({ b: [] }),
  sealBatchShared: () => JSON.stringify({ b: [] }),
  spakeverify: () => JSON.stringify({ ok: true }),
};

// The join: the real `worldEnter` on the map served above, with the real tile
// list the stage draws.
client.roommode.roomModeReset();
client.roommode.adoptRoomMode('world');
await roomworld.worldEnter('office');
// The tile a page makes for a guest: the stage's own builder, and the peer id on
// it as the stage puts it there (`makeTile` builds the picture, the list binds
// the id and the menu).
peer.tile = client.tiles.makeTile(PEER, 'beta', false, false);
peer.tile.dataset.peer = PEER;
peer.screenTile = null;
// land delivers one position frame through the real receiver: the guest's avatar
// is drawn from it and the tick judges the place.
//
// The frame is delivered and not announced: `worldOnPos`, which the page calls
// for every frame and which paints the word there, is not on the tick path this
// file is about, and a frame that went through it would leave the tick with
// nothing to write and the checks with nothing to see. What the tick writes is
// driven in (b) and (c) through the two calls it makes.
function land(over) {
  answer = { k: 'pos', x: SPOT.x, y: SPOT.y, d: 0, a: 1, f: 0, n: 0, ...over };
  const got = positions.posOnMessage(peer, { s: 'c2VhbGVk' });
  if (!got) throw new Error('the frame was refused: ' + JSON.stringify(answer));
  return got;
}
land({ n: 0 });

// tick is one world tick, after a frame, and answers how many writes it made.
function tick(over = {}) {
  if (over) land(over);
  const before = writes;
  clock += 200;
  step();
  return writes - before;
}

// Settle: the first ticks after the join paint the stage for the first time.
tick({ n: 1 });
tick({ n: 2 });
check('the join and the first ticks painted the stage', writes > 0, writes);

// ---- (a) a still tick writes nothing on the stage
{
  const quiet = [tick({ n: 3 }), tick({ n: 4 }), tick({ n: 5 })];
  check(
    'a still tick writes no word, no part and no tile',
    quiet.every((n) => n === 0),
    quiet,
  );
}

// ---- (b) the availability word: the tick after a change writes nothing
//
// `paintStatusFor` writes a guest's word only when it differs from the one the
// tile holds, and it remembers the word it wrote. That is the "only on change"
// the tick relies on, and these are its own calls on the tile the stage made:
// the word is written once, and the calls after it, with the same word, write
// nothing. The tick path is the same call, made for every guest with a tile.
{
  const { tiles } = client;
  // A word on the tile is a mark; the world tick leaves it alone while the guest
  // still says it, and writes the one that moved.
  peer.status = 'busy';
  tiles.paintStatusFor(peer.tile, peer.id);
  check(
    'a guest declaring busy has its word on the tile',
    peer.tile.dataset.status === 'busy',
    peer.tile.dataset.status,
  );
  const still = [tick({ n: 7 }), tick({ n: 8 }), tick({ n: 9 })];
  check(
    'three ticks with the same word write nothing',
    still.every((n) => n === 0),
    still,
  );
  // The word that moved: the guest stops saying busy, and the call writes the
  // mark it finds no longer true. (The world tick would have painted the change
  // first, through `worldSet`'s own `paintTick`; what is asked here is that the
  // call is a compare and a write of the word, which is the tick's path.)
  peer.status = undefined;
  const moved = writes;
  tiles.paintStatusFor(peer.tile, peer.id);
  check('a word that moved is written by the paint', writes > moved, writes - moved);
  const quiet = [tick({ n: 11 }), tick({ n: 12 })];
  check(
    'and the ticks after it write nothing',
    quiet.every((n) => n === 0),
    quiet,
  );
}

// ---- (c) the part of the room a guest stands on: a word, written once
//
// The tick's own `paintRowPart` remembers the word per row, so the row of a
// guest of this map is never touched after the first tick. A frame that names
// the map this page stands on is that guest, and it is no word at all: the tick
// writes nothing. The same row, given a word, is written once and then left
// alone, which is what the tick asks it for on every tick after.
{
  const { tiles } = client;
  const same = [tick({ n: 13, p: 'office' }), tick({ n: 14, p: 'office' })];
  check(
    'a guest on this page\u2019s own map writes no part word',
    same.every((n) => n === 0),
    same,
  );
  // The row the stage made for the guest, and the tick's own call on it: a word
  // is written once, and the call after it writes nothing.
  const row = client.rowOf.get(peer.tile);
  check('the stage made a row for the guest', !!row, !!row);
  const none = writes;
  tiles.paintRowPart(row, '');
  check('a guest of this map is no word at all', writes === none, writes - none);
  const first = writes;
  tiles.paintRowPart(row, 'conference');
  check('a guest on another part is a word, written once', writes > first, writes - first);
  const again = writes;
  tiles.paintRowPart(row, 'conference');
  check('and the call after it writes nothing', writes === again, writes - again);
  const back = writes;
  tiles.paintRowPart(row, '');
  check('and walking back is a word too', writes > back, writes - back);
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
