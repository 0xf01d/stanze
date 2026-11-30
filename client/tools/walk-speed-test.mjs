/* A diagonal walk is the same speed as a straight one, and that is a decision.
 *
 * docs/WORLD_CONTRACT.md §3 settles it: `Walker.step` divides both axes by
 * `Math.hypot(dx, dy)`, so a diagonal covers the same px/s as a straight line.
 * WorkAdventure does not normalise — it sets one velocity on each axis — so a
 * WA diagonal is sqrt(2) times faster than a WA straight line
 * (docs/WA_PORT_NOTES.md §4). A reader of the gap table therefore sees our
 * normalisation as a missing port and "fixes" it, and the walk quietly changes
 * under every guest. This test is what refuses that: it drives the real
 * `Walker.step` out of the client's own bundle, measures what it did, and fails
 * on any change of the ratio — so matching WA later is one deliberate edit in
 * `world.ts` plus the paragraph in the contract, never a drive-by.
 *
 * The walk is measured, never asserted from the source text: a step that is
 * normalised by another name still passes, and only a step that is actually
 * faster on the diagonal fails. Nothing here touches the keystroke handling or
 * the facing, so a change to `KEYS` or the walk cycle is none of its business.
 *
 *   node client/tools/walk-speed-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const entry = path.join(clientDir, 'src/room/world.ts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walkspeed-'));
const bundle = path.join(dir, 'world.mjs');

// esbuild is the client's own devDependency: the code under test is bundled by
// the bundler the page ships with, out of the source that ships.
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
    // measurements have already been made.
  }
});

// The client reads its stored preferences through `window.localStorage`. A
// headless run has no window, and the rebindable-keys work made the walker's
// binding read storage on its first step, so the one global it touches gets an
// empty store here. This is the page's own shape, not a stub of the code under
// test: an empty binding is what a first visit has.
globalThis.window = { localStorage: { getItem: () => null, setItem: () => {} } };

const { Walker, WALK_SPEED } = await import(pathToFileURL(bundle).href);

// One second of held keys, stepped the way the page steps: a frame at a time.
// The step clamps its own dt to 100 ms, so the walk is fed in 100 ms slices,
// which is what a 60 Hz page effectively does over the same second.
const SECOND = 1000;

// A map with no wall anywhere, or one wall: `block` decides which point is
// inside it, and every other point is free.
const open = { collision: () => false };
const wallAtX = (x) => ({ collision: (px) => px >= x });

function walked(keys, { ms = SECOND, world = open } = {}) {
  const walker = new Walker(world, { x: 0, y: 0 });
  const held = new Set(keys);
  let left = ms;
  while (left > 0) {
    const dt = Math.min(100, left);
    walker.step(dt, held);
    left -= dt;
  }
  return { x: walker.x, y: walker.y, len: Math.hypot(walker.x, walker.y) };
}

// A path of this many pixels in a second is this many px/s. It is written out
// because a failure should say the speed, not a coordinate.
const pxPerSecond = (px, ms = SECOND) => (px * 1000) / ms;

// Floating point at 1e-9 px: the assertion is about a ratio, not about the
// twenty-third bit of a hundredth.
const same = 1e-9;

test('a straight walk covers WALK_SPEED px/s', () => {
  const right = walked(['d']);
  assert.equal(right.y, 0);
  assert.ok(
    Math.abs(pxPerSecond(right.x) - WALK_SPEED) < same,
    'right walked ' + pxPerSecond(right.x) + ' px/s, expected ' + WALK_SPEED,
  );
  // Up is negative y, and the magnitude is the same: no direction is faster.
  const up = walked(['w']);
  assert.equal(up.x, 0);
  assert.ok(
    Math.abs(pxPerSecond(-up.y) - WALK_SPEED) < same,
    'up walked ' + pxPerSecond(-up.y) + ' px/s, expected ' + WALK_SPEED,
  );
});

test('a diagonal walk covers WALK_SPEED px/s of path, not sqrt(2) times it', () => {
  const straight = walked(['d']);
  const diagonal = walked(['d', 's']);
  assert.ok(
    Math.abs(pxPerSecond(diagonal.len) - WALK_SPEED) < same,
    'diagonal path is ' + pxPerSecond(diagonal.len) + ' px/s, expected ' + WALK_SPEED,
  );
  // This is the line that fails if the normalisation is dropped: WA's own step
  // would put 1.414 x WALK_SPEED through the same second.
  assert.ok(
    diagonal.len <= straight.len + same,
    'diagonal travelled ' + diagonal.len + ' px against ' + straight.len + ' px straight',
  );
});

test('a diagonal puts WALK_SPEED/sqrt(2) on each axis', () => {
  const diagonal = walked(['d', 's']);
  const perAxis = pxPerSecond(diagonal.x);
  assert.ok(
    Math.abs(perAxis - WALK_SPEED / Math.SQRT2) < same,
    'each axis advanced ' + perAxis + ' px/s, expected ' + WALK_SPEED / Math.SQRT2,
  );
  // The two axes are equal, which is what makes the path a 45 degree line.
  assert.ok(
    Math.abs(diagonal.x - diagonal.y) < same,
    'axes differ: ' + diagonal.x + ' vs ' + diagonal.y,
  );
});

test('the four diagonals are the same speed', () => {
  const pairs = [
    ['d', 's'],
    ['a', 's'],
    ['a', 'w'],
    ['d', 'w'],
  ];
  const lens = pairs.map((keys) => walked(keys).len);
  for (const len of lens) {
    assert.ok(
      Math.abs(len - lens[0]) < same,
      'the four diagonals disagree: ' + lens.map((n) => n.toFixed(6)).join(', '),
    );
  }
});

test('a stalled frame is clamped to 100 ms, so a hidden tab does not teleport', () => {
  // The one step the page takes after a tab comes back is fed the whole gap.
  const walker = new Walker(open, { x: 0, y: 0 });
  walker.step(5000, new Set(['d']));
  assert.ok(
    Math.abs(walker.x - WALK_SPEED * 0.1) < same,
    'a 5 s frame moved ' + walker.x + ' px, expected ' + WALK_SPEED * 0.1,
  );
});

test('a wall on one axis still lets the other slide, on a diagonal too', () => {
  // The wall starts where the second step would land, so x is stopped part way
  // through the second and y keeps going: a guest walks along a wall rather
  // than sticking to it.
  const diagonal = walked(['d', 's'], { world: wallAtX(WALK_SPEED * 0.05) });
  const free = walked(['d', 's']);
  assert.ok(
    diagonal.x < free.x,
    'the wall did not stop the x axis: ' + diagonal.x + ' vs ' + free.x,
  );
  assert.ok(
    Math.abs(diagonal.y - free.y) < same,
    'the blocked axis held the free one back: y ' + diagonal.y + ' vs ' + free.y,
  );
});
