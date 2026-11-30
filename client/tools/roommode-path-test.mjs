/* The room's kind is in the join link, and the link is what decides.
 *
 * Issue #52, decision in meta #145: option 4 with option 2 as the fallback. The
 * mode is a path segment in the room URL — `/world/<room>` and `/call/<room>` —
 * so the join link decides, the lobby only pre-fills it, and a room in `/call/`
 * ignores the world toggle entirely and renders the grid. A room named without a
 * segment keeps today's behaviour, which is a world.
 *
 * This page serves the single document at `/` and nothing else ("No SPA
 * fallback"), so the segment is read from the fragment as well as from a path:
 * `#call/<room>` and `#world/<room>` are the spellings this build writes and
 * reads, and a server that one day serves the page under a path needs no change
 * here. A room id in a path would also land in an access log, which is the same
 * reason the room itself has always lived in the fragment.
 *
 * What is asserted, against the modules that run rather than against a copy of
 * the regex:
 *
 *   the parse         `#call/<room>`, `#world/<room>`, `/call/<room>`, the old
 *                     `#r=<room>` and a bare name; and the words that are not a
 *                     kind, which are refused and never repaired
 *   not a room        `/world/maps/office.tmj` is a map path and names no room
 *   the link          built from the room's own kind, never from a pick
 *   the fragment      a call room writes `#call/<room>` and a world keeps `#r=`
 *   the view          a call room renders the grid and never asks for a map, a
 *                     world room loads one, and a world with no map falls back to
 *                     the grid
 *   the toggle        inert in both kinds: the hook that would repaint it only
 *                     ever repaints the view the room already has
 *   no storage        no mode is read from or written to `localStorage`
 *
 * The modules are loaded whole through esbuild, the way the page loads them, and
 * only the browser globals a module-level read touches are stubbed. `fetch` is a
 * recorder, so "a call room never asked for a map" is a fact about the requests
 * that went out and not about an internal flag.
 *
 *   node client/tools/roommode-path-test.mjs
 */
'use strict';

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// ROOMMODE_PATH_SRC points the bundle at another copy of the sources, which is
// how this file is run against the code before the change and shown to fail on
// it.
const srcDir = process.env.ROOMMODE_PATH_SRC
  ? path.resolve(process.env.ROOMMODE_PATH_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);
// Print the source path, so a transcript shows which tree ran.
console.log('TREE ' + srcDir + ' (' + (process.env.ROOMMODE_PATH_SRC ? 'ROOMMODE_PATH_SRC' : 'default') + ')');

// ---------------------------------------------------------------- the page
const noop = () => {};
const disk = new Map();

globalThis.window = globalThis;
globalThis.localStorage = {
  getItem: (key) => (disk.has(key) ? disk.get(key) : null),
  setItem: (key, value) => disk.set(key, String(value)),
  removeItem: (key) => disk.delete(key),
  key: (i) => [...disk.keys()][i] ?? null,
  get length() {
    return disk.size;
  },
  clear: () => disk.clear(),
};
Object.defineProperty(globalThis, 'localStorage', {
  value: globalThis.localStorage,
  configurable: true,
  writable: true,
});

