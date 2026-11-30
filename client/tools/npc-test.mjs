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
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const entry = path.join(clientDir, 'src/worky/npcs.ts');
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
check(
  'an id that slugs to nothing is dropped',
  npcSpots([one({ id: '!!!' })], MAP, NONE).length === 0,
);
check('a missing id is dropped', npcSpots([one({ id: undefined })], MAP, NONE).length === 0);

const twin = npcSpots([one({ x: 10 }), one({ x: 200 })], MAP, NONE);
check('a second figure with the same id is not drawn', twin.length === 1 && twin[0].x === 10, twin);

// Two figures on one square would draw as one. The first one asked for wins.
const stacked = npcSpots(
  [one({ id: 'a', x: 64, y: 64 }), one({ id: 'b', x: 64, y: 64 })],
  MAP,
  NONE,
);
check(
  'two figures on one square is one figure',
  stacked.length === 1 && stacked[0].id === 'a',
  stacked,
);

// ---- the name is script text and is cleaned the way a chat line is
const dirty = npcSpots([one({ name: '  the\u0000 gu\u0007ide  ' })], MAP, NONE)[0];
check(
  'a name has no control character in it',
  dirty.name === 'the guide',
  JSON.stringify(dirty.name),
);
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
check(
  'the cell key is the rounded place',
  npcCell(100.4, 99.6) === '100,100',
  npcCell(100.4, 99.6),
);

// A record that is not an object at all must not throw: the host checks the
// message, and this runs again on what it recorded.
check('a record that is not a record is dropped', npcSpots([null, 7, 'x'], MAP, NONE).length === 0);

// --------------------------------------------------- one record is one figure
//
// The point of the module above: an id a script writes reaches the map as the
// same figure the page recorded, or it does not. Two files used to normalise it
// — `scripthost.ts` on the way in and this module on the way out — and a comment
// in each said the two copies agreed. They did not, in one direction that
// mattered: the host's copy cut to 24 characters *after* collapsing runs of
// junk to a dash, so an id whose 24th character was that dash came back one
// character shorter here and two figures the host kept apart met in the draw.
// Nothing reported it; the map simply drew one figure where the script asked
// for two.
//
// So the rule lives once, in `bounds.ts`, and what is pinned here is the
// property that let the copies drift in the first place: normalising what has
// already been normalised is a no-op. A host that slugs and a draw that slugs
// a slug are only safe if this holds, and it is the reason `npcSlug` drops the
// trailing dash the cut can expose rather than leaving it to the next run.
//
// The two functions are named on the module's surface deliberately: the rule is
// one export of the page, and a module that stops exporting it has grown a
// private second copy again. So a missing export is a failure with a sentence,
// not a crash later in this file.
const npcModule = await import(bundle);
const { npcCleanName, npcSlug } = npcModule;
const hasRules = typeof npcSlug === 'function' && typeof npcCleanName === 'function';
check('npcs.ts exports the one id slug and name clean', hasRules, {
  npcSlug: typeof npcSlug,
  npcCleanName: typeof npcCleanName,
});

const wouldSlug = [
  'The Guide!',
  'a.b',
  'naïve café',
  'tab\there',
  'MIXED Case',
  'x\u0000y',
  '  padded  ',
  'a--b',
  'aaaaaaaaaaaaaaaaaaaaaaa-b',
  'n'.repeat(23) + ' b',
  'q' + 'z'.repeat(22) + ' w',
];
if (hasRules) {
  for (const raw of wouldSlug) {
    const once = npcSlug(raw);
    check('a slug is already a slug: ' + JSON.stringify(raw), npcSlug(once) === once, [
      once,
      npcSlug(once),
    ]);
    const name = npcCleanName(raw, once);
    check(
      'a clean name is already clean: ' + JSON.stringify(raw),
      npcCleanName(name, once) === name,
      [name, npcCleanName(name, once)],
    );
  }
  // And the two inputs that slug to one id are told apart only by the dash this
  // rule refuses to leave at the end of a cut: both are 23 `a`s plus a suffix, so
  // both would be the bare 23 `a`s without the second `replace`.
  check(
    'a cut does not leave a trailing dash',
    !npcSlug('a'.repeat(23) + '-b').endsWith('-'),
    npcSlug('a'.repeat(23) + '-b'),
  );
  check(
    'a name cut on a space is not left with one',
    !npcCleanName('x'.repeat(23) + ' tail', 'gid').endsWith(' '),
    npcCleanName('x'.repeat(23) + ' tail', 'gid'),
  );
}

