/* The part word on a rail row is written when it changes, and not five times a
 * second: issue #194.
 *
 * `client/src/video/tiles.ts` `paintRowPart` wrote `hidden` and `title` on every call
 * and compared only the text. `roomworld.ts` `paintStatusMarks` calls it for
 * every peer with a tile on every world tick, and the tick is 5 Hz for the whole
 * of a session, so a room where everybody stands on this page's map paid 80
 * writes a tick — 100 % of them the value already there — for a word that is the
 * empty string until somebody walks through a door. The issue measured 82 no-op
 * writes of 82 in a still tick with 40 guests, 23.6 µs, 28.2 % of the tick.
 *
 * What this file pins, with a DOM that counts every write and says whether it
 * changed the value:
 *
 *   still    a tick of a staged room of 40 guests writes NOTHING on a
 *            `.row-part` tag, and no write anywhere in the tick is a write of a
 *            value that was already there;
 *   door     a guest whose frame names another part writes its row once: the
 *            word, the title and the unhide, and the row shows the word;
 *   again    the tick after it is still again, so the cache answers the word it
 *            just wrote;
 *   back     a guest whose frame goes back to this page's map hides the word
 *            again, on the tick it moves and once;
 *   (row)    a row whose guest was never on another part is untouched by any of
 *            it, which is the "80 writes" of the issue from the other side.
 *
 * The room is real: `worldEnter` loads the shipped `office` map, the walker and
 * the proximity rule are the shipping ones, the tiles are the real `makeTile`,
 * and the guests are seated with real sealed position frames through the real
 * `posOnMessage` (the wasm bridge is the one stub: node can not run pq.wasm, and
 * what it would answer is put in its place, so the parse the page does is the
 * parse this file drives).
 *
 * The numbers are MEASURED. Run it against the code before the change to see
 * them red:
 *
 *   PAINT_SRC=<a checkout of the base>/client/src node client/tools/paint-row-part-test.mjs
 *   node client/tools/paint-row-part-test.mjs
 */

'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const repoDir = path.resolve(clientDir, '..');
// PAINT_SRC points the bundle at another copy of the sources, which is how this
// file is run against the code before the change and shown to fail on it.
const srcDir = process.env.PAINT_SRC
  ? path.resolve(process.env.PAINT_SRC)
  : path.join(clientDir, 'src');
const src = (name) => path.join(srcDir, name);

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the DOM
// A node that counts each write and says whether it changed the value: the
// distinction the issue is about, because a write of the value already there is a
// write a browser has to compare and drop. `part` counts the writes that land on
// a `.row-part` tag, which is the tag `paintRowPart` owns and nothing else does.
const count = { writes: 0, noops: 0, part: 0, partNoops: 0 };
const noop = () => {};

function isPart(node) {
  return String(node.className || '')
    .split(/\s+/)
    .includes('row-part');
}

function fakeNode(tag = 'div', cls = '') {
  const children = [];
  const store = { text: '', title: '', hidden: false };
  const attrs = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    className: cls,
    style: { setProperty: noop, removeProperty: noop, getPropertyValue: () => '' },
    dataset: {},
    children,
    value: '',
    scrollTop: 0,
    scrollHeight: 0,
    srcObject: null,
    parentElement: null,
    isConnected: true,
    tabIndex: 0,
    id: '',
    classList: {
      add: noop,
      remove: noop,
      toggle: noop,
      contains: (one) =>
        String(node.className || '')
          .split(/\s+/)
          .includes(one),
    },
    setAttribute(name, value) {
      count.writes++;
      const whole = String(value);
      const old = attrs.get(name);
      const same = old === whole || (name === 'hidden' && whole === 'hidden' && old !== undefined);
      if (same) count.noops++;
      if (isPart(node)) {
        count.part++;
        if (same) count.partNoops++;
      }
      attrs.set(name, whole);
      if (name === 'class') node.className = whole;
      if (name === 'id') node.id = whole;
    },
    getAttribute(name) {
      if (name === 'id') return node.id || null;
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute: noop,
    appendChild(child) {
      if (child) child.parentElement = node;
      children.push(child);
      return child;
    },
    append(...kids) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = node;
        children.push(kid);
      }
    },
    prepend(...kids) {
      children.unshift(...kids);
    },
    removeChild(child) {
      const at = children.indexOf(child);
      if (at >= 0) children.splice(at, 1);
    },
    replaceChildren(...kids) {
      children.length = 0;
      children.push(...kids);
    },
    insertBefore: noop,
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    focus: noop,
    blur: noop,
    play: () => Promise.resolve(),
    pause: noop,
    load: noop,
    canPlayType: () => '',
    getContext: () => canvasCtx,
    getBoundingClientRect: () => ({ width: 800, height: 600, top: 0, left: 0 }),
    setPointerCapture: noop,
    releasePointerCapture: noop,
    querySelector: (sel) => findIn(node, String(sel).split(',')[0].trim()),
    querySelectorAll: (sel) => collectIn(node, sel),
    closest: () => null,
  };
  // The three properties `paintRowPart` writes, counted the way a browser's
  // setter behaves: a write is a write, and one that stores the value the node
  // already holds is counted apart.
  const tracked = (key) => ({
    get: () => store[key],
    set(next) {
      count.writes++;
      const want = key === 'hidden' ? !!next : String(next);
      const same = want === store[key];
      if (same) count.noops++;
      if (isPart(node)) {
        count.part++;
        if (same) count.partNoops++;
      }
      store[key] = want;
      if (key === 'textContent') children.length = 0;
    },
    enumerable: true,
  });
  Object.defineProperty(node, 'hidden', tracked('hidden'));
  Object.defineProperty(node, 'textContent', tracked('text'));
  Object.defineProperty(node, 'title', tracked('title'));
  return node;
}