function fakeNode(tag = 'div') {
  const children = [];
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    id: '',
    style: { setProperty: noop, removeProperty: noop, getPropertyValue: () => '' },
    classList: { add: noop, remove: noop, toggle: noop, replace: noop, contains: () => false },
    dataset: {},
    children,
    childNodes: children,
    value: '',
    checked: false,
    disabled: false,
    hidden: false,
    textContent: '',
    title: '',
    scrollTop: 0,
    scrollHeight: 0,
    offsetWidth: 0,
    offsetHeight: 0,
    width: 0,
    height: 0,
    videoWidth: 0,
    currentTime: 0,
    readyState: 'live',
    setAttribute(name, value) {
      if (name === 'class') this.className = String(value);
      else if (name === 'id') this.id = String(value);
      else this.dataset[name] = String(value);
    },
    getAttribute(name) {
      if (name === 'class') return this.className;
      if (name === 'id') return this.id || null;
      return this.dataset[name] === undefined ? null : this.dataset[name];
    },
    removeAttribute: noop,
    hasAttribute: () => false,
    appendChild(child) {
      children.push(child);
      return child;
    },
    insertBefore(child) {
      children.unshift(child);
      return child;
    },
    append(...next) {
      children.push(...next);
    },
    prepend(...next) {
      children.unshift(...next);
    },
    removeChild(child) {
      const at = children.indexOf(child);
      if (at >= 0) children.splice(at, 1);
    },
    replaceChildren(...next) {
      children.length = 0;
      children.push(...next);
    },
    remove: noop,
    replaceWith: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: noop,
    querySelector: () => fakeNode('span'),
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    focus: noop,
    blur: noop,
    click: noop,
    getContext: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
  };
  return node;
}

// The nodes the page asks for by id are made once and answered again, so a
// `#room-mode` read in one module is the node another module wrote.
const nodes = new Map();
const nodeFor = (id) => {
  if (!nodes.has(id)) {
    const node = fakeNode(id === 'room' || id === 'name' ? 'input' : 'div');
    node.id = id;
    nodes.set(id, node);
  }
  return nodes.get(id);
};

globalThis.document = {
  getElementById: (id) => nodeFor(id),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  dispatchEvent: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode(),
  createTextNode: (text) => ({ textContent: String(text) }),
  documentElement: fakeNode('html'),
  body: fakeNode('body'),
  head: fakeNode('head'),
  readyState: 'complete',
  hidden: false,
  title: '',
  activeElement: null,
};

const where = {
  href: 'http://stanze.test/',
  origin: 'http://stanze.test',
  protocol: 'http:',
  host: 'stanze.test',
  pathname: '/',
  search: '',
  hash: '',
};
globalThis.location = where;
const replaced = [];
globalThis.history = {
  replaceState: (a, b, url) => {
    replaced.push(String(url));
    try {
      const parsed = new URL(String(url), where.href);
      where.pathname = parsed.pathname;
      where.search = parsed.search;
      where.hash = parsed.hash;
      where.href = parsed.href;
    } catch {
      /* a relative URL this page wrote is always parseable */
    }
  },
};

globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.innerWidth = 1280;
globalThis.innerHeight = 800;
globalThis.getComputedStyle = () => ({ display: 'block' });
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.performance = globalThis.performance || { now: () => Date.now() };
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'node', language: 'en', languages: ['en'], mediaDevices: {} },
  configurable: true,
});
globalThis.CustomEvent = class {
  constructor(type, init) {
    this.type = type;
    this.detail = init && init.detail;
  }
};
globalThis.Event = globalThis.Event || globalThis.CustomEvent;
globalThis.Worker = class {
  postMessage() {}
  terminate() {}
  addEventListener() {}
  removeEventListener() {}
};
globalThis.AudioContext = class {
  constructor() {
    this.state = 'running';
    this.destination = fakeNode();
  }
  createGain() {
    return { gain: { value: 0, setValueAtTime: noop }, connect: noop, disconnect: noop };
  }
  createBufferSource() {
    return { buffer: null, connect: noop, disconnect: noop, start: noop, stop: noop };
  }
  createAnalyser() {
    return { fftSize: 0, connect: noop, disconnect: noop, getFloatTimeDomainData: noop };
  }
  createMediaStreamSource() {
    return { connect: noop, disconnect: noop };
  }
  createMediaStreamDestination() {
    return { stream: { getTracks: () => [] }, connect: noop };
  }
  createOscillator() {
    return { connect: noop, start: noop, stop: noop, frequency: { value: 0 } };
  }
  createBiquadFilter() {
    return { connect: noop, type: '', frequency: { value: 0 }, Q: { value: 0 } };
  }
  createDynamicsCompressor() {
    return { connect: noop };
  }
  createChannelMerger() {
    return { connect: noop };
  }
  createBuffer(ch, len) {
    return { getChannelData: () => new Float32Array(len || 1) };
  }
  createDelay() {
    return { connect: noop, delayTime: { value: 0 } };
  }
  createWaveShaper() {
    return { connect: noop, curve: null, oversample: 'none' };
  }
  createConvolver() {
    return { connect: noop, buffer: null };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
};
for (const name of [
  'HTMLCanvasElement',
  'HTMLSelectElement',
  'HTMLInputElement',
  'HTMLElement',
  'HTMLImageElement',
  'HTMLVideoElement',
  'HTMLAudioElement',
  'Element',
  'Node',
  'Image',
  'OffscreenCanvas',
]) {
  globalThis[name] = globalThis[name] || class {};
}

// ---------------------------------------------------------------- the map
//
// The map is served by the test, not the network: the one document the loader
// asks for is this object, a `start` zone and a `door` zone onto a room the map
// names, and every sheet it asks for beside it. A 404 for anything else is what
// makes "a world with no map falls back to the grid" observable.
const MAP = {
  tilewidth: 32,
  tileheight: 32,
  width: 8,
  height: 8,
  orientation: 'orthogonal',
  infinite: false,
  layers: [
    {
      type: 'tilelayer',
      name: 'floor',
      width: 8,
      height: 8,
      data: new Array(64).fill(1),
      visible: true,
      opacity: 1,
    },
  ],
  tilesets: [],
  properties: [],
  zones: [],
};

const asked = [];
globalThis.fetch = (url) => {
  const at = String(url);
  asked.push(at);
  // The map of a world is the only document the loader needs to draw: every
  // other miss is the quiet 404 the loader already tolerates.
  if (at.endsWith('.tmj') || at.endsWith('map.json')) {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(MAP) });
  }
  if (at.endsWith('.json')) {
    return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve({}) });
  }
  return Promise.resolve({
    ok: false,
    status: 404,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
    blob: () => Promise.resolve({}),
  });
};

// ---------------------------------------------------------------- the bundle
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'roommode-path-'));
const entry = path.join(out, 'entry.ts');
const bundle = path.join(out, 'roommode-path.mjs');
fs.writeFileSync(
  entry,
  [
    `export * as menu from ${JSON.stringify(srcFile('ui/menu.ts'))};`,
    `export * as roommode from ${JSON.stringify(srcFile('room/roommode.ts'))};`,
    `export * as roomworld from ${JSON.stringify(srcFile('room/roomworld.ts'))};`,
  ].join('\n'),
  'utf8',
);

const { buildSync } = await import(
  pathToFileURL(path.join(clientDir, 'node_modules/esbuild/lib/main.js')).href
);
buildSync({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
});

let generation = 0;
// The modules hold a page's state in module scope — the room's mode, the view in
// front — which is the point, so a block that wants a fresh page asks for one.
const fresh = async () => import(pathToFileURL(bundle).href + '?n=' + ++generation);

const first = await fresh();
const { menu, roommode } = first;

// ---------------------------------------------------------------- the lobby
//
// The lobby only pre-fills the kind; it never overrides the link. `paintLinkMode`
// is the real function in `boot.ts`, run against this page's nodes, and it is
// called again on every join: a page that left a room has had its fragment
// cleared, so the lock ends with the link that made it.
//
// Its own bundle is built because importing `boot.ts` runs the whole page's
// `init()`, which this harness has no socket for. What is loaded is the module
// and nothing is called but the one function under test.
let lobby = null;
async function lobbyPaint(href) {
  if (!lobby) {
    const lobbyEntry = path.join(out, 'lobby-entry.ts');
    const lobbyBundle = path.join(out, 'lobby.mjs');
    fs.writeFileSync(
      lobbyEntry,
      `export * as boot from ${JSON.stringify(srcFile('base/boot.ts'))};`,
      'utf8',
    );
    buildSync({
      entryPoints: [lobbyEntry],
      bundle: true,
      format: 'esm',
      platform: 'neutral',
      logLevel: 'error',
      outfile: lobbyBundle,
    });
    lobby = await import(pathToFileURL(lobbyBundle).href);
  }
  // A tree that predates the change has no such function: this file is run
  // against the old sources to be shown to fail, and the blocks below are what
  // carry the failure when the lobby cannot even be asked.
  if (typeof lobby.boot.paintLinkMode !== 'function') return null;
  where.href = href;
  const parsed = new URL(href);
  where.pathname = parsed.pathname;
  where.search = parsed.search;
  where.hash = parsed.hash;
  return lobby.boot.paintLinkMode();
}

