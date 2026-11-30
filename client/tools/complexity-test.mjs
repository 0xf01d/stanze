/* The complexity pins of the functions #209 split, measured with the lint's own
 * rule.
 *
 * Issue #209 lists 35 client functions over the target of 20, the worst at 100
 * and 343 lines. The first wave took the top three — `map.ts` `loadWorld` (100,
 * 343 lines), `map.ts` `zoneObjects` (50) and `roomworld.ts` `step` (44) — and
 * the next the three after them in the issue's table: `handshake.ts`
 * `sealedDispatchApp` (39), `positions.ts` `posOnMessage` (35) and `tiles.ts`
 * `layoutStage` (33). Each is now a short ordering of named steps, with no
 * behaviour change. The pins in `eslint.config.mjs` only know the *worst*
 * function of a module, so a split can rot in two ways the pins cannot see: the
 * worst function creeps back up toward the pin (which is still the old number),
 * and a function that is now under 20 is free to be written back over it because
 * the module's pin was never about it. This file is the number each of those
 * functions has to keep, and so is each step it was split into.
 *
 * It runs eslint's real `complexity` rule — the same rule, the same parser, the
 * same counting — with the limit at 0, so every function reports its own number
 * and nothing is filtered by a threshold. The numbers below are then asserted
 * against the report, and so is the line count of each function, because #209's
 * two complaints are the same complaint: a body too long to hold is a body with
 * too many ways through it.
 *
 * What it does not do: it does not check that the split *behaves* like the old
 * body. That is what `npm test` and the browser suite are for, and this file
 * deliberately never asserts on the behaviour — a test that both pins a metric
 * and proves a refactor's semantics is a test that passes when either half
 * breaks.
 *
 *   node client/tools/complexity-test.mjs
 */
'use strict';

import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// The pins. `complexity` is the number the function must not exceed; `lines` is
// the body length with blank lines and comments skipped, which is how the lint
// counts it. Every one of them is *measured*, not aimed at: they are the numbers
// the split landed on plus the room a small edit needs. A pin may only fall.
//
// The three the issue named are first in their modules. The rest are the pieces
// they were split into, pinned because a split that keeps the entry point small
// and lets one callee grow back to 44 has not paid the debt, it has moved it.
const PINS = {
  'src/room/map.ts': {
    loadWorld: { complexity: 17, lines: 74 },
    zoneObjects: { complexity: 4, lines: 10 },
    zoneFromObject: { complexity: 11, lines: 20 },
    pickMap: { complexity: 12, lines: 29 },
    loadZones: { complexity: 8, lines: 18 },
    startRectOf: { complexity: 7, lines: 18 },
    loadTilesets: { complexity: 17, lines: 21 },
    loadSets: { complexity: 12, lines: 33 },
    paintLayers: { complexity: 11, lines: 20 },
    overheadPaint: { complexity: 7, lines: 42 },
  },
  'src/room/mapdraw.ts': {
    paintKit: { complexity: 1, lines: 96 },
    animClock: { complexity: 1, lines: 22 },
    repaintCell: { complexity: 4, lines: 15 },
  },
  'src/room/roomworld.ts': {
    step: { complexity: 6, lines: 19 },
    judgePairs: { complexity: 4, lines: 20 },
    paintTick: { complexity: 2, lines: 11 },
    syncOwn: { complexity: 8, lines: 12 },
    tickZones: { complexity: 5, lines: 9 },
    zoneLoad: { complexity: 6, lines: 9 },
    proxLine: { complexity: 6, lines: 14 },
  },
  // The next three from #209's table: 39, 35 and 33. Each is now a short
  // ordering of named steps, and the steps themselves are pinned, because a
  // split that leaves one callee holding the whole body has moved the debt
  // rather than paid it.
  'src/p2p/handshake.ts': {
    sealedDispatchApp: { complexity: 3, lines: 8 },
    sealedAppPair: { complexity: 11, lines: 13 },
    sealedAppSeat: { complexity: 5, lines: 6 },
    sealedAppDoor: { complexity: 8, lines: 10 },
    // 3 of 5: the floor's own gift is a named step, and the pin says so.
    sealedAppHost: { complexity: 4, lines: 5 },
    sealedAppRoom: { complexity: 11, lines: 17 },
  },
  'src/state/positions.ts': {
    posOnMessage: { complexity: 10, lines: 14 },
    posPlaceLegal: { complexity: 7, lines: 5 },
    posFresh: { complexity: 2, lines: 4 },
    posReadable: { complexity: 11, lines: 12 },
    posRemember: { complexity: 9, lines: 19 },
  },
  'src/video/tiles.ts': {
    layoutStage: { complexity: 9, lines: 17 },
    layoutPip: { complexity: 11, lines: 10 },
    layoutTiles: { complexity: 15, lines: 21 },
  },
};

// A ceiling no function may pass, whatever module it is in: the target #209
// names, and the number the three splits were done to get under.
const TARGET = 20;

const require = createRequire(path.join(clientDir, 'package.json'));
let ESLint;
try {
  ({ ESLint } = require('eslint'));
} catch {
  console.log('SKIP  eslint is not installed, so there is nothing to measure with');
  process.exit(0);
}

