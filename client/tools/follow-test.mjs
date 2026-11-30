/* Following another guest (issue #18) without a browser.
 *
 * The feature is one walker re-routed toward the place another guest is drawn at,
 * on a budget, and stopped a short distance away. What is driven here is the real
 * `Follow` over the real `Walker` and the real eight direction router, so a route
 * that this test walks is a route the page walks: the collision, the corner rule
 * and the way a waypoint is taken are `path.ts`'s and `world.ts`'s, not a copy of
 * them.
 *
 * The four things the issue names, and the shape of a follow that the rest of the
 * page leans on:
 *   - a follow of yourself is refused, and so is a follow of nobody;
 *   - a following walker keeps closing on a guest that walks, and never stands
 *     inside them: the route is cut at the gap, and the cut is walked;
 *   - a guest that stops is followed to the gap and then left alone, with the
 *     search run once and not on every tick (the budget);
 *   - a guest that leaves the room, a guest behind a wall, and a guest a whole map
 *     away each end the follow cleanly: no route left running, no walker left
 *     moving, and no throw;
 *   - a hand on the keys and a place a script asked for both win, and the follow
 *     ends rather than fighting them;
 *   - a page that follows nobody does nothing at all: `none`, no plan, no route.
 *
 * Nothing here checks audio, because there is nothing to check: the follow never
 * touches the media, and the conversation set is the proximity rule's, judged on
 * the places of the frames.
 *
 *   node client/tools/follow-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-'));

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's business: the checks
    // have already run.
  }
});

// The page's storage, because `world.ts` reaches for it through `prefs.ts`.
const disk = new Map();
const shim = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: (key) => disk.delete(key),
  key: () => null,
  length: 0,
};
globalThis.window = globalThis;
globalThis.window.localStorage = shim;
Object.defineProperty(globalThis, 'localStorage', { value: shim, configurable: true });
globalThis.document = {
  createElement: () => ({ style: {}, classList: { add() {}, remove() {}, toggle() {} } }),
  visibilityState: 'visible',
  addEventListener: () => {},
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};

// The two modules the follow spans, bundled the way the page bundles them.
const build = (entry, name) => {
  const out = path.join(dir, name);
  execFileSync(
    path.join(clientDir, 'node_modules/.bin/esbuild'),
    [
      path.join(clientDir, 'src', entry),
      '--bundle',
      '--format=esm',
      '--log-level=error',
      '--outfile=' + out,
    ],
    { stdio: 'inherit' },
  );
  return import('file://' + out);
};

const followMod = await build('room/follow.ts', 'follow.mjs');
const worldMod = await build('room/world.ts', 'world.mjs');
const { Follow, FOLLOW_GAP_PX, FOLLOW_MAX_PX, FOLLOW_REPLAN_MS, FOLLOW_SLACK_PX, stopShort } =
  followMod;
const { Walker, buildNav } = worldMod;

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the map
// A 32 px grid, the tile of every map this tree ships, with walls written as
// rows of text: '#' is a cell no body fits in.
const CELL = 32;
const FOOT = 4;
const COLS = 24;
const ROWS = 10;

function mapFrom(rows) {
  const fit = new Uint8Array(COLS * ROWS);
  for (let cy = 0; cy < ROWS; cy++) {
    for (let cx = 0; cx < COLS; cx++) {
      const ch = cy < rows.length && cx < rows[cy].length ? rows[cy][cx] : '.';
      fit[cy * COLS + cx] = ch === '#' ? 0 : 1;
    }
  }
  const nav = buildNav({ cols: COLS, rows: ROWS, tileW: CELL, tileH: CELL, fit, foot: FOOT });
  const blocked = (x, y) => {
    const cx = Math.floor(x / CELL);
    const cy = Math.floor(y / CELL);
    if (cx < 0 || cy < 0 || cx >= COLS || cy >= ROWS) return true;
    return fit[cy * COLS + cx] === 0;
  };
  nav.fits = (x, y) => !blocked(x, y);
  const world = {
    widthPx: COLS * CELL,
    heightPx: ROWS * CELL,
    tiles: [],
    above: null,
    anim: null,
    nav,
    collision: blocked,
  };
  return { nav, world, blocked };
}

// aimOf is the map point of one cell: the middle across and the foot line, which
// is where the loader fills the grid and so where every route leads.
const aimOf = (cx, cy) => ({ x: cx * CELL + CELL / 2, y: cy * CELL + CELL / 2 + FOOT });

const open = mapFrom([]);

// REACH is the radius the pair rule reports for two guests with no area between
// them: open ground, where only the bubble decides. `follow.ts` never works this
// out — it is handed the number, exactly as `roomworld.ts` hands it the one
// `proximity.ts` `reachOf` kept from the judgement — so this file names the bubble
// once, where a caller would stand, and the follow reads it.
const REACH = 96;

// step drives one world tick at a fifth of a second: the walker first, at the
// walk's own sub-steps, then the follow, which is the order `roomworld.ts` uses
// and the only order that can not plan a route from a stale place.
function stepAt(f, walker, nav, now, target, self, held = false, reach = REACH) {
  // The walker's own step, in 16 ms frames, for the fifth of a second the tick
  // stands for: the walk is what it always is, and the follow only steers it.
  for (let i = 0; i < 12; i++) walker.step(16, new Set());
  return f.tick(now, target, { x: walker.x, y: walker.y }, walker, nav, held, reach).step;
}

// ---- (a) stopShort cuts the route at the gap and never sends a walker inside it
{
  const target = { x: 300, y: 100 };
  const route = [
    { x: 200, y: 100 },
    { x: 300, y: 100 },
  ];
  const cut = stopShort({ x: 100, y: 100 }, route, target, FOLLOW_GAP_PX);
  const last = cut[cut.length - 1];
  const gap = Math.hypot(last.x - target.x, last.y - target.y);
  check('the cut stops outside the gap', gap >= FOLLOW_GAP_PX - 1e-6, { gap });
  check('the cut is a fraction off the gap and not past it', gap < FOLLOW_GAP_PX + 1e-3, { gap });
  check('the cut keeps the waypoints before it', cut.length === 2 && cut[0].x === 200, cut);
  // A route that already ends outside the gap is left alone: a guest that never
  // came inside the gap is walked all the way, and no point is invented.
  const far = stopShort({ x: 100, y: 100 }, [{ x: 200, y: 100 }], target, FOLLOW_GAP_PX);
  check(
    'a route that ends outside the gap is kept whole',
    far.length === 1 && far[0].x === 200,
    far,
  );
  // A walker already inside the gap is told to stand: there is nothing left to
  // walk that would not be a step into the guest.
  const inside = stopShort({ x: 290, y: 100 }, route, target, FOLLOW_GAP_PX);
  check('a walker already inside the gap walks nowhere', inside.length === 0, inside);
  // The route's first waypoint can be inside the gap already — one tile behind a
  // still guest is exactly that — and the walker still walks, to the cut between
  // where it stands and that waypoint.
  const near = stopShort({ x: 250, y: 100 }, [route[1]], target, FOLLOW_GAP_PX);
  check(
    'a route whose first waypoint is inside the gap is walked to the cut',
    near.length === 1,
    near,
  );
  if (near.length === 1) {
    const at = Math.hypot(near[0].x - target.x, near[0].y - target.y);
    check('and that cut stands at the gap', Math.abs(at - FOLLOW_GAP_PX) < 1e-3, { at });
  }
}

// ---- (b) a follow of yourself, or of nobody, is refused
{
  const f = new Follow();
  check('a follow of self is refused', f.start('self', 'abc123abc123') === false && f.on === false);
  check('a follow of the own id is refused', f.start('abc123abc123', 'abc123abc123') === false);
  check(
    'a follow of nothing is refused',
    f.start('', 'self') === false && f.start(null, 'self') === false,
  );
  check('a follow of a guest is kept', f.start('abc123abc123', 'self') === true && f.on === true);
  check('a follow of a guest has planned nothing yet', f.plans === 0);
}

// ---- (c) a page that follows nobody does nothing at all
{
  const f = new Follow();
  const walker = new Walker(open.world, aimOf(2, 5));
  const before = { x: walker.x, y: walker.y };
  const out = f.tick(1000, aimOf(20, 5), before, walker, open.nav, false, REACH).step;
  check('a page with no follow answers none', out === 'none', out);
  check('a page with no follow plans nothing', f.plans === 0);
  check('a page with no follow routes nothing', walker.route.on === false);
  check('a page with no follow moves nobody', walker.x === before.x && walker.y === before.y);
}

// ---- (d) a following walker keeps closing on a guest that walks
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  check('the follow starts', f.start('aaaaaaaaaaaa', 'self'));
  let now = 1000;
  // The followed guest starts a few cells east and then walks east one tile every
  // 400 ms, twice the tick, so the follower has a moving place to aim at and the
  // tile skip does not hide the re-plan: it changes cell every other tick.
  let target = aimOf(6, 5);
  let inside = 0;
  let everOn = false;
  let everMoved = false;
  for (let i = 0; i < 40; i++) {
    if (i > 0 && i % 2 === 0 && target.x < aimOf(20, 5).x)
      target = { x: target.x + CELL, y: target.y };
    now += 200;
    const out = stepAt(f, walker, nav, now, target, { x: walker.x, y: walker.y });
    if (walker.route.on) everOn = true;
    if (walker.moving) everMoved = true;
    const gap = Math.hypot(walker.x - target.x, walker.y - target.y);
    // The walker lands on a cut at the gap; the slack is the only tolerance a cut
    // point on a line between two cells can need.
    if (gap < FOLLOW_GAP_PX - 2) inside++;
    void out;
  }
  check('the follower never stands inside the guest', inside === 0, { inside });
  check('the follower closed on the guest', Math.abs(walker.x - target.x) < 2 * CELL, {
    x: walker.x,
    target: target.x,
  });
  // The budget: 40 ticks of a fifth of a second is 8 s, and no more than one plan
  // per FOLLOW_REPLAN_MS of them can have run.
  const cap = Math.ceil((now - 1000) / FOLLOW_REPLAN_MS) + 1;
  check('the plans are held to the budget', f.plans <= cap, { plans: f.plans, cap });
  check('the budget planned more than once', f.plans > 1, f.plans);
  check('a walking follow went on a route', everOn === true);
  check('a walking follow moved the walker', everMoved === true);
}

// ---- (e) a guest that stops is followed to the gap, planned once, and left alone
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  const target = aimOf(14, 5);
  f.start('bbbbbbbbbbbb', 'self');
  let now = 1000;
  // Walk until the follower is beside the guest and standing.
  let settledAt = -1;
  for (let i = 0; i < 60 && settledAt < 0; i++) {
    now += 200;
    const out = stepAt(f, walker, nav, now, target, { x: walker.x, y: walker.y });
    const gap = Math.hypot(walker.x - target.x, walker.y - target.y);
    if (out === 'waiting' && gap <= FOLLOW_GAP_PX + FOLLOW_SLACK_PX && !walker.route.on)
      settledAt = i;
  }
  check('the follower stops beside a still guest', settledAt >= 0, { x: walker.x, y: walker.y });
  const plansWhenSettled = f.plans;
  const place = { x: walker.x, y: walker.y };
  // Twenty more ticks of a guest standing still: the skip is what keeps the
  // search off, and a still follower is not even `moving`.
  for (let i = 0; i < 20; i++) {
    now += 200;
    stepAt(f, walker, nav, now, target, { x: walker.x, y: walker.y });
  }
  check('a still follow plans nothing more', f.plans === plansWhenSettled, {
    before: plansWhenSettled,
    after: f.plans,
  });
  check('a still follow does not walk', walker.moving === false);
  check(
    'a still follow does not drift',
    Math.abs(walker.x - place.x) < 1e-6 && Math.abs(walker.y - place.y) < 1e-6,
  );
  const gap = Math.hypot(walker.x - target.x, walker.y - target.y);
  check('a still follow stands outside the gap', gap >= FOLLOW_GAP_PX - 2, { gap });
  check('a still follow is not inside the guest', gap > 16, { gap });
}

// ---- (f) a guest that leaves the room ends the follow, and stops the walk
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  f.start('cccccccccccc', 'self');
  let now = 1000;
  stepAt(f, walker, nav, now, aimOf(16, 5), { x: walker.x, y: walker.y });
  check('the follow is on a route before the guest goes', walker.route.on === true);
  now += 400;
  const out = stepAt(f, walker, nav, now, null, { x: walker.x, y: walker.y });
  check('a guest that left ends the follow', out === 'ended', out);
  check('a guest that left clears the follow', f.on === false);
  check('a guest that left stops the route', walker.route.on === false);
  // The next tick is a page that follows nobody: nothing walks and nothing plans.
  const plans = f.plans;
  const place = { x: walker.x, y: walker.y };
  now += 200;
  const again = stepAt(f, walker, nav, now, null, { x: walker.x, y: walker.y });
  check('a follow that ended stays ended', again === 'none');
  check('a follow that ended plans nothing', f.plans === plans);
  check(
    'a follow that ended leaves the walker still',
    walker.moving === false && walker.x === place.x,
  );
}

// ---- (g) a guest behind a wall this map has no way round ends the follow
{
  // A sealed room in the corner: the guest stands in it, the follower outside.
  const rows = [];
  for (let i = 0; i < ROWS; i++) rows.push('#'.repeat(COLS));
  // Carve two rooms and no door between them.
  for (let cy = 1; cy <= 3; cy++) {
    rows[cy] = '........' + '#'.repeat(COLS - 8);
  }
  const sealed = mapFrom(rows);
  const f = new Follow();
  const walker = new Walker(sealed.world, aimOf(2, 2));
  f.start('dddddddddddd', 'self');
  const target = aimOf(12, 2);
  const out = f.tick(
    1000,
    target,
    { x: walker.x, y: walker.y },
    walker,
    sealed.nav,
    false,
    REACH,
  ).step;
  check('a guest behind a wall ends the follow', out === 'ended', out);
  check('a guest behind a wall clears the follow', f.on === false);
  check('a guest behind a wall stops the route', walker.route.on === false);
  check('a guest behind a wall leaves nobody walking', walker.moving === false);
}

// ---- (h) a guest further away than the bound ends the follow
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  f.start('eeeeeeeeeeee', 'self');
  // A place a whole map away: past FOLLOW_MAX_PX, a chase and not a follow.
  const far = { x: world.widthPx + FOLLOW_MAX_PX, y: walker.y };
  const out = f.tick(1000, far, { x: walker.x, y: walker.y }, walker, nav, false, REACH).step;
  check('a guest past the bound ends the follow', out === 'ended', out);
  check('a guest past the bound clears the follow', f.on === false);
  check('a guest past the bound plans nothing', f.plans === 0, f.plans);
  // And a place that is not a number is read the same way, because a frame this
  // page can not judge is not a place to walk to.
  f.start('eeeeeeeeeeee', 'self');
  const nan = f.tick(
    2000,
    { x: NaN, y: 100 },
    { x: walker.x, y: walker.y },
    walker,
    nav,
    false,
    REACH,
  ).step;
  check('a place that is not a number ends the follow', nan === 'ended', nan);
}

// ---- (i) a hand on the keys wins, and the follow ends
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  f.start('ffffffffffff', 'self');
  stepAt(f, walker, nav, 1000, aimOf(16, 5), { x: walker.x, y: walker.y });
  check('the follow is on before the key', walker.route.on === true && f.on === true);
  const out = f.tick(
    1200,
    aimOf(17, 5),
    { x: walker.x, y: walker.y },
    walker,
    nav,
    true,
    REACH,
  ).step;
  check('a held key ends the follow', out === 'ended', out);
  check('a held key clears the follow', f.on === false);
}

// ---- (j) a place a script asked for wins, and a foreign route is not overwritten
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  f.start('gggggggggggg', 'self');
  walker.moveTo(aimOf(20, 2).x, aimOf(20, 2).y, 200);
  const out = f.tick(
    1000,
    aimOf(16, 5),
    { x: walker.x, y: walker.y },
    walker,
    nav,
    false,
    REACH,
  ).step;
  check("a script's place ends the follow", out === 'ended', out);
  check("a script's place clears the follow", f.on === false);
  // A tap is the same: a route this follow did not plan is the guest's own ask,
  // and a follow that overwrote it would be a walk the guest did not choose.
  const g = new Follow();
  const other = new Walker(world, aimOf(1, 5));
  g.start('gggggggggggg', 'self');
  check('a tap plans its own route', other.walkTo(aimOf(6, 8).x, aimOf(6, 8).y) === true);
  const tap = g.tick(1000, aimOf(16, 5), { x: other.x, y: other.y }, other, nav, false, REACH).step;
  check('a tap wins over a follow', tap === 'ended', tap);
  check('a tap is left on its own route', other.route.on === true);
  check('a tap clears the follow', g.on === false);
}

// ---- (k) the cadence: a plan never lands on two ticks in a row
{
  const f = new Follow();
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  f.start('hhhhhhhhhhhh', 'self');
  let now = 1000;
  let ticks = 0;
  for (let i = 0; i < 30; i++) {
    // The guest crosses one cell a tick, so the tile skip can never shrink the
    // count: every tick is a new tile and only the budget can hold a plan back.
    const target = aimOf(2 + i, 5);
    now += 200;
    ticks++;
    stepAt(f, walker, nav, now, target, { x: walker.x, y: walker.y });
  }
  // Six seconds of ticking at the world's fifth of a second: at most one plan per
  // 300 ms, and never more than there are ticks.
  const cap = Math.ceil((ticks * 200) / FOLLOW_REPLAN_MS) + 1;
  check('the budget holds through a whole walk', f.plans <= cap && f.plans <= ticks, {
    plans: f.plans,
    ticks,
    cap,
  });
  check('the budget is the cadence and not the tick', f.plans < ticks, { plans: f.plans, ticks });
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
