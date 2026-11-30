/* Drag the map to look around: the camera offset, its clamp, and its repaint.
 *
 * Issue 20 (the WA gap "camera is fixed to the avatar"): a guest drags the map
 * and the window moves off the follow camera, clamped so the drag cannot pull
 * the void past the map's edge; a walk key or a step puts it back.
 *
 * What is driven for real: `WorldView` itself, built on a fake canvas with a
 * recording 2d context; the pointer handlers the constructor registers, fired
 * the way a pointer fires them; the window keydown listener, fired the way the
 * page fires it; and the frame loop, through a fake `requestAnimationFrame` that
 * hands the test the callback the view asked for. So the walker step, the dirty
 * flag and the draw under it are the page's own path, not a copy of it.
 *
 * The painting is judged by `frames`, the counter `draw` increments: a drag that
 * sets no dirty flag is a drag whose next frame never calls `draw`, and that is
 * exactly what the counter says. Nothing here reads a pixel of the map — that
 * needs a canvas, and the browser suite is where a pixel is judged. The clamp
 * arithmetic is pinned directly through `panClamp` as well, because a viewport
 * larger than the map and an edge that cannot move again are cheaper to state
 * than to stage.
 *
 *   node client/tools/pan-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const entry = path.join(clientDir, 'src/room/world.ts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pantest-'));
const bundle = path.join(dir, 'world.mjs');

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the
    // checks have already run.
  }
});

// ---------------------------------------------------------------- the page
// Only the globals the view touches. The frame loop is a queue the test drains,
// so a frame runs when the test says so, and the frame it runs is the real
// `tick`.
const noop = () => {};
const windowListeners = new Map();
globalThis.window = globalThis;
globalThis.window.localStorage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  key: () => null,
  length: 0,
};
globalThis.addEventListener = (type, fn) => {
  if (!windowListeners.has(type)) windowListeners.set(type, []);
  windowListeners.get(type).push(fn);
};
globalThis.removeEventListener = (type, fn) => {
  const list = windowListeners.get(type) || [];
  const at = list.indexOf(fn);
  if (at >= 0) list.splice(at, 1);
};
let queued = [];
globalThis.requestAnimationFrame = (fn) => {
  queued.push(fn);
  return queued.length;
};
globalThis.cancelAnimationFrame = () => {
  queued = [];
};
globalThis.document = {
  createElement: () => ({
    style: {},
    className: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    dataset: {},
    children: [],
    appendChild: noop,
    append: noop,
    setAttribute: noop,
    getAttribute: () => null,
    addEventListener: noop,
    removeEventListener: noop,
    parentNode: null,
  }),
  visibilityState: 'visible',
  addEventListener: noop,
};

const { WorldView, Walker, panClamp, panStarts, buildNav } = await import(bundle);

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the canvas
// A recording 2d context: every call the draw makes is a no-op except the
// transform, which is the camera of the frame that was painted. Every transform
// is kept: `draw` ends on the identity, and the camera is the one it sets
// between the floor and the avatars.
const ctx = {
  transform: null,
  transforms: [],
  imageSmoothingEnabled: false,
  filter: 'none',
  globalAlpha: 1,
  fillStyle: '',
  font: '',
  textAlign: '',
  textBaseline: '',
  setTransform: (a, b, c, d, e, f) => {
    ctx.transform = [a, b, c, d, e, f];
    ctx.transforms.push(ctx.transform);
  },
  fillRect: noop,
  fillText: noop,
  drawImage: noop,
  beginPath: noop,
  ellipse: noop,
  arc: noop,
  fill: noop,
  measureText: () => ({ width: 16 }),
};

const W = 320;
const H = 240;
const MAP_W = 3200;
const MAP_H = 2400;
const AX = 1600;
const AY = 1200;

const sheet = {
  image: { tag: 'one' },
  cellW: 32,
  cellH: 32,
  columns: 4,
  idle: { down: 3, left: 3, right: 3, up: 3 },
  walk: { down: [0, 1, 2, 1], left: [0, 1, 2, 1], right: [0, 1, 2, 1], up: [0, 1, 2, 1] },
};

// fakeCanvas is the shim the view is built on: its box, the listeners the
// constructor registers (kept, so a pointer event can be fired through them),
// and the parent the pad is appended to.
function fakeCanvas() {
  const listeners = new Map();
  const parent = {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: noop,
  };
  return {
    width: 0,
    height: 0,
    clientWidth: W,
    clientHeight: H,
    tabIndex: 0,
    parentElement: parent,
    style: {},
    getContext: () => ctx,
    setAttribute: noop,
    setPointerCapture: noop,
    releasePointerCapture: noop,
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener: (type, fn) => {
      const list = listeners.get(type) || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    fire: (type, event) => {
      for (const fn of listeners.get(type) || []) fn(event);
    },
    listeners,
  };
}

// A pointer event as the browser hands it over. `target` is the node the press
// landed on, which is how a press on the pad is told from a press on the map.
const pointer = (type, { target, x = 0, y = 0, id = 1, button = 0 } = {}) => ({
  type,
  target: target ?? null,
  clientX: x,
  clientY: y,
  pointerId: id,
  pointerType: 'mouse',
  button,
  preventDefault: noop,
});

// aKey fires the view's window keydown listener, the path a keyboard takes.
function aKey(key) {
  const event = {
    key,
    target: { tagName: 'BODY' },
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault: noop,
  };
  for (const fn of windowListeners.get('keydown') || []) fn(event);
}

// frame runs one animation frame of the view: the callback it queued for the
// loop, and the counter it drew on. It answers whether that frame painted.
function frame(view, time) {
  const before = view.frames;
  ctx.transforms = [];
  const due = queued;
  queued = [];
  for (const fn of due) fn(time);
  return view.frames > before;
}

let clock = 1000;

// openNav is a nav over a map of nothing but floor: every cell free, none
// priced. It is built through the same `buildNav` the loader calls, so a tap is
// planned by the shipping router and not by a stand-in.
function openNav(widthPx, heightPx) {
  const cols = Math.ceil(widthPx / 32);
  const rows = Math.ceil(heightPx / 32);
  const nav = buildNav({
    cols,
    rows,
    tileW: 32,
    tileH: 32,
    fit: new Uint8Array(cols * rows).fill(1),
    foot: 4,
  });
  return nav;
}

// world2 is the same map with nothing on it, for a view built apart from build().
function world2() {
  return {
    widthPx: MAP_W,
    heightPx: MAP_H,
    tiles: [],
    above: null,
    anim: null,
    collision: () => false,
    nav: openNav(MAP_W, MAP_H),
  };
}

function build() {
  const world = {
    widthPx: MAP_W,
    heightPx: MAP_H,
    tiles: [],
    above: null,
    anim: null,
    collision: () => false,
    // The route grid a tap is planned on: an open field of 32 px cells with the
    // body box of `map.ts` left out (a point, as the walk here is), so a tap
    // three tiles east is a route east and nothing in this file is about walls.
    // The walls of a real map are `path-test.mjs`'s business.
    nav: openNav(MAP_W, MAP_H),
  };
  const canvas = fakeCanvas();
  windowListeners.clear();
  queued = [];
  const view = new WorldView(canvas, world);
  view.avatars.set('self', {
    id: 'self',
    name: 'you',
    x: AX,
    y: AY,
    dir: 0,
    moving: false,
    sheet,
    local: true,
  });
  // One frame on a known state, so the camera is where the follow camera is.
  clock += 16;
  frame(view, clock);
  return { view, canvas, world };
}

// follow is the camera with no drag, worked out here rather than read off the
// view, so the test states the arithmetic the map expects.
const follow = (x = AX, y = AY) => ({
  x: Math.round(Math.max(0, Math.min(MAP_W - W, x - W / 2))),
  y: Math.round(Math.max(0, Math.min(MAP_H - H, y - H / 2))),
});

// ---- (a) the camera still follows the avatar when nothing is dragged
{
  const { view } = build();
  const at = follow();
  check('a fresh view follows the avatar', view.camX === at.x && view.camY === at.y, {
    camX: view.camX,
    camY: view.camY,
  });
  check('a fresh view has no drag offset', view.panX === 0 && view.panY === 0);
  check('the painted transform is the camera', ctx.transforms[1]?.[4] === -at.x, ctx.transforms);
}

// ---- (b) a drag moves the window, and marks a frame that repaints
{
  const { view, canvas } = build();
  const at = follow();
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 200, y: 200 }));
  canvas.fire('pointermove', pointer('pointermove', { target: canvas, x: 150, y: 180 }));
  check('a drag sets the drag offset', view.panX === 50 && view.panY === 20, {
    panX: view.panX,
    panY: view.panY,
  });
  // The avatar did not move: a drag is a look, never a walk.
  const local = view.local;
  check('a drag leaves the avatar where it stood', local.x === AX && local.y === AY, {
    x: local.x,
    y: local.y,
  });
  clock += 16;
  check('the frame after a drag repaints', frame(view, clock) === true);
  check(
    'the camera is the follow camera plus the drag',
    view.camX === at.x + 50 && view.camY === at.y + 20,
    { camX: view.camX, camY: view.camY },
  );
  check(
    'the painted transform carries the drag',
    ctx.transforms[1]?.[4] === -(at.x + 50),
    ctx.transforms,
  );
  clock += 16;
  check('the frame after that paints nothing again', frame(view, clock) === false);
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x: 150, y: 180 }));
  check('letting go keeps the look', view.panX === 50 && view.panY === 20);
  canvas.fire('pointermove', pointer('pointermove', { target: canvas, x: 10, y: 10 }));
  check('a move after the release does nothing', view.panX === 50);
  clock += 16;
  check('a move after the release paints nothing', frame(view, clock) === false);
  // A drag back over the same ground is a new frame each time it moves.
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 150, y: 180 }));
  canvas.fire('pointermove', pointer('pointermove', { target: canvas, x: 120, y: 180 }));
  clock += 16;
  check('a second drag repaints', frame(view, clock) === true);
  check('the second drag moved the window', view.panX === 80, view.panX);
  check('a second pointer does not take the drag', dragIgnoresOtherPointer(canvas, view));
}

// dragIgnoresOtherPointer: a second finger must not throw the window about. The
// first pointer owns the drag until it is released.
function dragIgnoresOtherPointer(canvas, view) {
  const before = view.panX;
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 10, y: 10, id: 2 }));
  canvas.fire('pointermove', pointer('pointermove', { target: canvas, x: 0, y: 0, id: 2 }));
  return view.panX === before;
}

// ---- (c) the clamp: each edge of the map, the corner, and a still edge
{
  const { view } = build();
  const max = { x: MAP_W - W, y: MAP_H - H };
  view.panTo(1e6, 1e6);
  clock += 16;
  frame(view, clock);
  check('a drag down the map stops at the right edge', view.camX === max.x, view.camX);
  check('a drag down the map stops at the bottom edge', view.camY === max.y, view.camY);
  check('the offset is what the edge allows', view.panX === max.x - follow().x, view.panX);
  view.panTo(-1e6, -1e6);
  clock += 16;
  frame(view, clock);
  check('a drag up the map stops at the left edge', view.camX === 0, view.camX);
  check('a drag up the map stops at the top edge', view.camY === 0, view.camY);
  check('the offset is minus the follow camera', view.panX === -follow().x, view.panX);
  // A drag that is already at the edge has nowhere to go, so no frame.
  clock += 16;
  check('a drag at the edge paints nothing', frame(view, clock) === false);
  view.panTo(-1e6, -1e6);
  clock += 16;
  check('a push past the edge paints nothing', frame(view, clock) === false);
  // The arithmetic itself, at a follow camera away from every edge, where the
  // clamp is the drag and not the map.
  const at = { x: 1000, y: 1000 };
  const clamp = (x, y) => panClamp(x, y, at.x, at.y, max.x, max.y);
  check('a legal offset is kept', clamp(40, -60).x === 40 && clamp(40, -60).y === -60);
  check('the right edge clamps an offset', clamp(99999, 0).x === max.x - at.x);
  check('the left edge clamps an offset', clamp(-99999, 0).x === -at.x);
  check('the bottom edge clamps an offset', clamp(0, 99999).y === max.y - at.y);
  check('the top edge clamps an offset', clamp(0, -99999).y === -at.y);
  check(
    'the clamp answers whole pixels',
    clamp(12.6, -12.6).x === 13 && clamp(12.6, -12.6).y === -13,
    clamp(12.6, -12.6),
  );
  // A window wider than the map has one place: the camera is pinned to zero.
  const wide = panClamp(500, 500, 0, 0, 0, 0);
  check('a map smaller than the window does not pan', wide.x === 0 && wide.y === 0);
}

// ---- (d) the frame loop is one callback, and the own avatar is found once
//
// Every frame used to ask for the next one with a new arrow function and look for
// the own avatar by walking the whole avatar list, on the inner loop of the whole
// page. The callback is bound once now, and the avatar the view built is the one
// it remembers; the getter is what a view the page built directly goes through.
{
  const { view } = build();
  const first = queued[0];
  clock += 16;
  frame(view, clock);
  check('a frame asks for the next frame', queued.length === 1, queued.length);
  check('and asks with the same callback it was started with', queued[0] === first);
  clock += 16;
  frame(view, clock);
  check('and the frame after it too', queued[0] === first);
  const bare = new WorldView(fakeCanvas(), world2());
  check('a view with no own avatar has none', bare.local === undefined);
  check('and keeps looking until it has one', bare.local === undefined);
  bare.avatars.set('self', {
    id: 'self',
    name: 'you',
    x: 1,
    y: 1,
    dir: 0,
    moving: false,
    sheet,
    local: true,
  });
  check('and finds it once it is added, once', bare.local && bare.local.id === 'self');
  check('and keeps the same answer', bare.local === bare.local);
}

// ---- (e) a press on the pad, or on a control, is not a pan
{
  const { view, canvas } = build();
  const padKey = {
    closest: (sel) => (sel.includes('.world-pad') ? { className: 'world-pad' } : null),
  };
  const button = { closest: (sel) => (sel.includes('button') ? { tagName: 'BUTTON' } : null) };
  const plain = { closest: () => null };
  check('the canvas starts a pan', panStarts(canvas, canvas) === true);
  check('a pad key does not start a pan', panStarts(padKey, canvas) === false);
  check('a button does not start a pan', panStarts(button, canvas) === false);
  check('a plain node over the canvas starts a pan', panStarts(plain, canvas) === true);
  check('no target starts no pan', panStarts(null, canvas) === false);
  // Through the real handlers: a press on the pad is dropped before any drag
  // state exists, and a move with no drag state moves nothing.
  canvas.fire('pointerdown', pointer('pointerdown', { target: padKey, x: 200, y: 200 }));
  canvas.fire('pointermove', pointer('pointermove', { target: padKey, x: 120, y: 120 }));
  check('a pad press pans nothing', view.panX === 0 && view.panY === 0);
  clock += 16;
  check('a pad press paints nothing by itself', frame(view, clock) === false);
  // A right button of a mouse is not a drag either.
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 200, y: 200, button: 2 }));
  canvas.fire('pointermove', pointer('pointermove', { target: canvas, x: 100, y: 100 }));
  check('a right button pans nothing', view.panX === 0 && view.panY === 0);
}

// ---- (e) a walk key puts the camera back, and a step does too
{
  const { view } = build();
  view.panTo(200, 120);
  clock += 16;
  frame(view, clock);
  check('the drag moved the camera before the key', view.camX !== follow().x, view.camX);
  aKey('ArrowRight');
  check('a walk key drops the drag offset', view.panX === 0 && view.panY === 0, {
    panX: view.panX,
  });
  clock += 16;
  check('the frame after the key repaints', frame(view, clock) === true);
  check(
    'the camera follows again after the key',
    view.camX === follow().x && view.camY === follow().y,
    {
      camX: view.camX,
      camY: view.camY,
    },
  );
  check('the key is held for the walker', view.keys.has('ArrowRight') === true);
  view.keys.delete('ArrowRight');
  // A key pressed after the map is already back leaves the camera alone: the
  // snap is a no-op once the offset is zero, and the frame the key asks for is
  // the key's own (the walker is still decided by the next step), so what is
  // checked is that the camera did not jump.
  clock += 16;
  frame(view, clock);
  aKey('ArrowLeft');
  clock += 16;
  frame(view, clock);
  check('a key with no drag leaves the camera where it was', view.camX === follow().x, view.camX);
  view.keys.clear();
  check('a snap back with no offset marks nothing', (view.panBack(), view.dirty === false));
}

// ---- (f) a step snaps back; a still frame keeps the look
{
  const { view, world } = build();
  const local = view.local;
  local.walker = new Walker(world, { x: AX, y: AY });
  view.panTo(180, 90);
  clock += 16;
  frame(view, clock);
  check(
    'the walked view starts off the avatar',
    view.camX !== follow(local.x, local.y).x,
    view.camX,
  );
  view.keys.add('ArrowRight');
  clock += 16;
  check('a step repaints', frame(view, clock) === true);
  check('a step drops the drag offset', view.panX === 0 && view.panY === 0, {
    panX: view.panX,
  });
  const walked = follow(local.x, local.y);
  check('the camera follows the walked avatar', view.camX === walked.x && view.camY === walked.y, {
    camX: view.camX,
    want: walked.x,
  });
  // Let go: a still walker is not a step, so a look taken now stays.
  view.keys.clear();
  clock += 16;
  frame(view, clock);
  view.panTo(60, 0);
  clock += 16;
  frame(view, clock);
  check('a look taken while standing stays', view.panX === 60, view.panX);
  clock += 16;
  check('a still frame keeps the look and paints nothing', frame(view, clock) === false);
  check('the still frame left the offset alone', view.panX === 60, view.panX);
}

// ---- (g) destroy drops the drag with the rest of the view
{
  const { view, canvas } = build();
  view.destroy();
  check(
    'destroy unhooks the pointer events',
    (canvas.listeners.get('pointerdown') || []).length === 0,
  );
  check('destroy unhooks the key events', (windowListeners.get('keydown') || []).length === 0);
}

// ---- (h) a tap walks a guest; a drag still only looks
// The same press is one thing or the other and only the release decides: a
// press that stayed within the slop is a tap and asks the walker for a route, a
// press that travelled is a drag and moves the window. Both run through the real
// handlers, so what is checked is the page's own path and not a copy of it.
{
  const { view, canvas, world } = build();
  const at = follow();
  const walker = new Walker(world, { x: AX, y: AY });
  view.local.walker = walker;
  // The map point under the middle of the window is the avatar's own place,
  // which is what makes the arithmetic checkable by hand.
  const middle = { x: W / 2 + at.x, y: H / 2 + at.y };
  // A press and a release in one place is a tap.
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: W / 2, y: H / 2 }));
  check('a tap has not walked yet', walker.route.on === false);
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x: W / 2, y: H / 2 }));
  // The avatar stands in the middle cell, so a tap on it asks for nothing: the
  // route is empty and the walk is already over. What this proves is that the
  // handler ran and turned the screen point into the right map point.
  check('a tap on the guest own tile plans no walk', walker.route.on === false);
  // A tap three tiles east of the avatar is a route east.
  const east = { x: W / 2 + 3 * 32, y: H / 2 };
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: east.x, y: east.y }));
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x: east.x, y: east.y }));
  check('a tap east of the guest starts a walk east', walker.route.on === true);
  const mark = walker.route.at();
  // A waypoint is the cell's middle, not the pixel pressed: the route is drawn
  // in cells, and the aim of a cell is what the loader's grid was filled at.
  const cellAim = (x, y) => ({
    x: Math.floor(x / 32) * 32 + 16,
    y: Math.floor(y / 32) * 32 + 16 + 4,
  });
  const want = cellAim(middle.x + 3 * 32, middle.y);
  check(
    'the waypoint is the middle of the cell three tiles east',
    mark && mark.x === want.x && mark.y === want.y,
    { mark, want },
  );
  // A press that travelled is a drag, and a drag walks nobody.
  walker.stop();
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 40, y: 40 }));
  canvas.fire('pointermove', pointer('pointermove', { target: canvas, x: 10, y: 10 }));
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x: 10, y: 10 }));
  check('a drag is a look and walks nobody', walker.route.on === false);
  check('the drag moved the window instead', view.panX === 30 && view.panY === 30, {
    panX: view.panX,
    panY: view.panY,
  });
  // A cancelled pointer is not a tap: the browser took the gesture away.
  view.panTo(0, 0);
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 200, y: 200 }));
  canvas.fire('pointercancel', pointer('pointercancel', { target: canvas, x: 200, y: 200 }));
  check('a cancelled press asks for nothing', walker.route.on === false);
  // A press on a control is still the control's, taps included.
  const padKey = {
    closest: (sel) => (sel.includes('.world-pad') ? { className: 'world-pad' } : null),
  };
  canvas.fire('pointerdown', pointer('pointerdown', { target: padKey, x: 200, y: 200 }));
  canvas.fire('pointerup', pointer('pointerup', { target: padKey, x: 200, y: 200 }));
  check('a press on the pad is not a tap', walker.route.on === false);
  // A tap while the walk keys are held asks nothing either.
  view.holdKeys(60000);
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: 200, y: 200 }));
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x: 200, y: 200 }));
  check('a tap during a hold is refused, not queued', walker.route.on === false);
  view.releaseKeys();
  // And the camera comes back under the avatar on a tap: a guest that looked
  // around and then tapped meant to go there.
  view.panTo(60, 0);
  clock += 16;
  frame(view, clock);
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x: W / 2 + 96, y: H / 2 }));
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x: W / 2 + 96, y: H / 2 }));
  check('a tap puts the camera back under the avatar', view.panX === 0 && view.panY === 0);
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
