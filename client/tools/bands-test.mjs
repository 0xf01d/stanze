/* The overhead bands: one repaint copies the bands the map has, and not one more.
 *
 * Issue #171. `WorldView.draw` copies the overhead paint out of the band canvas
 * in slices, one band per map row, interleaved with the guests so a plant covers
 * the guest behind it. The loop that did it ended like this:
 *
 *   flush(above.row(0, above.heightPx) + 1);   // every band the canvas holds
 *   flush(height);                             // the canvas height, as a band count
 *
 * `flush(row)` is `while (band < row)` and `band` counts BANDS, so the second
 * call asked for `canvas.height` more of them — 720 on a 1280x720 canvas, 2160
 * on a 1280x2160 one. Every one of those was a real `ctx.drawImage` whose source
 * `y` was past the end of the rows canvas (climbing to 23 008 on the 2160 case),
 * clipped to nothing. The audit measured 699 of 762 `drawImage` calls on one
 * repaint of a 1280x720 window drawing nothing, and the count was exactly
 * `canvas.height - 21`: it grew with the window and with HiDPI, and not with how
 * many people were in the room.
 *
 * What this file pins, by driving the real `draw()` on a recording 2d context:
 *
 *   the count       bands copied on one repaint of a fixed window == the map's
 *                   row count (21 on an office), whatever the canvas height
 *   the bound       no band copy reads a source row past the end of the band
 *                   canvas, which is the signature the count alone would miss
 *   the order       the bands still go down in map order, and every guest lands
 *                   after the bands up to its own `cover` and before the rest
 *   the one sort    sorting by foot line and then re-sorting by band paints
 *                   exactly the order of one sort by `(cover, y, id)`, which is
 *                   #173's claim and the reason the second sort is redundant
 *
 * The window is fixed at the audit's 1280x720 and the map is the shipped
 * office's shape (31x21 cells of 32 px, 992x672 px) at scale 3, so the numbers
 * here are the numbers the issue states. Nothing here reads a pixel: a band copy
 * is a `drawImage` whose source image is the band canvas, which the fixture
 * tags. No browser is started.
 *
 *   node client/tools/bands-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const entry = path.join(clientDir, 'src/world.ts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bandstest-'));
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
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ---------------------------------------------------------------- the page
// Only the globals a view touches. There is no frame loop here: `draw()` is
// called directly, which is the same method the loop calls.
const noop = () => {};
globalThis.window = globalThis;
globalThis.window.localStorage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  key: () => null,
  length: 0,
};
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.ResizeObserver = undefined;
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

const { WorldView, CHAR_H, HALO_RY } = await import(bundle);

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the canvas
// A recording 2d context. Every `drawImage` is kept with its source image and
// its source rectangle, which is all a band copy is; the rest of the context is
// inert, because what a band costs is the call and not the pixels.
let calls = [];
const ctx = {
  imageSmoothingEnabled: false,
  filter: 'none',
  globalAlpha: 1,
  fillStyle: '',
  font: '',
  textAlign: '',
  textBaseline: '',
  setTransform: noop,
  fillRect: noop,
  fillText: noop,
  beginPath: noop,
  ellipse: noop,
  arc: noop,
  fill: noop,
  measureText: () => ({ width: 16 }),
  drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh) {
    calls.push({ tag: (img && img.tag) || '?', sx, sy, sw, sh, dx, dy, dw, dh });
  },
};

function fakeCanvas(width, height) {
  const listeners = new Map();
  const parent = {
    classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
    appendChild: noop,
  };
  return {
    width: 0,
    height: 0,
    clientWidth: width,
    clientHeight: height,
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
    removeEventListener: noop,
  };
}

// ---------------------------------------------------------------- the map
// The shipped office's shape: 31 columns by 21 rows of 32 px cells.
const COLS = 31;
const ROWS = 21;
const TILE = 32;
const MAP_W = COLS * TILE;
const MAP_H = ROWS * TILE;

// fakeAbove is the `Above` of a map whose overhead layers fill every row, built
// with the arithmetic `map.ts` builds: a band per map row, `row` and `cover`
// clamped to the rows the canvas holds. `rows` is tagged so a band copy is
// recognisable in the recording, and it carries the size of the canvas it
// stands for, which is what the bound below is judged against.
function fakeAbove() {
  const rows = { tag: 'bands', width: MAP_W, height: MAP_H };
  return {
    rows,
    band: TILE,
    heightPx: MAP_H,
    sx: 1,
    sy: 1,
    row(x, y) {
      if (!Number.isFinite(y)) return 0;
      return Math.max(0, Math.min(ROWS - 1, Math.floor(y / TILE)));
    },
    cover(x, y, h, halo) {
      if (!Number.isFinite(y)) return 0;
      const bottom = Math.floor(y + Math.max(0, Math.round(halo)));
      return Math.max(0, Math.min(ROWS - 1, Math.floor(bottom / TILE)));
    },
  };
}

// The band index a band copy carries, read off its source `y`.
const bandOf = (one) => one.sy / TILE;

const sheetFor = (id) => ({
  image: { tag: 'sprite:' + id },
  cellW: 32,
  cellH: 32,
  columns: 4,
  idle: { down: 3, left: 3, right: 3, up: 3 },
  walk: { down: [0, 1, 2, 1], left: [0, 1, 2, 1], right: [0, 1, 2, 1], up: [0, 1, 2, 1] },
});

// A world of the office's size with one floor canvas and the overhead paint.
function world(above = fakeAbove()) {
  return {
    widthPx: MAP_W,
    heightPx: MAP_H,
    tiles: [{ sx: 1, sy: 1, canvas: { tag: 'floor' } }],
    above,
    anim: null,
    collision: () => false,
    nav: { cols: COLS, rows: ROWS },
  };
}

// oneFrame draws one frame of a fixed window and answers what it copied.
// `people` are [id, x, y]; the first one is this page's own avatar, which is
// what the camera follows.
function oneFrame({ width, height, people, above = fakeAbove() }) {
  const canvas = fakeCanvas(width, height);
  const view = new WorldView(canvas, world(above));
  const [self, ...rest] = people;
  view.avatars.set(self[0], {
    id: self[0],
    name: self[0],
    x: self[1],
    y: self[2],
    dir: 0,
    moving: false,
    sheet: sheetFor(self[0]),
    local: true,
  });
  for (const [id, x, y] of rest) {
    view.avatars.set(id, {
      id,
      name: id,
      x,
      y,
      dir: 0,
      moving: false,
      sheet: sheetFor(id),
      local: false,
    });
  }
  calls = [];
  view.draw();
  return { view, calls };
}

const SELF = ['self', MAP_W / 2, MAP_H / 2];

// ---- (a) the audit's window: the bands copied are the map's rows
{
  const { calls: made } = oneFrame({ width: 1280, height: 720, people: [SELF] });
  const bands = made.filter((one) => one.tag === 'bands');
  check('an office repaint copies one band per map row', bands.length === ROWS, {
    bands: bands.length,
    rows: ROWS,
    canvasHeight: 720,
    before: 720,
  });
  check('nothing else is copied twice', made.length === 1 + 1 + ROWS, {
    all: made.length,
    want: 1 + 1 + ROWS,
    bands: made.filter((one) => one.tag === 'bands').length,
  });
  // The signature the count alone would miss: a band copy whose source is past
  // the end of the band canvas draws nothing, however few of them there are.
  const past = bands.filter((one) => one.sy < 0 || one.sy + one.sh > MAP_H);
  check('no band is copied from past the end of the rows canvas', past.length === 0, {
    past: past.length,
    worst: bands.length ? Math.max(...bands.map((one) => one.sy)) : null,
    rowsHeight: MAP_H,
  });
  const order = bands.map(bandOf);
  check(
    'the bands still go down in map order',
    order.every((n, i) => n === i),
    order,
  );
}

// ---- (b) the count is the map's, not the window's
// The audit's table: 400, 720, 1080 and 2160 tall windows, 400/720/1080/2160
// bands copied on the old code. The map has 21 rows at every one of them.
{
  const seen = [];
  let allRows = true;
  let nonePast = true;
  for (const height of [400, 720, 1080, 2160]) {
    const { calls: made } = oneFrame({ width: 1280, height, people: [SELF] });
    const bands = made.filter((one) => one.tag === 'bands');
    seen.push(bands.length);
    if (bands.length !== ROWS) allRows = false;
    if (bands.some((one) => one.sy + one.sh > MAP_H)) nonePast = false;
  }
  check('a taller window does not copy more bands', allRows, { seen, rows: ROWS });
  check('a taller window never reaches past the band canvas', nonePast, seen);
  check(
    'the band count is not the canvas height',
    !seen.includes(720) && !seen.includes(2160),
    seen,
  );
}

// ---- (c) the painted order: every guest between its band and the next
// A window tall enough to hold the whole map, so the guests may stand anywhere
// including past its bottom (where `cover` clamps to the last band). Four in ten
// share a band with a neighbour, which is the case a sort by foot line alone
// puts on the wrong side of a plant.
{
  const people = [SELF];
  // A small deterministic generator, so a failure is reproducible.
  let seed = 171;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let i = 0; i < 40; i++) {
    const x = 300 + Math.floor(next() * 400);
    // Past MAP_H on purpose: a guest whose foot is under the map still draws,
    // and its band is the map's last one.
    const y = Math.floor(next() * (MAP_H + 32));
    people.push(['g' + String(i).padStart(2, '0'), x, y]);
  }
  const { calls: made } = oneFrame({ width: 1280, height: 2160, people });
  const paint = made
    .filter((one) => one.tag === 'bands' || String(one.tag).startsWith('sprite:'))
    .map((one) => (one.tag === 'bands' ? 'band:' + bandOf(one) : one.tag.slice(7)));

  // What the rule says: guests by band, then foot line, then id, each one after
  // the bands up to its own cover, then the rest of the bands.
  const cover = (y) => Math.max(0, Math.min(ROWS - 1, Math.floor((y + HALO_RY) / TILE)));
  const kept = people.filter(([, , y]) => y >= 0 && y - CHAR_H <= MAP_H);
  const ordered = [...kept].sort(
    (a, b) => cover(a[2]) - cover(b[2]) || a[2] - b[2] || (a[0] < b[0] ? -1 : 1),
  );
  const want = [];
  let band = 0;
  for (const [id, , y] of ordered) {
    for (; band < cover(y); band++) want.push('band:' + band);
    want.push(id);
  }
  for (; band < ROWS; band++) want.push('band:' + band);

  const mine = paint.join(',');
  const theirs = want.join(',');
  check('every guest in the window is drawn', paint.filter((n) => !n.startsWith('band:')).length === kept.length, {
    drawn: paint.filter((n) => !n.startsWith('band:')).length,
    kept: kept.length,
  });
  // The first place the paint leaves the rule, with a few steps of both sides:
  // a whole frame of 60-odd entries is unreadable in a failure, and the first
  // divergence is the only one that matters.
  let at = 0;
  while (at < paint.length && paint[at] === want[at]) at++;
  check('a guest is drawn after the bands up to its cover and before the rest', mine === theirs, {
    at,
    painted: paint.slice(Math.max(0, at - 2), at + 3),
    want: want.slice(Math.max(0, at - 2), at + 3),
    paintedBands: paint.filter((n) => n.startsWith('band:')).length,
    wantBands: want.filter((n) => n.startsWith('band:')).length,
  });
  const clamped = kept.filter(([, , y]) => cover(y) === ROWS - 1).length;
  check('a guest past the bottom of the map keeps the last band', clamped > 0, { clamped });
}

// ---- (d) #173: the second sort cannot change the order
// `cover` is monotone non-decreasing in `y` (a clamp of a floor of an increasing
// function), so a list sorted by (y, id) is already in band order, and re-sorting
// it by (cover, y, id) is a no-op. 400 random rooms of 40 guests, foot lines
// running 32 px past the map's bottom so the clamp is exercised: the two sorts
// are compared, and the direct one-sort order is compared with both.
{
  let same = 0;
  let trials = 0;
  let seed = 9173;
  const next = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let t = 0; t < 400; t++) {
    const room = [];
    for (let i = 0; i < 40; i++) {
      room.push(['g' + String(i).padStart(2, '0'), Math.floor(next() * MAP_W), Math.floor(next() * (MAP_H + 32))]);
    }
    const cover = (y) => Math.max(0, Math.min(ROWS - 1, Math.floor((y + HALO_RY) / TILE)));
    const byBand = (a, b) =>
      cover(a[2]) - cover(b[2]) || a[2] - b[2] || (a[0] < b[0] ? -1 : 1);
    // The old path: sort by foot line, then sort that by band.
    const two = [...room].sort((a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : 1)).sort(byBand);
    // The path this file argues for: one sort, by the band.
    const one = [...room].sort(byBand);
    trials++;
    if (two.map((r) => r[0]).join() === one.map((r) => r[0]).join()) same++;
  }
  check('the second sort never changes the order', same === trials, { same, trials });

  // The case that stability is actually there for: guests crowded onto one foot
  // line, so their bands are one number and only the foot line and the id
  // decide. A sort by band alone must leave exactly the order the first sort
  // settled, or the picture flickers between two frames that should be
  // identical.
  const cover = (y) => Math.max(0, Math.min(ROWS - 1, Math.floor((y + HALO_RY) / TILE)));
  const tied = [
    ['ccc', 400, 320],
    ['aaa', 400, 320],
    ['bbb', 400, 320],
    // One pixel apart, and the halo puts them in the same band anyway.
    ['zzz', 500, 320],
    ['yyy', 500, 319],
  ];
  const byFoot = [...tied].sort((a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : 1));
  const oldWay = [...byFoot].sort(
    (a, b) => cover(a[2]) - cover(b[2]) || a[2] - b[2] || (a[0] < b[0] ? -1 : 1),
  );
  const newWay = [...byFoot].sort((a, b) => cover(a[2]) - cover(b[2]));
  const ids = (list) => list.map((r) => r[0]).join();
  check('the crowded guests are all in one band', new Set(tied.map((r) => cover(r[2]))).size === 1);
  // yyy is a pixel above the four on foot line 320, so it leads; the four on
  // 320 keep the id order the foot sort gave them.
  check('guests on one foot line keep their id order', ids(newWay) === 'yyy,aaa,bbb,ccc,zzz', ids(newWay));
  check(
    'and the one sort paints what the two sorts painted',
    ids(newWay) === ids(oldWay),
    { old: ids(oldWay), next: ids(newWay) },
  );
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