function matches(node, selector) {
  const part = String(selector).trim();
  if (!part) return false;
  if (part.startsWith('.')) {
    const one = part.slice(1).split('.');
    const have = String(node.className || '').split(/\s+/);
    return one.every((c) => have.includes(c));
  }
  if (part.startsWith('[')) {
    const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
    if (!m) return false;
    const have = node.dataset ? node.dataset[m[1]] : undefined;
    return m[2] === undefined ? have !== undefined : have === m[2];
  }
  return String(node.tagName || '').toUpperCase() === part.toUpperCase();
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
  for (const one of String(selector).split(',')) {
    walkFrom(root, (node) => {
      if (matches(node, one)) out.push(node);
      return false;
    });
  }
  return out;
}

const documentEl = fakeNode('div');
const byId = new Map();
function element(id) {
  if (!byId.has(id)) {
    const node = fakeNode('div');
    node.id = id;
    byId.set(id, node);
    documentEl.appendChild(node);
  }
  return byId.get(id);
}

const bodyEl = fakeNode('div');

globalThis.window = globalThis;
globalThis.document = {
  getElementById: element,
  querySelector: (selector) => findIn(documentEl, selector),
  querySelectorAll: (selector) => collectIn(documentEl, selector),
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode('div'),
  createTextNode: (text) => ({ textContent: String(text) }),
  dispatchEvent: () => true,
  documentElement: documentEl,
  body: bodyEl,
  head: fakeNode('div'),
  currentScript: { src: 'https://stanze.test/app.js?v=paint' },
  visibilityState: 'visible',
  readyState: 'complete',
};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'https://stanze.test/#r=office',
  origin: 'https://stanze.test',
  host: 'stanze.test',
  search: '',
  hash: '#r=office',
  pathname: '/',
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.devicePixelRatio = 1;
globalThis.WebSocket = { OPEN: 1 };
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.MediaStream = class {
  getTracks() {
    return [];
  }
};
globalThis.Image = class Image {
  constructor() {
    this.width = 32;
    this.height = 32;
    this.onload = null;
    this.onerror = null;
  }
  set src(value) {
    this._src = value;
    setImmediate(() => this.onload && this.onload());
  }
  get src() {
    return this._src || '';
  }
  decode() {
    return Promise.resolve();
  }
};
// The map, its tilesets and its sheets are the files this tree ships, served the
// way the page is served: a `fetch` over the static folder and nothing else.
const staticDir = path.join(repoDir, 'static');
globalThis.fetch = async (input) => {
  let url = String(input && input.url ? input.url : input).split('?')[0];
  if (/^https?:\/\//.test(url)) url = new URL(url).pathname;
  const file = path.join(staticDir, url.replace(/^\//, ''));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
    return { ok: false, status: 404, json: async () => null };
  const body = fs.readFileSync(file);
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(body.toString('utf8')),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  };
};

// A recording 2d context: the world draws on the world tick and the tile marks
// are written to the canvas too, and neither is a node of the DOM this file
// counts. Every call is inert and no call is a write.
let canvasCtx = null;
const ctxStore = { filter: 'none', font: '', textAlign: '', textBaseline: '' };
const ctx = {
  imageSmoothingEnabled: false,
  globalAlpha: 1,
  fillStyle: '',
  strokeStyle: '',
  lineWidth: 1,
  setTransform: noop,
  save: noop,
  restore: noop,
  clearRect: noop,
  fillRect: noop,
  strokeRect: noop,
  fillText: noop,
  beginPath: noop,
  closePath: noop,
  arc: noop,
  ellipse: noop,
  moveTo: noop,
  lineTo: noop,
  fill: noop,
  stroke: noop,
  clip: noop,
  translate: noop,
  scale: noop,
  rotate: noop,
  drawImage: noop,
  putImageData: noop,
  createImageData: () => ({ data: new Uint8ClampedArray(4) }),
  getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  measureText: (text) => ({ width: 6 * String(text).length }),
};
for (const key of Object.keys(ctxStore)) {
  Object.defineProperty(ctx, key, {
    get: () => ctxStore[key],
    set: (value) => {
      ctxStore[key] = value;
    },
  });
}
canvasCtx = ctx;

// The wasm bridge, stubbed: node can not run pq.wasm. `open` answers the body
// this file put in, so the frame the page parses is a real sealed position frame
// in every field it reads; `seal` answers a blob of the shape a real one has.
let openBody = null;
globalThis.stanzePQ = {
  seal(json) {
    const body = JSON.parse(json);
    const pt = Buffer.from(String(body.pt || ''), 'base64');
    return JSON.stringify({ b: Buffer.alloc(pt.length + 28, 65).toString('base64') });
  },
  open() {
    return JSON.stringify({ pt: Buffer.from(JSON.stringify(openBody), 'utf8').toString('base64') });
  },
};

// The stage the world paints into. `layoutStage` returns at once without these
// three, and the world asks for the canvas by id.
const stageRail = element('stage-rail');
// `layoutStage` returns at once without the large area, so it exists; nothing
// here reads it.
element('stage-main');
const worldView = element('world-view');
worldView.hidden = true;
element('world-canvas');

// ---------------------------------------------------------------- the bundle
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paintrow-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'paint.mjs');

fs.writeFileSync(
  entry,
  [
    `export * as roomworld from ${JSON.stringify(src('room/roomworld.ts'))};`,
    `export * as roommode from ${JSON.stringify(src('room/roommode.ts'))};`,
    `export * as state from ${JSON.stringify(src('state/state.ts'))};`,
    `export * as positions from ${JSON.stringify(src('state/positions.ts'))};`,
    `export * as tiles from ${JSON.stringify(src('video/tiles.ts'))};`,
  ].join('\n'),
  'utf8',
);

// syncPeers is the frame's own half of the draw and the tick only slices what
// it built, so a test that asks "is this guest drawn" has to run the frame.
// `worldHook()` does not carry it, and `room-frame-test.mjs` makes it visible
// the same way: the function this test drives is the shipped one.
const exportSync = {
  name: 'export-sync-peers',
  setup(build) {
    build.onLoad({ filter: /[/\\]room[/\\]roomworld\.ts$/ }, (args) => {
      const text = fs.readFileSync(args.path, 'utf8');
      // A build of the sources before the change may spell it another way, and
      // then this test has nothing to run it through: the bundle keeps the plain
      // file and `syncPeers` is not on the namespace.
      const out = /^function syncPeers\(/m.test(text)
        ? text.replace(/^function syncPeers\(/m, 'export function syncPeers(')
        : text;
      return { contents: out, loader: 'ts', resolveDir: path.dirname(args.path) };
    });
  },
};

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  logLevel: 'error',
  outfile: bundle,
  plugins: [exportSync],
});

const app = await import(bundle);
const roomworld = app.roomworld;
const { state } = app.state;
const tiles = app.tiles;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem.
  }
});

