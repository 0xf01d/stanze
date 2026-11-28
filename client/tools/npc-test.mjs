/* The figures a map's script asks for, placed on the map without a browser.
 *
 * The host (src/scripthost.ts) records what a script asked for with
 * WA.room.addNpc; src/npcs.ts turns that record into the place a figure is
 * drawn at. That module is pure number and string work on purpose, so the
 * bounds a script is held to are checked here rather than only on a canvas:
 * clamped to the map, rounded, capped, named the way a chat line is, and never
 * on a square a guest is standing on.
 *
 *   node client/tools/npc-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const entry = path.join(clientDir, 'src/npcs.ts');
const bundle = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'npc-')), 'npcs.mjs');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

const { NPC_KEY, NPC_MAX, npcCell, npcSpots } = await import(bundle);

// The scripted fixture map: 12 by 8 tiles of 32 px.
const MAP = { width: 384, height: 256 };
const NONE = new Set();

const one = (over = {}) => ({ id: 'guide', name: 'the guide', x: 100, y: 100, ...over });
const at = (spots, id) => spots.find((s) => s.id === id);

// ---- the place is the page's, not the script's
const inMap = npcSpots([one()], MAP, NONE);
check('a figure inside the map is drawn once', inMap.length === 1, inMap);
check('its place is kept', inMap[0].x === 100 && inMap[0].y === 100, inMap[0]);
check('its name is kept', inMap[0].name === 'the guide', inMap[0]);

const far = npcSpots([one({ x: 100000, y: -100000 })], MAP, NONE)[0];
check('a place past the edge is clamped to the map', far.x === 384 && far.y === 0, far);

const frac = npcSpots([one({ x: 12.6, y: 12.4 })], MAP, NONE)[0];
check('a place is a whole pixel', frac.x === 13 && frac.y === 12, frac);

for (const bad of [NaN, Infinity, -Infinity, undefined, null, 'left', {}, []]) {
  const spots = npcSpots([one({ x: bad })], MAP, NONE);
  check('a place that is not a number is dropped: ' + String(bad), spots.length === 0, spots);
}
const hostileMap = npcSpots([one({ x: 10, y: 10 })], { width: NaN, height: -1 }, NONE);
check('a map with no size draws nothing', hostileMap.length === 0, hostileMap);

// ---- the count is capped here too, not only in the host
const many = npcSpots(
  Array.from({ length: NPC_MAX + 4 }, (_one, i) => one({ id: 'n' + i, x: 10 + i * 4 })),
  MAP,
  NONE,
);
check('no more than the cap is drawn', many.length === NPC_MAX, many.length);

// ---- an id can not be a guest's, and two figures can not share one key
const slug = npcSpots([one({ id: 'The Guide!' })], MAP, NONE)[0];
check('an id is slugged like the host slugs it', slug.id === 'the-guide', slug);
check('the avatar key carries the npc prefix', slug.key === NPC_KEY + 'the-guide', slug.key);
check(
  'no key can be a guest id or the own avatar',
  npcSpots([one({ id: '0123456789ab' }), one({ id: 'self', x: 5 })], MAP, NONE).every(
    (s) => s.key.startsWith(NPC_KEY) && s.key !== 'self' && s.key.length > NPC_KEY.length,
  ),
);
check('an id that slugs to nothing is dropped', npcSpots([one({ id: '!!!' })], MAP, NONE).length === 0);
check('a missing id is dropped', npcSpots([one({ id: undefined })], MAP, NONE).length === 0);

const twin = npcSpots([one({ x: 10 }), one({ x: 200 })], MAP, NONE);
check('a second figure with the same id is not drawn', twin.length === 1 && twin[0].x === 10, twin);

// Two figures on one square would draw as one. The first one asked for wins.
const stacked = npcSpots([one({ id: 'a', x: 64, y: 64 }), one({ id: 'b', x: 64, y: 64 })], MAP, NONE);
check('two figures on one square is one figure', stacked.length === 1 && stacked[0].id === 'a', stacked);

// ---- the name is script text and is cleaned the way a chat line is
const dirty = npcSpots([one({ name: '  the\u0000 gu\u0007ide  ' })], MAP, NONE)[0];
check('a name has no control character in it', dirty.name === 'the guide', JSON.stringify(dirty.name));
const long = npcSpots([one({ name: 'x'.repeat(400) })], MAP, NONE)[0];
check('a name is cut to the host size', long.name.length === 24, long.name.length);
const blank = npcSpots([one({ name: '   ' })], MAP, NONE)[0];
check('a blank name falls back to the id', blank.name === 'guide', blank.name);
const notText = npcSpots([one({ name: { toString: () => 'sneaky' } })], MAP, NONE)[0];
check('a name that is not text is dropped to the id', notText.name === 'guide', notText.name);

// ---- a guest keeps its own square
const held = new Set([npcCell(100, 100)]);
const onGuest = npcSpots([one(), one({ id: 'other', x: 5, y: 5 })], MAP, held);
check('a figure on a guest is not drawn', !at(onGuest, 'guide'), onGuest);
check('the other figure is not touched', !!at(onGuest, 'other'), onGuest);
check('the cell key is the rounded place', npcCell(100.4, 99.6) === '100,100', npcCell(100.4, 99.6));

// A record that is not an object at all must not throw: the host checks the
// message, and this runs again on what it recorded.
check('a record that is not a record is dropped', npcSpots([null, 7, 'x'], MAP, NONE).length === 0);

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