// ------------------------------------------- the frame's half of the channel
//
// `static/script-host.js` is the file a map's script actually sees, and it can
// not import `bounds.ts`: the frame is sandboxed to `allow-scripts`, which is an
// opaque origin with no module graph of this page's. So the two ends are wired
// with a loopback of `postMessage` and the shipped file is run as the frame, the
// way zone-script-test.mjs runs it: what crosses is what is asserted, not a
// second copy of the code under test.
//
// The frame's own hand on a figure is deliberately light — it forwards the id
// and the name a script wrote and lets the page bound both — so the invariant
// here is the stronger one that makes that safe: whatever the frame forwards,
// the id and the name the page records are the id and the name the map draws.
// A figure the host kept is a figure the draw draws, one for one.
const repoDir = path.resolve(clientDir, '..');
const frameDir = fs.mkdtempSync(path.join(os.tmpdir(), 'npcframe-'));
const frameWorld = path.join(frameDir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
const frameFile = path.join(frameDir, 'script-host.mjs');
// The bridge with the import handed to a stub: the frame asks for a /world/
// file of its own origin, which Node's loader cannot fetch, so the stub pins
// the path it asked to run and runs the fixture that lives at it.
const frameRun = path.join(frameWorld, 'frame-run.mjs');
fs.copyFileSync(path.join(repoDir, 'static/script-host.js'), frameFile);
fs.writeFileSync(
  frameRun,
  fs
    .readFileSync(frameFile, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);
const frameMap = path.join(frameWorld, 'fixture-script.js');
fs.writeFileSync(frameMap, 'globalThis.__npcFrameRan = true;\n');
globalThis.__frameImport = (one) => {
  if (new URL(one).pathname !== '/world/maps/fixture-script.js') {
    throw new Error('the frame asked for ' + one);
  }
  return import(pathToFileURL(frameMap).href);
};

const pageListeners = [];
const frameWindow = {
  sent: [],
  postMessage(msg) {
    this.sent.push(msg);
    for (const fn of pageListeners.slice()) fn({ source: frameWindow, data: msg });
  },
};
const pageWindow = {
  addEventListener(type, fn) {
    if (type === 'message') pageListeners.push(fn);
  },
  removeEventListener() {},
};

// The page end, built after the windows exist: `startScript` reaches for
// `window` and `document` at call time, and the frame is an element with the
// shape of an iframe and nothing else.
globalThis.window = pageWindow;
// The page is served at one origin, and the frame it builds is a file of that
// origin: `startScript` resolves the map's script against it.
globalThis.location = {
  href: 'http://x/#r=roomfixture',
  origin: 'http://x',
};
globalThis.document = {
  createElement(tag) {
    if (tag !== 'iframe') throw new Error('unexpected element ' + tag);
    return {
      style: {},
      tabIndex: 0,
      parentNode: null,
      src: '',
      contentWindow: frameWindow,
      setAttribute() {},
      removeAttribute() {},
    };
  },
};

const hostEntry = path.join(clientDir, 'src/worky/scripthost.ts');
const hostBundle = path.join(frameDir, 'host.mjs');
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [hostEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + hostBundle],
  { stdio: 'inherit' },
);
const { startScript } = await import(hostBundle);
const host = startScript('/world/maps/fixture-script.js');
check('the page made a frame for the map script', host.phase() === 'loading', host.phase());

// The frame's globals: its `parent` is the page, and its listeners are its own.
globalThis.parent = {
  postMessage(msg) {
    for (const fn of pageListeners.slice()) fn({ source: frameWindow, data: msg });
  },
};
// The frame runs one of its own origin's files under /world/, as the page
// hands it: the file above is served at that path.
globalThis.location = {
  href: 'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/fixture-script.js'),
  origin: 'http://x',
};
const frameListeners = [];
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};

await import(frameRun);
check('the bridge publishes WA', !!globalThis.WA);
check('the frame listens for the page', frameListeners.length === 1, frameListeners.length);
check('the frame said ready', host.phase() === 'ready', host.phase());

// The names a script may write that a slug or a clean changes: a space, upper
// case, a dot, a non-ASCII letter, a control character, and the two cuts that
// expose a dash or a space at the boundary. Each one goes through the frame's
// own `addNpc`, so what is measured is the shipped channel and not this test's
// idea of it. Eight of them exactly: NPC_MAX is the cap, and a request past it
// is dropped by the host for a reason that has nothing to do with this test.
const CUT = 'a'.repeat(23);
const ask = (id, name, x) => globalThis.WA.room.addNpc(id, name, x, 8);
const asked = [
  ['The Guide!', 'The Guide!'],
  ['a.b', 'a.b'],
  ['naïve café', 'naïve café'],
  ['x\u0000y', 'x\u0000y'],
  // The bare id, then the two that only a trailing dash told apart. All three
  // are 24 characters until the cut does its work.
  [CUT, 'g'],
  [CUT + '-b', 'g'],
  [CUT + '-c', 'g'],
  ['n'.repeat(23) + ' b', 'n'.repeat(23) + ' b'],
];
asked.forEach(([id, name], i) => ask(id, name, 8 + i * 24));

const recordedNpcs = host.npcs();
check('the frame reached the page at all', recordedNpcs.length > 0, recordedNpcs.length);
const wideMap = { width: 4096, height: 256 };
const drawnNpcs = npcSpots(recordedNpcs, wideMap, NONE);
check('one record is one figure', drawnNpcs.length === recordedNpcs.length, [
  recordedNpcs.length,
  drawnNpcs.length,
]);
// Per record, by place: the draw drops a figure on a held cell or a repeated id,
// so a mismatch here is a figure the host kept and the map refused.
const drawnByCell = new Map(drawnNpcs.map((s) => [s.x + ',' + s.y, s]));
for (const record of recordedNpcs) {
  const spot = drawnByCell.get(record.x + ',' + record.y);
  check(
    'the drawn figure is the recorded figure: ' + JSON.stringify([record.id, record.name]),
    !!spot && spot.id === record.id && spot.name === record.name,
    [record, spot],
  );
}

// The two figures the host's own slug once told apart and this module's did not:
// 23 `a`s and a suffix, where the suffix is all a single run of dashes erases.
// The frame forwards both; the page must either keep two figures apart or fold
// them into one *before* recording, never keep two and draw one.
const twins = recordedNpcs.filter((one) => one.id.startsWith('a'.repeat(23)));
check('an id at the cut is recorded once', twins.length === 1, twins);
check(
  'and it is drawn, once',
  drawnNpcs.filter((one) => one.id.startsWith('a'.repeat(23))).length === 1,
  drawnNpcs.map((one) => one.id),
);

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
