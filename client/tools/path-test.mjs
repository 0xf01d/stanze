/* The route planner, without a browser: the corner rule, the price table, the
 * follower, and the walker that takes a route (issue #17).
 *
 * The search is pure work on a grid, so most of it is checked on grids written
 * here, one character a cell: a wall that has to be walked round, a join that
 * two touching walls leave closed to an eight direction search, a door a route
 * pays to avoid, and a target cell no body fits in. The walker half is the real
 * `Walker` out of `client/src/room/world.ts`, bundled with esbuild the way the page
 * bundles it, driven by `step` at 60 Hz over the same grid: a route that is
 * planned but not walked is the failure this suite exists to catch.
 *
 * The body here is a point. The body box is `map.ts` `bodyBlocked` and it is
 * proved where it lives, against a real map and real pixels, by
 * `tools/e2e/world-e2e.js`; here the nav grid is the whole of the geometry, so the
 * collision the walker tests and the grid the router reads come from one source
 * and can not disagree.
 *
 *   node client/tools/path-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pathtest-'));
process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's business.
  }
});

// One bundle of `path.ts` on its own: the search has no dependency worth
// dragging in, and a failure then points at a line of path.ts rather than at a
// line of the whole client.
const pathBundle = path.join(dir, 'path.mjs');
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [
    path.join(clientDir, 'src/worky/path.ts'),
    '--bundle',
    '--format=esm',
    '--log-level=error',
    '--outfile=' + pathBundle,
  ],
  { stdio: 'inherit' },
);
const nav_mod = await import(pathToFileURL(pathBundle).href);

// `world.ts` reaches `prefs.ts`, which reads `localStorage`, so the one global
// the bundle touches is in place before it is imported. The store answers
// nothing, which is a first visit: the default binding.
globalThis.window = { localStorage: { getItem: () => null, setItem: () => {} } };
const worldBundle = path.join(dir, 'world.mjs');
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [
    path.join(clientDir, 'src/room/world.ts'),
    '--bundle',
    '--format=esm',
    '--log-level=error',
    '--outfile=' + worldBundle,
  ],
  { stdio: 'inherit' },
);
const { Walker } = await import(pathToFileURL(worldBundle).href);

const {
  aim,
  buildNav,
  cellAt,
  findPath,
  Follower,
  free,
  TILE_COLLIDER,
  TILE_COST,
  TILE_DESK,
  TILE_EXIT,
  TILE_MEETING,
  TILE_START,
  TILE_WALKABLE,
} = nav_mod;

const CELL = 32;

// The body box of `map.ts` `bodyBlocked`, at the same numbers: the lower half of
// an avatar, 20 wide and 18 tall above the foot, and the foot line a waypoint
// aims at four pixels above the cell's bottom. The test would be worthless with
// a point for a body: a point slips through the seam between two cells that a
// body can not stand in, which is exactly the disagreement between a plan and a
// footstep this issue is about.
const BODY_W = 20;
const BODY_H = 16;
const BODY_BASE = 2;
const AIM_FOOT = 4;

// wallAt is the character grid's own answer for one map point: is the body box
// standing there inside free ground? A point off the map is a wall, as it is in
// the loader.
function wallAt(rows, x, y) {
  const cols = rows[0].length;
  const probe = (px, py) => {
    const cx = Math.floor(px / CELL);
    const cy = Math.floor(py / CELL);
    if (cx < 0 || cy < 0 || cx >= cols || cy >= rows.length) return true;
    return rows[cy][cx] === '#';
  };
  const left = x - BODY_W / 2;
  const right = x + BODY_W / 2;
  const top = y - BODY_BASE - BODY_H;
  const bottom = y - BODY_BASE;
  return (
    probe(left, top) ||
    probe(right, top) ||
    probe(left, bottom) ||
    probe(right, bottom) ||
    probe(x, bottom)
  );
}

// grid builds a nav from rows of text: '.' is floor, '#' is a wall, and a letter
// prices the ground (e for a door, m for a meeting room, k for a desk). A cell is
// free when the body box standing on its foot line is inside free ground, which
// is the rule `map.ts` fills the loader's grid with; the body test is the same
// function, so the plan and the footstep are held to one geometry.
function grid(rows) {
  const cols = rows[0].length;
  const fit = new Uint8Array(cols * rows.length);
  const kind = new Uint8Array(cols * rows.length);
  for (let y = 0; y < rows.length; y++) {
    assert.equal(rows[y].length, cols, 'a ragged grid');
    for (let x = 0; x < cols; x++) {
      const c = rows[y][x];
      const i = y * cols + x;
      kind[i] = c === 'e' ? TILE_EXIT : c === 'm' ? TILE_MEETING : c === 'k' ? TILE_DESK : 0;
      const at_x = x * CELL + CELL / 2;
      const at_y = y * CELL + CELL / 2 + AIM_FOOT;
      fit[i] = wallAt(rows, at_x, at_y) ? 0 : 1;
    }
  }
  const nav = buildNav({
    cols,
    rows: rows.length,
    tileW: CELL,
    tileH: CELL,
    fit,
    kind,
    foot: AIM_FOOT,
  });
  nav.fits = (x, y) => !wallAt(rows, x, y);
  return nav;
}

// at is the map point of one cell, the way a route names it.
const at = (nav, cx, cy) => aim(nav, cx, cy);

// routeCells names the cells a route passes through, in the cells' own terms: it
// starts at the cell of `from` and walks to each waypoint's cell one cell at a
// time, the way the router steps. A line that is sampled at every pixel counts a
// cell as entered when the line grazes the point where four cells meet, which is
// not a cell a guest set foot in; a stepped cell list is the route as the search
// itself reads it, and it is the list worth asserting on.
function routeCells(nav, from, points) {
  const cells = [cellAt(nav, from.x, from.y)];
  for (const p of points) {
    const to = cellAt(nav, p.x, p.y);
    let cx = cells[cells.length - 1].cx;
    let cy = cells[cells.length - 1].cy;
    let guard = 0;
    while ((cx !== to.cx || cy !== to.cy) && guard++ < 4096) {
      cx += Math.sign(to.cx - cx);
      cy += Math.sign(to.cy - cy);
      cells.push({ cx, cy });
    }
  }
  return cells;
}

// walkerOn builds the real `Walker` on one grid: the collision it tests is the
// nav's own free test, so the walk and the plan are held to one geometry.
function walkerOn(rows, cx, cy) {
  const nav = grid(rows);
  const world = {
    widthPx: rows[0].length * CELL,
    heightPx: rows.length * CELL,
    nav,
    collision: (x, y) => !nav.fits(x, y),
  };
  return { walker: new Walker(world, at(nav, cx, cy)), nav };
}

const FRAME = 1000 / 60;

// ------------------------------------------------------------- the grid

test('the kinds are the numbers WorkAdventure gives them, and the prices are the notes', () => {
  assert.equal(TILE_WALKABLE, 0);
  assert.equal(TILE_COLLIDER, 1);
  assert.equal(TILE_EXIT, 2);
  assert.equal(TILE_START, 3);
  assert.equal(TILE_MEETING, 4);
  assert.equal(TILE_DESK, 5);
  // A door is the dearest cell a route may still enter; a crowd and a chair cost
  // the same; plain floor costs nothing. A collider is never entered at all, so
  // its price can not be read as "a wall for free".
  assert.deepEqual(TILE_COST, [0, 0, 100, 0, 50, 50]);
});

test('a cell off the map is not free, so a route never leaves the map', () => {
  const nav = grid(['...', '...']);
  assert.equal(free(nav, -1, 0), false);
  assert.equal(free(nav, 0, -1), false);
  assert.equal(free(nav, 3, 0), false);
  assert.equal(free(nav, 0, 2), false);
  assert.equal(free(nav, 1, 1), true);
});

test('a map of no cells answers no route rather than crashing', () => {
  const nav = buildNav({ cols: 0, rows: 0, tileW: CELL, tileH: CELL, fit: new Uint8Array(0) });
  assert.equal(nav.cols, 1);
  assert.equal(nav.rows, 1);
  assert.equal(findPath(nav, { x: 0, y: 0 }, { x: 10, y: 10 }), null);
  assert.equal(findPath(null, { x: 0, y: 0 }, { x: 10, y: 10 }), null);
  assert.equal(findPath(nav, { x: NaN, y: 0 }, { x: 10, y: 10 }), null);
});

// ------------------------------------------------------------- the search

test('a straight run is one waypoint, the cell clicked', () => {
  const nav = grid(['.....', '.....', '.....']);
  const points = findPath(nav, at(nav, 0, 1), at(nav, 4, 1));
  assert.equal(points.length, 1);
  assert.deepEqual(points[0], at(nav, 4, 1));
});

test('a diagonal across open floor is one step and one waypoint', () => {
  const nav = grid(['.....', '.....', '.....', '.....', '.....']);
  const points = findPath(nav, at(nav, 0, 0), at(nav, 4, 4));
  assert.equal(points.length, 1);
  assert.deepEqual(points[0], at(nav, 4, 4));
});

test('a wall is walked round, never through', () => {
  const nav = grid(['.....', '..#..', '..#..', '.....']);
  const from = at(nav, 1, 0);
  const points = findPath(nav, from, at(nav, 4, 3));
  assert.ok(points && points.length, 'no route round a wall');
  for (const p of points) {
    const c = cellAt(nav, p.x, p.y);
    assert.equal(free(nav, c.cx, c.cy), true, 'a waypoint in a wall at ' + c.cx + ',' + c.cy);
  }
  for (const c of routeCells(nav, from, points)) {
    assert.equal(free(nav, c.cx, c.cy), true, 'the line crossed a wall at ' + c.cx + ',' + c.cy);
  }
  assert.ok(
    routeCells(nav, from, points).some((c) => c.cy !== 0 || c.cx > 1),
    'the route never left the straight line',
  );
});

test('a diagonal does not cut a corner between two walls', () => {
  // Two walls meeting at a point, with the cells on the far side of the join
  // free: an eight direction search that allows corner cutting walks from (0,0)
  // to (2,2) through the join even though (1,0) and (0,1) are solid. There is no
  // other way across this little grid, so a search that keeps the rule answers
  // nothing at all. This is the case the previous attempt reported first.
  const nav = grid(['..#', '..#', '##.']);
  assert.equal(findPath(nav, at(nav, 0, 0), at(nav, 2, 2)), null);
});

test('a seam between two rooms is not shortened into a cut corner', () => {
  // The same join with a way round, which is the case a guest meets: the answer
  // has to go round rather than through the one point where two walls meet.
  // The simplification step is what this tests; it runs after the search.
  const nav = grid([
    '..........',
    '.########.',
    '.#......#.',
    '.#.####.#.',
    '.#.#..#.#.',
    '.#.#..#.#.',
    '.#.####.#.',
    '.#......#.',
    '.########.',
    '..........',
  ]);
  const from = at(nav, 0, 0);
  const points = findPath(nav, from, at(nav, 9, 9));
  assert.ok(points && points.length, 'no route into the ring');
  for (const c of routeCells(nav, from, points)) {
    assert.equal(free(nav, c.cx, c.cy), true, 'the line crossed a wall at ' + c.cx + ',' + c.cy);
  }
});

test('every step of a route keeps the corner rule', () => {
  // The cell pair of each stepped diagonal must have floor on both sides. This is
  // the rule stated about the answer rather than about the search, so a
  // shortener or a slicer that re-broke it would be caught here.
  const nav = grid([
    '........',
    '..#..#..',
    '..#..#..',
    '........',
    '..#..#..',
    '..#..#..',
    '........',
  ]);
  const from = at(nav, 0, 0);
  const points = findPath(nav, from, at(nav, 7, 6));
  assert.ok(points && points.length, 'no route through the pillars');
  const cells = routeCells(nav, from, points);
  for (let i = 1; i < cells.length; i++) {
    const a = cells[i - 1];
    const b = cells[i];
    if (a.cx === b.cx || a.cy === b.cy) continue;
    assert.ok(
      free(nav, b.cx, a.cy) && free(nav, a.cx, b.cy),
      'a diagonal went from ' + a.cx + ',' + a.cy + ' to ' + b.cx + ',' + b.cy + ' past a wall',
    );
  }
});

test('the corner opens once both cells beside it are free', () => {
  const nav = grid(['..#', '...', '##.', '...']);
  const points = findPath(nav, at(nav, 0, 0), at(nav, 2, 3));
  assert.ok(points && points.length, 'the corner did not open');
  for (const p of points) {
    const c = cellAt(nav, p.x, p.y);
    assert.equal(free(nav, c.cx, c.cy), true, 'a waypoint in a wall');
  }
});

test('a door costs more than the floor beside it', () => {
  // The exit strip is the short way across; the way round it is four steps
  // longer and every one of them is free floor, so the price decides it.
  const nav = grid(['.....', '.eee.', '.....', '.....']);
  const from = at(nav, 0, 1);
  const points = findPath(nav, from, at(nav, 4, 1));
  assert.ok(points && points.length);
  assert.equal(
    routeCells(nav, from, points).some((c) => c.cy === 1 && c.cx > 0 && c.cx < 4),
    false,
    'the route crossed the door it could have gone round',
  );
});

test('a meeting room and a desk cost the same, and both are walked round', () => {
  for (const strip of ['mmm', 'kkk']) {
    const nav = grid(['.....', '.' + strip + '.', '.....', '.....']);
    const from = at(nav, 0, 1);
    const points = findPath(nav, from, at(nav, 4, 1));
    assert.ok(points && points.length, 'no route round ' + strip);
    assert.equal(
      routeCells(nav, from, points).some((c) => c.cy === 1 && c.cx > 0 && c.cx < 4),
      false,
      'the route crossed ' + strip + ' when it could have gone round',
    );
  }
});

test('a door is still crossed when it is the only way', () => {
  const nav = grid(['.....', '##.##', 'eeeee', '##.##', '.....']);
  const from = at(nav, 0, 0);
  const points = findPath(nav, from, at(nav, 0, 4));
  assert.ok(points && points.length, 'no route through the only door');
  assert.ok(
    routeCells(nav, from, points).some((c) => c.cy === 2),
    'the route did not use the door',
  );
});

test('a tap on a wall lands on a cell beside it', () => {
  const nav = grid(['.....', '..#..', '.....']);
  const points = findPath(nav, at(nav, 0, 0), at(nav, 2, 1));
  assert.ok(points && points.length, 'a blocked target answered no route');
  const last = points[points.length - 1];
  const c = cellAt(nav, last.x, last.y);
  assert.equal(free(nav, c.cx, c.cy), true);
  assert.ok(Math.abs(c.cx - 2) <= 1 && Math.abs(c.cy - 1) <= 1, 'the landing walked away');
});

test('a tap on a cell no route reaches answers no route', () => {
  // A pocket of floor with no way in. The walk must not start rather than start
  // and grind at a wall, which is the shape of the bug a follower has without a
  // plan.
  const nav = grid(['..#..', '..#..', '..#..']);
  assert.equal(findPath(nav, at(nav, 0, 0), at(nav, 4, 0)), null);
});

test('a tap on the cell the guest stands in asks for nothing', () => {
  const nav = grid(['...', '...']);
  assert.deepEqual(findPath(nav, at(nav, 1, 1), at(nav, 1, 1)), []);
});

test('a map with no walls keeps the straight line', () => {
  const rows = [];
  for (let i = 0; i < 20; i++) rows.push('.'.repeat(24));
  const nav = grid(rows);
  const points = findPath(nav, at(nav, 1, 1), at(nav, 22, 18));
  assert.equal(points.length, 1, 'a free map was walked in steps');
});

// ------------------------------------------------------------- the follower

test('the follower consumes one waypoint at a time', () => {
  const f = new Follower();
  f.start(
    [
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ],
    { x: 20, y: 0 },
  );
  assert.equal(f.on, true);
  assert.equal(f.left, 2);
  assert.deepEqual(f.advance(0, 0), { x: 10, y: 0 });
  assert.deepEqual(f.advance(8, 0), { x: 10, y: 0 });
  // Standing on the first mark takes it and answers the next one.
  assert.deepEqual(f.advance(10, 0), { x: 20, y: 0 });
  assert.equal(f.left, 1);
  assert.equal(f.advance(20, 0), null);
  assert.equal(f.on, false);
});

test('a route of no points ends the walk and forgets the goal', () => {
  const f = new Follower();
  f.start([], { x: 5, y: 5 });
  assert.equal(f.on, false);
  assert.equal(f.goal, null);
});

test('a second route replaces the first, and stop forgets both', () => {
  const f = new Follower();
  f.start([{ x: 10, y: 0 }], { x: 10, y: 0 });
  f.start([{ x: 0, y: 30 }], { x: 0, y: 30 });
  assert.deepEqual(f.advance(0, 0), { x: 0, y: 30 });
  f.stop();
  assert.equal(f.on, false);
  assert.equal(f.goal, null);
  assert.equal(f.left, 0);
});

// ------------------------------------------------------------- the walker

test('a tap walks the guest round a wall to the far cell', () => {
  const { walker, nav } = walkerOn(
    ['..........', '....#.....', '....#.....', '....#.....', '..........'],
    1,
    1,
  );
  const to = at(nav, 8, 3);
  assert.equal(walker.walkTo(to.x, to.y), true, 'no route was planned');
  for (let i = 0; i < 900 && walker.route.on; i++) walker.step(FRAME, new Set());
  assert.equal(walker.route.on, false, 'the walk never finished');
  assert.ok(
    Math.abs(walker.x - to.x) <= 1 && Math.abs(walker.y - to.y) <= 1,
    'ended at ' + walker.x + ',' + walker.y + ' not ' + to.x + ',' + to.y,
  );
});

test('a tap on the tile the guest stands in walks nowhere', () => {
  const { walker } = walkerOn(['....', '....'], 1, 1);
  const here = { x: walker.x, y: walker.y };
  assert.equal(walker.walkTo(here.x, here.y), true);
  walker.step(FRAME, new Set());
  assert.deepEqual({ x: walker.x, y: walker.y }, here);
  assert.equal(walker.route.on, false);
});

test('a step clamps to the waypoint and never overshoots it', () => {
  const { walker, nav } = walkerOn(['.........', '.........'], 0, 0);
  const to = at(nav, 2, 0);
  walker.walkTo(to.x, to.y);
  // One frame of a stalled tab is 100 ms and 20 px; the last frame of the walk
  // must be the gap and not the step, or the guest lands past the mark.
  for (let i = 0; i < 40 && walker.route.on; i++) walker.step(100, new Set());
  assert.equal(walker.x, to.x, 'the walk overshot its mark');
  assert.equal(walker.y, to.y);
});

test('a held key drops the route, so the hand beats the tap', () => {
  const { walker, nav } = walkerOn(['.....', '.....'], 0, 0);
  walker.walkTo(at(nav, 4, 0).x, at(nav, 4, 0).y);
  assert.equal(walker.route.on, true);
  walker.step(FRAME, new Set(['ArrowDown']));
  assert.equal(walker.route.on, false, 'the route survived a key');
  assert.ok(walker.y > at(nav, 0, 0).y, 'the key did not walk');
});

test('a shove off the line is re-planned from where the body really is', () => {
  // A route down and round one wall, walked until the only waypoint left is the
  // goal, then the guest is put back at the start: the stale waypoint is now in
  // its own row with the wall between, so the walker would push at the wall with
  // no second axis to slide on, for ever. Only a plan drawn from the body's real
  // cell gets it there, and that is what the three stalled frames are for.
  const { walker, nav } = walkerOn(['...#...', '.......'], 0, 0);
  const to = at(nav, 6, 0);
  assert.equal(walker.walkTo(to.x, to.y), true);
  // Walk until the follower is on the last waypoint, the goal itself.
  for (let i = 0; i < 200 && walker.route.left > 1; i++) walker.step(FRAME, new Set());
  assert.equal(walker.route.left, 1, 'the route never reached its last waypoint');
  assert.deepEqual(walker.route.at(), to);
  // Back to the start, on the far side of the wall from the waypoint.
  walker.x = at(nav, 0, 0).x;
  walker.y = at(nav, 0, 0).y;
  for (let i = 0; i < 1500 && walker.route.on; i++) walker.step(FRAME, new Set());
  assert.equal(walker.route.on, false, 'the walk never finished after the shove');
  assert.ok(
    Math.abs(walker.x - to.x) <= 1 && Math.abs(walker.y - to.y) <= 1,
    'ended at ' + walker.x + ',' + walker.y,
  );
});

test('a route that can not start leaves the walker standing still', () => {
  const { walker, nav } = walkerOn(['..#..', '..#..', '..#..'], 0, 0);
  const here = { x: walker.x, y: walker.y };
  assert.equal(walker.walkTo(at(nav, 4, 0).x, at(nav, 4, 0).y), false);
  walker.step(FRAME, new Set());
  assert.deepEqual({ x: walker.x, y: walker.y }, here);
  assert.equal(walker.moving, false);
});

test('a scripted move and a tap do not fight: each replaces the other', () => {
  const { walker, nav } = walkerOn(['.........', '.........'], 0, 0);
  walker.moveTo(at(nav, 1, 0).x, at(nav, 1, 0).y, 200);
  assert.ok(walker.goalAt, 'a goal was not set');
  walker.walkTo(at(nav, 4, 0).x, at(nav, 4, 0).y);
  assert.equal(walker.goalAt, null, 'a tap left the script goal in place');
  assert.equal(walker.route.on, true);
  // And a script's ask drops the tap's route, for the same reason.
  walker.moveTo(at(nav, 2, 1).x, at(nav, 2, 1).y, 200);
  assert.equal(walker.route.on, false, 'a script goal left the tap route in place');
  assert.ok(walker.goalAt, 'the goal was not set');
});
