/* Following a guest into a map area with a small radius (issue #251).
 *
 * The bug this file was written for is a pair that looks together and cannot
 * hear each other: `FOLLOW_GAP_PX` was 36 and the follower stopped at
 * FOLLOW_GAP_PX + FOLLOW_SLACK_PX = 42 px, while a `meeting` or plain area
 * authored with `proximity: 24` routes two guests only within 24 px. The number
 * the follower parked at and the number the rule judged with were two numbers
 * nobody had compared.
 *
 * What is pinned here, in the order the fix is built:
 *
 *   the report   `proximity.ts` `judge` answers the radius it measured the pair
 *                against, `Pair.reach` — a shared area's widest radius, the
 *                bubble with no area, Infinity where no distance decides, 0 where
 *                no distance reaches — and `Proximity.reachOf` hands that same
 *                number on from the last judgement;
 *   the gap      `parkGap` lowers the ceiling to the pair's radius, `inEarshot`
 *                reads the radius back, and the follower lands *inside* the drawn
 *                area and is judged to hear the guest it followed, at every
 *                radius a map can carry — on a real walk, through the real
 *                router, from open ground into the area;
 *   the words    a follow that ends answers why (`FollowEnd`: no route, four
 *                failed plans, past FOLLOW_MAX_PX, a hand on the keys, the guest
 *                gone), and a follow standing outside the radius answers `out`,
 *                so `paintFollow` has something to say either way;
 *   the split    `follow.ts` reads no area rule of its own: it imports nothing
 *                from `proximity.ts`, and no audio or track name appears in it.
 *
 * Nothing here launches a browser and nothing here checks audio: there is nothing
 * to check, because the follow never touches the media. What it touches is where
 * the walker stands, and that is measured here on the real walker.
 *
 *   node client/tools/follow-earshot-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = path.join(clientDir, 'src');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-earshot-'));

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

// The modules the fix spans, bundled the way the page bundles them: the rule, the
// follow and the walker are the shipped ones, so a route walked here is a route
// the page walks and a judgement read here is the judgement proximity.ts makes.
const build = (entries, name) => {
  const entryFile = path.join(dir, name + '.entry.ts');
  const out = path.join(dir, name + '.mjs');
  fs.writeFileSync(
    entryFile,
    entries
      .map(([key, file]) => `export * as ${key} from ${JSON.stringify(path.join(srcDir, file))};`)
      .join('\n'),
    'utf8',
  );
  execFileSync(
    path.join(clientDir, 'node_modules/.bin/esbuild'),
    [entryFile, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
    { stdio: 'inherit' },
  );
  return import('file://' + out);
};

const followMod = await build([['follow', 'room/follow.ts']], 'follow');
const ruleMod = await build([['proximity', 'worky/proximity.ts']], 'rule');
const worldMod = await build([['world', 'room/world.ts']], 'world');

const { Follow, FOLLOW_GAP_PX, FOLLOW_MAX_PX, FOLLOW_SLACK_PX, inEarshot, parkGap, stopShort } =
  followMod.follow;
const { Proximity, BUBBLE, judge } = ruleMod.proximity;
const { Walker, buildNav } = worldMod.world;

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

// step drives one world tick at a fifth of a second: the walker first, at the
// walk's own sub-steps, then the follow, which is the order `roomworld.ts` uses
// and the only order that can not plan a route from a stale place. `reach` is the
// number the pair rule answers, handed in the way the tick hands it in.
function stepAt(f, walker, nav, now, target, reach, held = false) {
  for (let i = 0; i < 12; i++) walker.step(16, new Set());
  return f.tick(now, target, { x: walker.x, y: walker.y }, walker, nav, held, reach);
}

// A guest as the tick builds one: the place, the areas that place is in with the
// radius each asks for, and the area it is over the capacity of.
const guestAt = (at, zones = [], full = '') => ({
  at: { x: at.x, y: at.y },
  zones: zones.map((one) => ({ id: one.id, kind: one.kind || '', proximity: one.proximity })),
  full,
});

// ------------------------------------------------------------------ (a) the report
// The radius the judge measured the pair against is reported by the judge, not
// derived by anybody downstream. These are the numbers the whole fix hangs on.
{
  const zone = (id, kind, proximity) => ({ id, kind, proximity });
  const alone = guestAt({ x: 100, y: 100 });
  const other = guestAt({ x: 300, y: 100 });

  const free = judge(alone, other);
  check('open ground is measured against the bubble', free.reach === BUBBLE, free);

  const shared = judge(
    guestAt({ x: 100, y: 100 }, [zone('desk', 'desk', 24)]),
    guestAt({ x: 110, y: 100 }, [zone('desk', 'desk', 24)]),
  );
  check('a shared area is measured against its own radius', shared.reach === 24, shared);
  check('and the pair inside it is routed', shared.on === true && shared.why === 'near', shared);

  const widest = judge(
    guestAt({ x: 100, y: 100 }, [zone('desk', 'desk', 24), zone('hall', '', 60)]),
    guestAt({ x: 110, y: 100 }, [zone('desk', 'desk', 24), zone('hall', '', 60)]),
  );
  check('the widest shared area is the one the pair is measured by', widest.reach === 60, widest);

  const meeting = judge(
    guestAt({ x: 100, y: 100 }, [zone('room', 'meeting', 24)]),
    guestAt({ x: 4000, y: 4000 }, [zone('room', 'meeting', 24)]),
  );
  check(
    'a meeting area is no distance at all',
    meeting.reach === Infinity && meeting.on === true,
    meeting,
  );

  const silent = judge(
    guestAt({ x: 100, y: 100 }, [zone('quiet', 'silent', 24)]),
    guestAt({ x: 104, y: 100 }, [zone('quiet', 'silent', 24)]),
  );
  check(
    'silence reaches no distance, however close the pair stands',
    silent.reach === 0 && !silent.on,
    silent,
  );

  const capped = judge(
    guestAt({ x: 100, y: 100 }, [zone('desk', 'desk', 24)], 'desk'),
    guestAt({ x: 104, y: 100 }, [zone('desk', 'desk', 24)], 'desk'),
  );
  check('a capped area reaches no distance either', capped.reach === 0 && !capped.on, capped);

  const far = judge(guestAt({ x: 100, y: 100 }, []), guestAt({ x: 900, y: 100 }, []));
  check(
    'a pair past the bubble is far, measured against the bubble',
    far.why === 'far' && far.reach === BUBBLE,
    far,
  );
}

// ------------------------------------------------------------- (b) the handover
// `Proximity.reachOf` is the one reader the tick uses, and it hands on exactly
// what the judgement it just made reported — no second computation, no guessing.
{
  const rule = new Proximity();
  const zone = { id: 'desk', kind: 'desk', proximity: 24 };
  const mine = guestAt({ x: 100, y: 100 }, [zone]);
  const them = guestAt({ x: 110, y: 100 }, [zone]);
  const ids = rule.build(
    '111111111111',
    new Map([
      ['111111111111', mine],
      ['222222222222', them],
    ]),
  );
  check('the pair is routed by build', ids.includes('222222222222'), ids);
  check(
    'reachOf answers the radius judge reported',
    rule.reachOf('222222222222') === 24,
    rule.reachOf('222222222222'),
  );
  check(
    'and the same number judge answers when asked directly',
    rule.reachOf('222222222222') === judge(mine, them).reach,
  );
  check(
    'a pair never judged is left at the look, not narrowed by guesswork',
    rule.reachOf('333333333333') === Infinity,
  );

  // A guest that steps out of the area widens the pair again on the next build:
  // the handover is the last judgement, and it moves with the guests.
  rule.build(
    '111111111111',
    new Map([
      ['111111111111', mine],
      ['222222222222', guestAt({ x: 110, y: 100 })],
    ]),
  );
  check(
    'a pair with no shared area is measured against the bubble again',
    rule.reachOf('222222222222') === BUBBLE,
  );

  rule.reset();
  check('a reset forgets the pair', rule.reachOf('222222222222') === Infinity);
}

// ------------------------------------------------------------------ (c) the gap
// `parkGap` is the whole arithmetic of the fix: the ceiling, lowered to the
// pair's own radius when the map authored one that is smaller.
{
  check('a wide pair keeps the look', parkGap(BUBBLE) === FOLLOW_GAP_PX, parkGap(BUBBLE));
  check('a meeting area keeps the look', parkGap(Infinity) === FOLLOW_GAP_PX, parkGap(Infinity));
  check('silence changes nobody', parkGap(0) === FOLLOW_GAP_PX, parkGap(0));
  check('a 24 px area parks inside 24 px', parkGap(24) === 24 - FOLLOW_SLACK_PX, parkGap(24));
  check(
    'a radius of the gap exactly parks one slack inside it',
    parkGap(FOLLOW_GAP_PX) === FOLLOW_GAP_PX - FOLLOW_SLACK_PX,
  );
  check(
    'a radius just over the gap still takes the slack off it',
    parkGap(FOLLOW_GAP_PX + 1) === FOLLOW_GAP_PX + 1 - FOLLOW_SLACK_PX,
    parkGap(FOLLOW_GAP_PX + 1),
  );
  check(
    'and a radius two slacks over the gap is the gap',
    parkGap(FOLLOW_GAP_PX + FOLLOW_SLACK_PX) === FOLLOW_GAP_PX,
  );
  check('a radius under the slack parks as close as a body can', parkGap(4) === 0, parkGap(4));
  check('and never below nothing', parkGap(-1) === FOLLOW_GAP_PX && parkGap(NaN) === FOLLOW_GAP_PX);

  check('a follower at the gap of a 24 px area is in earshot', inEarshot(18, 24) === true);
  check('a follower at the old 42 px is not', inEarshot(42, 24) === false);
  check('the boundary counts as inside', inEarshot(24, 24) === true);
  check('silence has no earshot at any distance', inEarshot(0, 0) === false);
  check('a meeting area is in earshot at any distance', inEarshot(900, Infinity) === true);

  // The cut the walk takes lands on the gap it was given, so the gap handed to
  // `stopShort` is the same number `parkGap` answered: a 24 px area is cut at 18
  // and not at the old 36.
  const target = { x: 300, y: 100 };
  const route = [
    { x: 200, y: 100 },
    { x: 300, y: 100 },
  ];
  const cut = stopShort({ x: 100, y: 100 }, route, target, parkGap(24));
  const last = cut[cut.length - 1];
  const gap = Math.hypot(last.x - target.x, last.y - target.y);
  check('the cut of a 24 px pair lands inside 24 px', gap >= parkGap(24) - 1e-6 && gap < 24, {
    gap,
  });
  check(
    'and the pair is judged to hear each other there',
    judge(
      guestAt({ x: target.x - gap, y: target.y }, [{ id: 'desk', kind: 'desk', proximity: 24 }]),
      guestAt(target, [{ id: 'desk', kind: 'desk', proximity: 24 }]),
    ).on === true,
  );
}

// ------------------------------------------- (d) the walk, from open ground in
// The point of the fix, walked: a follower starts six tiles away in no area, the
// guest stands in a small area, and the follower has to stop *inside* it and be
// judged to hear the guest. The radius is the judge's own, re-read every tick
// from the pair's places, exactly as the page does it.
{
  const ZONE = { x: 13 * CELL, y: 4 * CELL, w: 4 * CELL, h: 2 * CELL };
  const inZone = (p) =>
    p.x >= ZONE.x && p.x < ZONE.x + ZONE.w && p.y >= ZONE.y && p.y < ZONE.y + ZONE.h;
  const guest = (at, reach) =>
    guestAt(at, inZone(at) ? [{ id: 'desk', kind: 'desk', proximity: reach }] : []);
  // What the page reads: the reach the judge answered for the two places. It is
  // asked here the same way `tickFollow` reads `reachOf`, so the number the
  // follow is given is the rule's and not this test's.
  const reachAt = (self, target, radius) => judge(guest(self, radius), guest(target, radius)).reach;

  for (const radius of [24, 20, 12, 8]) {
    const { nav, world } = open;
    const walker = new Walker(world, aimOf(1, 5));
    const f = new Follow();
    const target = aimOf(15, 5);
    let now = 1000;
    let settled = null;
    f.start('aaaaaaaaaaaa', 'self');
    // The follower is settled when it stands still *inside* the pair's earshot:
    // the tick that first parks it at the ceiling is a tick it is still outside a
    // narrow area, and `bounds` counts how long it took to get the rest of the way.
    let bounds = 0;
    let entered = 0;
    for (let i = 0; i < 80 && !settled; i++) {
      now += 200;
      const self = { x: walker.x, y: walker.y };
      const out = stepAt(f, walker, nav, now, target, reachAt(self, target, radius));
      if (!entered && Math.hypot(walker.x - target.x, walker.y - target.y) <= radius) entered = i;
      if (out.step === 'waiting' && !walker.route.on && !out.out) {
        settled = { x: walker.x, y: walker.y };
        bounds = i;
      }
    }
    const gap = settled ? Math.hypot(settled.x - target.x, settled.y - target.y) : Infinity;
    check('a follower reaches a guest in a ' + radius + ' px area', !!settled, {
      x: walker.x,
      y: walker.y,
    });
    check('and stands inside that area, at ' + radius + ' px or closer', gap <= radius, {
      gap,
      radius,
    });
    check('within a tick or two of entering it', bounds - entered <= 2, { bounds, entered });
    check(
      'and is judged to hear them where it stands (' + radius + ' px)',
      judge(guest(settled || { x: 0, y: 0 }, radius), guest(target, radius)).on === true,
      { gap },
    );
    check(
      'and the note line has no out-of-earshot word to say (' + radius + ' px)',
      f.out === false,
      { out: f.out },
    );
    check(
      'and the gap it settled on is the pair\u2019s (' + radius + ' px)',
      f.stopGap === parkGap(radius),
      { stopGap: f.stopGap, want: parkGap(radius) },
    );
    // A still follower plans nothing more: the tighter gap is not a re-plan loop.
    const plans = f.plans;
    const at = { x: walker.x, y: walker.y };
    for (let i = 0; i < 20; i++) {
      now += 200;
      const self = { x: walker.x, y: walker.y };
      stepAt(f, walker, nav, now, target, reachAt(self, target, radius));
    }
    check(
      'a still follower in a narrow area does not churn (' + radius + ' px)',
      f.plans === plans,
      { before: plans, after: f.plans },
    );
    check(
      'and does not drift (' + radius + ' px)',
      Math.abs(walker.x - at.x) < 1e-6 && Math.abs(walker.y - at.y) < 1e-6,
    );
  }

  // The old behaviour, spelled out once as the bug: the ceiling alone is out of
  // earshot of a 24 px area, and that is what the fix must not do.
  const target = aimOf(15, 5);
  const parked = { x: target.x - (FOLLOW_GAP_PX + FOLLOW_SLACK_PX), y: target.y };
  check(
    'the old 42 px park is outside a 24 px area',
    judge(guest(parked, 24), guest(target, 24)).on === false,
  );
  check(
    'and the fixed park is the one that hears',
    judge(guest({ x: target.x - parkGap(24), y: target.y }, 24), guest(target, 24)).on === true,
  );
}

// --------------------------------------- (e) a follow standing out of earshot says so
// A radius smaller than two bodies standing apart cannot be served by any walk:
// the follower does the best it can and the answer says it is still out. A pair in
// a silent area is the same story for a different reason — no distance reaches it
// — and both are a sentence on the note line and not a mystery.
{
  const { nav, world } = open;
  const walker = new Walker(world, aimOf(1, 5));
  const f = new Follow();
  f.start('bbbbbbbbbbbb', 'self');
  const target = aimOf(4, 5);
  // A 4 px area: narrower than a body, so every place the follower can stand in
  // its own cell is out of it.
  const out = stepAt(f, walker, nav, 1000, target, 4);
  check(
    'a follow into an area no body fits in still walks',
    out.step === 'walking' || out.step === 'waiting',
    out.step,
  );
  check('and admits it is standing out of earshot', f.out === true, {
    out: f.out,
    park: f.stopGap,
  });

  // Silence: no distance reaches the pair, so `inEarshot` is false however close
  // the follower gets, and the follow keeps its ordinary gap rather than hugging.
  const quiet = new Follow();
  const qw = new Walker(world, aimOf(1, 5));
  quiet.start('cccccccccccc', 'self');
  const quietOut = stepAt(quiet, qw, nav, 1000, aimOf(14, 5), 0);
  check('a silent pair keeps the ordinary gap', quiet.stopGap === FOLLOW_GAP_PX, quiet.stopGap);
  check('and says it is out of earshot rather than pretending', quietOut.out === true, quietOut);

  // The same pair once it steps into a meeting area: no distance decides, so the
  // follower is in earshot wherever it stands and the note says nothing.
  const room = new Follow();
  const rw = new Walker(world, aimOf(1, 5));
  room.start('dddddddddddd', 'self');
  const roomOut = stepAt(room, rw, nav, 1000, aimOf(14, 5), Infinity);
  check('a meeting pair keeps the look', room.stopGap === FOLLOW_GAP_PX);
  check('and is in earshot wherever it stands', roomOut.out === false, roomOut);
}

// ------------------------------------------------------- (f) a follow that ends says why
// Every way a follow ends, on the tick that ends it: the word is non-empty, and
// the follow is over. `paintFollow` turns each word into one sentence.
{
  const { nav, world } = open;

  // A hand on the keys.
  {
    const f = new Follow();
    const walker = new Walker(world, aimOf(1, 5));
    f.start('eeeeeeeeeeee', 'self');
    stepAt(f, walker, nav, 1000, aimOf(16, 5), BUBBLE);
    const out = f.tick(1200, aimOf(17, 5), { x: walker.x, y: walker.y }, walker, nav, true, BUBBLE);
    check(
      'a hand on the keys ends the follow and says so',
      out.step === 'ended' && out.end === 'hand',
      out,
    );
    check('and the word outlives the tick that wrote it', f.end === 'hand' && f.on === false);
  }

  // Past FOLLOW_MAX_PX.
  {
    const f = new Follow();
    const walker = new Walker(world, aimOf(1, 5));
    f.start('ffffffffffff', 'self');
    const far = { x: world.widthPx + FOLLOW_MAX_PX, y: walker.y };
    const out = f.tick(1000, far, { x: walker.x, y: walker.y }, walker, nav, false, BUBBLE);
    check('a guest past the bound ends the follow and says so', out.end === 'reach', out);
    check('and the pair is out of earshot by definition', out.out === true, out);
  }

  // The guest gone: no drawing of them any more.
  {
    const f = new Follow();
    const walker = new Walker(world, aimOf(1, 5));
    f.start('gggggggggggg', 'self');
    stepAt(f, walker, nav, 1000, aimOf(16, 5), BUBBLE);
    const out = f.tick(1400, null, { x: walker.x, y: walker.y }, walker, nav, false, BUBBLE);
    check('a guest that left ends the follow and says so', out.end === 'beyond', out);
    check('and nothing is left walking', walker.route.on === false && walker.moving === false);
  }

  // No route at all: a room walled off end to end, with the guest standing in it.
  {
    const rows = [];
    for (let i = 0; i < ROWS; i++) rows.push('.'.repeat(8) + '#'.repeat(COLS - 8));
    // ... and a floor behind the wall, so the guest's own cell is a place a body
    // fits in and the end is "no way through" rather than "nothing to stand on".
    for (let cy = 1; cy <= 3; cy++) rows[cy] = '.'.repeat(8) + '#' + '.'.repeat(COLS - 9);
    const sealed = mapFrom(rows);
    const f = new Follow();
    const walker = new Walker(sealed.world, aimOf(2, 2));
    f.start('hhhhhhhhhhhh', 'self');
    const out = f.tick(
      1000,
      aimOf(12, 2),
      { x: walker.x, y: walker.y },
      walker,
      sealed.nav,
      false,
      BUBBLE,
    );
    check('a guest behind a wall ends the follow and says so', out.end === 'blocked', out);
  }

  // A guest drawn in a cell no body fits in: there is no place to stand beside
  // them, which is a different word from a wall in the way.
  {
    const rows = [];
    for (let i = 0; i < ROWS; i++) rows.push('.'.repeat(8) + '#'.repeat(COLS - 8));
    const sealed = mapFrom(rows);
    const f = new Follow();
    const walker = new Walker(sealed.world, aimOf(2, 2));
    f.start('nnnnnnnnnnnn', 'self');
    const out = f.tick(
      1000,
      aimOf(12, 2),
      { x: walker.x, y: walker.y },
      walker,
      sealed.nav,
      false,
      BUBBLE,
    );
    check('a guest standing in a wall ends the follow and says so', out.end === 'refused', out);
  }

  // A place a script asked for, and a walk of the guest's own.
  {
    const f = new Follow();
    const walker = new Walker(world, aimOf(1, 5));
    f.start('iiiiiiiiiiii', 'self');
    walker.moveTo(aimOf(20, 2).x, aimOf(20, 2).y, 200);
    const out = f.tick(
      1000,
      aimOf(16, 5),
      { x: walker.x, y: walker.y },
      walker,
      nav,
      false,
      BUBBLE,
    );
    check("a script's place ends the follow and says so", out.end === 'foreign', out);
  }

  // A route this follow did not plan: the tap wins, and the follow says so.
  {
    const f = new Follow();
    const walker = new Walker(world, aimOf(1, 5));
    f.start('jjjjjjjjjjjj', 'self');
    walker.walkTo(aimOf(6, 8).x, aimOf(6, 8).y);
    const out = f.tick(
      1000,
      aimOf(16, 5),
      { x: walker.x, y: walker.y },
      walker,
      nav,
      false,
      BUBBLE,
    );
    check('a tap wins over the follow and the follow says so', out.end === 'foreign', out);
    check('and the tap keeps its route', walker.route.on === true);
  }

  // Four failed plans: a cut the walk can never reach. The follower stands still
  // while the guest stays on one tile, and the fifth plan gives up — with a word.
  {
    const f = new Follow();
    // A walker that never moves at all: the four failed plans are the subject, so
    // everything about the walk is a stand-in and only the follow is real.
    const still = {
      get x() {
        return 16;
      },
      get y() {
        return 16;
      },
      route: { on: false, goal: null, start() {}, stop() {} },
      goalAt: null,
      stop() {},
    };
    f.start('kkkkkkkkkkkk', 'self');
    let out = null;
    // A guest in a free cell of the open map, out of the stuck walker's reach.
    for (let i = 0; i < 8 && (!out || out.step !== 'ended'); i++) {
      out = f.tick(1000 + i * 400, aimOf(10, 5), { x: 16, y: 16 }, still, nav, false, BUBBLE);
    }
    check(
      'four failed plans end the follow and say so',
      out && out.step === 'ended' && out.end === 'far',
      out,
    );
  }

  // A follow that has not ended carries no end word, so paintFollow paints the
  // follow and not a stale sentence.
  {
    const f = new Follow();
    const walker = new Walker(world, aimOf(1, 5));
    f.start('llllllllllll', 'self');
    const out = stepAt(f, walker, nav, 1000, aimOf(16, 5), BUBBLE);
    check('a follow that is on has no end word', out.end === '' && f.end === '', out);
  }
}

// ------------------------------------------------------------ (g) the split holds
// The follow may only choose where to stand: it reads the radius as a number and
// never works the rule out, and it touches no audio. Both are greppable facts and
// both are the two mistakes this issue was careful not to make.
{
  const followText = fs.readFileSync(path.join(srcDir, 'room/follow.ts'), 'utf8');
  const imports = [...followText.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  // The tree is grouped into directories, so the assertion is about the modules a
  // specifier names, not the relative path that reaches them: follow may import
  // the router (path.ts) and the two primitives, and nothing of the rule.
  const named = imports.map((one) => one.split('/').pop());
  check(
    'follow.ts imports the router and nothing of the rule',
    named.every((one) => ['path.js', 'util.js', 'state.js'].includes(one)),
    { imports },
  );
  check('follow.ts does not import proximity.ts', !named.includes('proximity.js'), { imports });
  // The prose may name the rule it reads from; the code may not spell it. What is
  // checked is the part below the header comment, so a sentence about
  // `proximity.ts` is not a finding and a re-derived area rule would be.
  const followCode = followText.slice(followText.indexOf('*/') + 2);
  check(
    'follow.ts names no area rule of its own',
    !/\bpairReach\b|sharedAreas|BUBBLE|\bproximity\b(?!\.ts)/.test(
      followCode.replace(/\/\/.*$/gm, ''),
    ),
    {
      hit: (
        followCode
          .replace(/\/\/.*$/gm, '')
          .match(/\bpairReach\b|sharedAreas|BUBBLE|\bproximity\b(?!\.ts)/) || []
      ).slice(0, 3),
    },
  );
  check(
    'follow.ts reads no track and routes no audio',
    !/disableTrack|replaceTrack|RTCPeer|attach\(|\bsender\b/i.test(followText),
  );

  const ruleText = fs.readFileSync(path.join(srcDir, 'worky/proximity.ts'), 'utf8');
  check(
    'the rule reports the radius rather than letting a reader derive it',
    /reach:\s*reach\.talk/.test(ruleText) && /reachOf\(/.test(ruleText),
  );
  check(
    'and it is reported on every arm of the judge',
    (ruleText.match(/return \{[^}]*reach:/g) || []).length >= 6,
    {
      arms: (ruleText.match(/return \{[^}]*reach:/g) || []).length,
    },
  );
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
