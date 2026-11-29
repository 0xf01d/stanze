/* The place a guest stands, across a reload of a world room (#254).
 *
 * A reload of a world room used to put the guest back on the map's spawn: the
 * position a guest reached was a wire frame between peers, and nothing kept it, so
 * `worldEnter` built the walker from `world.startPoint(start)` every time. On
 * `office.tmj` that is the start rect, which is why a refresh looked like walking
 * back to the door.
 *
 * What this file proves, headless, with the shipped code bundled by esbuild:
 *
 *   1. `prefs.ts` keeps a place under `rooms.place.<room>.<part>`, one per room
 *      and per map of it, and reads back exactly what it wrote. A part is a
 *      different map with its own coordinates, so the key must carry both or a door
 *      between two parts would teleport a guest onto a wall.
 *
 *   2. A torn or hostile stored value reads as no place at all: the guest lands on
 *      the spawn, which is where a browser that has never been here lands.
 *
 *   3. `landingAt` is the whole decision, and the `free` check is mandatory: a
 *      saved place in the cell a map no longer lets a body stand in — a wall drawn
 *      over it by a hot reload (#207) — falls back to the spawn. A cell off the map
 *      does too, and a saved place that is free is used as it stands.
 *
 *   4. The `free` check is a real navigation grid, not a stub: the grid is built by
 *      `buildNav` out of a fit array, and it is the same `free` the click-to-walk
 *      planner asks, so "the map allows it" and "the route allows it" are one
 *      answer.
 *
 *   5. Nothing about the place is on the wire: `positions.ts` has no reader or
 *      writer of it, the position frame `posSend` builds carries x/y/d/a/f/n and
 *      the part, and the stored value never appears in a frame. The one frame a
 *      reload sends is the ordinary one, from the walker, carrying the restored
 *      place — which is exactly the presence line learning it from a position
 *      frame and nothing else.
 *
 *   6. `placeDropRoom` forgets every place of one room and only that room: a room
 *      the guest walked out of is a room whose place is gone, and a room with the
 *      same prefix in its name is untouched.
 *
 * The storage is the page's own shim (a `Map`) standing in front of node's native
 * `localStorage`, the way `move-test.mjs` does it, and a "reload" is a second
 * import of the bundle over the same storage.
 *
 *   node client/tools/pos-restore-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const ESBUILD = path.join(clientDir, 'node_modules/.bin/esbuild');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ------------------------------------------------------------- the page
// The page's storage, as a plain object: `prefs.ts` reads `window.localStorage`,
// so a node run needs one before the module is touched, and the place is then
// stored and read back through the same path the browser takes.
const disk = new Map();
const shim = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: (key) => disk.delete(key),
  key: (i) => [...disk.keys()][i] ?? null,
  get length() {
    return disk.size;
  },
};
// Both names: `prefs.ts` checks `window.localStorage` and then calls the bare
// global, and a modern node has a native `localStorage` that throws without a
// backing file, so the shim has to stand in front of it.
globalThis.window = { localStorage: shim };
Object.defineProperty(globalThis, 'localStorage', { value: shim, configurable: true });

// The one global a module-level read of the frame asks for: `positions.ts` reads
// the build tag off `document.currentScript` on import. Nothing here draws, so the
// stub has no canvas and no node.
const noop = () => {};
globalThis.document = {
  currentScript: { src: 'https://stanze.test/app.js?v=test' },
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
};

// A bundle of the three modules the rule lives in. One import of it is one page;
// a second import over the same `disk` is a reload, with module state really lost.
const entry = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pos-restore-')), 'entry.ts');
for (const name of ['state/prefs.ts', 'worky/part.ts', 'state/positions.ts']) {
  const rel = path.join(clientDir, 'src', name);
  if (!fs.existsSync(rel)) throw new Error('missing source: ' + rel);
}
fs.writeFileSync(
  entry,
  [
    `export * as prefs from ${JSON.stringify(path.join(clientDir, 'src/state/prefs.ts'))};`,
    `export * as part from ${JSON.stringify(path.join(clientDir, 'src/worky/part.ts'))};`,
    `export * as positions from ${JSON.stringify(path.join(clientDir, 'src/state/positions.ts'))};`,
    `export * as pathlib from ${JSON.stringify(path.join(clientDir, 'src/worky/path.ts'))};`,
  ].join('\n'),
  'utf8',
);

function bundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pos-restore-'));
  const out = path.join(dir, 'page.mjs');
  execFileSync(
    ESBUILD,
    [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
    {
      stdio: 'inherit',
    },
  );
  return out;
}

const page = await import(pathToFileURL(bundle()).href);
const { prefs, part, positions, pathlib } = page;

// ------------------------------------------------- 1. a place per room, per map
disk.clear();
const OFFICE = { x: 416, y: 288 };

prefs.placeSave('office', 'office', OFFICE.x, OFFICE.y);
check('a place is stored under the rooms. prefix', disk.has('rooms.place.office.office'), [
  ...disk.keys(),
]);
check(
  'and it is two whole pixels, as one string',
  disk.get('rooms.place.office.office') === '416,288',
  disk.get('rooms.place.office.office'),
);
check(
  'a fresh page reads back the place the last one stored',
  JSON.stringify(prefs.placeRead('office', 'office')) === JSON.stringify(OFFICE),
  prefs.placeRead('office', 'office'),
);

// The whole point of the two part spellings in the key: a part is a different map
// with its own coordinates, so the same room's other map is another place.
prefs.placeSave('office', 'conference', 900, 700);
check(
  'the same room on another map is another place',
  JSON.stringify(prefs.placeRead('office', 'conference')) === JSON.stringify({ x: 900, y: 700 }),
  prefs.placeRead('office', 'conference'),
);
check(
  'and it did not overwrite the first map',
  JSON.stringify(prefs.placeRead('office', 'office')) === JSON.stringify(OFFICE),
);
check(
  'a map this browser holds no place on reads as no place',
  prefs.placeRead('office', 'hall') === null,
);
check(
  'a room this browser holds no place in reads as no place',
  prefs.placeRead('lobby', 'office') === null,
);

// A key is a room and a map stem, both already matched upstream, and the spelling
// is one thing so a caller can not invent a second.
check(
  'the key of a place is its room and its map',
  prefs.placeKey('office', 'conference') === 'place.office.conference',
  prefs.placeKey('office', 'conference'),
);
check('a key with no room is not a key', prefs.placeKey('', 'office') === '');
check('a key with no map is not a key', prefs.placeKey('office', '') === '');
check('a key that is not a room is not a key', prefs.placeKey('../etc', 'office') === '');
check('a key whose map climbs is not a key', prefs.placeKey('office', '../secret') === '');
check('a place with no room written lands nowhere', prefs.placeRead('', 'office') === null);

// ------------------------------------------------------ 2. a torn stored value
// Every one of these is a value a storage could really hand back: a torn write, an
// older shape, a script that wrote the key itself. None of them is repaired into a
// place, because a repaired pixel is a guest put somewhere nobody chose.
for (const [raw, why] of [
  ['', 'empty'],
  ['416', 'one field'],
  [',288', 'no x'],
  ['416,abc', 'a word in y'],
  ['416,288,0', 'three fields'],
  ['416.5,288', 'a half pixel'],
  ['NaN,288', 'a word'],
  ['-1,288', 'a negative'],
  ['99999999,288', 'past the ceiling'],
  ['{x:416}', 'an object'],
  ['javascript:alert(1)', 'a link'],
]) {
  disk.clear();
  prefs.store('place.office.office', raw);
  check(
    'a stored place that is ' + why + ' is no place',
    prefs.placeRead('office', 'office') === null,
    raw,
  );
}

// A place is written only when it is a pixel pair on the map: a write that could
// not be read back is not a write. A fractional pixel is the walker's own
// arithmetic and is rounded, because a place is stored as whole pixels and the
// rounding is where that choice is made.
disk.clear();
prefs.placeSave('office', 'office', Number.NaN, 288);
prefs.placeSave('office', 'office', -4, 288);
prefs.placeSave('office', 'office', 416, Number.POSITIVE_INFINITY);
check('a place that is not two pixels writes nothing', !disk.has('rooms.place.office.office'), [
  ...disk.keys(),
]);
prefs.placeSave('office', 'office', 416.4, 288.6);
check(
  'a fractional place is stored as whole pixels',
  disk.get('rooms.place.office.office') === '416,289',
  disk.get('rooms.place.office.office'),
);
prefs.placeSave('office', 'office', 0, 0);
check('the corner of the map is a place', disk.get('rooms.place.office.office') === '0,0');

// ------------------------------------------------ 3. the landing, and the free
// A nav grid the loader would build: a 10x10 map of 32px cells with one walled
// column, made by the shipped `buildNav` and judged by the shipped `free`. It is
// the same grid a click to walk is planned on, so this is the map's own answer and
// not a second opinion about walkability.
const COLS = 10;
const ROWS = 10;
const CELL = 32;
const fit = new Uint8Array(COLS * ROWS).fill(1);
for (let cy = 0; cy < ROWS; cy++) fit[cy * COLS + 4] = 0; // the wall at x cell 4
const nav = pathlib.buildNav({ cols: COLS, rows: ROWS, tileW: CELL, tileH: CELL, fit });

const SPAWN = { x: 48, y: 48 };
const open = { x: 6 * CELL + 16, y: 3 * CELL + 16 };
const walled = { x: 4 * CELL + 16, y: 3 * CELL + 16 };
check('the wall cell is not free', pathlib.free(nav, 4, 3) === false);
check('the floor cell is free', pathlib.free(nav, 6, 3) === true);

check(
  'a browser with no place lands on the map spawn',
  JSON.stringify(part.landingAt(nav, SPAWN, null)) === JSON.stringify(SPAWN),
);
check(
  'a place the map still allows is used as it stands',
  JSON.stringify(part.landingAt(nav, SPAWN, open)) === JSON.stringify(open),
  part.landingAt(nav, SPAWN, open),
);
check(
  'a wall drawn over the saved cell falls back to the spawn',
  JSON.stringify(part.landingAt(nav, SPAWN, walled)) === JSON.stringify(SPAWN),
  part.landingAt(nav, SPAWN, walled),
);
check(
  'a place off the map falls back to the spawn',
  JSON.stringify(part.landingAt(nav, SPAWN, { x: 40 * CELL, y: 40 * CELL })) ===
    JSON.stringify(SPAWN),
);
check(
  'a place on the far edge of the map is still on the map',
  JSON.stringify(part.landingAt(nav, SPAWN, { x: 9 * CELL + 16, y: 9 * CELL + 16 })) ===
    JSON.stringify({ x: 9 * CELL + 16, y: 9 * CELL + 16 }),
);

// The saved x/y is kept exactly, not snapped to the cell's middle: a guest that
// stopped a few pixels into a cell is the guest that comes back to those pixels, and
// `free` is asked about the cell those pixels are in.
const midCell = { x: 6 * CELL + 3, y: 3 * CELL + 29 };
check(
  'the place is restored to the pixel, not to the cell',
  JSON.stringify(part.landingAt(nav, SPAWN, midCell)) === JSON.stringify(midCell),
  part.landingAt(nav, SPAWN, midCell),
);

// A guest that stopped in a cell the new map walls off on its *edge* is a case the
// cell test covers: `free` is per cell, and the whole body is in one cell because
// the loader fills the grid at the body's foot line.
check(
  'a saved place whose cell was walled by a hot reload is not restored',
  JSON.stringify(part.landingAt(nav, SPAWN, { x: 4 * CELL + 31, y: 3 * CELL + 1 })) ===
    JSON.stringify(SPAWN),
);

// ------------------------------------------------- 4. a reload is a second page
// The place survives the reload because it is on disk, and the landing is the same
// answer from a module whose state is really gone.
disk.clear();
prefs.placeSave('office', 'office', open.x, open.y);
const second = await import(pathToFileURL(bundle()).href + '?reload=1');
const readBack = second.prefs.placeRead('office', 'office');
check(
  'a reloaded page reads the place the last one left',
  JSON.stringify(readBack) === JSON.stringify(open),
  readBack,
);
check(
  'and lands on it, on a map that still allows it',
  JSON.stringify(second.part.landingAt(nav, SPAWN, readBack)) === JSON.stringify(open),
);

// --------------------------------------------- 5. nothing of it is on the wire
// The position frame is the only way a place reaches another page. It carries the
// walker's own place and nothing about the store, and the receiver's parser has no
// field for a stored one: `posOnMessage` is driven with a frame built by `posFrame`
// from the restored place, which is exactly what a reloaded page sends.
const frame = positions.posFrame(open.x, open.y, 0, 0, 0, '');
check(
  'the frame of a restored guest carries the restored place',
  frame.x === open.x && frame.y === open.y,
  frame,
);
check(
  'and the frame carries no field a stored place could ride',
  Object.keys(frame).sort().join(',') === 'a,d,f,n,x,y',
  Object.keys(frame),
);
check('a frame of the base map names no part', frame.p === undefined, frame.p);

// The part rides the frame when the guest stands on one, and it is the only word
// about the map in it.
const onPart = positions.posFrame(open.x, open.y, 0, 0, 0, 'conference');
check('a guest on a part says which part, and nothing else', onPart.p === 'conference', onPart);

// The store is not in the wire path: neither module that writes a frame mentions a
// place, and the stored key is written in `prefs.ts` alone. This is read from the
// sources, because an absence is what has to be true.
const srcOf = (name) => fs.readFileSync(path.join(clientDir, 'src', name), 'utf8');
check(
  'positions.ts never reads or writes a stored place',
  !/place(Save|Read|Drop|Key)/.test(srcOf('state/positions.ts')),
  'positions.ts mentions a stored place',
);
check(
  'part.ts holds the landing rule and no storage',
  /export function landingAt/.test(srcOf('worky/part.ts')) &&
    !/localStorage|prefs/.test(srcOf('worky/part.ts')),
);
check(
  'the place is stored in prefs.ts, which is the only module with the store',
  /placeSave/.test(srcOf('state/prefs.ts')) && /localStorage/.test(srcOf('state/prefs.ts')),
);

// ------------------------------------------------- 6. a room the guest left
// `placeDropRoom` is what `leave()` reaches: every place of one room, on every map
// of it, and no other room's.
disk.clear();
prefs.placeSave('office', 'office', 100, 100);
prefs.placeSave('office', 'conference', 900, 700);
prefs.placeSave('office2', 'office', 300, 300);
prefs.placeSave('lobby', 'office', 10, 10);
prefs.placeDropRoom('office');
check(
  'a room that was left keeps no place on its own map',
  prefs.placeRead('office', 'office') === null,
);
check('nor on any other map of it', prefs.placeRead('office', 'conference') === null);
check(
  'a room whose id starts with the same prefix is untouched',
  JSON.stringify(prefs.placeRead('office2', 'office')) === JSON.stringify({ x: 300, y: 300 }),
  prefs.placeRead('office2', 'office'),
);
check(
  'and another room is untouched',
  JSON.stringify(prefs.placeRead('lobby', 'office')) === JSON.stringify({ x: 10, y: 10 }),
);
check(
  'the keys left behind are the other rooms only',
  [...disk.keys()].sort().join(',') === 'rooms.place.lobby.office,rooms.place.office2.office',
  [...disk.keys()],
);

// A door onto another part of the same room keeps the place of the map it steps
// off, which is `placeDrop`'s one use: the map the guest walked out of, and never
// the room it is still in.
disk.clear();
prefs.placeSave('office', 'office', 416, 288);
prefs.placeSave('office', 'conference', 900, 700);
prefs.placeDrop('office', 'conference');
check(
  'a part a guest walked out of loses its place',
  prefs.placeRead('office', 'conference') === null,
);
check(
  'and the room it is still standing in keeps its own',
  JSON.stringify(prefs.placeRead('office', 'office')) === JSON.stringify(OFFICE),
);

// The stored place is never a part of the page's own name, its room or its keys:
// one guest's place is that guest's, and no value under the store is a nickname.
for (const key of [...disk.keys()])
  check('the stored key ' + key + ' is a place and nothing else', /^rooms\.place\./.test(key));

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