const pick = nodeFor('room-mode');
const hint = nodeFor('room-mode-hint');
hint.textContent = "a new room's kind, fixed for as long as it lives";

assert.equal(
  await lobbyPaint('http://stanze.test/#call/abc'),
  'call',
  'a call link reports its kind',
);
assert.equal(pick.disabled, true, 'the pick is inert under a link that fixes the kind');
assert.equal(pick.value, 'call', "the pick shows the link's word");
assert.ok(
  /call room/.test(hint.textContent),
  `the hint says the link decided, read ${hint.textContent}`,
);

assert.equal(
  await lobbyPaint('http://stanze.test/#world/abc'),
  'world',
  'a world link reports its kind',
);
assert.equal(pick.disabled, true, 'a world link is as fixed as a call link');
assert.equal(pick.value, 'world');

// No segment: today's behaviour, an offered pick and the markup's own words.
assert.equal(await lobbyPaint('http://stanze.test/'), '', 'a bare page fixes no kind');
assert.equal(pick.disabled, false, 'the pick is offered again');
assert.equal(
  hint.textContent,
  "a new room's kind, fixed for as long as it lives",
  "the hint is the markup's",
);

// And the lock does not outlive the link: a leave clears the fragment, and the
// next paint reads a page that names no kind.
assert.equal(await lobbyPaint('http://stanze.test/#call/abc'), 'call');
assert.equal(await lobbyPaint('http://stanze.test/'), '', 'the lock ends with the link');
assert.equal(pick.disabled, false, 'and the pick is a choice again');

process.on('exit', () => {
  try {
    fs.rmSync(out, { recursive: true, force: true });
  } catch {
    // a temp dir that will not go is the operating system's problem
  }
});

// ---------------------------------------------------------------- the parse
//
// `room` is the id the field is filled with and `mode` the kind the link fixes.
// '' is "no segment", which is today's behaviour: a world, chosen in the lobby.
{
  const link = menu.roomFromLink || (() => ({ room: '', mode: '' }));
  const cases = [
    ['http://stanze.test/#call/abc', 'abc', 'call'],
    ['http://stanze.test/#world/abc', 'abc', 'world'],
    ['http://stanze.test/call/abc', 'abc', 'call'],
    ['http://stanze.test/world/abc', 'abc', 'world'],
    ['http://stanze.test/call/abc?x=1', 'abc', 'call'],
    // The lobby's own links: a kind and no room yet.
    ['http://stanze.test/#call/', '', 'call'],
    ['http://stanze.test/#world/', '', 'world'],
    // The spelling this page writes for a world, and the one every link written
    // before the kind was in the link carries.
    ['http://stanze.test/#r=abc', 'abc', ''],
    ['http://stanze.test/', '', ''],
    // Mixed case is a name, not a kind: the segment is matched, not repaired.
    ['http://stanze.test/#Call/abc', '', ''],
    ['http://stanze.test/#grid/abc', '', ''],
    ['http://stanze.test/#call/ABC', 'abc', 'call'],
  ];
  for (const [url, room, mode] of cases) {
    const at = link(url);
    assert.equal(at.room, room, `${url} names room ${JSON.stringify(room)}`);
    assert.equal(at.mode, mode, `${url} fixes mode ${JSON.stringify(mode)}`);
  }

  // A map path is not a room, and the segment must run to the end of the path:
  // `/world/maps/office.tmj` is the map the loader fetches, and a link that named
  // it a room would fill the field with garbage.
  for (const url of ['http://stanze.test/world/maps/office.tmj', 'http://stanze.test/call/a/b']) {
    const at = link(url);
    assert.equal(at.room, '', `${url} names no room`);
  }
  // ...and the map path with a real room in the fragment is the room, not the map.
  assert.equal(menu.roomFromLink('http://stanze.test/world/maps/office.tmj#call/abc').room, 'abc');

  // A room id is the alphabet the server accepts and nothing else.
  assert.equal(menu.roomFromLink('http://stanze.test/#call/UP%20PER').room, '');
  assert.equal(menu.roomFromLink('http://stanze.test/#call/' + 'a'.repeat(65)).room, '');
  assert.equal(
    menu.roomFromLink('http://stanze.test/#call/' + 'a'.repeat(64)).room,
    'a'.repeat(64),
  );
}

