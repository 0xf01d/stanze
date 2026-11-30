/* A differential check of the loader against the loader the split replaced.
 *
 * Issue #209's constraint on `loadWorld` is not "smaller", it is "smaller and
 * identical": the loader must keep its exact fetch order and its exact state
 * writes or the room comes up wrong. Reading two 340-line bodies side by side
 * does not prove that, so this loads the same maps through both and compares
 * what came out.
 *
 * The old body is not kept in the tree. The `OLD` environment variable points at
 * a directory holding the pre-split `src/` (produced with `git show <rev>:...`),
 * and the two modules are bundled with esbuild and driven through the same fake
 * page: a recording 2d context, a fetch that answers the shipped `/world/` bytes
 * from disk, and an `Image` that loads on the next turn. Everything observable is
 * compared — the map, the pixel size, the canvases in paint order, every zone
 * field, the collision grid, the nav grid, the spawn ladder including each zone a
 * door can name, the script URL, the band canvas dimensions and the record of
 * fetch calls in order.
 *
 * Without `OLD` it says so and passes: the tree has no second copy of the loader
 * to compare against, and a test that silently compared the loader with itself
 * would be worse than one that admits it cannot.
 *
 *   OLD=/tmp/pre209/src node client/tools/loader-parity-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const repoDir = path.resolve(clientDir, '..');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

const OLD = process.env.OLD ? path.resolve(process.env.OLD) : '';
// The loader as it stood before #209 split it. Without an `OLD` directory the
// reference is materialised out of git at this commit — the merge this wave is
// based on — so the check runs by itself in a full clone and skips in a shallow
// one rather than comparing the loader with itself.
const BASE = process.env.BASE || '2e3bd1f';

function referenceDir() {
  if (OLD) return OLD;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'stanze-pre209-'));
  try {
    const archive = execFileSync('git', ['-C', repoDir, 'archive', BASE, 'client/src'], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const tar = spawnSync('tar', ['-x', '-C', tmp], { input: archive });
    if (tar.status !== 0) throw new Error('tar failed');
  } catch (err) {
    console.log('SKIP  no reference loader: ' + String(err.message || err).split('\n')[0]);
    console.log('RESULT: PASS');
    process.exit(0);
  }
  return path.join(tmp, 'client/src');
}

const refDir = referenceDir();

// ---------------------------------------------------------------- the fake page
// The recording context: every draw is written down so a difference in what was
// painted — the cells, their order, the alpha — is visible and not just a
// difference in the returned object.
function recordingCtx(sink) {
  return new Proxy(
    {
      canvas: null,
      globalAlpha: 1,
      imageSmoothingEnabled: false,
      drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh) {
        sink.push([
          'drawImage',
          image && image.tag,
          sx,
          sy,
          sw,
          sh,
          dx,
          dy,
          dw,
          dh,
          this.globalAlpha,
        ]);
      },
      clearRect(x, y, w, h) {
        sink.push(['clearRect', x, y, w, h]);
      },
      getImageData(x, y, w, h) {
        return { data: new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4) };
      },
    },
    {
      get: (target, key) => (key in target ? target[key] : undefined),
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    },
  );
}

// The page a loader touches: canvases that record, images that load, a fetch that
// answers the tree on disk and remembers the order it was asked.
function fakePage() {
  const fetched = [];
  const drawn = [];
  globalThis.document = {
    createElement(tag) {
      if (tag !== 'canvas') return { style: {}, appendChild: () => {} };
      const one = {
        tag: 'canvas-' + drawn.length,
        width: 0,
        height: 0,
        getContext: () => recordingCtx(drawn),
      };
      one.getContext('2d').canvas = one;
      return one;
    },
  };
  globalThis.fetch = async (url) => {
    const rel = String(url).replace(/^\/+/, '');
    fetched.push(rel);
    const file = path.join(repoDir, 'static', rel);
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => null };
    const text = fs.readFileSync(file, 'utf8');
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  let seed = 0;
  globalThis.Image = class {
    constructor() {
      seed++;
      this.tag = 'img-' + seed;
      this.width = 32;
      this.height = 32;
      this.naturalWidth = 32;
      this.naturalHeight = 32;
    }
    set src(value) {
      this._src = value;
      setTimeout(() => this.onload && this.onload(), 0);
    }
    get src() {
      return this._src;
    }
  };
  return { fetched, drawn };
}

// Deterministic randomness, because the spawn ladder draws ten random points: a
// difference in the draws is a difference in the code, not in the dice.
function fixedRandom() {
  let n = 1;
  Math.random = () => {
    n = (n * 16807) % 2147483647;
    return (n - 1) / 2147483646;
  };
}

async function bundle(entry, out) {
  await esbuild.build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    logLevel: 'silent',
    external: [],
  });
  return pathToFileURL(out).href;
}

// Everything a caller can read off a `World`, as plain data. A method is called
// over the whole grid rather than trusted: two closures that answer differently
// are a different world even when the object looks the same.
async function digest(mod, room, part) {
  const page = fakePage();
  fixedRandom();
  const world = await mod.loadWorld(room, undefined, part || '');
  const cols = world.cols;
  const rows = world.rows;
  const cell = world.widthPx / cols;
  const rowH = world.heightPx / rows;
  // The collision grid is sampled on a fence of points inside every cell, not at
  // its centre alone: the body box is 20 by 18 and a probe a few pixels either
  // way can land in the neighbouring cell, so a changed box that a centre-only
  // sample misses is still a different map here.
  const blocked = [];
  for (let cy = 0; cy < rows; cy++) {
    let line = '';
    for (let cx = 0; cx < cols; cx++) {
      let hit = false;
      for (const fx of [0.15, 0.5, 0.85]) {
        for (const fy of [0.15, 0.5, 0.85]) {
          if (world.collision(cx * cell + cell * fx, cy * rowH + rowH * fy)) hit = true;
        }
      }
      line += hit ? '#' : '.';
    }
    blocked.push(line);
  }
  // The two grids the router reads, cell by cell: they are the loader's own
  // numbers and no method is called to get them.
  const grid = (array) =>
    Array.from({ length: rows }, (_, cy) =>
      Array.from(array.slice(cy * cols, cy * cols + cols)).join(''),
    );
  const spawns = {};
  for (const zone of world.zones) spawns[zone.id] = world.startPoint(zone.id);
  return {
    room: world.room,
    map: world.map,
    widthPx: world.widthPx,
    heightPx: world.heightPx,
    cols,
    rows,
    tiles: world.tiles.map((one) => [one.sx, one.sy, one.canvas.width, one.canvas.height]),
    collision: blocked,
    zoneAt: [
      [1, 1],
      [world.widthPx / 2, world.heightPx / 2],
      [world.widthPx - 2, world.heightPx - 2],
    ].map(([x, y]) => world.zoneAt(x, y).map((zone) => zone.id)),
    zones: world.zones.map((zone) => ({ ...zone })),
    images: [...world.images.keys()].sort(),
    above: world.above
      ? {
          w: world.above.rows.width,
          h: world.above.rows.height,
          band: world.above.band,
          heightPx: world.above.heightPx,
          sx: world.above.sx,
          sy: world.above.sy,
          row: [0, world.heightPx / 2, world.heightPx].map((y) => world.above.row(0, y)),
          cover: [0, world.heightPx / 2, world.heightPx].map((y) => world.above.cover(0, y, 32, 8)),
        }
      : null,
    anim: world.anim ? world.anim.cells : null,
    script: world.script,
    nav: {
      cols: world.nav.cols,
      rows: world.nav.rows,
      tileW: world.nav.tileW,
      tileH: world.nav.tileH,
      foot: world.nav.foot,
      fit: grid(world.nav.fit),
      kind: grid(world.nav.kind),
    },
    spawns,
    defaultSpawn: world.startPoint(null),
    // The fetch list is part of the loader's contract, but a room's own world
    // file (#98 §5) is a probe the reference loader could not have made: it is
    // asked for once, it is optional, and a tree with no `/world/worlds/` is
    // the answer every room gives today. It is excluded by name rather than by
    // a wildcard, so an unexpected request beside it is still a difference.
    fetched: page.fetched.filter((one) => !/^world\/worlds\/[^/]+\.wam$/.test(one)),
    drew: page.drawn.length,
  };
}

// The rooms this tree ships a map for, and the two parts of one room: the cases a
// loader has to get right, and the fixtures for the behaviours it reads.
const CASES = [
  ['office', ''],
  ['office', 'conference'],
  ['office', 'partsa'],
  ['office', 'partsb'],
  ['conference', ''],
  ['floorlayer', ''],
  ['anim', ''],
  ['ellipse', ''],
  ['parallax', ''],
  ['evtshare', ''],
  ['evtbad', ''],
  ['sidepanel', ''],
  ['roomfixture', ''],
  ['a-room-with-no-map', ''],
];

// The reference tree predates the group split, so its loader sits at `src/map.ts`
// while the split one lives in `src/room/`. The reference path is resolved against
// the tree it came out of instead of being assumed, or a differential test compares
// something that does not exist and dies with an esbuild resolve error.
const refLoader = path.join(refDir, 'room/map.ts');
const oldUrl = await bundle(
  fs.existsSync(refLoader) ? refLoader : path.join(refDir, 'map.ts'),
  path.join(clientDir, '.old-bundle.mjs'),
);
const newUrl = await bundle(
  path.join(clientDir, 'src/room/map.ts'),
  path.join(clientDir, '.new-bundle.mjs'),
);

let compared = 0;
for (const [room, part] of CASES) {
  // A fresh module instance each time, so neither side keeps a lookup table the
  // other one built.
  const before = await import(oldUrl + '?n=' + compared);
  const oldDigest = await digest(before, room, part).catch((err) => ({ error: String(err) }));
  const after = await import(newUrl + '?n=' + compared);
  const newDigest = await digest(after, room, part).catch((err) => ({ error: String(err) }));
  const label = room + (part ? ' part ' + part : '');
  // Two loaders that both threw would compare equal and prove nothing, so a
  // digest that is an error is a failure of its own.
  check(label + ' loaded on the reference loader', !oldDigest.error, oldDigest.error);
  check(label + ' loaded on the split loader', !newDigest.error, newDigest.error);
  check(
    label + ' answers the same world',
    JSON.stringify(oldDigest) === JSON.stringify(newDigest),
    {
      old: oldDigest,
      new: newDigest,
    },
  );
  compared++;
}

fs.rmSync(path.join(clientDir, '.old-bundle.mjs'), { force: true });
fs.rmSync(path.join(clientDir, '.new-bundle.mjs'), { force: true });

check('every shipped map was compared', compared === CASES.length, compared);

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
