/* Click or tap to walk there: the input half of a route, without a browser.
 *
 * Issue 16 asks for the click: a press on a floor tile becomes a goal, the
 * walker takes the waypoints the follower hands it one frame at a time, and the
 * guest is never teleported. What is driven here is the real `WorldView` on a
 * fake canvas with the real pointer and key handlers the constructor registers,
 * over the real `Walker` and the real router: a tap goes screen -> map through
 * the camera of the drawn frame, exactly as it does in the page.
 *
 * The three things the issue names, and the two the shape of the input needs:
 *   - a click on a reachable tile plans a route to that tile's cell;
 *   - the walker takes one waypoint per frame and never skips one;
 *   - a click on a wall plans nothing and moves nobody (a tap that missed is a
 *     tap that asked for nothing);
 *   - a click off the map is the same;
 *   - a key press cancels a pending route on the press, before any frame, and
 *     so does a press on the touch pad.
 *
 * The frame loop is a queue the test drains, so a frame runs when the test says
 * so and the frame it runs is the view's own `tick`.
 *
 *   node client/tools/click-walk-test.mjs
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clickwalk-'));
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
    // A temp dir that will not go is the operating system's business: the
    // checks have already run.
  }
});

// ---------------------------------------------------------------- the page
// Only the globals the view touches. The frame loop is a queue the test drains,
// so a frame runs when the test says so and the frame it runs is the real
// `tick`, not a copy of it.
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

// one element of the pad: the listeners makePad registers are kept, so a press
// on an arrow button can be fired the way a finger fires it.
function element(tag) {
  const listeners = new Map();
  return {
    tagName: tag,
    style: {},
    className: '',
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    dataset: {},
    children: [],
    appendChild(one) {
      this.children.push(one);
    },
    append: noop,
    setAttribute: noop,
    getAttribute: () => null,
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
    parentNode: null,
  };
}

globalThis.document = {
  createElement: (tag) => element(tag),
  visibilityState: 'visible',
  addEventListener: noop,
};

const { WorldView, Walker, buildNav } = await import(bundle);

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the map
const CELL = 32;
const AIM_FOOT = 4;
const COLS = 8;
const ROWS = 5;
const MAP_W = COLS * CELL;
const MAP_H = ROWS * CELL;
// The canvas is wider and taller than the map, so the follow camera is pinned
// to zero at the map's corner and a canvas pixel is a map pixel. That is what
// makes the arithmetic of a click checkable by hand.
const W = 320;
const H = 224;

// The map as text, one character a cell: '#' is a wall a body does not fit in.
// The wall runs down the middle of the top half, so a route from the top left
// to the far top right has to leave the row, go round the foot of the wall and
// come back up: one waypoint is not enough and the follower has real work.
const ROWS_TEXT = ['...#....', '...#....', '...#....', '........', '........'];

function wallAt(x, y) {
  const cx = Math.floor(x / CELL);
  const cy = Math.floor(y / CELL);
  if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return true;
  return ROWS_TEXT[cy][cx] === '#';
}

function buildNavGrid() {
  const fit = new Uint8Array(COLS * ROWS);
  for (let cy = 0; cy < ROWS; cy++) {
    for (let cx = 0; cx < COLS; cx++) fit[cy * COLS + cx] = ROWS_TEXT[cy][cx] === '#' ? 0 : 1;
  }
  const nav = buildNav({ cols: COLS, rows: ROWS, tileW: CELL, tileH: CELL, fit, foot: AIM_FOOT });
  // The body here is a point, so the walker's collision and the router's grid
  // are one test: a route that is planned is a route that can be walked.
  nav.fits = (x, y) => !wallAt(x, y);
  return nav;
}

// aimOf is the map point a click on a cell asks for: the cell's middle across
// and the foot line the body box fits on, which is where the loader filled the
// grid. It is stated here rather than read off the router, so a change to the
// aim shows up as a failure and not as a test that follows it.
const aimOf = (cx, cy) => ({
  x: cx * CELL + Math.floor(CELL / 2),
  y: cy * CELL + Math.floor(CELL / 2) + AIM_FOOT,
});

// ---------------------------------------------------------------- the canvas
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

const sheet = {
  image: { tag: 'one' },
  cellW: 32,
  cellH: 32,
  columns: 4,
  idle: { down: 3, left: 3, right: 3, up: 3 },
  walk: { down: [0, 1, 2, 1], left: [0, 1, 2, 1], right: [0, 1, 2, 1], up: [0, 1, 2, 1] },
};

function fakeCanvas() {
  const listeners = new Map();
  const parent = {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    children: [],
    appendChild(one) {
      // The pad makePad builds lives here, so its buttons can be pressed.
      this.children.push(one);
    },
  };
  return {
    width: 0,
    height: 0,
    clientWidth: W,
    clientHeight: H,
    tabIndex: 0,
    parentElement: parent,
    style: {},
    // The box the pointer arithmetic reads: the canvas fills it one to one, so
    // the scale the tap divides by is 1 after the first fit.
    getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H, right: W, bottom: H }),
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
// loop. It answers whether that frame painted.
function frame(view, time) {
  const before = view.frames;
  const due = queued;
  queued = [];
  for (const fn of due) fn(time);
  return view.frames > before;
}

let clock = 1000;

function build() {
  const nav = buildNavGrid();
  const world = {
    widthPx: MAP_W,
    heightPx: MAP_H,
    tiles: [],
    above: null,
    anim: null,
    nav,
    collision: (x, y) => wallAt(x, y),
  };
  const canvas = fakeCanvas();
  windowListeners.clear();
  queued = [];
  const view = new WorldView(canvas, world);
  const walker = new Walker(world, aimOf(1, 1));
  view.avatars.set('self', {
    id: 'self',
    name: 'you',
    x: walker.x,
    y: walker.y,
    dir: 0,
    moving: false,
    sheet,
    local: true,
    walker,
  });
  // One frame on a known state: the canvas is fitted, the camera is worked out
  // and the scale is the one a tap will divide by.
  clock += 16;
  frame(view, clock);
  return { view, canvas, world, walker, nav };
}

// tap presses and releases one canvas point, the way a mouse or a finger does.
function tap(canvas, x, y) {
  canvas.fire('pointerdown', pointer('pointerdown', { target: canvas, x, y }));
  canvas.fire('pointerup', pointer('pointerup', { target: canvas, x, y }));
}

// ---- (a) a click on a reachable tile asks for a route to that tile
{
  const { view, canvas, walker } = build();
  check('a fresh guest has no route', walker.route.on === false);
  const from = { x: walker.x, y: walker.y };
  // The far top right, behind the wall: the router has to leave the row.
  const goal = aimOf(6, 1);
  tap(canvas, goal.x, goal.y);
  check('a click on floor plans a route', walker.route.on === true);
  check(
    'the route leads to the tile that was clicked',
    !!walker.route.goal && walker.route.goal.x === goal.x && walker.route.goal.y === goal.y,
    walker.route.goal,
  );
  check('a click moves nobody by itself', walker.x === from.x && walker.y === from.y, {
    x: walker.x,
    y: walker.y,
  });
  check(
    'a route round the wall has more than one waypoint',
    walker.route.left > 1,
    walker.route.left,
  );
  check(
    'the first waypoint is not the goal',
    !!walker.route.at() && walker.route.at().x !== goal.x,
    walker.route.at(),
  );
  // The camera came back under the avatar, so a look taken before the tap does
  // not outlive the walk it asked for.
  check('the camera is under the avatar after a click', view.panX === 0 && view.panY === 0);
}

// ---- (b) the walker takes one waypoint a frame and never skips one
{
  const { view, walker } = build();
  const goal = aimOf(6, 1);
  tap(view.canvas, goal.x, goal.y);
  const planned = walker.route.left;
  const marks = [];
  let lastLeft = planned;
  let mostDrop = 0;
  for (let i = 0; i < 2000 && walker.route.on; i++) {
    const at = walker.route.at();
    if (
      at &&
      (!marks.length || marks[marks.length - 1].x !== at.x || marks[marks.length - 1].y !== at.y)
    )
      marks.push(at);
    clock += 16;
    frame(view, clock);
    mostDrop = Math.max(mostDrop, lastLeft - walker.route.left);
    lastLeft = walker.route.left;
  }
  check('the walk finishes', walker.route.on === false);
  check('no frame takes two waypoints', mostDrop <= 1, mostDrop);
  check('every planned waypoint was walked through, in order', marks.length === planned, {
    walked: marks.length,
    planned,
  });
  check(
    'the guest ends on the tile that was clicked',
    Math.abs(walker.x - goal.x) <= 1 && Math.abs(walker.y - goal.y) <= 1,
    { x: walker.x, y: walker.y, goal },
  );
  // And it got there by walking: the position only ever moves through the step,
  // so the path it took is the path it planned.
  const crossed = marks.some((one) => one.y > aimOf(1, 1).y + CELL);
  check('the walk went round the foot of the wall', crossed, marks);
}

// ---- (c) a click on a wall plans nothing and moves nobody
{
  const { view, canvas, walker } = build();
  const from = { x: walker.x, y: walker.y };
  const wall = aimOf(3, 1);
  tap(canvas, wall.x, wall.y);
  check('a click on a wall plans no route', walker.route.on === false);
  for (let i = 0; i < 10; i++) {
    clock += 16;
    frame(view, clock);
  }
  check(
    'a guest that clicked a wall stays where it stood',
    walker.x === from.x && walker.y === from.y,
    {
      x: walker.x,
      y: walker.y,
    },
  );
  check('a guest that clicked a wall is not moving', walker.moving === false);
  // A click that lands in the wall keeps the route that was already running:
  // the press asked for nothing, so it can not cancel what it did not replace.
  tap(canvas, aimOf(6, 1).x, aimOf(6, 1).y);
  check('a click on floor after a wall still plans', walker.route.on === true);
  const beforeLeft = walker.route.left;
  tap(canvas, wall.x, wall.y);
  check('a wall clicked with a route running keeps the route', walker.route.on === true);
  check('and does not re-plan it', walker.route.left === beforeLeft, walker.route.left);
}

// ---- (d) a click off the map is a click on a wall
{
  const { view, canvas, walker } = build();
  const from = { x: walker.x, y: walker.y };
  // Past the map's own width: a legal canvas pixel, an illegal cell.
  tap(canvas, MAP_W + 20, aimOf(1, 1).y);
  check('a click past the map plans no route', walker.route.on === false);
  for (let i = 0; i < 5; i++) {
    clock += 16;
    frame(view, clock);
  }
  check('a click past the map moves nobody', walker.x === from.x && walker.y === from.y);
}

// ---- (e) a key press cancels a pending route on the press, not on the frame
{
  const { view, canvas, walker } = build();
  tap(canvas, aimOf(6, 1).x, aimOf(6, 1).y);
  check('the route is running before the key', walker.route.on === true);
  aKey('ArrowDown');
  check('a key press cancels the route at once', walker.route.on === false);
  check('the key press cannot have moved the walker yet', walker.moving === false);
  // The walk that follows is the hand's: it walks the way the key says, and it
  // is not the tap's route.
  clock += 16;
  frame(view, clock);
  check(
    'the held key walks the guest by hand',
    walker.moving === true && walker.route.on === false,
  );
  check('the hand walked the guest down', walker.y > aimOf(1, 1).y, walker.y);
  // And a key of the run modifier is not a movement key: it must not cancel.
  view.keys.clear();
  clock += 16;
  frame(view, clock);
  tap(canvas, aimOf(6, 1).x, aimOf(6, 1).y);
  check('a fresh route is running again', walker.route.on === true);
  aKey('Shift');
  check('the run modifier does not cancel a route', walker.route.on === true);
}

// ---- (f) a press on the touch pad cancels a pending route the same way
{
  const { view, canvas, walker } = build();
  tap(canvas, aimOf(6, 1).x, aimOf(6, 1).y);
  check('the route is running before the pad', walker.route.on === true);
  // The pad's box is a sibling of the canvas, made by makePad: its cells are
  // the buttons that hold the walk keys, and their listeners are their own.
  const box = canvas.parentElement.children[0] || null;
  const arrow = box && box.children.find((one) => one.className.indexOf('world-pad-down') >= 0);
  check('the touch pad has a down arrow', !!arrow);
  if (arrow) arrow.fire('pointerdown', { pointerId: 1, preventDefault: noop });
  check('a pad press cancels the route at once', walker.route.on === false);
  check(
    'the pad press holds the key the keyboard would hold',
    view.keys.has('ArrowDown') === true,
    [...view.keys],
  );
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