// ---------------------------------------------------------------- the link
//
// The link is built from the room's own kind. A pick in the lobby is not a kind
// and must not reach a link: a guest who copied the link of a world room cannot
// hand somebody a call.
{
  roommode.adoptRoomMode('call');
  assert.equal(menu.roomLink('abc'), '#call/abc', 'a call room writes the call segment');
  roommode.adoptRoomMode('world');
  assert.equal(menu.roomLink('abc'), '#r=abc', 'a world room keeps the fragment it always had');
  // A name that is not a room is no link at all, never a broken one.
  assert.equal(menu.roomLink('not a room'), '');
  assert.equal(menu.roomLink(''), '');
}

// ---------------------------------------------------------------- the fragment
//
// The page's own URL carries the room and its kind, written by `setHash` on the
// join and cleared on the leave. A call room's fragment says so, which is what
// makes the address bar a link a guest can hand on.
{
  roommode.adoptRoomMode('call');
  replaced.length = 0;
  menu.setHash('abc');
  assert.equal(replaced.at(-1), '#call/abc', 'a call room writes #call/<room>');
  assert.equal(where.hash, '#call/abc');

  roommode.adoptRoomMode('world');
  replaced.length = 0;
  menu.setHash('abc');
  assert.equal(replaced.at(-1), '#r=abc', 'a world room keeps #r=<room>');

  // A leave puts the page back on its own path with no fragment.
  replaced.length = 0;
  menu.setHash('');
  assert.equal(replaced.at(-1), where.pathname, 'a leave clears the fragment');

  // What the page wrote, it reads back: a reload of the address bar lands in the
  // same room and the same kind.
  where.href = 'http://stanze.test/#call/abc';
  where.hash = '#call/abc';
  assert.deepEqual(menu.roomFromLink(), { room: 'abc', mode: 'call' });
}

// ---------------------------------------------------------------- the view
//
// `worldEnter` is the one place the kind becomes a view. A call room never asks
// for a map — the request is the proof, not a flag — and a world room draws one.
// A world whose map the server does not have falls back to the grid with a word
// on the status line, which is option 2 of the decision kept as the fallback.
async function mount(mode) {
  const page = await fresh();
  page.roommode.roomModeReset();
  page.roommode.adoptRoomMode(mode);
  asked.length = 0;
  const world = page.roomworld.worldHook();
  const somebody = { id: 'peer-1', name: 'guest', status: 'online' };
  await page.roomworld.worldEnter('abc', '', '', true);
  return { page, world, asked: asked.slice(), somebody };
}

{
  // A call room: the grid, and not one request for a map.
  const { world, asked: requests } = await mount('call');
  assert.equal(world.mode(), 'call', 'a call room is a call');
  assert.ok(
    !requests.some((at) => /\.tmj$|map\.json$/.test(at)),
    `a call room asks for no map, asked ${JSON.stringify(requests)}`,
  );

  // ...and the toggle is inert: the hook that would repaint the view honours only
  // the kind the room already has, so nothing a page can call turns the grid into
  // a map. This is the per-visitor switch, gone.
  world.set(true);
  assert.equal(world.mode(), 'call', 'the toggle cannot make a call room a world');
}

