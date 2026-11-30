/* The web page a zone names, in a panel beside the map: issue 48, checked
 * without a browser.
 *
 * Three claims, each driven against the code that ships rather than against a
 * copy of it:
 *
 *   1. the loader reads WorkAdventure's `openWebsite` off an area and carries it
 *      into the runtime zone, and a URL the allowlist refuses is a zone with no
 *      page rather than a zone that failed (`client/src/room/map.ts` `zoneObjects`
 *      and `client/src/worky/zones.ts` `zoneFromObject`, run over a real Tiled map and
 *      its `.wam` twin);
 *   2. the panel opens on entering the zone, holds one page per zone, closes on
 *      leaving it, and empties when the room is left (`client/src/ui/sidepanel.ts`);
 *   3. a page of this origin is framed in a sandbox, and a page of another
 *      origin is never framed at all: it is the host and a button the guest
 *      presses, which opens exactly `(url, '_blank', 'noopener,noreferrer')`
 *      and nothing on entry. That is `WA.nav.openTab`'s rule, and it is `#12`'s
 *      "DECLINE the iframe, TAKE the link".
 *
 * The map is fetched by a stub `fetch` that answers the file on disk, so the
 * bytes read are `static/world/maps/*.tmj` and never a fixture invented here: a
 * shipped map that grows the property is covered the day it changes.
 *
 *   node client/tools/sidepanel-test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sidepanel-'));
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

// ------------------------------------------------------------ a small DOM
// One node type for every tag, with the calls the panel makes and no
// `innerHTML`: a module that reached for markup would throw here rather than
// quietly work in the test and not in the page.
function node(tag) {
  const one = {
    tag,
    tagName: String(tag).toUpperCase(),
    className: '',
    type: '',
    src: '',
    title: '',
    hidden: false,
    textContent: '',
    style: {},
    dataset: {},
    children: [],
    attrs: {},
    handlers: {},
    parentNode: null,
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null;
    },
    removeAttribute(k) {
      delete this.attrs[k];
    },
    addEventListener(type, fn) {
      (this.handlers[type] = this.handlers[type] || []).push(fn);
    },
    append(...kids) {
      for (const kid of kids) this.appendChild(kid);
    },
    appendChild(kid) {
      this.children.push(kid);
      if (kid) kid.parentNode = this;
      return kid;
    },
    removeChild(kid) {
      this.children.splice(this.children.indexOf(kid), 1);
      kid.parentNode = null;
      // A frame taken out of the document is a reload in every browser, so the
      // node counts it here and the panel is held to keeping it mounted.
      if (kid.tag === 'iframe') kid.detached = (kid.detached || 0) + 1;
    },
    replaceChildren(...kids) {
      for (const kid of this.children.slice()) this.removeChild(kid);
      this.children = kids;
      for (const kid of kids) if (kid) kid.parentNode = this;
    },
    click() {
      for (const fn of (this.handlers.click || []).slice()) fn({ target: this });
    },
  };
  return one;
}

const byId = new Map();
const make = (tag, id) => {
  const one = node(tag);
  if (id) byId.set(id, one);
  return one;
};
// The two nodes are a tree, the way the markup nests them: the panel holds the
// head and the body, and a walk of the panel is a walk of everything it draws.
make('aside', 'world-page');
make('div', 'world-page-head');
make('span', 'world-page-tabs');
make('div', 'world-page-body');
make('button', 'world-page-close');
byId.get('world-page').appendChild(byId.get('world-page-head'));
byId.get('world-page').appendChild(byId.get('world-page-body'));
byId.get('world-page-head').appendChild(byId.get('world-page-tabs'));
byId.get('world-page-head').appendChild(byId.get('world-page-close'));

const OPENED = [];
globalThis.window = {
  location: { origin: 'https://stanze.test' },
  open(url, target, features) {
    OPENED.push({ url, target, features });
    return null;
  },
};
globalThis.document = {
  location: { origin: 'https://stanze.test' },
  getElementById: (id) => byId.get(id) || null,
  createElement: (tag) => (tag === 'canvas' ? canvas() : node(tag)),
};

// A canvas is where the loader paints its layer, and this test draws nothing:
// the context is a set of no-ops that records nothing, so a map loads and the
// zones it carries are what is judged.
function canvas() {
  const one = node('canvas');
  one.width = 0;
  one.height = 0;
  one.getContext = () => CTX;
  return one;
}
const CTX = new Proxy(
  { imageSmoothingEnabled: false, globalAlpha: 1, fillStyle: '' },
  {
    get: (target, key) => (key in target ? target[key] : () => undefined),
    set: (target, key, value) => {
      target[key] = value;
      return true;
    },
  },
);

const panel = bundleIn(path.join(clientDir, 'src/ui/sidepanel.ts'), 'sidepanel.mjs');
const side = await import(pathToFileURL(panel.out).href);

// --------------------------------------------------------------- the loader
// `map.ts` reads its map with `fetch`, and a browser file:// or test has none.
// The stub answers the file on disk under `/world/`, so the bytes judged are the
// shipped ones.
globalThis.fetch = async (url) => {
  const rel = String(url).replace(/^\/+/, '');
  const file = path.join(repoDir, 'static', rel);
  if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => null };
  return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
};
// A tileset is an image and this test draws nothing: the stub loads on the next
// turn of the loop so `loadImage`'s promise settles, which is all the loader
// needs to build its layers.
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

const mapMod = bundleIn(path.join(clientDir, 'src/room/map.ts'), 'map.mjs');
const { loadWorld } = await import(pathToFileURL(mapMod.out).href);
const zonesMod = bundleIn(path.join(clientDir, 'src/worky/zones.ts'), 'zones.mjs');
const { zoneList, zoneFromObject } = await import(pathToFileURL(zonesMod.out).href);

// ------------------------------------------------------------ 1. the loader
const world = await loadWorld('sidepanel');
const byIdOfZone = new Map(world.zones.map((zone) => [zone.id, zone]));

const board = byIdOfZone.get('board');
check(
  'a zone that names a page carries it into the runtime zone',
  !!board && board.page === 'https://stanze.test/world/board.html',
  board && { page: board.page, trigger: board.pageTrigger },
);
check(
  'and opens it on enter when the map named no trigger',
  !!board && board.pageTrigger === 'enter',
);

const press = byIdOfZone.get('press');
check(
  'a zone that asks for a press keeps its URL and says so',
  !!press &&
    press.page === 'https://stanze.test/world/press.html' &&
    press.pageTrigger === 'action',
  press && { page: press.page, trigger: press.pageTrigger },
);

const elsewhere = byIdOfZone.get('elsewhere');
check(
  'a page of another origin is a page (the panel decides what to do with it)',
  !!elsewhere && elsewhere.page === 'https://example.test/form',
  elsewhere && elsewhere.page,
);

const placeholder = byIdOfZone.get('placeholder');
check(
  'a WorkAdventure {{{ variable }}} is no page at all, silently',
  !!placeholder && placeholder.page === undefined,
  placeholder,
);

const bad = byIdOfZone.get('bad');
check('a javascript: line is no page at all', !!bad && bad.page === undefined, bad);

// The allowlist is applied once, at load: the same two strings a map wrote.
check(
  'a refused URL leaves the zone a plain area, not a failed map',
  !!placeholder &&
    placeholder.kind === '' &&
    placeholder.rects.length > 0 &&
    world.zones.length >= 6,
  world.zones.map((zone) => zone.id),
);

// A sidecar and a .wam carry the same property through the same reader.
const fromSidecar = zoneList([
  { id: 'doc', name: 'doc', rects: [{ x: 0, y: 0, w: 10, h: 10 }], page: 'http://a.test/x' },
]);
check(
  'the sidecar form reads the same two fields',
  fromSidecar[0].page === 'http://a.test/x' && fromSidecar[0].pageTrigger === 'enter',
  fromSidecar[0],
);
check(
  'a sidecar page with no scheme is refused',
  zoneFromObject({ id: 'x', rects: [{ x: 0, y: 0, w: 1, h: 1 }], page: '/local' }, 0).page ===
    undefined,
);

// ------------------------------------------------------------- 2. the panel
side.pageCloseAll();
check('a fresh panel holds nothing', side.pageZoneIds().length === 0);
check('and a zone with no page opens nothing', side.pageOpen(byIdOfZone.get('bad')) === false);

check('entering the zone opens its page', side.pageOpen(board) === true);
check('the panel holds the zone', side.pageZoneIds().join(',') === 'board', side.pageZoneIds());
check(
  'as the canonical URL the allowlist answered',
  side.pageUrlOf('board') === 'https://stanze.test/world/board.html',
  side.pageUrlOf('board'),
);
check('the page is in a frame of the panel, once', frames() === 1, frames());
check(
  'the body holds that frame and the node is no longer hidden',
  byId.get('world-page').hidden === false &&
    byId.get('world-page-body').children.length === 1 &&
    byId.get('world-page-body').children[0].tag === 'iframe',
  byId.get('world-page-body').children.map((one) => one.tag),
);
check(
  'and the frame is sandboxed to scripts and forms, with no same-origin',
  (() => {
    const frame = byId.get('world-page-body').children[0];
    const sandbox = String(frame.getAttribute('sandbox') || '');
    return (
      frame.tag === 'iframe' &&
      sandbox.includes('allow-scripts') &&
      sandbox.includes('allow-forms') &&
      !sandbox.includes('allow-same-origin') &&
      !sandbox.includes('allow-popups') &&
      frame.src === 'https://stanze.test/world/board.html'
    );
  })(),
  byId.get('world-page-body').children[0] &&
    byId.get('world-page-body').children[0].getAttribute('sandbox'),
);
check('a page this tree framed is not fetched by any other means', OPENED.length === 0, OPENED);

// An area that asked for a press opens nothing on entry, which is what the
// shipped conference map means with `openWebsiteTrigger: onaction`.
check('a zone that asked for a press opens nothing by itself', side.pageOpen(press) === false);
check('so the panel still holds one page', side.pageZoneIds().join(',') === 'board');
check('and nothing was fetched', OPENED.length === 0, OPENED);

// A second zone with a page keeps the first one and adds a tab.
check('a second zone with a page opens another', side.pageOpen(elsewhere) === true);
check('the panel holds both, in order', side.pageZoneIds().join(',') === 'board,elsewhere');
check(
  'the strip is drawn now that there are two',
  byId.get('world-page-tabs').hidden === false && byId.get('world-page-tabs').children.length === 2,
  byId.get('world-page-tabs').children.length,
);
check(
  'the newest page is in front, and it is the offer',
  front().className === 'world-page-offer',
  byId.get('world-page-body').children.map((one) => one.className),
);
check('and a page of another origin is not framed', frames() === 1, frames());
check(
  'and the frame of the other page is still mounted behind it, hidden',
  (() => {
    const frame = byId.get('world-page-body').children.find((one) => one.tag === 'iframe');
    return !!frame && frame.hidden === true && front().hidden === false;
  })(),
);
check(
  'the offer names the host it would take a guest to',
  (() => {
    const host = front().children.find((one) => one.className === 'world-page-host');
    return !!host && host.textContent === 'example.test';
  })(),
);

// The click a guest makes, and only that click.
const go = front().children.find((one) => one.className === 'world-page-go');
go.click();
check(
  'the button the guest presses opens the page in a new tab, noopener, noreferrer',
  OPENED.length === 1 &&
    OPENED[0].url === 'https://example.test/form' &&
    OPENED[0].target === '_blank' &&
    OPENED[0].features === 'noopener,noreferrer',
  OPENED,
);
check('and entry alone never opened a window', OPENED.length === 1);

// Walking back into the tab in front brings the first page back.
side.pageFront('board');
check(
  'a tab brings its page back in front',
  front().tag === 'iframe' && front().hidden === false,
  byId.get('world-page-body').children.map((one) => one.tag + ':' + one.hidden),
);

// Leaving the zone closes its page, and the other one stays.
check('leaving a zone closes its page', side.pageClose('board') === true);
check('the other zone is still open', side.pageZoneIds().join(',') === 'elsewhere');
check('a leave for a zone with no page is a no-op', side.pageClose('board') === false);

side.pageCloseAll();
check('leaving the room empties the panel', side.pageZoneIds().length === 0);
check('a panel with nothing in it is hidden', byId.get('world-page').hidden === true);
check(
  'and its body holds no frame to keep loading',
  byId.get('world-page-body').children.length === 0,
  byId.get('world-page-body').children.length,
);

// The close button a guest presses, wired the way the map load wires it.
side.pageWire();
side.pageOpen(board);
byId.get('world-page-close').click();
check('the panel close empties it', side.pageZoneIds().length === 0);

// A frame stays mounted across every paint after its first. Taking it out of the
// document and putting it back is a reload: a guest who walks into a second zone
// or presses a tab loses the page they were reading. Entering the same zone
// again is the same panel and the same frame.
const boardFrame = () => byId.get('world-page-body').children.find((one) => one.tag === 'iframe');
side.pageOpen(board);
const kept = boardFrame();
check('a second zone enter loads the frame once', side.pageOpen(board) === true && !!kept);
side.pageOpen(elsewhere);
check(
  'a second zone keeps the first frame mounted and loads no other',
  boardFrame() === kept && frames() === 1 && (kept.detached || 0) === 0,
  { same: boardFrame() === kept, frames: frames(), detached: kept && kept.detached },
);
side.pageFront('elsewhere');
side.pageFront('board');
check(
  'pressing a tab repaints and never reloads the frame',
  boardFrame() === kept && (kept.detached || 0) === 0,
  kept && kept.detached,
);
side.pageClose('elsewhere');
check(
  'leaving the other zone leaves the frame mounted',
  boardFrame() === kept && (kept.detached || 0) === 0,
  kept && kept.detached,
);

// A URL is checked where it is used, not only where it was parsed: a zone a
// script or a test built reaches the panel's own gate.
check(
  'a zone object with a refused URL opens nothing',
  side.pageOpen({ id: 'sneak', page: 'javascript:alert(1)', rects: [] }) === false,
);
check(
  'and a URL that is edited after load is refused at the open',
  side.pageOpen({ id: 'sneak2', page: 'data:text/html,x', rects: [] }) === false,
);

// ------------------------------------------------------------ 3. the map itself
const map = JSON.parse(
  fs.readFileSync(path.join(repoDir, 'static/world/maps/sidepanel.tmj'), 'utf8'),
);
const areas = (map.layers || [])
  .filter((layer) => layer.type === 'objectgroup')
  .flatMap((layer) => layer.objects || []);
check(
  'the shipped test map carries the property the way a ported one does',
  areas.some((one) => (one.properties || []).some((p) => p.name === 'openWebsite')),
  areas.map((one) => one.name),
);
check(
  'and the placeholder area carries the one a WorkAdventure variable read leaves',
  areas.some((one) => (one.properties || []).some((p) => p.value === '{{{ websiteURL }}}')),
);

function frames() {
  // How many iframes the whole panel holds, however deep: the frame a page of
  // this origin is drawn in, and nothing else. A page of another origin must
  // never add one.
  const walk = (one) =>
    (one.tag === 'iframe' ? 1 : 0) + one.children.reduce((sum, kid) => sum + walk(kid), 0);
  return walk(byId.get('world-page'));
}

// front is the page the body shows now: the last one drawn and not hidden.
function front() {
  const shown = byId.get('world-page-body').children.filter((one) => one.hidden !== true);
  return shown[shown.length - 1] || {};
}

console.log(fails ? '\n' + fails + ' FAILED' : '\nall checks passed');
process.exit(fails ? 1 : 0);
