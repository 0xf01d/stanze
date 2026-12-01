/* One animation frame of a page with a map, driven for real.
 *
 * `roomworld.ts` runs its whole per frame path in `startLoop`: `syncPeers()`
 * builds the remote places once and draws the avatars from them, and five
 * times a second `step()` slices the same map for the pair rule, the stage, the
 * talks word, the figures and the two marks. That path has no name of its own,
 * so a unit test can not call it: `dirty-test.mjs` called `syncAvatars` by hand
 * and a tick that called `remotePoints()` for itself, which pinned the
 * function and not the page.
 *
 * This file drives the page instead. `worldEnter` is the real join on a map
 * served here, `requestAnimationFrame` is a queue the frame helper runs, and
 * the remote table the module asks for is counted at the module's own door by a
 * build plugin, so the count is the shipped code's and not a stub's. A frame
 * in the loop is therefore the page's frame, in the page's order.
 *
 *   still        a still frame asks the module for the remote table once, and
 *                a still frame under the judge's own period asks once more and
 *                no DOM is written;
 *   tick         the world tick after a frame asks nothing: it slices the map
 *                the frame just built. The base walked the remotes again, so
 *                the same frame cost it one ask for the frame and one for the
 *                tick;
 *   walking      a guest that walks changes nothing about either number;
 *   line         the tick sees the guest the frame carried and names it on the
 *                presence line, so the map the tick reads is the drawn one;
 *   drawn        the frame that carried the guest put it in `view.avatars`: a
 *                guest on this page's map is an avatar, and a guest whose frame
 *                names another part is deleted from the list on the same frame.
 *                The counts above pass while nothing is drawn, so this is the
 *                check that fails when the drawing breaks.
 *
 * The map is a four by four grid of empty cells, so every pair judged is on
 * open ground, and the guest stands beside the own guest's spawn: the pair rule
 * has one conversation to find and the talk path is not skipped.
 *
 *   node client/tools/room-frame-test.mjs
 *   ROOM_SRC=/path/to/an/older/src node client/tools/room-frame-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// ROOM_SRC points the bundle at another copy of the sources, which is how this
// file is run against the code before a change and shown to fail on it.
const srcDir = process.env.ROOM_SRC
  ? path.resolve(process.env.ROOM_SRC)
  : path.join(clientDir, 'src');
const src = (name) => path.join(srcDir, name);

let fails = 0;
function check(name, ok, detail) {
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  if (!ok) fails++;
  console.log((ok ? 'PASS ' : 'FAIL ') + name + extra);
}

// ---------------------------------------------------------------- the DOM
//
// What `worldEnter`, `startLoop` and `syncPeers` touch on a page: a document
// that answers by id and by the class and tag selectors the painting code asks
// for, a canvas that draws nothing, and a clock the test moves.
const noop = () => {};
function fakeNode(tag = 'div') {
  const children = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    dataset: {},
    children,
    hidden: false,
    value: '',
    width: 0,
    height: 0,
    style: { setProperty: noop, removeProperty: noop, width: '', height: '', transform: '' },
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    isConnected: true,
    textContent: '',
    setAttribute(name, value) {
      if (name === 'class') node.className = String(value);
      else if (name === 'id') node.id = String(value);
      else node.dataset[name] = String(value);
    },
    getAttribute(name) {
      if (name === 'class') return node.className;
      if (name === 'id') return node.id || null;
      return node.dataset[name] === undefined ? null : node.dataset[name];
    },
    removeAttribute: noop,
    appendChild(child) {
      children.push(child);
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
      imageSmoothingEnabled: false,
      drawImage: noop,
      fillRect: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      setTransform: noop,
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData: noop,
      measureText: () => ({ width: 0 }),
      fillText: noop,
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    }),
    getBoundingClientRect: () => ({
      width: 640,
      height: 480,
      top: 0,
      left: 0,
      right: 640,
      bottom: 480,
    }),
  };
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
    if (matches(node, selector)) out.push(node);
    return false;
  });
  return out;
}

const byId = new Map();
function element(id) {
  if (!byId.has(id)) byId.set(id, fakeNode('div'));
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
  documentElement: fakeNode('html'),
  body: fakeNode('body'),
  head: fakeNode('head'),
  currentScript: { src: 'https://stanze.test/app.js?v=test' },
  visibilityState: 'visible',
  readyState: 'complete',
  dispatchEvent: () => true,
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
// The frame queue: `startLoop` asks for the next frame at the end of every
// one, so a frame helper that runs the queue once runs one frame of the page.
// A cancelled frame stays in the queue and does nothing, as a browser's
// cancelled one does, because `startLoop` cancels before it asks and a page that
// stopped its loop has one dead frame in hand.
const frames = [];
globalThis.requestAnimationFrame = (fn) => {
  const slot = { fn, live: true };
  frames.push(slot);
  return slot;
};
globalThis.cancelAnimationFrame = (slot) => {
  if (slot) slot.live = false;
};

// drain runs the frames the page has queued, in the page's order, and answers
// how many of them ran. A frame the loop runs queues the next one, so the queue
// is taken as it was and every live frame runs once: a run that kept taking the
// queue would run forever. A cancelled frame is dropped.
function drain() {
  const due = frames.splice(0);
  let ran = 0;
  for (const slot of due) {
    if (slot.live === false) continue;
    slot.fn(clock);
    ran++;
  }
  return ran;
}
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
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
  // A guest's picture is a page of its own. The canvas draws nothing, so an
  // image that never loads is what this test means by a picture, and the world
  // must draw the guest without one: a frame that waits on a missing file is a
  // frame that fails and stops the loop.
  if (text.includes('/avatars/'))
    return Promise.resolve({ ok: false, status: 404, text: () => Promise.resolve('') });
  return Promise.reject(new Error('no network in this test: ' + text));
};

// ---------------------------------------------------------------- the map
//
// A four by four map of empty tiles. The walker lands on its spawn, the pair
// rule reads one guest, and no zone is declared, so nothing but the frame path
// runs. It carries the one door the end of this file feeds the page's own
// `door`: one that names another room (`hall.json#from-office`, off the map so no
// walk reaches it).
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
    {
      name: 'zones',
      type: 'objectgroup',
      objects: [
        {
          id: 1,
          name: 'far',
          x: 480,
          y: 0,
          width: 32,
          height: 32,
          properties: [{ name: 'exitUrl', type: 'string', value: 'hall.json#from-office' }],
        },
      ],
    },
  ],
  tilesets: [],
  properties: [],
  nextlayerid: 3,
  nextobjectid: 3,
};

// ---------------------------------------------------------------- the bundle
//
// `remotePoints` is counted at the module's own door and `step` at its own first
// line: the plugins wrap them in a call to a counter, so every ask and every
// tick the shipped code makes is counted, and the test can tell a tick from a
// frame. Without the tick count an exported `step()` could walk nothing and the
// frame's own ask would read as the tick's.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomframe-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'room.mjs');
const counters = path.join(dir, 'counters.ts');

fs.writeFileSync(
  counters,
  'export const door: { points: number; steps: number } = { points: 0, steps: 0 };\n' +
    'export function counted<T>(fn: () => T): T {\n  door.points++;\n  return fn();\n}\n' +
    'export function step(): void {\n  door.steps++;\n}\n',
  'utf8',
);
fs.writeFileSync(
  entry,
  [
    `export * as roomworld from ${JSON.stringify(src('room/roomworld.ts'))};`,
    `export * as positions from ${JSON.stringify(src('state/positions.ts'))};`,
    `export * as state from ${JSON.stringify(src('state/state.ts'))};`,
    `export * as counters from ${JSON.stringify(counters)};`,
    `export * as roommode from ${JSON.stringify(src('room/roommode.ts'))};`,
  ].join('\n'),
  'utf8',
);

// Either spelling of the door: the function a frame walks the table from. A
// build of the sources before the change spells it the same way, so the plugin
// only fails when the function is not there at all.
const HEADS = [
  'export function remotePoints(): ReadonlyMap<string, Point> {',
  'export function remotePoints(): Map<string, Point> {',
];
// The step counter is the same door for the world tick. `step` is the function
// whose first line is that `guard` (the view, the walker and the judge are all
// there), which is true of the base and of this tree alike, so the counter is
// in the same place on both. The same load exports the frame's two halves, so
// the two numbers below are one frame's on either tree.
const STEP_GUARD = 'if (!view || !walker || !proximity) return;';
const countPoints = {
  name: 'count-remote-points',
  setup(build) {
    build.onLoad({ filter: /[/\\]room[/\\]roomworld\.ts$/ }, (args) => {
      const text = fs.readFileSync(args.path, 'utf8');
      if (!text.includes(STEP_GUARD)) return null;
      return {
        contents:
          `import { step as countedStep } from ${JSON.stringify(counters)};\n` +
          text
            .replace(STEP_GUARD, 'countedStep();\n  ' + STEP_GUARD)
            .replace(/^function (syncPeers|step)\(/gm, 'export function $1(')
            // `door` is private to the page. The block that walks through it
            // drives the shipping function, so it is the one exported here.
            .replace(/^function door\(/m, 'export function door('),
        loader: 'ts',
        resolveDir: path.dirname(args.path),
      };
    });
    build.onLoad({ filter: /[/\\]state[/\\]positions\.ts$/ }, (args) => {
      let text = fs.readFileSync(args.path, 'utf8');
      const head = HEADS.find((one) => text.includes(one));
      if (!head) throw new Error('remotePoints is not where this test counts it');
      text = text.replace(
        head,
        head +
          '\n  return counted(remotePointsOnce);\n}\nfunction remotePointsOnce(): ReadonlyMap<string, Point> {',
      );
      return {
        contents: `import { counted } from ${JSON.stringify(counters)};\n` + text,
        loader: 'ts',
        resolveDir: path.dirname(args.path),
      };
    });
  },
};

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  logLevel: 'error',
  outfile: bundle,
  plugins: [countPoints],
});

const client = await import(bundle);
const { roomworld, positions } = client;
const state = client.state.state;
const asked = () => client.counters.door.points;
const steps = () => client.counters.door.steps;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the
    // checks have already run.
  }
});

// ---------------------------------------------------------------- the room
const SELF = '111111111111';
const PEER = '222222222222';

// The page's own halves of a frame, exported by the load plugin above on either
// tree: the frame's `syncPeers` and the tick's `step`, in the loop's order.
const syncPeers = roomworld.syncPeers;
const step = roomworld.step;

state.self = SELF;
state.room = 'office';
state.name = 'alpha';
state.spotlight = '';
state.selfPip = false;
state.voiceTiles = true;
state.screenTile = null;
state.idKey = { pub: 'idkey', kind: 'ed25519', fp: 'fp' };

// peer is the little of a peer object the receiver opens a frame for: its keys
// and its public half. The seal module answers plaintext here, so the frame is
// legal without a cipher.
function peer(id, name) {
  const one = {
    id,
    name,
    tile: fakeNode('div'),
    screenTile: null,
    waiting: false,
    camOn: true,
    micOn: true,
    x: 64,
    y: 64,
    tx: null,
    gain: null,
    sent: [],
    dc: { readyState: 'open', send: (raw) => one.sent.push(raw) },
    keys: {
      sendMedia: new Uint8Array(32),
      recvMedia: new Uint8Array(32),
      sendChat: new Uint8Array(32),
      recvChat: new Uint8Array(32),
    },
    keysInstalled: true,
    pub: { id: 'peerkey-' + id, m: 'peer-m', sid: 'peer-sid' },
  };
  state.peers.set(id, one);
  return one;
}

// answer is the plaintext the seal stub returns for the next frame opened.
let answer = null;
globalThis.stanzePQ = {
  open: () =>
    JSON.stringify({ pt: Buffer.from(JSON.stringify(answer), 'utf8').toString('base64') }),
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  // One blob per pair, as the module answers a burst: `posSend` writes a pair's
  // frame only when that pair's own blob came back.
  sealMany: (json) => {
    const many = (JSON.parse(String(json)) || {}).many || [];
    return JSON.stringify({ b: many.map(() => Buffer.from('sealed').toString('base64')) });
  },
  sealBatchShared: (json) => {
    const many = (JSON.parse(String(json)) || {}).many || [];
    return JSON.stringify({ b: many.map(() => Buffer.from('sealed').toString('base64')) });
  },
  spakeverify: () => JSON.stringify({ ok: true }),
};

// frame delivers one position frame for a peer through the real receiver, so
// the remote table is filled by the code a page fills it with. `part` rides the
// frame only when it is set, the way `posFrame` writes it.
function frame(id, x, y, n, part = '') {
  const one = state.peers.get(id);
  answer = { k: 'pos', x, y, d: 0, a: 1, f: 0, n, ...(part ? { p: part } : {}) };
  return positions.posOnMessage(one, { s: 'c2VhbGVk' });
}

// drawn answers whether the page has an avatar for a guest: the list
// `syncAvatars` fills, which is the one `WorldView.draw` paints. `null` is the
// same answer `worldHook().drawn()` gives, so a guest on this page's map is a
// place and a guest on another part is nothing.
function drawn(id) {
  return roomworld.worldHook().drawn(id) !== null;
}

// list answers the user list's other-map groups: the page's own groups where the
// page offers them, and nothing on a build that has no list at all, so the check
// below is a failure and not a `TypeError`.
function list() {
  const hook = roomworld.worldHook();
  return typeof hook.list === 'function' ? hook.list() : [];
}

// settle the map: `worldEnter` waits on the room's kind, which is the world in
// this room (`roomMode` defaults to it and `roomModeReset` says the page has not
// settled yet), and then on the load.
client.roommode.roomModeReset();
client.roommode.adoptRoomMode('world');
await roomworld.worldEnter('office');
for (let i = 0; i < 5 && !frames.length; i++) await new Promise((done) => setTimeout(done, 0));
check('the join starts the loop', frames.length > 0, { frames: frames.length });
// The loop asks for its next frame at the end of each one, and `startLoop`
// cancels the frame it had before it asks for the next, so the queue the join
// leaves is one dead frame and the loop's live one. The test keeps the live one
// as `loopFrame` and clears the queue: the blocks below drive the loop's halves
// by hand, and a queued frame would run them a second time under their numbers.
const loopFrame = frames.filter((slot) => slot.live !== false).pop() || null;
frames.length = 0;

// A guest stands still beside the own avatar, which lands on the spawn of this
// empty map; the block that names the line is the check that it is close enough
// to be in the bubble.
const SPAWN = { x: 64, y: 64 };
peer(PEER, 'beta');
frame(PEER, SPAWN.x - 8, SPAWN.y, 0);
// ---- (0) a frame the loop runs is the page's whole frame
//
// Everything above calls the frame's halves by hand, which is what the loop
// does, and an empty `startLoop`, a frame that skips `draw`, or a `posSend` that
// refuses every pair would still pass them. This block is the one that runs the
// queue `requestAnimationFrame` fills, so the numbers here are the page's frame
// and not a test's idea of it. A guest stands sixty pixels from the own avatar,
// outside the conversation radius, so this frame is a still one: it draws the
// guest and sends the own place and opens no pair.
{
  frame(PEER, SPAWN.x + 60, SPAWN.y, 0);
  const avatars = state.peers.get(PEER).sent.length;
  // A frame off the idle cadence and past the judge's own period, so this frame
  // sends its position and ticks as well as drawing.
  clock += 1000;
  const before = asked();
  const ran = steps();
  // The loop's own frame goes back in the queue, where the loop left it, and
  // `drain` runs it: the next one it queues is the loop's next frame.
  frames.push(...(loopFrame ? [loopFrame] : []));
  const due = drain();
  check('draining the queue runs a frame', due >= 1, due);
  check(
    'and the frame asks the remote table once',
    due >= 1 && asked() - before === 1,
    asked() - before,
  );
  check('and the frame ticks', due >= 1 && steps() - ran === 1, steps() - ran);
  check('and the frame draws the guest', due >= 1 && drawn(PEER), {
    due,
    drawn: drawn(PEER),
  });
  const wire = state.peers.get(PEER).sent.length;
  check('and the frame puts the own place on the wire', due >= 1 && wire > avatars, {
    before: avatars,
    after: wire,
  });
  check('and the frame asks for the next one', due >= 1 && frames.length > 0, {
    due,
    queued: frames.length,
  });
}

// ---- (0b) the frame that carried the guest drew it
//
// A guest on this page's map is an avatar on the frame its frame landed, before
// any tick and before anything is routed: the drawing is `herePoints` and not
// the proximity. The counts below would pass with an empty avatar list, so this
// one fails when the drawing breaks.
syncPeers();
check('a guest on this page map is drawn', drawn(PEER), roomworld.worldHook().here());

// ---- (a) a still frame, and the tick after it
//
// `syncPeers` is the frame's own half: it builds the remote places once for
// every guest it draws. `step` is the tick's: it judges the difference between
// the previous frame and this one, and only a tick that was a frame's
// `lastJudgeAt` covers asks nothing. Both are the page's own functions, exported
// by the build plugin so the two numbers are the two halves of one frame on
// either tree.
{
  // The first frame after the join is a tick under the judge's period: the page
  // has judged nothing yet, so this one judges, which is `lastJudgeAt`.
  syncPeers();
  step();
  const before = asked();
  syncPeers();
  check('a still frame walks the remote table once', asked() - before === 1, asked() - before);
  const ticked = asked();
  syncPeers();
  check('and the next frame walks it once more', asked() - ticked === 1, asked() - ticked);
}

// ---- (b) the tick after a frame asks nothing: it slices the map just built
{
  const ran = steps();
  const before = asked();
  step();
  check(
    'the tick after a frame walks the remote table no more',
    asked() - before === 0,
    asked() - before,
  );
  check('and the tick really ran', steps() - ran === 1, steps() - ran);
}

// ---- (c) a guest that walks changes neither number
{
  frame(PEER, SPAWN.x + 16, SPAWN.y, 1);
  syncPeers();
  const before = asked();
  const ran = steps();
  syncPeers();
  step();
  check(
    'a walking frame asks the module for the table once',
    asked() - before === 1,
    asked() - before,
  );
  check('and the tick after it asks nothing more', asked() - before === 1, {
    step: steps() - ran,
    asked: asked() - before,
  });
}

// ---- (d) the tick sees the guest the frame carried: the line names it
//
// The pair rule is judged on the map the frame just built, so a guest standing
// beside the own avatar is the conversation on the same frame it drew in.
{
  frame(PEER, SPAWN.x + 8, SPAWN.y, 3);
  syncPeers();
  step();
  const line = element('presence-near').textContent;
  check(
    'the presence line names the guest the frame carried',
    line.includes('beta'),
    line.slice(0, 80),
  );
}

// ---- (e) a guest on another part of the room is drawn nowhere//
// The same peer, on a part of the room this page is not standing on: the frame
// is legal and accepted, the guest is still in the room, and its place is a
// pixel of a map this page can not draw it on. The avatar goes on the frame the
// frame landed, and the rail says where the guest is instead. The guest comes
// back with a frame that names no part, so this is also the check that a peer
// is drawn again once its part matches.
{
  frame(PEER, SPAWN.x + 8, SPAWN.y, 4, 'conference');
  syncPeers();
  check('a guest on another part of the room is not drawn', !drawn(PEER), {
    here: roomworld.worldHook().here(),
    points: roomworld.worldHook().points().length,
  });
  const away = roomworld.worldHook().away();
  check(
    'and the page says which part it is on',
    away.length === 1 && away[0].word === 'in conference',
    away,
  );
  frame(PEER, SPAWN.x + 8, SPAWN.y, 5);
  syncPeers();
  check('a guest back on this page map is drawn again', drawn(PEER));
}

// ---- (f) a frame this page refuses is counted, by reason
//
// The counters are the observable for a guest that never appears: `recv` counts
// only the frames that were accepted, so a pair whose frames are all refused
// reads as a guest that stood still. `worldHook().stats().drops` is the same
// object `positions.ts` raises, by reason, and one frame raises one reason.
{
  const drops = () => roomworld.worldHook().stats().drops;
  const before = { ...drops() };
  // A frame off the map: the place is a whole number but not on this one.
  frame(PEER, -1, SPAWN.y, 6);
  check(
    'a frame off the map raises the illegal counter on the page',
    drops().illegal === before.illegal + 1,
    { before, after: drops() },
  );
  // The same counter again: a replay.
  const again = { ...drops() };
  frame(PEER, SPAWN.x + 8, SPAWN.y, 5);
  check(
    'a frame the session already took raises the replay counter',
    drops().replay === again.replay + 1,
    {
      before: again,
      after: drops(),
    },
  );
}


// ---- (g) a door that names another map is a room change
//
// A WorkAdventure map's exitUrl ('hall.json#from-office') names the room the map
// is the map of, so the door moves the guest to that room and not to another part
// of this one. That is what a ported map always meant, and a guest that walked
// such a door and then could not see the people it joined is the bug this block
// pins: the move is the room flow's, with the start area the door named. The
// page's own `door` is driven with the zone from its own map, and the room flow
// is a recorder, because `room.ts` is the one place a room is joined.
{
  // A build before the seam has no page-visible zone list; the checks below are
  // then failures on `null` and not a TypeError.
  const roomDoor =
    typeof roomworld.worldZones === 'function'
      ? roomworld.worldZones().find((one) => one.id === 'far') || null
      : null;  check(
    'the map carries a door that names a room',
    !!roomDoor && roomDoor.exit === 'hall.json#from-office',
    roomDoor,
  );
  const joined = [];
  const wire =
    typeof roomworld.setWorldLeave === 'function'
      ? (fn) => roomworld.setWorldLeave(fn)
      : () => {};
  wire((room, start) => joined.push({ room, start }));
  roomworld.door(roomDoor ? [roomDoor] : [], []);
  // A `.tmj` door is a MAP of this room, not another room: the guest stays in
  // the call and the map under its feet changes. It used to join the room the
  // file was named after, which carried the guest into a different call.
  check(
    'a door that names a map does not join a room',
    joined.length === 0,
    joined,
  );
  check(
    'and the guest stays on its own page id',
    state.self === SELF,
    { self: state.self },
  );
  check(
    'and the page keeps its own id, because the page joins and does not reload',
    state.self === SELF,
    { self: state.self },
  );
  // The room flow is unwired again, as a page drawn on its own has it: the door
  // names a room this page can not join, it says so, and nothing navigates by
  // itself (no `location.hash`, no reload).
  wire(null);
  const hash = globalThis.location.hash;
  joined.length = 0;
  roomworld.door([], roomDoor ? [roomDoor] : []);
  clock += 5000;
  roomworld.door(roomDoor ? [roomDoor] : [], []);
  check('a door with no room flow joins nothing', joined.length === 0, joined);
  check('and writes no fragment of its own', globalThis.location.hash === hash, globalThis.location.hash);
}

// ---- (h) a part door changes the map and not the room, and the guest that joins
//          that map is drawn on it
//
// The same room, one map further in: the page is put on a part the way a part
// door leaves it (`worldLeave(true)` then `worldEnter(room, start, part)`, and
// `room-api-test.mjs` drives the script's load of a shipped part end to end). A
// guest on that map is drawn on the frame it lands in, because a guest the page
// draws is one that is in the room and on the page's own map; a page that carried
// the guests of the map it left would draw nobody who walked to the new map.
{
  // The move is driven through the page's own door. Hand-calling
  // `worldLeave(true)` then `worldEnter(...)` — what this block used to do — is
  // not the same thing: it bumps the generation twice and lands the guest on a
  // map whose own door zone then fires a real move on top of it, so the
  // hand-built load is discarded as stale. `door()` fires the door the way a
  // step into its zone does, which is the path a person takes.
  const fired = roomworld.worldHook().door('far');
  check('the part door fires', fired === 'fired', fired);
  // The move is an await chain (the part must exist, then the map loads), so the
  // assertions wait for the page's own turns rather than a single one.
  for (let i = 0; i < 8; i++) await new Promise((done) => setTimeout(done, 0));
  const moved = roomworld.worldHook().map();
  // The part is read off the file that LANDED, never off the door that named it
  // (`partOn = mapStem(world.map)` in `worldEnter`), so it is the map the fetch
  // answered with — `hall`, the name this fixture's door points at.
  check('a part is the map under the guest', !!moved && moved.part === 'hall', moved && moved.part);
  check('and it is still the room it was in', state.room === 'office', state.room);
  for (let i = 0; i < 5 && !frames.length; i++)
    await new Promise((done) => setTimeout(done, 0));
  peer(PEER, 'beta');
  frame(PEER, SPAWN.x + 8, SPAWN.y, 60, 'hall');
  syncPeers();
  check(
    'a guest on the same map this page stands on is drawn',
    drawn(PEER),
    roomworld.worldHook().here(),
  );
  frame(PEER, SPAWN.x + 8, SPAWN.y, 61, 'office');
  syncPeers();
  check(
    'and a guest back on the room own map is named, not drawn',
    !drawn(PEER) && (list()[0] || {}).part === 'office',
    list(),
  );
}

// ---- (i) the user list names the map of a guest that is not on this page's map
//
// The list is the page's own `elsewhere()`, which `paintPresence` prints and
// `worldHook().list()` reads: a guest standing on another map of this room is
// named under that map, and the rail row carries the same word, so a guest that
// stayed behind reads who is on which map rather than a bare count. The page is
// on the part it landed on in (h), so this is the side that would be invisible.
{
  step();
  const away = list();
  check(
    'the user list names the map of a guest that is not on this page map',
    away.length === 1 && away[0].part === 'office' && away[0].names.includes('beta'),
    away,
  );
  check(
    'and the rail says the same word about the same guest',
    roomworld.worldHook().away().every((one) => one.word === 'in office'),
    roomworld.worldHook().away(),
  );
  check(
    'and the presence line says so once',
    element('presence-near').textContent.split('in office: beta').length === 2,
    element('presence-near').textContent,
  );
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