// ---------------------------------------------------------------- the room
const SELF = '111111111111';
const PEERS = [];
for (let i = 0; i < 40; i++) PEERS.push(String(200000000000 + i));

state.self = SELF;
state.room = 'office';
state.name = 'alpha';
state.leaving = false;
state.spotlight = '';
state.selfPip = false;
state.voiceTiles = true;
state.screenTile = null;

// The world is the shipped office, loaded the way the page loads it: the room
// has said it is a world, and `worldEnter` reads the map, the sheets and the
// zones off the archive.
app.roommode.adoptRoomMode('world');
await roomworld.worldEnter('office');
const hook = roomworld.worldHook();
const map = hook.map();
check('the room loaded the office as a world', !!(map && map.mapFile), map && map.mapFile);
if (!map) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}

// Forty guests, each with the real `makeTile` (and so the real row, with its
// `.row-part` tag built hidden and empty) and the keys a proved pair has.
for (const id of PEERS) {
  const peer = {
    id,
    name: 'guest ' + id.slice(-2),
    keys: { sendChat: new Uint8Array(32), recvChat: new Uint8Array(32) },
    pub: { id: 'pub-' + id },
    pass: { done: true },
    waiting: false,
    camOn: false,
    micOn: true,
    tile: null,
    screenTile: null,
    tx: null,
    gain: null,
  };
  peer.tile = tiles.makeTile(id, peer.name, false, false);
  state.peers.set(id, peer);
  stageRail.appendChild(peer.tile);
}

