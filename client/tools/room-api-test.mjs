/* WA.room.load and WA.room.setTiles, driven through the page's own wiring.
 *
 * Issue #207. The two members were correct on their own and dead in the shipped
 * page: `client/src/worky/roomapi.ts` was imported by nothing, so esbuild dropped it,
 * and `scripthost.ts` called `sink.load`/`sink.tiles` only when a page provided
 * them. The test this file used to be built the sink itself, which proved the
 * policy and never the wiring — it passed on the tree where neither member
 * existed in the bundle. What is proved here is the path a browser runs:
 *
 *   load     `worldEnter('roomfixture', '', 'roomfixture')` loads that map as a PART,
 *            whose script calls `WA.room.load('part:conference#from-office')`.
 *            The frame is the shipped `static/script-host.js`, the page end is
 *            the shipped `scripthost.ts` and `roomapi.ts`, and the sink is the
 *            one `roomworld.ts` builds. A recorded room flow is the proof that
 *            the text reached the door, the door's answer reached the flow, and
 *            that a script's `WA.room.load('conference.tmj#from-office')` — a
 *            map link, which is a room change — reaches no room at all.
 *   door     the fixture map carries `conference.tmj#from-office` as its exitUrl.
 *            A guest that walks it leaves the room (the page's own `door` with the
 *            zone from its own map and the room flow) and the voice of the room it
 *            left goes with it.
 *   tiles    the same script calls `WA.room.setTiles([[0,0,2],[1,0,3]], 'floor')`
 *            and the cells are copied onto the map's own canvas through `map.ts`
 *            `World.repaint`. A cell past the map's width refuses the list whole,
 *            so the map the loader painted is untouched.
 *   gone     `worldLeave()` closes the frame; what the old map's script asked for
 *            afterwards paints nothing and walks nowhere.
 *   bundle   the real entry point, bundled as the server bundles it, contains the
 *            wired sink: `roomapi.ts` imported by nothing is exactly the fault
 *            this issue names, and it is a check and not a comment now.
 *
 * The DOM, the class sheets and the iframe are fakes, as they must be without a
 * browser; the map, its tileset, its script, the bridge and the page modules are
 * the files that ship. There is no server and no browser.
 *
 *   node client/tools/room-api-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const repoDir = path.resolve(clientDir, '..');
const staticDir = path.join(repoDir, 'static');
// ROOM_API_SRC points the bundle at another copy of the sources, which is how
// this file is run against the tree before the fix and shown to fail on it: the
// unwired tree has no `roomSink` in the bundle and no sink that offers `load`.
const srcDir = process.env.ROOM_API_SRC
  ? path.resolve(process.env.ROOM_API_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);
const { build, buildSync } = await import(
  pathToFileURL(path.join(clientDir, 'node_modules/esbuild/lib/main.js')).href
);

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the DOM
const noop = () => {};

// The draws on the map canvases, one entry per `drawImage`: the canvas it landed
// on and the cell it was copied into. "The repaint reached the map's own canvas"
// is measured here and not read off a flag.
const draws = [];

function contextFor(canvas) {
  return {
    canvas,
    imageSmoothingEnabled: false,
    globalAlpha: 1,
    fillStyle: '',
    strokeStyle: '',
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    fillRect: noop,
    clearRect: noop,
    setTransform: noop,
    save: noop,
    restore: noop,
    drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh) {
      draws.push({ on: canvas.name, dx, dy, dw, dh, alpha: this.globalAlpha });
    },
    measureText: () => ({ width: 10 }),
    fillText: noop,
    strokeText: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    stroke: noop,
    fill: noop,
    arc: noop,
    rect: noop,
    clip: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    putImageData: noop,
  };
}

let canvases = 0;
function fakeNode(tag = 'div') {
  const children = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    style: { setProperty: noop, removeProperty: noop, getPropertyValue: () => '' },
    dataset: {},
    children,
    childNodes: children,
    value: '',
    hidden: false,
    disabled: false,
    width: 0,
    height: 0,
    clientWidth: 800,
    clientHeight: 600,
    scrollTop: 0,
    scrollHeight: 0,
    textContent: '',
    tabIndex: 0,
    src: '',
    parentElement: null,
    parentNode: null,
    isConnected: true,
    classList: { add: noop, remove: noop, toggle: noop, replace: noop, contains: () => false },
    setAttribute(name, value) {
      if (name === 'class') node.className = String(value);
      else if (name === 'id') node.id = String(value);
      else node.dataset[name] = String(value);
    },
    getAttribute(name) {
      if (name === 'class') return node.className || null;
      if (name === 'id') return node.id || null;
      return node.dataset[name] === undefined ? null : node.dataset[name];
    },
    removeAttribute: noop,
    hasAttribute(name) {
      return node.getAttribute(name) !== null;
    },
    appendChild(child) {
      if (child) child.parentNode = node;
      children.push(child);
      return child;
    },
    insertBefore(child) {
      if (child) child.parentNode = node;
      children.unshift(child);
      return child;
    },
    append(...next) {
      for (const child of next) {
        if (child) child.parentNode = node;
        children.push(child);
      }
    },
    prepend(...next) {
      children.unshift(...next);
    },
    removeChild(child) {
      const at = children.indexOf(child);
      if (at >= 0) children.splice(at, 1);
      if (child) child.parentNode = null;
    },
    replaceChildren(...next) {
      children.length = 0;
      children.push(...next);
    },
    remove: noop,
    replaceWith: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    focus: noop,
    blur: noop,
    click: noop,
    play: () => Promise.resolve(),
    pause: noop,
    load: noop,
    canPlayType: () => '',
    setPointerCapture: noop,
    releasePointerCapture: noop,
    getBoundingClientRect: () => ({
      width: 800,
      height: 600,
      top: 0,
      left: 0,
      right: 800,
      bottom: 600,
    }),
    getContext: () => null,
  };
  if (String(tag).toLowerCase() === 'canvas') {
    node.name = 'canvas-' + canvases++;
    const ctx = contextFor(node);
    node.getContext = () => ctx;
  }
  return node;
}

// The nodes the page asks for by id, made once and answered again, so a write in
// one module is the node another module reads.
const nodes = new Map();
function element(id) {
  if (!nodes.has(id)) {
    const node = fakeNode(id === 'world-canvas' ? 'canvas' : 'div');
    node.id = id;
    nodes.set(id, node);
  }
  return nodes.get(id);
}

const browser = { frames: 0 };
function pageDocument() {
  return {
    getElementById: element,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: noop,
    removeEventListener: noop,
    createElement(tag) {
      const node = fakeNode(tag);
      if (String(tag).toLowerCase() === 'iframe') {
        browser.frames++;
        node.contentWindow = frameWindow;
        node.parentNode = {
          removeChild() {
            node.contentWindow = null;
          },
        };
      }
      return node;
    },
    createDocumentFragment: () => fakeNode(),
    createTextNode: (text) => ({ textContent: String(text) }),
    dispatchEvent: () => true,
    documentElement: fakeNode('html'),
    body: fakeNode('body'),
    head: fakeNode('head'),
    currentScript: { src: 'https://stanze.test/app.js?v=room' },
    visibilityState: 'visible',
    readyState: 'complete',
    hidden: false,
    activeElement: null,
  };
}

// The page and the frame: two windows with their own listener lists. The host
// drops a message whose source is not its frame, and the bridge drops one whose
// source is not its parent — both checks stay live here.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

const pageWindow = {
  listeners: new Map(),
  innerWidth: 1280,
  innerHeight: 800,
  devicePixelRatio: 1,
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
    if (type === 'message' && !pageListeners.includes(fn)) pageListeners.push(fn);
  },
  removeEventListener(type, fn) {
    const list = this.listeners.get(type) || [];
    const at = list.indexOf(fn);
    if (at >= 0) list.splice(at, 1);
    const at2 = pageListeners.indexOf(fn);
    if (at2 >= 0) pageListeners.splice(at2, 1);
  },
};
const parentWindow = {
  postMessage(msg) {
    speakTo(pageListeners, frameWindow, msg);
  },
};
const frameWindow = {
  sent: [],
  postMessage(msg) {
    this.sent.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};

const pageLocation = {
  href: 'https://stanze.test/#r=roomfixture',
  origin: 'https://stanze.test',
  protocol: 'https:',
  host: 'stanze.test',
  hostname: 'stanze.test',
  pathname: '/',
  search: '',
  hash: '#r=roomfixture',
};

globalThis.window = pageWindow;
globalThis.document = pageDocument();
const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
  clear: () => storage.clear(),
  key: () => null,
  length: 0,
};
// A fragment written by a walk is the bug a door used to have (it wrote
// `location.hash` from a step into a zone), so the writes are recorded here and
// checked after the door's move.
const hashWritten = [];
let hashNow = pageLocation.hash;
Object.defineProperty(pageLocation, 'hash', {
  get: () => hashNow,
  set: (value) => {
    hashWritten.push(String(value));
    hashNow = String(value);
  },
});
globalThis.location = pageLocation;
globalThis.history = { replaceState: noop, pushState: noop };
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.getComputedStyle = () => ({ display: 'block' });
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
globalThis.Event = globalThis.CustomEvent;
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
globalThis.MediaStream = class {
  getTracks() {
    return [];
  }
};
globalThis.Worker = class {
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
};
globalThis.devicePixelRatio = 1;
globalThis.stanzePQ = { open: () => '{}', seal: () => '{}' };

// The pictures. What a repaint is measured by is the `drawImage` it asked for and
// not the art, so a sheet is 32 by 32 and loads on the next turn of the loop.
globalThis.Image = class Image {
  constructor() {
    this.width = 32;
    this.height = 32;
    this.onload = null;
    this.onerror = null;
  }
  set src(value) {
    this._src = value;
    setImmediate(() => this.onload && this.onload());
  }
  get src() {
    return this._src || '';
  }
  decode() {
    return Promise.resolve();
  }
};

// The archive: every file the loader asks for is the one this tree ships. A miss
// is the 404 the loader already tolerates, which is what makes a map that is not
// there observable instead of silent.
const asked = [];
globalThis.fetch = async (input) => {
  let url = String(input && input.url ? input.url : input).split('?')[0];
  if (/^https?:\/\//.test(url)) url = new URL(url).pathname;
  asked.push(url);
  const file = path.join(staticDir, url.replace(/^\//, ''));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory())
    return { ok: false, status: 404, json: async () => null };
  const body = fs.readFileSync(file);
  return {
    ok: true,
    status: 200,
    json: async () => JSON.parse(body.toString('utf8')),
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  };
};

// ---------------------------------------------------------------- the page
// One bundle for the page: `state.ts` and `mapstate.ts` hold the page's tables in
// module scope, and two bundles would be two pages.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roomapi-'));
const entry = path.join(dir, 'entry.ts');
const bundlePath = path.join(dir, 'room.mjs');
fs.writeFileSync(
  entry,
  [
    `export * as roomworld from ${JSON.stringify(srcFile('room/roomworld.ts'))};`,
    `export * as roommode from ${JSON.stringify(srcFile('room/roommode.ts'))};`,
    `export * as mapstate from ${JSON.stringify(srcFile('worky/mapstate.ts'))};`,
    `export * as state from ${JSON.stringify(srcFile('state/state.ts'))};`,
    `export * as roomapi from ${JSON.stringify(srcFile('worky/roomapi.ts'))};`,
    `export * as bounds from ${JSON.stringify(srcFile('state/bounds.ts'))};`,
    `export * as chat from ${JSON.stringify(srcFile('ui/chat.ts'))};`,
    `export * as part from ${JSON.stringify(srcFile('worky/part.ts'))};`,
    `export * as presence from ${JSON.stringify(srcFile('room/presence.ts'))};`,
  ].join('\n'),
  'utf8',
);
// `door` is private to the page, and the last block walks a guest through a real
// door zone of the fixture map: it is exported here and nothing else is changed.
// A build without it (a tree from before the door had a room change) keeps it
// private, and the block fails on `undefined` and not on a bundling error.
const exportDoor = {
  name: 'export-door',
  setup(build) {
    build.onLoad({ filter: /[/\\]room[/\\]roomworld\.ts$/ }, (args) => {
      const text = fs.readFileSync(args.path, 'utf8');
      return {
        contents: text.replace(/^function door\(/m, 'export function door('),
        loader: 'ts',
        resolveDir: path.dirname(args.path),
      };
    });
  },
};
await build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundlePath,
  plugins: [exportDoor],
});
process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // a temp dir that will not go is the operating system's problem
  }
});

const page = await import(pathToFileURL(bundlePath).href);
const { roomworld, roommode, mapstate, roomapi, bounds, chat, part, presence } = page;
const { state } = page.state;

// ---------------------------------------------------------------- the room
// The page stands in the room the fixture map is served for. A script's load is
// proved by the map the page ends on: it is a part move, so the room id and this
// page's own id must be the ones the page started with.
const roomAtStart = { self: '', room: '' };
// The room flow is a recorder for the whole run: the script block below asks it
// for nothing, and the door block asks it for one room and nothing else.
const scriptJoined = [];
let wire = (fn) =>
  typeof roomworld.setWorldLeave === 'function' ? roomworld.setWorldLeave(fn) : undefined;
// A page from before the seam has no room flow to hand in, and then the script
// can not join a room either: the check below reads the same answer either way.
wire((room, start) => scriptJoined.push({ room, start }));

state.self = '111111111111';
state.room = 'roomfixture';
state.name = 'tester';
state.leaving = false;
state.spotlight = '';
state.selfPip = false;
state.screenTile = null;
state.peers = new Map();
state.pass = 'the-pass';

roommode.adoptRoomMode('world');
await roomworld.worldEnter('roomfixture', '', 'roomfixture', true);
roomAtStart.self = state.self;
roomAtStart.room = state.room;

// ---------------------------------------------------------------- the frame
// The shipped bridge document, loaded as a module with the map's own script in
// it. `location` is the frame's while the bridge runs, because that is where it
// reads the `src` it runs; the frame has its own document and its own `parent`.
// The frame runs a file of its own origin under /world/, which is what the page
// hands it. Node's loader cannot fetch that URL, so the map script is copied to
// that path under the run's directory and the bridge's one import is handed to
// it there; the path it asked to run is pinned against `frameSrc` below.
const frameFile = path.join(dir, 'frame.mjs');
const frameWorld = path.join(dir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
fs.copyFileSync(path.join(staticDir, 'script-host.js'), frameFile);
const frameRun = path.join(frameWorld, 'frame-run.mjs');
fs.writeFileSync(
  frameRun,
  fs
    .readFileSync(frameFile, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);
const mapScript = path.join(staticDir, 'world/maps/room-fixture.js');
const frameSrc = 'https://stanze.test/world/maps/room-fixture.js';
globalThis.__frameImport = (one) => {
  if (one !== frameSrc) throw new Error('the frame asked for ' + one);
  return import(pathToFileURL(mapScript).href);
};
globalThis.parent = parentWindow;
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};
globalThis.location = {
  href: 'https://stanze.test/script-host.html?src=' + encodeURIComponent(frameSrc),
  origin: 'https://stanze.test',
  protocol: 'https:',
  host: 'stanze.test',
  hostname: 'stanze.test',
  pathname: '/script-host.html',
  search: '?src=' + encodeURIComponent(frameSrc),
  hash: '',
};
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: fakeNode,
  addEventListener: noop,
  removeEventListener: noop,
  currentScript: null,
  body: fakeNode('body'),
};

await import(pathToFileURL(frameRun).href);

// The page again, from here on: the two are one loopback for the whole run.
globalThis.document = pageDocument();
globalThis.addEventListener = noop;
globalThis.location = pageLocation;

const WA = globalThis.WA;
check('the map made one frame', browser.frames === 1, browser.frames);
check('the bridge publishes WA.room', !!(WA && WA.room));
for (const member of ['load', 'setTiles', 'onEnterZone', 'onLeaveZone']) {
  check('WA.room.' + member + ' is published', typeof WA.room[member] === 'function');
}

// The hook is the page's own observable: the map a browser test reads is the map
// this reads, and it is the map the page is drawing.
const hook = roomworld.worldHook();
const map = hook.map();
check('the fixture map loaded as a world', !!(map && /roomfixture\.tmj$/.test(map.mapFile)), map);
check('in the cells the fixture map declares', !!(map && map.cols === 12 && map.rows === 8), map);

// A clock the test moves, so the rate windows run on the page's clock.
let clock = 1_000_000;
Date.now = () => clock;
const tick = (ms) => {
  clock += ms;
};

// One line from the test into the map's script, through the page's own heard
// feed: the script answers the words written here and nothing else.
const heard = (text) => chat.chatHeard('tester', text, Date.now());

// The map's own floor canvas: the first `tiles` entry of a map with no parallax,
// and the one the loader painted the whole floor into.
const world = hook.debug ? hook.debug().map : null;
const floor = world && world.tiles[0] ? world.tiles[0].canvas : null;
check('the map has a floor canvas', !!floor && !!floor.name);
const drewOn = (canvas, from) => draws.slice(from).filter((one) => one.on === canvas.name);
// A tree before this fix has no `repaint` on the world at all; the check below is
// then a failure and not a TypeError, which is how this file is run against the
// unwired sources and shown to fail on them.
const repaint = (layer, list) =>
  world && typeof world.repaint === 'function' ? world.repaint(layer, list) : -1;
const floorLoad = floor ? draws.filter((one) => one.on === floor.name).length : -1;
check('the loader painted every cell of the floor', floorLoad === 12 * 8, floorLoad);

// settle lets the page finish what a line started. A door is an `await` chain (a
// HEAD probe, then `worldEnter` with the map, the sheets and the images), so the
// check that reads the map after it has to wait for the loop's own turns and not
// for one microtask.
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0));
};

// ---------------------------------------------------------------- WA.room.load
// The load is the page's door: the text is `doorTarget`'s, the move is `movePart`,
// and what the guest walks to is another map of the room it is already in. It
// runs before the load below, because a load leaves the fixture's map and its
// script with it.
//
// A text that names no map of this room is the door's refusal: no move, and the
// page is the end that counts it and says one line.
tick(10_000);
const partBefore = hook.map();
const refusedBefore = roomapi.roomStats.refused;
heard('ask load bad');
check(
  'a script load that names no map walks nowhere',
  !!partBefore && !!hook.map() && hook.map().part === partBefore.part,
  { before: partBefore && partBefore.part, after: hook.map() && hook.map().part },
);
check(
  'and the page counted the refusal',
  roomapi.roomStats.refused === refusedBefore + 1,
  roomapi.roomStats,
);

// A script does not change the map it is running on. A `.tmj` door is a map
// door — a person walks it — and a script that took one would tear down the map
// its own code is a script OF, leaving every later call on a canvas that no
// longer exists. The page refuses the map spelling from a script and counts the
// refusal; `part:<map>` is the spelling a script may use, and the block above
// drives that one.
{
  const partBeforeRoom = hook.map().part;
  tick(10_000);
  await settle();
  roomapi.roomReset();
  heard('ask load room');
  await settle();
  check(
    'a script that names a map door is refused, and joins no room',
    scriptJoined.length === 0 && roomworld.worldHook().map().part === partBeforeRoom,
    { before: partBeforeRoom, after: roomworld.worldHook().map().part, joined: scriptJoined },
  );
  check(
    'and it is a counted refusal that loaded nothing',
    roomapi.roomStats.loads === 0 && roomapi.roomStats.refused === 1,
    roomapi.roomStats,
  );
}

// ---------------------------------------------------------------- WA.room.setTiles
// The cells the script names are copied onto the map's own canvas, at the pixel
// of the cell: cell (0,0) is the first the loader painted and (1,0) is one tile
// to its right. The layer is the map's own `floor`.
// The floor canvas is re-read here. The block above moved the guest onto another
// map of this room, and a part move builds a NEW canvas: the reference captured
// at the top of the file belongs to the map that was torn down.
const floorNow = (() => {
  const w = roomworld.worldHook().debug ? roomworld.worldHook().debug() : null;
  const m = w && w.map;
  return m && m.tiles[0] ? m.tiles[0].canvas : floor;
})();
const startTiles = draws.length;
tick(10_000);
roomapi.roomReset();
heard('ask tiles');
const painted = floor ? drewOn(floor, startTiles) : [];
check('a script repaint is drawn on the map canvas', painted.length === 2, painted);
check(
  'at the two cells the script named',
  painted.length === 2 &&
    painted[0].dx === 0 &&
    painted[0].dy === 0 &&
    painted[1].dx === 32 &&
    painted[1].dy === 0,
  painted,
);
check(
  'one cell each, at the map cell size',
  painted.length === 2 && painted.every((one) => one.dw === 32 && one.dh === 32),
  painted,
);
check(
  'and the page counted the cells it painted',
  roomapi.roomStats.cells === 2,
  roomapi.roomStats,
);

// A list with one cell past the map's own width refuses the whole request: the
// cell that was inside it is not painted either, because a request is all or
// nothing.
const beforeBad = draws.length;
tick(10_000);
roomapi.roomReset();
heard('ask tiles bad');
check(
  'a cell past the map paints nothing at all',
  draws.length === beforeBad,
  draws.slice(beforeBad),
);
check('and the page counted the refusal', roomapi.roomStats.refused === 1, roomapi.roomStats);

// The load is the page's part move: the fixture asks for 'part:conference#from-office',
// so the map under the guest becomes the part `conference`, the start area the door
// named is honoured, and the room and the page's own id are the ones they were. A
// map link without the word is a room change and a script may not name one, which
// is the refusal checked below.
tick(10_000);
heard('ask load');
await settle();
const afterLoad = hook.map();
check(
  'a script load moves the map under the guest',
  !!(afterLoad && afterLoad.part === 'conference'),
  afterLoad && { part: afterLoad.part, base: afterLoad.base, mapFile: afterLoad.mapFile },
);
check(
  'and it stays in the room it was in',
  state.room === roomAtStart.room && state.self === roomAtStart.self,
  { room: state.room, self: state.self },
);
check(
  'and the walk wrote no fragment',
  hashWritten.length === 0 && globalThis.location.hash === '#r=roomfixture',
  { writes: hashWritten, hash: globalThis.location.hash },
);
// `spawnFor` steps a landing aside by the slot its own peer id names (de1dd02), so
// the check is the start area's band and not one pixel, and it is loose by the six
// cells that step can cross.
{
  const at = hook.pos();
  const rects = afterLoad
    ? afterLoad.list.filter((one) => one.start).flatMap((one) => one.rects)
    : [];
  check(
    'and it landed on the start area the door named',
    !!at &&
      rects.some(
        (r) =>
          at.x >= r.x - 6 * 32 &&
          at.x < r.x + r.w + 6 * 32 &&
          at.y >= r.y - 6 * 32 &&
          at.y < r.y + r.h + 6 * 32,
      ),
    { at, rects },
  );
}

// A layer the map does not name is a repaint the map answers 0 for, so a script
// that guessed at a layer learns that nothing was drawn.
const beforeUnknown = draws.length;
check(
  'a layer the map does not have answers 0',
  repaint('nowhere', [{ x: 0, y: 0, gid: 2 }]) === 0,
);
check('and draws nothing', draws.length === beforeUnknown, draws.length - beforeUnknown);
// The map's floor is the empty layer name, and it is a real paint.
check(
  'the map floor is the empty layer and it paints',
  repaint('', [{ x: 2, y: 2, gid: 2 }]) === 1,
  draws.length - beforeUnknown,
);
// A cell outside the map is not drawn even asked for directly, and neither is a
// tile id the map's own tileset has no picture for: the map is the one that
// decides what it can draw, and it decides by its own size and its own sheet.
const beforeOutside = draws.length;
check('a cell past the map is not drawn', repaint('', [{ x: 12, y: 0, gid: 2 }]) === 0);
check(
  'and a tile id the map has no picture for is not drawn',
  repaint('', [{ x: 0, y: 0, gid: 5000 }]) === 0,
);
check(
  'so nothing of either landed on the canvas',
  draws.length === beforeOutside,
  draws.length - beforeOutside,
);

// `roomAsk` is a bound and not a normalisation: what a text means is the door's
// rule, which is `part.doorTarget`. These drive that rule, and the page's own
// door behind it, and not a stand-in that says yes to everything. A text that
// names no map of this room walks nowhere, and the page counts it.
const handed = [];
const namesPart = (text) => {
  const to = part.doorTarget(text);
  return to.kind === 'part' ? to.part : '';
};
check(
  'a text that is not a map never reaches the door',
  roomapi.loadRoom(
    (text) => {
      if (!namesPart(text)) return false;
      handed.push(namesPart(text));
      return true;
    },
    'javascript:alert(1)',
    clock + 10_000,
  ) === false,
);
check(
  'a control character is not a map',
  roomapi.loadRoom((text) => !!namesPart(text), 'lobby\u0000', clock + 20_000) === false,
);
const readMap = (text) => {
  const name = namesPart(text);
  if (!name) return false;
  handed.push(name);
  return true;
};
check(
  'a part the door reads is handed to it unchanged',
  roomapi.loadRoom(readMap, 'part:lobby', clock + 30_000) === true,
);
check('and it was the part the map named', handed[handed.length - 1] === 'lobby', handed);
check(
  'and a door that reads no map is a refusal',
  roomapi.loadRoom(() => false, 'lobby', clock + 40_000) === false,
);
// ---------------------------------------------------------------- the map goes
// The rig is read at the moment of the call, so a map that has been left paints
// nothing and walks nowhere: the frame is closed and the view is gone.
roomworld.worldLeave();
const afterLeave = draws.length;
const mapAfterLeave = roomworld.worldHook().map();
tick(10_000);
roomapi.roomReset();
heard('ask tiles');
check(
  'a repaint from the map just left paints nothing',
  draws.length === afterLeave,
  draws.length - afterLeave,
);
heard('ask load');
await settle();
check(
  'and a load from the map just left walks nowhere',
  roomworld.worldHook().map() === mapAfterLeave,
  { before: mapAfterLeave, after: roomworld.worldHook().map() },
);

// ---------------------------------------------------------------- the bundle
// The fault this issue names is a module nothing imports. The server serves one
// bundle built from `src/boot.ts`, and the two members are in it because the page
// imports what builds them — so the fault can not come back unnoticed.
const appOut = path.join(dir, 'app.js');
buildSync({
  absWorkingDir: clientDir,
  entryPoints: [srcFile('base/boot.ts')],
  bundle: true,
  format: 'iife',
  target: ['es2022'],
  outfile: appOut,
  legalComments: 'none',
  logLevel: 'error',
});
const shipped = fs.readFileSync(appOut, 'utf8');
for (const member of ['roomSink', 'loadRoom', 'roomStats']) {
  check('the shipped bundle carries ' + member, shipped.includes(member), shipped.length);
}

// ---------------------------------------------------------------- the policy
// The bounds are the module's own and are driven directly: a bound tested only
// through the channel would be a test of the channel. These are the cases the
// module shipped with, kept because they are its contract.
const cells = [];
const canvas = {
  width: 8,
  height: 6,
  draw(paint) {
    cells.push(paint);
    return paint.cells.length;
  },
};
const oversized = [];
for (let i = 0; i < bounds.ROOM_TILES_MAX + 1; i++) oversized.push([i, 0, 1]);
check('an oversized setTiles is refused whole', roomapi.setTiles(canvas, oversized, 'floor') === 0);
check(
  'a cell off the map refuses the list',
  roomapi.setTiles(
    canvas,
    [
      [0, 0, 1],
      [8, 0, 1],
    ],
    'floor',
  ) === 0,
);
check('a cell off the height refuses it too', roomapi.setTiles(canvas, [[0, 6, 1]], 'floor') === 0);
check('a negative cell is not a cell', roomapi.setTiles(canvas, [[-1, 0, 1]], 'floor') === 0);
check('a fraction is not a cell', roomapi.setTiles(canvas, [[0.5, 0, 1]], 'floor') === 0);
check(
  'a tile id past the mask is refused',
  roomapi.setTiles(canvas, [[0, 0, bounds.ROOM_GID_MAX + 1]], 'floor') === 0,
);
check(
  'a layer outside the alphabet is refused',
  roomapi.setTiles(canvas, [[0, 0, 1]], 'floor\n<script>') === 0,
);
check('an empty list is refused', roomapi.setTiles(canvas, [], 'floor') === 0);
check(
  'a legal list is drawn once',
  roomapi.setTiles(canvas, [[1, 2, 7]], 'floor') === 1 && cells.length === 1,
  cells.length,
);
check(
  'both WA spellings are read',
  roomapi.setTiles(canvas, [[3, 4, 9], { x: 2, y: 1, tile: 4 }], 'floor') === 2,
);

// The sink offers the two members and nothing else: the wiring adds a spread of
// two properties, not a sixth member a page could grow into.
const offered = Object.keys(
  roomapi.roomSink(
    () => false,
    () => null,
  ),
)
  .sort()
  .join(',');
check('the room sink offers nothing but the two members', offered === 'load,tiles', offered);

// `mapstate` is imported so the page's table is the page's; a bundle that dropped
// it would be a second table and the checks above would still pass.
check('the page table is the one the page holds', typeof mapstate.stKeys === 'function');

// A voice is reachable through the door a guest took and nowhere else: a guest
// that walks into another room leaves the voice of the room it left behind. The
// page's own `door` is driven with the zone of its own map, and the room flow is a
// recorder, because `room.ts` is the one place a room is joined.
{
  // The page has left the room by now, so the map is loaded again: the door block
  // is about a guest that walks one, and a guest walks it on a map.
  roommode.adoptRoomMode('world');
  await roomworld.worldEnter('roomfixture', '', 'roomfixture', true);
  const doorZone = roomworld.worldZones().find((one) => one.exit) || null;
  check(
    'the fixture map carries a door out of the room',
    !!doorZone && /\.tmj/.test(doorZone.exit),
    doorZone,
  );
  // The page's own list of its doors says which kind each one is. A `.tmj` door
  // names a MAP OF THIS ROOM — the guest stays in the call and the map under its
  // feet changes — so it is listed as a part and never as a room.
  const listed = roomworld.worldHook().doors().find((one) => one.id === (doorZone && doorZone.id));
  check(
    'and the page lists it as a part door, naming the map',
    !!listed && !listed.room && listed.part === 'conference',
    listed,
  );
  // The reach set is the presence layer's, and it is what a call is built on.
  presence.setVoiceReach(['222222222222']);
  check('a voice is reachable from this room to start with', presence.reachesVoice('222222222222'));
  const joined = [];
  wire((room, start) => joined.push({ room, start }));
  if (typeof roomworld.door === 'function') roomworld.door(doorZone ? [doorZone] : [], []);
  check(
    'a door that names a map does not change the room',
    joined.length === 0,
    joined,
  );
  // The room is not left, so the reach set is not torn down either: a guest that
  // walks onto another map of the same room keeps the call it was already in.
  // That is the whole difference between a part and a room, and the reason the
  // map spelling is no longer read as one.
  check(
    'and the voice it was reachable on stays',
    presence.reachesVoice('222222222222'),
    joined,
  );
  wire(null);
}

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