{
  // A world room: the map, asked for and drawn.
  const { world, asked: requests } = await mount('world');
  assert.equal(world.mode(), 'world', 'a world room is a world');
  assert.ok(
    requests.some((at) => /\.tmj$|map\.json$/.test(at)),
    `a world room asks for a map, asked ${JSON.stringify(requests)}`,
  );
  // The toggle has nothing to switch to either.
  world.set(false);
  assert.equal(world.mode(), 'world', 'the toggle cannot make a world room a call');
}

{
  // A world whose map the server does not have: the grid, with the note the loader
  // has always written. The fallback is the same view a call room gets, so the
  // only thing the mode decides is whether a map is tried.
  const page = await fresh();
  page.roommode.roomModeReset();
  page.roommode.adoptRoomMode('world');
  // A room with somebody in it holds tiles in the grid, so the grid has a height
  // and `worldSet` shows it. An empty grid is folded by the same code.
  const grid = nodeFor('stage-main');
  if (!grid.children.length) grid.children.push(fakeNode('div'));
  const real = globalThis.fetch;
  globalThis.fetch = (url) => {
    asked.push(String(url));
    return Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) });
  };
  let threw = false;
  try {
    await page.roomworld.worldEnter('abc', '', '', true);
  } catch {
    threw = true;
  } finally {
    globalThis.fetch = real;
  }
  assert.equal(threw, false, 'a missing map is not a failed join');
  // The room is still a world — that is its kind and it does not change — but the
  // view in front is the grid, which is the loader's fallback and option 2 of the
  // decision kept as a safety net.
  assert.equal(page.roomworld.worldHook().mode(), 'world', 'the room is still a world');
  assert.equal(
    page.roomworld.isWorld(),
    true,
    "the kind is the room's and a miss does not rewrite it",
  );
  assert.equal(
    nodeFor('world-view').hidden,
    true,
    'the map view is put away, so the grid has the frame',
  );
  const note = nodeFor('world-note');
  assert.ok(
    /no world for this room/.test(String(note.textContent)),
    `the note says why, read ${JSON.stringify(note.textContent)}`,
  );
}