// seat delivers one real sealed position frame for one guest, through the
// shipping `posOnMessage`, with the place and the part the frame names. A frame
// carries `p` only when the guest is not on the map the room is named after,
// which is what `posFrame` does.
let seq = 0;
const start = hook.pos();
function seat(id, dx, dy, part = '') {
  const peer = state.peers.get(id);
  openBody = {
    k: 'pos',
    n: ++seq,
    x: Math.round(start.x + dx),
    y: Math.round(start.y + dy),
    d: 0,
    a: 1,
    f: 0,
    ...(part ? { p: part } : {}),
  };
  return app.positions.posOnMessage(peer, { s: 'sealed' });
}

// Everybody stands beside this page, on this page's own map.
let i = 0;
for (const id of PEERS) {
  seat(id, 12 + (i % 8) * 9, 8 + Math.floor(i / 8) * 9);
  i++;
}

// tagOf answers the `.row-part` node of a guest's row, which is the node this
// file counts.
function tagOf(id) {
  const peer = state.peers.get(id);
  const row = peer && peer.tile ? tiles.rowOf.get(peer.tile) : null;
  return row ? row.querySelector('.row-part') : null;
}

// oneTick is one world tick by hand, answering the writes it caused: the whole
// DOM, and apart from it the writes that landed on a `.row-part` tag.
function oneTick() {
  const before = {
    writes: count.writes,
    noops: count.noops,
    part: count.part,
    partNoops: count.partNoops,
  };
  hook.step();
  return {
    writes: count.writes - before.writes,
    noops: count.noops - before.noops,
    part: count.part - before.part,
    partNoops: count.partNoops - before.partNoops,
  };
}

// drawn answers whether the page has an avatar for a guest, read after the
// frame that would draw it: the list `syncAvatars` fills, which is the one
// `WorldView.draw` paints.
function drawn(id) {
  roomworld.syncPeers();
  return hook.drawn(id) !== null;
}

// A tick to settle: the first one routes a conversation nobody had routed yet.
oneTick();

// ---- (a) a still room of 40 guests, all on this page's map
{
  const ticks = [];
  for (let n = 0; n < 5; n++) ticks.push(oneTick());
  check(
    'a still tick with 40 guests writes nothing on a part tag',
    ticks.every((tick) => tick.part === 0),
    { partWritesPerTick: ticks.map((tick) => tick.part), before: 80 },
  );
  check(
    'and no write of it is a value that was already there',
    ticks.every((tick) => tick.partNoops === 0),
    ticks.map((tick) => tick.partNoops),
  );
  check(
    'and the whole tick writes nothing at all',
    ticks.every((tick) => tick.writes === 0),
    {
      writesPerTick: ticks.map((tick) => tick.writes),
      noopsPerTick: ticks.map((tick) => tick.noops),
    },
  );
  const tags = PEERS.map(tagOf);
  check(
    'every row has an empty, hidden part tag',
    tags.every((tag) => !!tag && tag.textContent === '' && tag.hidden === true),
    tags.filter((tag) => !tag || tag.textContent !== '' || tag.hidden !== true).length,
  );
  // Each seated guest is an avatar: the frame that carried it drew it, and the
  // tick above only slices what the frame built. A still room whose guests are
  // silently filtered out of the drawing writes no less, so this is the check
  // the write counts can not make.
  const undrawn = PEERS.filter((id) => !drawn(id));
  check('every guest on this page map is drawn', undrawn.length === 0, {
    undrawn: undrawn.slice(0, 4),
    of: PEERS.length,
  });
}