const eslint = new ESLint({
  cwd: clientDir,
  // Above the config's own pins and its target, so the report is every function
  // with its own number and not only the ones over a limit.
  overrideConfig: {
    files: ['**/*.ts'],
    rules: {
      complexity: ['error', 0],
      'max-lines-per-function': [
        'error',
        { max: 0, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
    },
  },
});

const files = Object.keys(PINS);
const results = await eslint.lintFiles(files);

// The report as a table: one entry per function the rule named, by its own name.
// eslint names a function in its message — `Async function 'loadWorld' has a
// complexity of 103` — which is the only handle it gives that survives an edit
// above it, so the name is what this reads and a line number is never used.
const measured = new Map();
for (const result of results) {
  const rel = path.relative(clientDir, result.filePath).split(path.sep).join('/');
  const seen = new Map();
  for (const message of result.messages) {
    const name =
      /(?:Async function|Async method|Function|Method) '([^']+)' has a complexity of (\d+)/.exec(
        message.message,
      );
    if (name) {
      const one = seen.get(name[1]) || {};
      one.complexity = Math.max(one.complexity || 0, Number(name[2]));
      seen.set(name[1], one);
      continue;
    }
    const long =
      /(?:Async function|Async method|Function|Method) '([^']+)' has too many lines \((\d+)\)/.exec(
        message.message,
      );
    if (long) {
      const one = seen.get(long[1]) || {};
      one.lines = Math.max(one.lines || 0, Number(long[2]));
      seen.set(long[1], one);
    }
  }
  measured.set(rel, seen);
}

for (const [file, pins] of Object.entries(PINS)) {
  const seen = measured.get(file);
  check(file + ' was measured', !!seen, seen ? undefined : 'no report for it');
  if (!seen) continue;
  for (const [fn, pin] of Object.entries(pins)) {
    const one = seen.get(fn);
    check(file + ' still has ' + fn, !!one);
    if (!one) continue;
    check(
      fn + ' is at complexity ' + one.complexity + ', under the ' + pin.complexity + ' pin',
      one.complexity <= pin.complexity,
      { complexity: one.complexity, pin: pin.complexity },
    );
    check(
      fn + ' is ' + one.lines + ' lines, under the ' + pin.lines + ' pin',
      one.lines <= pin.lines,
      { lines: one.lines, pin: pin.lines },
    );
    check(fn + ' is under the target of ' + TARGET, one.complexity <= TARGET, {
      complexity: one.complexity,
    });
  }
}

// The three the issue named, as the numbers it named them at. A split that
// landed the body somewhere else and left the arithmetic in a fourth function is
// not a split, so the pin above is not enough on its own: the issue's own numbers
// have to be gone from the tree.
//
// The first line was `loadWorld` at 100 and 343 lines. The next wave took the
// three after it in the issue's table — `sealedDispatchApp` (39),
// `posOnMessage` (35) and `layoutStage` (33) — and they are asserted the same
// way: the number the issue measured is gone, not merely pinned.
for (const [file, fn, was] of [
  ['src/room/map.ts', 'loadWorld', 100],
  ['src/room/map.ts', 'zoneObjects', 50],
  ['src/room/roomworld.ts', 'step', 44],
  ['src/p2p/handshake.ts', 'sealedDispatchApp', 39],
  ['src/state/positions.ts', 'posOnMessage', 35],
  ['src/video/tiles.ts', 'layoutStage', 33],
]) {
  const one = measured.get(file)?.get(fn);
  check(
    'the ' + was + ' of ' + fn + ' is gone (now ' + (one ? one.complexity : 'absent') + ')',
    !!one && one.complexity <= TARGET,
  );
}

// `step` must not have become a dispatcher that moved its arithmetic into one
// callee of the same size: the pieces it was split into are pinned above, and
// these two exist by name so a later wave cannot quietly fold them back in.
for (const fn of ['judgePairs', 'paintTick']) {
  check('roomworld.ts has ' + fn, !!measured.get('src/room/roomworld.ts')?.get(fn));
}

// The same for the three this wave split: each entry point is a call to named
// steps, and the steps are what the pins above are about. If a group of the
// dispatcher is folded back into the entry point this fails by name.
for (const fn of [
  'sealedAppPair',
  'sealedAppSeat',
  'sealedAppDoor',
  'sealedAppHost',
  'sealedAppRoom',
]) {
  check('handshake.ts has ' + fn, !!measured.get('src/p2p/handshake.ts')?.get(fn));
}
for (const fn of ['posPlaceLegal', 'posFresh', 'posReadable', 'posRemember']) {
  check('positions.ts has ' + fn, !!measured.get('src/state/positions.ts')?.get(fn));
}
for (const fn of ['layoutPip', 'layoutTiles']) {
  check('tiles.ts has ' + fn, !!measured.get('src/video/tiles.ts')?.get(fn));
}

// Every function this wave created is under the target, which is the check that
// the split moved the work rather than the debt. The functions that were already
// over 20 in these files before the wave, and are still there in the issue's
// table (`wamZones`, `atlasFrames`, `worldEnter`, `worldHook`, `lookMeshAnchor`,
// `tick`, `ownPairs`, `sealedHandleOpaque`, `findPath`, `attach`, `drawFawkes`),
// are deliberately not asserted here: they are #209's next ones, and a wave that
// pinned them would be claiming work it did not do.
const SPLIT = Object.values(PINS)
  .flatMap((pins) => Object.keys(pins))
  .filter((fn) => !['loadWorld', 'zoneObjects', 'step'].includes(fn));
for (const fn of SPLIT) {
  const one = [...measured.values()].map((seen) => seen.get(fn)).find((hit) => !!hit);
  check(fn + ' is under the target of ' + TARGET, !!one && one.complexity <= TARGET, one);
}

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