// ---------------------------------------------------------------- the door
//
// A door has two kinds, and exactly one route out of the call.
//
// - `part:<map>` swaps the map under the guest's feet: the room id, the socket,
//   the pairs and the media are untouched, and `worldEnter` is called with the
//   part and no room change.
// - a WorkAdventure map link (`conference.tmj#from-office`) is the room that map
//   is the map of. The door hands it to `leaveRoom`, which is the one seam
//   `room.ts` fills with `leaveFor`, and `leaveFor` is the only place a room is
//   joined: no navigation of its own, and no second route around it.
//
// A script may name a part and never a room: `walkToPart` refuses the room kind
// before anything moves. This block reads the sources because a comment is not a
// check, and the shape it names is the one the user chose.
{
  roommode.adoptRoomMode('world');
  assert.equal(menu.roomLink('target'), '#r=target');
  const src = fs.readFileSync(srcFile('room/roomworld.ts'), 'utf8');
  assert.ok(
    !/location\.hash = /.test(src),
    'the door writes no fragment: a step into a zone can not change the URL',
  );
  // The one route out of the call: the door's room kind goes to `leaveRoom`, and
  // nothing else in this file calls it.
  assert.equal(
    (src.match(/\bleaveRoom\(/g) || []).length,
    1,
    'the room flow is called in one place: the door',
  );
  assert.ok(
    /leaveRoom\(to\.room, to\.start\)/.test(src),
    'a door that names a room joins it through the room flow, with the start area it named',
  );
  assert.ok(
    /export function setWorldLeave\(/.test(src),
    'the room flow is handed in by room.ts, not imported back into this file',
  );
  assert.ok(!/from '\.\/room\.js'/.test(src), 'roomworld.ts does not import the room flow');
  assert.ok(!/location\.hash = 'r=' \+ encodeURIComponent/.test(src), 'no hand-built world link');
  // The two kinds are told apart before anything moves, and a script is held to
  // the part kind: the refusal is in `walkToPart`, the move is in `door`.
  const walk = src.slice(src.indexOf('function walkToPart'), src.indexOf('function openDoor'));
  assert.ok(/kind === 'room'/.test(src), 'a map link is read as a room');
  assert.ok(
    /to\.kind === 'room'/.test(walk) && /return false;/.test(walk.split("to.kind === 'room'")[1] || ''),
    'a script that names a room is refused before anything moves',
  );
  assert.ok(!/leaveRoom|setWorldLeave|enterRoom/.test(walk), 'a script has no room route at all');
  // The room flow lives in `room.ts` and the door only asks for it.
  const room = fs.readFileSync(srcFile('room/room.ts'), 'utf8');
  assert.ok(/setWorldLeave\(leaveFor\)/.test(room), 'room.ts hands the door its move');
  assert.ok(/enterRoom\(room, \w+, start \|\| ''\)/.test(room), 'the move carries the start area it named');
  assert.ok(/const pass = joinedPass;/.test(room), 'the move carries the passphrase the page joined with');
  // A part door is not a room move: the part branch is `movePart`, and that one
  // calls `worldEnter` with the room and the part and no `leaveFor`.
  const part = src.slice(src.indexOf("function movePart"), src.indexOf('function pagesOn'));
  assert.ok(/worldEnter\(String\(state\.room/.test(part), 'a part move re-enters the same room');
  assert.ok(
    !/leaveRoom|setWorldLeave|enterRoom/.test(part),
    'a part door has no room route either',
  );
}

// ---------------------------------------------------------------- the sources
//
// The rules the code has to keep, read off the files, because a comment is not a
// check and this is the tree where a stale comment survived a fix once already.
{
  const boot = fs.readFileSync(srcFile('base/boot.ts'), 'utf8');
  // The kind is taken from the link and pinned in the lobby, and the pick is not
  // a fallback for it: a link that names a kind wins over whatever was showing.
  assert.ok(/roomFromLink\(\)/.test(boot), 'boot.ts reads the kind off the link');
  assert.ok(/paintLinkMode\(\)/.test(boot), 'boot.ts pins the lobby pick to the link');
  assert.ok(/requestRoomMode\(link\.mode\)/.test(boot), 'boot.ts asks for the link kind');
  // The copy button hands out a link whose kind is the room's.
  assert.ok(/roomLink\(state\.room\)/.test(boot), 'the copy button builds the link with roomLink');

  // The segment is read in one place and built in one place: a second parser is a
  // second spelling of the truth, and the two would drift.
  for (const name of ['base/boot.ts', 'room/roomworld.ts', 'room/room.ts', 'p2p/signaling.ts']) {
    const src = fs.readFileSync(srcFile(name), 'utf8');
    assert.ok(
      !/\(world\|call\)\\\//.test(src),
      `${name} does not carry a second parser of the segment`,
    );
  }

  // Nothing here stores a kind. The mode is the room's and the link's: a stored
  // one is the per-visitor switch #52 removed.
  for (const name of ['ui/menu.ts', 'base/boot.ts', 'room/roomworld.ts', 'room/roommode.ts']) {
    const src = fs.readFileSync(srcFile(name), 'utf8');
    assert.ok(!/load\('world'\)/.test(src), `${name} reads no stored world pref`);
    assert.ok(!/store\('world'/.test(src), `${name} writes no stored world pref`);
    assert.ok(!/load\('roommode'\)/.test(src), `${name} reads no stored mode`);
    assert.ok(!/store\('roommode'/.test(src), `${name} writes no stored mode`);
  }
}

console.log('all checks passed');
// The page's own module graph leaves timers behind once `boot.ts` has been
// loaded (its init arms clocks a real tab would keep), so the run ends here
// instead of waiting for them. Nothing below this line is a check.
process.exit(0);
