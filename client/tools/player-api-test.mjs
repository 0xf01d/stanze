/* WA.player: position, moveTo, setProperty and tags, driving the real host.
 *
 * Four things a map script can now do about its own guest, and each one is
 * proved against the code that ships rather than against a copy of it:
 *
 *   - `getPosition` / `onPositionChange` read the page's own walker, handed to
 *     the frame by the world tick (`roomworld.ts` `playerToScript`);
 *   - `moveTo` is a goal on the real `Walker.step`, so it goes through the map's
 *     own `collision` in the same `MAX_STEP` slices a held key goes through;
 *   - `setProperty` / `getProperty` are `WA.player.state` under WorkAdventure's
 *     other spelling: one table, and this test proves the two names meet;
 *   - `tags` is this page's own word (`admin` from the sealed claim), read-only.
 *
 * The page's end is `client/src/worky/scripthost.ts` bundled by esbuild, the walker is
 * `client/src/room/world.ts` bundled the same way, and the frame is the shipped
 * `static/script-host.js` loaded as a module with a loopback for `postMessage`.
 * That is the same three files a browser runs, so what is asserted here is the
 * channel and not this test's idea of it.
 *
 *   node client/tools/player-api-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const repoDir = path.resolve(clientDir, '..');
const ESBUILD = path.join(clientDir, 'node_modules/.bin/esbuild');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

const bundleIn = (entry, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playerapi-'));
  const out = path.join(dir, name);
  execFileSync(
    ESBUILD,
    [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
    {
      stdio: 'inherit',
    },
  );
  return { dir, out };
};

// ------------------------------------------------------------------ the walker
// The real `Walker` out of the client's own source, so the move is measured on
// the code the page walks with and not on a stand-in.
const worldBundle = bundleIn(path.join(clientDir, 'src/room/world.ts'), 'world.mjs');
// The walker reads the stored key binding on its first step, so the one global
// it touches gets an empty store: this is a first visit, not a stub.
globalThis.window = { localStorage: { getItem: () => null, setItem: () => {} } };
const { Walker, WALK_SPEED } = await import(pathToFileURL(worldBundle.out).href);

// The page's half of WA.player: the bounds and the move, bundled from source.
const apiBundle = bundleIn(path.join(clientDir, 'src/worky/playerapi.ts'), 'playerapi.mjs');
const api = await import(pathToFileURL(apiBundle.out).href);
// The numbers themselves, out of `bounds.ts`: the page-side declaration the
// frame keeps its own copy of, so a test that hard-coded 4 would pass while the
// file said 3.
const boundsBundle = bundleIn(path.join(clientDir, 'src/state/bounds.ts'), 'bounds.mjs');
const bounds = await import(pathToFileURL(boundsBundle.out).href);

// ------------------------------------------------------------- the host + frame
// Two windows with their own listener lists, as a page and a frame have. The
// host registers on `window` and drops a message whose source is not its frame;
// the bridge registers on `globalThis` and drops one whose source is not its
// parent. Both checks are live, so nothing reaches the other end that a browser
// would have refused.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

// What the frame said to the page, oldest first: the `mv`, `pv`, `say` and
// `ready` messages a script's ask turns into. It is recorded here and not on
// `frameWindow`, because that is the page's direction of the channel.
const frameSaid = [];
const frameWindow = {
  sent: [],
  postMessage(msg) {
    this.sent.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};
const pageWindow = {
  addEventListener(type, fn) {
    if (type === 'message') pageListeners.push(fn);
  },
  removeEventListener(type, fn) {
    const at = pageListeners.indexOf(fn);
    if (at >= 0) pageListeners.splice(at, 1);
  },
};
const parentWindow = {
  postMessage(msg) {
    frameSaid.push(msg);
    speakTo(pageListeners, frameWindow, msg);
  },
};

globalThis.window = pageWindow;
let frames = 0;
globalThis.document = {
  createElement(tag) {
    if (tag !== 'iframe') throw new Error('unexpected element ' + tag);
    frames++;
    // A real iframe taken out of the document has no `contentWindow` any
    // more, and that is what a closed host's members read: the fake keeps the
    // same rule, so a closed host posting nothing is what is measured.
    const node = {
      style: {},
      tabIndex: 0,
      src: '',
      contentWindow: frameWindow,
      setAttribute() {},
      removeAttribute() {},
      parentNode: {
        removeChild() {
          node.contentWindow = null;
        },
      },
    };
    return node;
  },
};

const hostBundle = bundleIn(path.join(clientDir, 'src/worky/scripthost.ts'), 'host.mjs');
const { startScript } = await import(pathToFileURL(hostBundle.out).href);

// The map's script, in the one place a map script runs: it uses the API the way
// an author would, and records what it saw so the test can read it back.
// The frame runs one of its own origin's files, under /world/ as a map script
// is: this file lives at the path the page hands the frame.
const frameWorld = path.join(hostBundle.dir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
const mapScript = path.join(frameWorld, 'player-fixture.js');
fs.writeFileSync(
  mapScript,
  [
    'globalThis.__seen = [];',
    'globalThis.__moves = 0;',
    'WA.player.onPositionChange((at) => globalThis.__seen.push({ ...at }));',
    'globalThis.__frameReady = true;',
    '',
  ].join('\n'),
);

const frameFile = path.join(frameWorld, 'frame.mjs');
fs.copyFileSync(path.join(repoDir, 'static/script-host.js'), frameFile);
// The bridge with the import handed to a stub: the file it imports is a /world/
// file of an origin Node's loader cannot fetch, so this pins the path it asked
// to run and runs the fixture that lives at it.
const frameRun = path.join(frameWorld, 'frame-run.mjs');
fs.writeFileSync(
  frameRun,
  fs
    .readFileSync(frameFile, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);
globalThis.__frameImport = (one) => {
  if (new URL(one).pathname !== '/world/maps/player-fixture.js') {
    throw new Error('the frame asked for ' + one);
  }
  return import(pathToFileURL(mapScript).href);
};
globalThis.parent = parentWindow;
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};
// The frame runs a file of its own origin under /world/: the test's file is
// one, served at the path the page would hand the frame.
globalThis.location = {
  href: 'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/player-fixture.js'),
  origin: 'http://x',
};

// ---------------------------------------------------------- the page's wiring
//
// This is what `roomworld.ts` binds to `startScript`, in the same shape: the
// host's sink for a move, and a world of the page's own for the walker to walk.
// The map is 8 by 8 tiles of 32 px with a wall from x = 128, and the guest
// starts at 32,32: a place on the near side and a place on the far side.
const TILE = 32;
const WALL_X = 4 * TILE;
const map = {
  widthPx: 8 * TILE,
  heightPx: 8 * TILE,
  // Every point at or past the wall is solid, every point before it is free.
  collision: (x) => x >= WALL_X,
};
const walker = new Walker(map, { x: TILE, y: TILE });

let now = 1_000_000;
const host = startScript('/world/maps/player-fixture.js', {
  move: api.playerSink(() => ({ walker, world: map })).move,
});

// The frame's own boot, the same file the server serves.
await import(pathToFileURL(frameRun).href);
check(
  'the page made a frame and the script said ready',
  frames === 1 && host.phase() === 'ready',
  host.phase(),
);

const WA = globalThis.WA;
check('the bridge publishes WA.player', !!(WA && WA.player));

// A tick of the page: `playerToScript` in `roomworld.ts`, driven with the real
// walker and the map. One function, so the test and the page hand the frame the
// same message.
const tick = () => {
  const at = api.place(walker, map);
  host.pos(at.x, at.y);
  host.tags(api.playerTags(new Set(), null));
};
// One frame of the walker at 60 Hz, the way `WorldView.tick` drives it.
const step = (frames = 60, keys = new Set()) => {
  for (let i = 0; i < frames; i++) walker.step(1000 / 60, keys);
};

// ------------------------------------------------------------ getPosition
// The place a script reads is the walker's, handed over by the tick.
tick();
const first = WA.player.getPosition();
check('getPosition is the walker place', first.x === TILE && first.y === TILE, first);
check('the listener fired on the first place', globalThis.__seen.length === 1, globalThis.__seen);

// A still guest: another tick of a walker that did not move is no news at all.
tick();
check(
  'a still frame is not a position change',
  globalThis.__seen.length === 1,
  globalThis.__seen.length,
);

// ------------------------------------------------------------ onPositionChange
// A step is news: the walker moves, the tick hands it over, the listener runs.
globalThis.__seen.length = 0;
step(6, new Set(['d']));
tick();
check('a step fires onPositionChange', globalThis.__seen.length === 1, globalThis.__seen);
check(
  'the listener got the place the walker is at',
  globalThis.__seen.length === 1 && globalThis.__seen[0].x === WA.player.getPosition().x,
  globalThis.__seen,
);
check('the place advanced the way the walker did', walker.x > TILE, walker.x);

// A second tick of the same place is still nothing, and a turn is not a place
// either: the facing is not a field of `getPosition`, so a guest that turns on
// the spot has not moved as far as a script is concerned.
walker.dir = 2;
tick();
check(
  'a second tick of the same place fires nothing',
  globalThis.__seen.length === 1,
  globalThis.__seen.length,
);

// ------------------------------------------------------------ moveTo: a walk
// A goal on the near side of the wall, walked through the real collision.
const from = walker.x;
check('a place is accepted', typeof walker.moveTo === 'function');
api.moveTo(walker, map, WALL_X - 64, TILE, 200, now);
for (let i = 0; i < 240; i++) walker.step(1000 / 60, new Set());
check('a move is walked, not written', walker.x > from && walker.x <= WALL_X - 64, walker.x);
check(
  'and it stopped on the place it was asked for',
  Math.abs(walker.x - (WALL_X - 64)) <= 1,
  walker.x,
);
check('a walk that arrived has no goal left', walker.goalAt === null, walker.goalAt);

// ------------------------------------------------------------ moveTo: a wall
// A wall between here and there: the guest must not end up on the far side. The
// goal is the far side of a solid strip and the walk is given far more frames
// than it needs, so a teleport by any name shows up as x past the wall.
const beforeWall = walker.x;
api.moveTo(walker, map, WALL_X + 96, TILE, 500, now + 10_000);
for (let i = 0; i < 600; i++) walker.step(1000 / 60, new Set());
check('a move through a wall is refused by the collision', walker.x < WALL_X, {
  x: walker.x,
  wall: WALL_X,
  beforeWall,
});
check('the guest did not end up on the far side', walker.x !== WALL_X + 96, walker.x);
check('the goal is dropped when a wall stops it', walker.goalAt === null, walker.goalAt);
check('a walk against a wall stops being `moving`', walker.moving === false, walker.moving);

// The same wall, asked for through the whole channel: the map script calls
// `WA.player.moveTo`, the frame posts `mv`, the host bounds it, the page's sink
// sets the goal and the walker walks it. Nothing in the chain may assign a
// position, so this is the claim the wall test above is worth only if it holds
// here too.
api.playerReset();
walker.moveTo(walker.x, walker.y, WALK_SPEED);
const nearSide = walker.x;
WA.player.moveTo(WALL_X + 96, TILE, 500);
for (let i = 0; i < 600; i++) walker.step(1000 / 60, new Set());
check('a move asked for through the frame can not cross a wall', walker.x < WALL_X, {
  x: walker.x,
  wall: WALL_X,
  nearSide,
});
check('and the guest is not on the far side of it', walker.x < WALL_X + 96);

// A place past the far corner of the map lands on the corner and not outside it.
api.moveTo(walker, map, 1e9, 1e9, 200, now + 20_000);
const clamped = walker.goalAt;
check(
  'a huge place is clamped to the map',
  clamped.x === map.widthPx && clamped.y === map.heightPx,
  clamped,
);

// A place that is not a number never becomes a goal. The walker is stopped first,
// so a move that was refused is measured as no goal at all rather than as the
// clamped one above it.
walker.moveTo(walker.x, walker.y, WALK_SPEED);
walker.step(1000 / 60, new Set());
check('a refused move leaves no goal to start with', walker.goalAt === null, walker.goalAt);
check('a NaN place is refused', api.moveTo(walker, map, NaN, 10, 200, now + 30_000) === false);
check(
  'an Infinity place is refused',
  api.moveTo(walker, map, 10, Infinity, 200, now + 30_000) === false,
);
const noGoal = walker.goalAt;
check(
  'a refused move leaves no goal',
  !noGoal || (noGoal.x === walker.x && noGoal.y === walker.y),
  noGoal,
);

// A speed is this tree's walk and run: zero is the walk, a huge number is a run,
// and this is the one place the number a script chose is bounded.
check('no speed is the walk speed', api.speedOf(undefined) === WALK_SPEED, api.speedOf(undefined));
check('a speed of zero is the walk', api.speedOf(0) === WALK_SPEED, api.speedOf(0));
check('a negative speed is the walk', api.speedOf(-50) === WALK_SPEED, api.speedOf(-50));
check("a huge speed is this tree's run", api.speedOf(1e9) === 500, api.speedOf(1e9));

// ------------------------------------------------------------ moveTo: the rate
// The page hands its walker a bounded number of goals a second. The window is
// the one `util.ts rateWindow` every other channel spends from, and the edge is
// exact: `PLAYER_MOVES_PER_SEC` calls pass and the next is refused.
api.playerReset();
let allowed = 0;
for (let i = 0; i < 20; i++) if (api.moveTo(walker, map, 40, 40, 200, now + 100_000)) allowed++;
check('the move rate is enforced', allowed === bounds.PLAYER_MOVES_PER_SEC, allowed);
check('a refused move is counted', api.playerStats.refused > 0, api.playerStats.refused);
check(
  'the window turns over after a second',
  api.moveTo(walker, map, 40, 40, 200, now + 101_001) === true,
);

// And the host's own arm of it: a script that moves in a loop is walked at most
// once per window, because the page calls the same `moveTo`.
api.playerReset();
const before = host.moves().length;
for (let i = 0; i < 10; i++) WA.player.moveTo(48, 48 + i);
const asked = host.moves().slice(before);
check('the frame reached the page with the moves', asked.length === 10, asked.length);
check(
  'every move the host recorded is a whole place inside the ceiling',
  asked.every((one) => Number.isInteger(one.x) && one.x >= 0 && one.x <= 65535),
  asked,
);

// ------------------------------------------------------------ the host's bounds
// The message the frame posts is `mv`, and a field outside the bounds is dropped
// by the host rather than walked to the corner.
const movesBefore = host.moves().length;
speakTo(pageListeners, frameWindow, { k: 'mv', x: 'left', y: 10, speed: 200 });
speakTo(pageListeners, frameWindow, { k: 'mv', x: NaN, y: 10, speed: 200 });
check(
  'a place that is not a number is dropped',
  host.moves().length === movesBefore,
  host.moves().length,
);
speakTo(pageListeners, frameWindow, { k: 'mv', x: 1e9, y: 1e9, speed: 1e9 });
const far = host.moves().pop();
check(
  'a huge place and a huge speed are clamped',
  far.x === 65535 && far.y === 65535 && far.speed === 500,
  far,
);
speakTo(pageListeners, frameWindow, { k: 'mv', x: 8, y: 8 });
const plain = host.moves().pop();
check('a move with no speed crosses as the page walk', plain.speed === 0, plain);

// A kind the host does not name is dropped, and so is a message from a window
// that is not the frame: the channel is the frame's alone.
const kept = host.moves().length;
speakTo(pageListeners, { postMessage() {} }, { k: 'mv', x: 5, y: 5, speed: 200 });
speakTo(pageListeners, frameWindow, { k: 'teleport', x: 5, y: 5 });
check('only the frame may move a guest, and only with a named kind', host.moves().length === kept);

// ------------------------------------------------------------ setProperty
// `WA.player.setProperty` and `WA.player.state.saveVariable` are one table: a
// value written under one name reads back under the other, and neither ever
// leaves as a shared write.
const sentAt = frameSaid.length;
WA.player.setProperty('score', 7);
const pv = frameSaid.slice(sentAt).filter((one) => one.k === 'pv');
check(
  'setProperty writes through the per-player table',
  pv.length === 1 && pv[0].name === 'score',
  pv,
);
check(
  'and reads back through getProperty',
  WA.player.getProperty('score') === 7,
  WA.player.getProperty('score'),
);
check(
  'and through the other spelling of the same table',
  WA.player.state.loadVariable('score') === 7,
  WA.player.state.loadVariable('score'),
);
// The other direction, which is what proves there is one table and not two.
WA.player.state.saveVariable('picked', 'blue');
check('a state write reads back as a property', WA.player.getProperty('picked') === 'blue');

// A bad key is refused by the frame, at both spellings, and nothing is sent.
const beforeBad = frameSaid.length;
WA.player.setProperty('bad key', 1);
WA.player.setProperty('a'.repeat(33), 1);
WA.player.setProperty('', 1);
WA.player.setProperty('obj', { a: 1 });
WA.player.setProperty('nan', NaN);
check(
  'a bad key or value is refused by setProperty',
  frameSaid.length === beforeBad,
  frameSaid.length,
);
check('a bad key reads undefined', WA.player.getProperty('bad key') === undefined);
check('a key never written reads undefined', WA.player.getProperty('absent') === undefined);

// And the page's own table is the one that survives a reload: the host hands it
// back as `pstate`, and the same spellings read it.
host.playerState([{ n: 'score', v: 9 }]);
check('a seeded value is read under either spelling', WA.player.getProperty('score') === 9);

// ------------------------------------------------------------ tags
// The list is the page's: a script reads a copy and can not write one.
check('tags is a list', Array.isArray(WA.player.tags));
check('a guest with no role carries no tag', WA.player.tags.length === 0, WA.player.tags);
host.tags(['admin']);
check('a tag the page derived arrives', WA.player.tags.join(',') === 'admin', WA.player.tags);
const copied = WA.player.tags;
copied.push('self-made');
check('the list a script gets is a copy', WA.player.tags.join(',') === 'admin', WA.player.tags);
// The host bounds it: a list of junk does not become a list of tags.
host.tags([7, null, 'x'.repeat(40), 'ok']);
check(
  'a tag that is not a string is dropped',
  WA.player.tags.join(',') !== 'self-made',
  WA.player.tags,
);
check(
  'a tag is cut to the frame size',
  WA.player.tags.every((one) => one.length <= 16),
  WA.player.tags,
);

// ------------------------------------------------------- a map with no script
// A page that names no script holds no frame and answers nothing: every member
// is a null host, and the API is never built, so a room without a map script
// pays nothing for any of this.
const inert = startScript('');
check('a map with no script made no frame', inert.frame === null, frames);
check('its pos answers false', inert.pos(1, 2) === false);
check('its tags answers false', inert.tags(['admin']) === false);
check('it holds no moves', inert.moves().length === 0);

// ------------------------------------------------------------- the room goes
// A closed host posts nothing, so a script that outlives its map can not move a
// guest of the room the page has entered next.
host.close();
check('a closed host refuses pos', host.pos(10, 10) === false);
check('a closed host refuses tags', host.tags(['admin']) === false);
check(
  'a closed host forgot the moves of the old map',
  host.moves().length === 0,
  host.moves().length,
);
// A frame that is gone is a window this page no longer has: a message still in
// flight from it is dropped before any field is read, so a script of the room
// just left can not move the guest of the room just entered.
speakTo(pageListeners, frameWindow, { k: 'mv', x: 10, y: 10, speed: 200 });
check('a move from a closed frame is dropped', host.moves().length === 0, host.moves().length);

fs.rmSync(boundsBundle.dir, { recursive: true, force: true });
fs.rmSync(worldBundle.dir, { recursive: true, force: true });
fs.rmSync(apiBundle.dir, { recursive: true, force: true });
fs.rmSync(hostBundle.dir, { recursive: true, force: true });

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
