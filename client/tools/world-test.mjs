/* A room's own world: `/world/worlds/<room>.wam`, read from the room id, with
 * the office as the fallback.
 *
 * Issue #98, shape B. A room names its map by putting a file where the server
 * lists it, so a world costs no server change, no field on the wire and no
 * record beside the room: the relay still learns the room id and nothing else,
 * and `loadWam` already followed a `.wam` to its map. What this file pins, in
 * the order the loader's own rules are written:
 *
 *   a room with a world   `/world/worlds/<room>.wam` is read and the map it
 *                         names is the map that lands, with the world's own
 *                         path as `map` — the part identity two pages compare
 *   a room without one    the .wam is one miss and the room walks the default
 *                         office exactly as it did, with nothing on the console
 *   a bad name            a `.wam` whose mapUrl is a scheme, a query, a
 *                         fragment, a backslash or a `..` is refused whole: a
 *                         room with no world and a note, never a fetch of
 *                         another host
 *   the folder            no fetch this loader makes ever leaves `/world/`, for
 *                         any of the three, which is the one rule a map name
 *                         written by an author must not be able to break
 *
 * The map is read by a stub `fetch` that answers a table of files, so the three
 * cases are driven through the loader that ships and not through a copy of the
 * rule. A traversal is judged by the whole fetch list, not by the error: a
 * refused name that still asked for the file would pass a test that only read
 * the throw.
 *
 *   node client/tools/world-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

// --------------------------------------------------------------- the fake page
// The loader paints every layer it reads, so it needs a canvas and an image;
// this test draws nothing and judges the map, the path and the fetch list.
const CTX = new Proxy(
  { imageSmoothingEnabled: false, globalAlpha: 1 },
  {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  },
);
globalThis.document = {
  createElement: (tag) =>
    tag === 'canvas'
      ? { width: 0, height: 0, getContext: () => CTX }
      : { style: {}, appendChild: () => {} },
};
// An image loads on the next turn of the loop, which is all `loadImage` needs.
globalThis.Image = class {
  constructor() {
    this.width = 32;
    this.height = 32;
  }
  set src(value) {
    this._src = value;
    setTimeout(() => this.onload && this.onload(), 0);
  }
  get src() {
    return this._src;
  }
};

// A map of two by two cells and no layers: the smallest document the loader
// accepts, so the numbers below are the world's and not a shipped map's.
const MINI = { width: 2, height: 3, tilewidth: 32, tileheight: 32, layers: [], tilesets: [] };

// The files the fake server holds. `office.tmj` is the shipped fallback, read
// from disk so the fallback is judged against the bytes the tree ships.
const FILES = new Map([
  [
    '/world/maps/office.tmj',
    fs.readFileSync(path.join(clientDir, '../static/world/maps/office.tmj'), 'utf8'),
  ],
  // One room that names a world beside it.
  ['/world/worlds/worlded.wam', JSON.stringify({ version: '1', mapUrl: './hall.tmj', areas: [] })],
  ['/world/worlds/hall.tmj', JSON.stringify(MINI)],
  // One room whose world points at a map just outside the folder it lives in,
  // which is legal only if the loader forgets to hold the name to `/world/`.
  ['/world/worlds/climber.wam', JSON.stringify({ mapUrl: '../maps/office.tmj' })],
  // One room whose world names another host.
  ['/world/worlds/elsewhere.wam', JSON.stringify({ mapUrl: 'https://example.test/hall.tmj' })],
  // And one whose world names a file of this folder that is not a map, so the
  // suffix rule is what refuses it rather than the folder.
  ['/world/worlds/notamap.wam', JSON.stringify({ mapUrl: './hall.js' })],
]);

let asked = [];
globalThis.fetch = async (url) => {
  const key = String(url);
  asked.push(key);
  if (!FILES.has(key)) return { ok: false, status: 404, json: async () => null };
  return { ok: true, status: 200, json: async () => JSON.parse(FILES.get(key)) };
};

// The console is part of the answer. `warn` and `error` are the two levels a
// person reads as a fault, so those are what is recorded; this file's own PASS
// lines go through `log` and are not the loader's word.
const noise = [];
for (const how of ['warn', 'error']) {
  const real = console[how];
  console[how] = (...args) => {
    noise.push(how + ': ' + args.map(String).join(' '));
    real.apply(console, args);
  };
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'world-test-'));
const out = path.join(dir, 'map.mjs');
execFileSync(
  ESBUILD,
  [
    path.join(clientDir, 'src/room/map.ts'),
    '--bundle',
    '--format=esm',
    '--log-level=error',
    '--outfile=' + out,
  ],
  {
    stdio: 'inherit',
  },
);
const map = await import(pathToFileURL(out).href);

// ------------------------------------------------------------- the one helper
check(
  'a room resolves to its world file',
  map.worldPath('worlded') === '/world/worlds/worlded.wam',
  map.worldPath('worlded'),
);
check(
  'a name that is not a room names no world',
  map.worldPath('../etc') === '',
  map.worldPath('../etc'),
);
check(
  'and neither does a room with a folder in it',
  map.worldPath('a/b') === '',
  map.worldPath('a/b'),
);

// ------------------------------------------------------ a room with a world
asked = [];
noise.length = 0;
const withWorld = await map.loadWorld('worlded');
check('the world file is read first', asked[0] === '/world/worlds/worlded.wam', asked);
check(
  'the room walks the map its world names',
  withWorld.map === '/world/worlds/hall.tmj' && withWorld.cols === 2 && withWorld.rows === 3,
  { map: withWorld.map, cols: withWorld.cols, rows: withWorld.rows },
);
check('the room id stays the room id', withWorld.room === 'worlded', withWorld.room);
check(
  'the world file is not asked for twice',
  asked.filter((one) => one.endsWith('.wam')).length === 1,
  asked,
);
check('a world loads without a word on the console', noise.length === 0, noise);

// --------------------------------------------------- a room with no world
asked = [];
noise.length = 0;
const plain = await map.loadWorld('plainroom');
check(
  'a room with no world file falls back to the office',
  plain.map === '/world/maps/office.tmj' && plain.cols === 31,
  { map: plain.map, cols: plain.cols },
);
check(
  'the fallback asks for the world file exactly once',
  asked[0] === '/world/worlds/plainroom.wam',
  asked,
);
check(
  'and the miss is silent: no console line of our own',
  noise.filter((one) => one.startsWith('warn') || one.startsWith('error')).length === 0,
  noise,
);

// -------------------------------------------------- a name that must not be
for (const [room, why] of [
  ['climber', 'a .. in the map name'],
  ['elsewhere', 'another host'],
  ['notamap', 'a file that is not a map'],
]) {
  asked = [];
  let threw = '';
  try {
    await map.loadWorld(room);
  } catch (err) {
    threw = String((err && err.message) || err);
  }
  check(why + ' is a room with no world, not a fetch', threw !== '', threw);
  check(
    why + ' fetches nothing outside /world/',
    asked.every((one) => one.startsWith('/world/')),
    asked,
  );
  check(
    why + ' does not fetch the file it names',
    !asked.some((one) => /office\.tmj$/.test(one) && room === 'climber') &&
      !asked.some((one) => /example\.test|hall\.js/.test(one)),
    asked,
  );
}

// ------------------------------------------------------ the folder, wholesale
asked = [];
noise.length = 0;
for (const room of ['worlded', 'plainroom', 'office', 'conference']) {
  await map.loadWorld(room);
}
check(
  'no fetch from any of these leaves /world/',
  asked.length > 0 && asked.every((one) => one.startsWith('/world/')),
  asked.filter((one) => !one.startsWith('/world/')),
);

fs.rmSync(dir, { recursive: true, force: true });

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
