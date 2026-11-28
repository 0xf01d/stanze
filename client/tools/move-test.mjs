/* The run of the map without a browser: how far one step of the walker goes,
 * and how fast the sheet turns with it.
 *
 * `world.ts` imports `prefs.ts`, which reaches for `localStorage`, so the module
 * is bundled with esbuild (already a client dependency) and imported from a data
 * URL; the storage calls of this file answer nothing under node and are guarded.
 *
 * The run is 2.5x the walk (docs/WA_PORT_NOTES.md section 0 row 4) and the
 * bindings are the guest's, stored under `rooms.walk`; the wire is untouched by
 * both, so this is the whole contract there is to check.
 *
 *   node client/tools/move-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The page's storage, as a plain object: `prefs.ts` reads `window.localStorage`,
// so a node run needs one before the module is touched, and the binding is then
// stored and read back through the same path the browser takes.
const disk = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => (disk.has(key) ? disk.get(key) : null),
    setItem: (key, value) => disk.set(key, String(value)),
    removeItem: (key) => disk.delete(key),
  },
};

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'src', 'world.ts');
const { build } = await import('esbuild');
const out = await build({
  entryPoints: [src],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  logLevel: 'silent',
});
// A file on disk, not a data URL: a failing assert then shows a line of this
// tree, not a kilobyte of base64.
const dir = mkdtempSync(join(tmpdir(), 'stanze-move-'));
const file = join(dir, 'world.mjs');
writeFileSync(file, out.outputFiles[0].text);
const mod = await import(pathToFileURL(file).href);
const {
  WALK_SPEED,
  RUN_SPEED,
  RUN_MULTIPLIER,
  RUN_KEY,
  Walker,
  isMoveKey,
  normalizeMoveKey,
  walkSpeed,
} = mod;

// A world with no wall, so a step is arithmetic; one test puts a wall in.
const open = { collision: () => false };
const walker = () => new Walker(open, { x: 100, y: 100 });

test('the run is WorkAdventure 2.5x the walk', () => {
  assert.equal(RUN_MULTIPLIER, 2.5);
  assert.equal(RUN_SPEED, WALK_SPEED * 2.5);
  assert.equal(walkSpeed(false), WALK_SPEED);
  assert.equal(walkSpeed(true), RUN_SPEED);
  assert.equal(RUN_KEY, 'Shift');
});

test('a key is normalised: case and the named keys', () => {
  assert.equal(normalizeMoveKey('W'), 'w');
  assert.equal(normalizeMoveKey('ArrowUp'), 'ArrowUp');
  assert.equal(normalizeMoveKey('Shift'), 'Shift');
});

test('the modifiers and the run are the keys the walker reads', () => {
  assert.ok(isMoveKey('d'));
  assert.ok(isMoveKey('ArrowLeft'));
  assert.ok(isMoveKey(RUN_KEY));
  assert.ok(!isMoveKey('q'));
  assert.ok(!isMoveKey(''));
});

test('the run modifier multiplies the step, and only while it is held', () => {
  const w = walker();
  w.step(100, new Set(['d', RUN_KEY]));
  assert.equal(Math.round(w.x - 100), 50);
  assert.equal(Math.round(w.y - 100), 0);
  const slow = walker();
  slow.step(100, new Set(['d']));
  assert.equal(Math.round(slow.x - 100), 20);
});

test('a capital is the letter, so a held Shift still walks', () => {
  const w = walker();
  w.step(100, new Set(['D', RUN_KEY]));
  assert.equal(Math.round(w.x - 100), 50);
});

test('a run diagonal is normalised, so a corner is not 2.5x twice', () => {
  const w = walker();
  w.step(100, new Set(['d', 'w', RUN_KEY]));
  const dx = w.x - 100;
  const dy = 100 - w.y;
  assert.ok(Math.abs(Math.hypot(dx, dy) - 50) < 0.01, `moved ${Math.hypot(dx, dy)}`);
  assert.ok(Math.abs(dx - dy) < 0.01, 'the axes are equal');
});

test('the walk animation keeps pace with the run', () => {
  // Ten frames of a 10 fps cycle is one second of walking: twenty five frames
  // is one second of running, so the feet do not slide under the body.
  const walked = walker();
  for (let i = 0; i < 10; i++) walked.step(100, new Set(['d']));
  const ran = walker();
  for (let i = 0; i < 10; i++) ran.step(100, new Set(['d', RUN_KEY]));
  assert.equal(walked.frame, 10);
  assert.equal(ran.frame, 25);
});

test('a run does not step through a thin wall', () => {
  // One frame of a stalled tab at 600 px/s is 60 px, which is almost two tiles.
  // The walker splits a step that long, so a one tile wall is still a wall.
  const walled = { collision: (x) => x > 110 && x < 130 };
  const w = new Walker(walled, { x: 100, y: 100 });
  w.step(100, new Set(['d', RUN_KEY]));
  assert.ok(w.x <= 110, `stepped to ${w.x}`);
});

test('a wall still stops a running footstep', () => {
  const walled = { collision: (x) => x > 110 };
  const w = new Walker(walled, { x: 100, y: 100 });
  for (let i = 0; i < 10; i++) w.step(100, new Set(['d', RUN_KEY]));
  assert.equal(w.x, 100);
});
