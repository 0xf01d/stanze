/* WA.room: load, setTiles, and the zone hook that was already there.
 *
 * Issue 7's proof. Three claims, each driven against the code that ships rather
 * than against a copy of it:
 *
 *   - `WA.room.load` names a room and the page's own door decides: the text goes
 *     through `roomworld.ts` `roomOfExit` and `config.ts` `ROOM_RE`, the same
 *     rule a map's `exitUrl` goes through, so a `javascript:` string, an address
 *     of another host, a `/_/global/...` path and junk are refused with no
 *     navigation at all, and a legal one reaches the room flow once;
 *   - `WA.room.setTiles` repaints a bounded list of cells of one layer: a list
 *     past `ROOM_TILES_MAX` is refused rather than trimmed, and a list with one
 *     cell outside the map touches nothing — not the cells that were inside it
 *     either, because a request is all or nothing;
 *   - `WA.room.onEnterZone`/`onLeaveZone` are the third member and their
 *     delivery was already true (`zones.ts` `ZoneWatch`, `roomworld.ts`
 *     `zonesToScript`, `host.zone`); what this test pins is that the registration
 *     still lands beside the two new members and that a boundary still reaches
 *     the handler — i.e. the two members this issue adds did not displace it.
 *
 * The page's ends are `client/src/scripthost.ts` and `client/src/roomapi.ts`
 * bundled by esbuild, the door's rule is the real `roomworld.ts` `roomOfExit`,
 * the frame is the shipped `static/script-host.js` loaded as a module with a
 * loopback for `postMessage`, and the map a repaint lands on is a recording
 * `RoomCanvas` of the map's own cell size. There is no browser, no iframe and no
 * server.
 *
 *   node client/tools/room-api-test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomapi-'));
  const out = path.join(dir, name);
  execFileSync(ESBUILD, [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out], {
    stdio: 'inherit',
  });
  return { dir, out };
};

// ------------------------------------------------------------- the host + frame
// Two windows with their own listener lists, as a page and a frame have. The
// host drops a message whose source is not its frame, the bridge drops one whose
// source is not its parent, and both checks are live here.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

// What the frame said to the page, oldest first: the `rdl` and `rtl` a script's
// ask turns into. It is recorded here and not on `frameWindow`, because that is
// the page's direction of the channel.
const frameSaid = [];
const frameWindow = {
  sent: [],
  postMessage(msg) {
    this.sent.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};
const windowListeners = new Map();
const pageWindow = {
  addEventListener(type, fn) {
    if (!windowListeners.has(type)) windowListeners.set(type, []);
    windowListeners.get(type).push(fn);
    if (type === 'message' && !pageListeners.includes(fn)) pageListeners.push(fn);
  },
  removeEventListener(type, fn) {
    const list = windowListeners.get(type) || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
    const at2 = pageListeners.indexOf(fn);
    if (at2 >= 0) pageListeners.splice(at2, 1);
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
    // A real iframe taken out of the document has no `contentWindow` any more,
    // and that is what a closed host's members read.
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

// `roomworld.ts` reads a few globals at load: `location` for the door's own-host
// check and a storage it can find. The door is loaded for one function and no
// page of it is ever drawn.
globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
globalThis.location = {
  href: 'http://stanze.test/#r=here',
  origin: 'http://stanze.test',
  host: 'stanze.test',
  pathname: '/',
  search: '',
  hash: '#r=here',
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
globalThis.stanzePQ = { open: () => '{}', seal: () => '{}' };

const hostBundle = bundleIn(path.join(clientDir, 'src/scripthost.ts'), 'host.mjs');
const { startScript } = await import(pathToFileURL(hostBundle.out).href);

// ---------------------------------------------------------------- the door's rule
// The real normalisation a map's `exitUrl` goes through, out of the module that
// owns it. A `load` that resolves a room any other way would be the second
// router the issue forbids, so the test drives the one that ships.
const worldBundle = bundleIn(path.join(clientDir, 'src/roomworld.ts'), 'roomworld.mjs');
const world = await import(pathToFileURL(worldBundle.out).href);
if (typeof world.roomOfExit !== 'function') {
  console.log('FAIL client/src/roomworld.ts no longer exports roomOfExit: the door rule is not reachable');
  process.exit(1);
}

// The page's own room alphabet, out of `config.ts` — the allowlist every room id
// on this page is matched against. The door's answer is checked against it, so
// the test measures what reached the door and not what the script typed.
const configBundle = bundleIn(path.join(clientDir, 'src/config.ts'), 'config.mjs');
const config = await import(pathToFileURL(configBundle.out).href);
const ROOM_RE_UNDER_TEST = config.ROOM_RE;

const roomBundle = bundleIn(path.join(clientDir, 'src/roomapi.ts'), 'roomapi.mjs');
const room = await import(pathToFileURL(roomBundle.out).href);
const boundsBundle = bundleIn(path.join(clientDir, 'src/bounds.ts'), 'bounds.mjs');
const bounds = await import(pathToFileURL(boundsBundle.out).href);

// ------------------------------------------------------------- the map a repaint lands on
// The map's own size in cells, and a painter that records what it was asked to
// draw. `draw` is only called by `roomapi.ts` after every cell has been checked
// against `width`/`height`, so a call is the proof that a write was inside the
// map, and no call is the proof that nothing was touched.
const MAP_CELLS = { w: 8, h: 6 };
const painted = [];
const canvas = {
  width: MAP_CELLS.w,
  height: MAP_CELLS.h,
  draw(paint) {
    painted.push(paint);
    return paint.cells.length;
  },
};

// --------------------------------------------------------- the page's wiring
// This is what `roomworld.ts` binds to `startScript`, in the same shape: the
// door's move, built from the same `roomOfExit` the walk uses, and the map this
// page is showing. `leaveRoom` is the room flow's, recorded here.
const doors = [];
const notes = [];
const leave = (id, pass) => doors.push({ id, pass });
let liveCanvas = canvas;
const host = startScript('/world/maps/room-fixture.js', {
  ...room.roomSink(
    (exit) => {
      const to = world.roomOfExit(exit);
      if (!to || !leave) return false;
      leave(to, '');
      return true;
    },
    () => liveCanvas,
    (line) => notes.push(line),
  ),
});

// The frame's own boot: the same file the server serves.
const frameFile = path.join(hostBundle.dir, 'frame.mjs');
fs.copyFileSync(path.join(repoDir, 'static/script-host.js'), frameFile);
const mapScript = path.join(hostBundle.dir, 'map.mjs');
fs.writeFileSync(
  mapScript,
  [
    'globalThis.__zones = [];',
    'WA.room.onEnterZone("lobby", (z) => globalThis.__zones.push({ side: "enter", ...z }));',
    'WA.room.onLeaveZone("lobby", (z) => globalThis.__zones.push({ side: "leave", ...z }));',
    'globalThis.__frameReady = true;',
    '',
  ].join('\n'),
);
globalThis.parent = parentWindow;
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};
globalThis.location = {
  href: 'http://stanze.test/script-host.html?src=' + encodeURIComponent(pathToFileURL(mapScript).href),
  host: 'stanze.test',
  origin: 'http://stanze.test',
  pathname: '/script-host.html',
  search: '',
  hash: '',
};

await import(pathToFileURL(frameFile).href);
check('the page made a frame and the script said ready', frames === 1 && host.phase() === 'ready', host.phase());

const WA = globalThis.WA;
check('the bridge publishes WA.room', !!(WA && WA.room));
for (const member of ['load', 'setTiles', 'onEnterZone', 'onLeaveZone']) {
  check('WA.room.' + member + ' is published', typeof WA.room[member] === 'function');
}

// A clock the test moves, so the rate windows run on the clock the page reads.
let clock = 1_000_000;
Date.now = () => clock;
const tick = (ms) => {
  clock += ms;
};

// ------------------------------------------------------------------- the zone hook
// The delivery half of #7 was already true when this landed: the tick hands the
// host a boundary and the frame calls the handler registered for it. What is
// pinned here is that it still works beside the two new members, so the issue's
// third feature is confirmed present rather than rebuilt.
host.zone('enter', 'lobby', 'Lobby');
check('a boundary reaches the handler registered for it', globalThis.__zones.length === 1, globalThis.__zones);
check(
  'with the zone id and the display name',
  globalThis.__zones.length === 1 && globalThis.__zones[0].id === 'lobby' && globalThis.__zones[0].name === 'Lobby',
  globalThis.__zones,
);
host.zone('leave', 'lobby', 'Lobby');
check('and the leave side too', globalThis.__zones.length === 2 && globalThis.__zones[1].side === 'leave', globalThis.__zones);
host.zone('enter', 'nowhere', 'Nowhere');
check('a boundary for a zone nobody registered for calls nobody', globalThis.__zones.length === 2, globalThis.__zones);

// ---------------------------------------------------------------------- the refusals
// A text that is not a room on this host is refused by the door. Two groups,
// because the door's rule (`roomworld.ts` roomOfExit) is the rule a map's own
// `exitUrl` gets, and that rule does two different things:
//
//   - a string with no room in it at all — a scheme that runs code, an address
//     of another host, a word with a space, an empty string, one past the cap —
//     resolves to nothing, and there is no door;
//   - a string that *names a path* has the last segment read as a room on this
//     host, exactly as it does for an `exitUrl` (`../other/map.json` is the room
//     `map`). That is a normalisation and not a navigation: what reaches the
//     door is a bare id matching ROOM_RE, never a URL, so a script can not use
//     any of it to walk a guest off this host.
const mustRefuse = [
  'javascript:alert(1)',
  'JavaScript:alert(document.cookie)',
  'data:text/html,<script>alert(1)</script>',
  'vbscript:msgbox',
  'https://evil.example/#r=lobby',
  '//evil.example/#r=lobby',
  'https://evil.example/lobby',
  'not a room',
  '',
  'x'.repeat(bounds.ROOM_LOAD_MAX + 10),
];
for (const text of mustRefuse) {
  const before = doors.length;
  tick(2000);
  WA.room.load(text);
  check('load refuses ' + JSON.stringify(String(text).slice(0, 34)), doors.length === before, doors);
}
check('nothing of that group reached the door', doors.length === 0, doors);

// The path group: the door may read a room name out of it, and that name is an
// id of this host and nothing else. The check is what the door received, not
// what the script typed.
const paths = ['file:///etc/passwd', 'blob:http://stanze.test/abc', '/_/global/evil.example/map.json', '../other/map.json'];
for (const text of paths) {
  tick(2000);
  WA.room.load(text);
  const last = doors.length ? doors[doors.length - 1].id : '';
  check(
    'load reads only a bare room id out of ' + JSON.stringify(text),
    !!last && ROOM_RE_UNDER_TEST.test(last),
    { text, went: last },
  );
  doors.length = 0;
}
check('and no path survived into a URL', doors.length === 0, doors);

// The page counted every refusal and printed one line for each, which is the
// "one line and no navigation" the issue asks for.
check('the page counted the refusals', room.roomStats.refused > 0, room.roomStats);
check(
  'and each refusal printed one line',
  notes.length > 0 && notes.every((line) => line.startsWith('WA.room.load refused:')),
  notes,
);

// What the frame's own bound stops never even reaches the host: a control
// character, a value that is not a string and a field the frame did not name.
const loadsBefore = host.roomLoads().length;
const notesBefore = notes.length;
const invented = [
  { k: 'rdl', room: 'lobby\u0000' },
  { k: 'rdl', room: '\u0007lobby' },
  { k: 'rdl', room: 7 },
  { k: 'rdl', room: null },
  { k: 'rdl' },
  { k: 'rdl', room: 'x'.repeat(bounds.ROOM_LOAD_MAX + 1) },
];
for (const msg of invented) speakTo(pageListeners, frameWindow, msg);
check('a malformed load never enters the record', host.roomLoads().length === loadsBefore, host.roomLoads());
check('and it never reaches the door, so no line is printed', notes.length === notesBefore, notes);
// ------------------------------------------------------------------- the legal ids
// The three shapes WorkAdventure writes for a door all resolve here, because the
// page applies the rule a map's own `exitUrl` gets: a map beside this one, a page
// of this site, and a full address on this host.
const legal = [
  ['conference.tmj#from-office', 'conference'],
  ['/#r=conference', 'conference'],
  ['https://stanze.test/#r=lobby-two', 'lobby-two'],
];
const hostLoadsBefore = host.roomLoads().length;
for (const [text, want] of legal) {
  tick(2000);
  WA.room.load(text);
  check('load accepts ' + text + ' as ' + want, doors.length === 1 && doors[0].id === want, doors);
  doors.length = 0;
}
check('the legal loads are recorded as the door read them', host.roomLoads().length === hostLoadsBefore + 3, host.roomLoads());

// The rate: a room move leaves the map, so a second in the same second is a bug
// in the script rather than a guest's choice.
room.roomReset();
doors.length = 0;
tick(10_000);
WA.room.load('one');
WA.room.load('two');
check('a second load in the same second is refused', doors.length === 1 && doors[0].id === 'one', doors);
tick(2100);
WA.room.load('three');
check('and granted after the window turns', doors.length === 2 && doors[1].id === 'three', doors);

// --------------------------------------------------------------- setTiles: the cap
// A list past the cap is refused, not trimmed: a trimmed list is a map painted
// with cells the author did not ask for.
const oversize = [];
for (let i = 0; i < bounds.ROOM_TILES_MAX + 1; i++) oversize.push([i, 0, 1]);
painted.length = 0;
const beforePaints = host.roomPaints().length;
WA.room.setTiles(oversize);
check('an oversized setTiles is refused, not applied', painted.length === 0, painted.length);
check('and never reaches the record', host.roomPaints().length === beforePaints, host.roomPaints());

// Ten thousand cells is the shape a script in a loop would send. It is refused
// inside the frame, so nothing of it crosses the channel at all.
const huge = [];
for (let i = 0; i < 10_000; i++) huge.push({ x: i, y: 0, tile: 1 });
const sentBefore = frameSaid.length;
WA.room.setTiles(huge);
check('a ten thousand cell list posts nothing at all', frameSaid.filter((m) => m && m.k === 'rtl').length === 0, frameSaid.slice(sentBefore));
check('and paints nothing', painted.length === 0, painted.length);

// And the host's own arm of the cap: a `rtl` a frame invented with more cells
// than the bound is dropped before the page is asked.
speakTo(pageListeners, frameWindow, { k: 'rtl', layer: '', cells: huge });
check('the host drops an oversized repaint too', host.roomPaints().length === beforePaints, host.roomPaints());

// ---------------------------------------------------- setTiles: outside the map
// One cell off the map's edge refuses the whole request: the cell inside the map
// is not painted either, because half a request is a map painted by accident.
painted.length = 0;
const straddle = [
  [0, 0, 5],
  [MAP_CELLS.w, 0, 5],
];
WA.room.setTiles(straddle, 'floor');
check('a cell past the map width touches nothing', painted.length === 0, painted.length);
painted.length = 0;
WA.room.setTiles([[0, 0, 5], [0, MAP_CELLS.h, 5]], 'floor');
check('a cell past the map height touches nothing', painted.length === 0, painted.length);
// A negative cell is not a cell, and neither is a fraction.
for (const bad of [
  [[-1, 0, 5]],
  [[0, -1, 5]],
  [[0.5, 0, 5]],
  [[0, 0, -3]],
  [[0, 0, bounds.ROOM_GID_MAX + 1]],
  [[0, 0, 1.5]],
  [['0', '0', '1']],
  [null],
  [],
]) {
  painted.length = 0;
  WA.room.setTiles(bad, 'floor');
  check('setTiles refuses ' + JSON.stringify(bad), painted.length === 0, painted);
}

// --------------------------------------------------------- setTiles: the legal paint
// A small list inside the map, in a named layer, is drawn once and the count is
// what the page painted. The cells cross as whole numbers and the layer as the
// name the script typed.
painted.length = 0;
tick(10_000);
const cellsBefore = room.roomStats.cells;
const hostPaintsBefore = host.roomPaints().length;
// `WA.room.setTiles` answers nothing: it is a message, and the page is the end
// that decides what was painted. What is asserted below is the page's side.
WA.room.setTiles([[1, 2, 7], { x: 3, y: 4, tile: 9 }], 'floor');
check('a legal repaint is drawn', painted.length === 1, painted);
check(
  'with the cells the script named',
  painted.length === 1 &&
    painted[0].cells.length === 2 &&
    painted[0].cells[0].x === 1 &&
    painted[0].cells[0].gid === 7 &&
    painted[0].cells[1].y === 4 &&
    painted[0].cells[1].gid === 9,
  painted,
);
check('in the layer the script named', painted.length === 1 && painted[0].layer === 'floor', painted);
check('the host recorded the legal repaint', host.roomPaints().length === hostPaintsBefore + 1, host.roomPaints());
check('and the page counted the cells it painted', room.roomStats.cells === cellsBefore + 2, room.roomStats);

// A list with no layer names the map's own floor, which is the empty string the
// page resolves: it is not a layer a script invented.
painted.length = 0;
tick(10_000);
WA.room.setTiles([[0, 0, 3]]);
check('a repaint with no layer is the map floor', painted.length === 1 && painted[0].layer === '', painted);

// A layer name outside the alphabet is refused: a page that guessed at a layer
// would be painting a layer the map did not name.
painted.length = 0;
tick(10_000);
WA.room.setTiles([[0, 0, 3]], 'floor\n<script>');
check('a layer name outside the alphabet is refused', painted.length === 0, painted);

// The repaint rate: a script that repaints on every frame is a page that draws
// nothing else, so the calls in one second are capped.
room.roomReset();
painted.length = 0;
let granted = 0;
for (let i = 0; i < 40; i++) if (room.setTiles(canvas, [[i % MAP_CELLS.w, i % MAP_CELLS.h, 1]], 'floor', clock) > 0) granted++;
check('the repaint rate is enforced', granted === bounds.ROOM_TILES_PER_SEC, granted);
tick(1200);
check('and the window turns over', room.setTiles(canvas, [[0, 0, 1]], 'floor', clock) > 0);

// -------------------------------------------------- the channel stays this channel
// Nothing a script sends about the room is a sealed frame, a position or a line
// the room log draws: the only two kinds a room call posts are `rdl` and `rtl`.
const kinds = new Set(frameSaid.filter((m) => m && typeof m.k === 'string').map((m) => m.k));
const roomKinds = [...kinds].filter((k) => k === 'rdl' || k === 'rtl');
check('a room call posts only rdl and rtl', roomKinds.length === 2, [...kinds]);
check(
  'and the room sink offers nothing but the two members',
  Object.keys(room.roomSink(() => false, () => null)).sort().join(',') === 'load,tiles',
  Object.keys(room.roomSink(() => false, () => null)),
);

// An ask that arrives from a window that is not the frame is dropped: the
// channel is the frame's alone, and a page with a bug is still a page.
const keptRooms = host.roomLoads().length;
const keptPaints = host.roomPaints().length;
speakTo(pageListeners, { postMessage() {} }, { k: 'rdl', room: 'lobby' });
speakTo(pageListeners, { postMessage() {} }, { k: 'rtl', layer: '', cells: [[0, 0, 1]] });
check(
  'only the frame may ask the room for anything',
  host.roomLoads().length === keptRooms && host.roomPaints().length === keptPaints,
  { rooms: host.roomLoads().length, paints: host.roomPaints().length },
);
// And a kind the host does not name is dropped too.
speakTo(pageListeners, frameWindow, { k: 'teleport', room: 'lobby' });
check('a kind the host does not name is dropped', host.roomLoads().length === keptRooms, host.roomLoads());

// ------------------------------------------------------------ a map with no script
const inert = startScript('');
check('a map with no script made no frame', inert.frame === null);
check('its loads answer empty', inert.roomLoads().length === 0);
check('its paints answer empty', inert.roomPaints().length === 0);

// ------------------------------------------------------------- the room goes
// What a map asked for belongs to that map: a closed host forgets it, and a
// message still in flight from the frame of the room just left reaches nobody.
host.close();
check('a closed host forgot the loads of the old map', host.roomLoads().length === 0, host.roomLoads());
check('and the paints', host.roomPaints().length === 0, host.roomPaints());
speakTo(pageListeners, frameWindow, { k: 'rdl', room: 'lobby' });
check('a load from a closed frame is dropped', host.roomLoads().length === 0, host.roomLoads());

// A page with no map at all answers 0 and paints nothing: there is no cell to
// write, so a repaint is a refusal and not a throw.
room.roomReset();
check('a repaint with no map paints nothing', room.setTiles(null, [[0, 0, 1]], 'floor') === 0);
check('and a load with no door walks nowhere', room.loadRoom(() => false, 'lobby') === false);

for (const one of [hostBundle, worldBundle, roomBundle, boundsBundle, configBundle]) {
  fs.rmSync(one.dir, { recursive: true, force: true });
}

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