// ---- (b) a guest walks through a door: its row says which part it is on
const WALKER = PEERS[7];
{
  const frame = seat(WALKER, 12, 8, 'conference');
  check('the frame of a guest on another part opens', !!frame && frame.p === 'conference', frame);
  const tick = oneTick();
  const tag = tagOf(WALKER);
  check('the row of the guest that walked writes its part word once', tick.part === 3, {
    partWrites: tick.part,
    before: 3,
    noops: tick.partNoops,
  });
  check(
    'and the row carries the word',
    !!tag && tag.textContent === 'in conference',
    tag && tag.textContent,
  );
  check('and the word is shown', !!tag && tag.hidden === false, tag && tag.hidden);
  check(
    'and the title says what it is',
    !!tag && tag.title === 'this guest is on another part of the room: in conference',
    tag && tag.title,
  );
  const away = hook.away();
  check(
    'and the page says where that guest went',
    away.length === 1 && away[0].id === WALKER && away[0].word === 'in conference',
    away,
  );
  // The same frame put the guest out of the avatar list: its place is a pixel of
  // another map, so there is nothing to draw it on.
  check('and the guest on the other part is not drawn', !drawn(WALKER));
  // And the presence line names it under the map it walked to: a guest on another
  // part of the room is never routed, so `hearing:` can not reach it by itself.
  const line = element('presence-near').textContent;
  check(
    'and the presence line names it under the map it is on',
    line.includes('in conference:') && line.includes('guest ' + WALKER.slice(-2)),
    line.slice(0, 120),
  );
  // The other 39 rows were not touched: the word of every one of them is the
  // empty string it already carried.
  const others = PEERS.filter((id) => id !== WALKER).map(tagOf);
  check(
    'and no other row was written to say it',
    others.every((one) => one && one.textContent === '' && one.hidden === true),
    others.filter((one) => !one || one.textContent !== '').length,
  );
}

// ---- (c) the tick after the door is still: the word is already on the row
{
  const ticks = [];
  for (let n = 0; n < 3; n++) ticks.push(oneTick());
  check(
    'the tick after a door writes nothing on a part tag either',
    ticks.every((tick) => tick.part === 0),
    { partWritesPerTick: ticks.map((tick) => tick.part), before: 80 },
  );
  check(
    'and the word is still on the row',
    tagOf(WALKER).textContent === 'in conference',
    tagOf(WALKER).textContent,
  );
}

// ---- (d) the guest walks back into this part: the word goes away, once
{
  const frame = seat(WALKER, 14, 10);
  check('the frame of a guest back on this map opens', !!frame && frame.p === undefined, frame);
  const one = oneTick();
  const tag = tagOf(WALKER);
  check('walking back writes the row once', one.part === 3, {
    partWrites: one.part,
    noops: one.partNoops,
  });
  check('and the word is gone', !!tag && tag.textContent === '', tag && tag.textContent);
  check('and the tag is hidden again', !!tag && tag.hidden === true, tag && tag.hidden);
  check('and the title is empty', !!tag && tag.title === '', tag && tag.title);
  check('and the page lists no guest away any more', hook.away().length === 0, hook.away());
  check('and the guest is drawn on this map again', drawn(WALKER));
  const still = [oneTick(), oneTick()];
  check(
    'and the ticks after it are still',
    still.every((t) => t.part === 0),
    still.map((t) => t.part),
  );
}

// ---- (e) a room with no map: the row still says which part a guest is on
//
// Report O1: `paintRowPart` had one call site, `paintStatusMarks`, and that ran
// only from `step()`, which returns at once without a view. A call room, a map
// that failed to load, and the first seconds of a join write no part word at
// all. A world not being entered is the case here: the peers below were seated
// through the real frames, the room says it is a call, and `route()` is what the
// page does with no map to draw. The row is the only place a guest reads which
// part somebody is on.
{
  app.roommode.adoptRoomMode('call');
  roomworld.worldLeave(true);
  // Seated after the teardown, so this page has never ticked a map with this
  // frame: the row's word has to come from the no-map path and nowhere else.
  seat(WALKER, 12, 8, 'conference');
  roomworld.route([...state.peers.values()]);
  const tag = tagOf(WALKER);
  check(
    'a call room writes the part word on the row of a guest on another part',
    !!tag && tag.textContent === 'in conference',
    tag && tag.textContent,
  );
}

{
  const tick = oneTick();
  console.log(
    'MEASURED  still tick of 40 guests: ' +
      tick.writes +
      ' DOM writes (' +
      tick.part +
      ' on a part tag), ' +
      tick.noops +
      ' of them the value already there (issue #194 measured 82 of 82, 80 on' +
      ' part tags, before this change)',
  );
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
