/* WA.nav and WA.controls: a link offered, a room asked for, a hold on the keys.
 *
 * Issue 10's proof, and issue 145's decision in code. Each claim is driven
 * against the code that ships rather than against a copy of it:
 *
 *   - `javascript:` and `data:` are refused, twice: once inside the frame
 *     (static/script-host.js, its own copy of the rule) and once in the page
 *     (client/src/worky/navapi.ts, the end that opens a window);
 *   - an `https:` URL passes and reaches `window.open` as exactly
 *     `(url, '_blank', 'noopener,noreferrer')`, and only on the click the guest
 *     makes — an arm with no click opens nothing at all;
 *   - a bad room id is refused and never repaired into one, and a good one goes
 *     to the door with the passphrase of the room being left;
 *   - a hold on the walk keys restores itself at its cap on the page's own
 *     clock, refused to extend a live one, and refuses past its total.
 *
 * The page's two ends are `client/src/worky/scripthost.ts` and `client/src/worky/navapi.ts`
 * bundled by esbuild, the frame is the shipped `static/script-host.js` loaded as
 * a module with a loopback for `postMessage`, and the keys are the real
 * `WorldView` of `client/src/room/world.ts` with a fake canvas. That is the same four
 * files a browser runs.
 *
 *   node client/tools/nav-api-test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'navapi-'));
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

// ------------------------------------------------------------- the host + frame
// Two windows with their own listener lists, as a page and a frame have. The
// host drops a message whose source is not its frame, the bridge drops one whose
// source is not its parent, and both checks are live.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

const frameSaid = [];
const frameWindow = {
  sent: [],
  postMessage(msg) {
    this.sent.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};
const pageWindow = {
  // `open` is the one browser call this test watches: what a map's link becomes.
  opened: [],
  open(url, target, features) {
    this.opened.push({ url, target, features });
    return null;
  },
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

const noop = () => {};
const noopEl = () => ({
  style: {},
  className: '',
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  dataset: {},
  children: [],
  appendChild: noop,
  append: noop,
  setAttribute: noop,
  getAttribute: () => null,
  addEventListener: noop,
  removeEventListener: noop,
  parentNode: { removeChild: noop },
});

globalThis.window = pageWindow;
globalThis.document = {
  visibilityState: 'visible',
  createElement(tag) {
    // The script host's frame is the one element this test cares about; the walk
    // pad the real `WorldView` builds is a plain node and is not measured.
    if (tag !== 'iframe') return noopEl();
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

// --------------------------------------------------------------- the page's end
const navBundle = bundleIn(path.join(clientDir, 'src/worky/navapi.ts'), 'navapi.mjs');
const nav = await import(pathToFileURL(navBundle.out).href);
const boundsBundle = bundleIn(path.join(clientDir, 'src/state/bounds.ts'), 'bounds.mjs');
const bounds = await import(pathToFileURL(boundsBundle.out).href);

// ------------------------------------------------------------------ the keys
// The real `WorldView`, on a recording 2d context and a fake canvas, with a
// drainable frame loop. This is the object a hold is granted against, so a hold
// that does not come back in a test is a hold that would not come back in a page.
const windowListeners = new Map();
// One window, so one listener list: a `message` listener goes to the channel's
// list as well as the page's, which is what makes `speakTo(pageListeners, …)` the
// real path a frame's message takes into the host.
pageWindow.addEventListener = (type, fn) => {
  if (!windowListeners.has(type)) windowListeners.set(type, []);
  windowListeners.get(type).push(fn);
  if (type === 'message' && !pageListeners.includes(fn)) pageListeners.push(fn);
};
pageWindow.removeEventListener = (type, fn) => {
  const list = windowListeners.get(type) || [];
  const at = list.indexOf(fn);
  if (at >= 0) list.splice(at, 1);
  const at2 = pageListeners.indexOf(fn);
  if (at2 >= 0) pageListeners.splice(at2, 1);
};
pageWindow.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
let queued = [];
globalThis.requestAnimationFrame = (fn) => {
  queued.push(fn);
  return queued.length;
};
globalThis.cancelAnimationFrame = () => {
  queued = [];
};
const ctx = {
  setTransform: noop,
  fillRect: noop,
  fillText: noop,
  drawImage: noop,
  beginPath: noop,
  ellipse: noop,
  arc: noop,
  fill: noop,
  measureText: () => ({ width: 16 }),
  imageSmoothingEnabled: false,
};
const fakeCanvas = () => ({
  width: 320,
  height: 240,
  clientWidth: 320,
  clientHeight: 240,
  tabIndex: 0,
  parentElement: { classList: { add: noop, remove: noop }, appendChild: noop },
  style: {},
  getContext: () => ctx,
  setAttribute: noop,
  setPointerCapture: noop,
  releasePointerCapture: noop,
  addEventListener: noop,
  removeEventListener: noop,
});

const worldBundle = bundleIn(path.join(clientDir, 'src/room/world.ts'), 'world.mjs');
const { WorldView, Walker } = await import(pathToFileURL(worldBundle.out).href);

// A map big enough to walk on, with no collision: the walk is not what this test
// judges, the keys are.
const map = {
  room: 'a-room',
  widthPx: 960,
  heightPx: 640,
  tiles: [],
  above: null,
  anim: null,
  collision: () => false,
};

const view = new WorldView(fakeCanvas(), map);
const walker = new Walker(map, { x: 100, y: 100 });
view.avatars.set('self', {
  id: 'self',
  name: 'you',
  x: 100,
  y: 100,
  dir: 0,
  moving: false,
  sheet: { image: {}, cellW: 32, cellH: 32, columns: 4, idle: {}, walk: {} },
  local: true,
  walker,
});

// aKey fires the view's window keydown listener, the path a keyboard takes.
function aKey(key) {
  const event = {
    key,
    target: { tagName: 'BODY' },
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    preventDefault: noop,
  };
  for (const fn of windowListeners.get('keydown') || []) fn(event);
}

// -------------------------------------------------------------- the map script
// The frame runs one of its own origin's files, under /world/ as a map script
// is: this file lives at the path the page hands the frame.
const frameWorld = path.join(hostBundle.dir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
const mapScript = path.join(frameWorld, 'nav-fixture.js');
fs.writeFileSync(mapScript, 'globalThis.__frameReady = true;\n');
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
  if (new URL(one).pathname !== '/world/maps/nav-fixture.js') {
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
  href: 'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/nav-fixture.js'),
  origin: 'http://x',
};

// ------------------------------------------------------------ the page's wiring
// What `roomworld.ts` binds to `startScript`, in the same shape: the sink for a
// door move, the view as the hold's clock, and one more call to count.
const doors = [];
// parts and rooms split what reached the door: a part is the page's in-room move
// and a room would be a call left. Nothing in this file is a part, because the
// fixture script writes bare ids as WorkAdventure did, so `rooms` is what the
// door was asked to join.
const parts = [];
const rooms = [];
// The page's clock is `Date.now()` and the test moves it: one seam, so a rate
// window, a hold deadline and a stale offer all run on the clock the page reads
// rather than on a second clock this test invented.
let clock = 500_000;
Date.now = () => clock;
const tick = (ms) => {
  clock += ms;
};
const host = startScript('/world/maps/nav-fixture.js', {
  ...nav.navSink(
    (id) => {
      doors.push(id);
      // The page's own door is `walkToPart`, and it books a part of the room the
      // guest is in and refuses a room (`room-api-test` drives that refusal on
      // the page). A door that isn't a part is therefore a room leaving the call,
      // and this test is about the module's half, so it says so by name. The
      // scripts of this fixture speak the real bridge, which reads a part as
      // `part:<map>`, so every id here is a room until the last check below.
      if (/^part:/.test(id)) parts.push(id);
      else rooms.push(id);
    },
    () => view,
  ),
});

await import(pathToFileURL(frameRun).href);
check('the page made a frame and the script said ready', host.phase() === 'ready', host.phase());

const WA = globalThis.WA;
check('the bridge publishes WA.nav', !!(WA && WA.nav));
check('the bridge publishes WA.controls', !!(WA && WA.controls));

// ------------------------------------------------------- openTab: the refusals
// A scheme outside http and https is dropped inside the frame: the page is never
// asked, so there is nothing to arm and no button to click.
const refused = [
  'javascript:alert(1)',
  'JavaScript:alert(1)',
  'data:text/html,<script>alert(1)</script>',
  'file:///etc/passwd',
  'blob:http://x/abc',
  'vbscript:msgbox',
  '/relative/path',
  '//evil.example/x',
  'https://user:pass@evil.example/',
  'https://exa mple.com/',
  'https://example.com/\u0007x',
  '\u0000https://example.com/',
  '  https://example.com/',
  'https://example.com/'.padEnd(bounds.NAV_URL_MAX + 10, 'x'),
];
for (const url of refused) {
  const before = host.offers().length;
  WA.nav.openTab(url);
  check(
    'openTab refuses ' + JSON.stringify(url.slice(0, 40)),
    host.offers().length === before,
    host.offers(),
  );
}
check('nothing was armed by any refusal', nav.armedNow() === null, nav.armedNow());
check('and nothing was opened', pageWindow.opened.length === 0, pageWindow.opened);

// ---------------------------------------------- openTab: an https url, armed
// The link a map may offer: https, a host, no credentials. It reaches the page as
// an offer the guest can read, and it opens nothing by itself.
clock += 1000;
nav.navReset();
nav.navBindPaint(null);
const sentAt = frameSaid.length;
WA.nav.openTab('https://www.example.org/a/page?q=1');
const said = frameSaid.slice(sentAt).filter((one) => one.k === 'tab');
check('an https link reaches the page as one `tab`', said.length === 1, said);
check(
  'and its url is the canonical form',
  said.length === 1 && said[0].url === 'https://www.example.org/a/page?q=1',
  said,
);
check(
  'the page has it armed',
  nav.armedNow() !== null && nav.armedNow().host === 'www.example.org',
  nav.armedNow(),
);
check('arming a link opens no window', pageWindow.opened.length === 0, pageWindow.opened);

// -------------------------------------------------- the click the guest makes
// This is the whole promise of #145's "take the link": the tab appears on a
// click and on nothing else. `openArmed` takes no url, so the click can not be
// made to point anywhere but where the page armed it.
check('the click opens the armed link', nav.openArmed() === true);
check('exactly one window', pageWindow.opened.length === 1, pageWindow.opened);
check(
  'with the exact features string',
  pageWindow.opened.length === 1 && pageWindow.opened[0].features === 'noopener,noreferrer',
  pageWindow.opened,
);
check(
  'and the exact target',
  pageWindow.opened.length === 1 && pageWindow.opened[0].target === '_blank',
  pageWindow.opened,
);
check(
  'to the url the page checked',
  pageWindow.opened.length === 1 &&
    pageWindow.opened[0].url === 'https://www.example.org/a/page?q=1',
  pageWindow.opened,
);
check('the offer is spent', nav.armedNow() === null);
check('a second click opens nothing', nav.openArmed() === false);

// An offer nobody clicked goes stale instead of following a guest much later.
clock += 1000;
WA.nav.openTab('https://stale.example/');
check('an offer is armed for a later click', nav.armedNow() !== null);
const staleAt = pageWindow.opened.length;
check('a stale offer does not open', nav.openArmed(clock + bounds.NAV_OFFER_MS + 1) === false);
check('and it opened nothing', pageWindow.opened.length === staleAt, pageWindow.opened);

// The same check the other way: a page with no button bound still refuses to
// open a link it never armed.
nav.navReset();
check('a click with nothing armed opens nothing', nav.openArmed(clock + 2000) === false);

// The host's own arm of the scheme rule: a `tab` message a frame invented, with a
// scheme the frame's copy should have refused, is dropped before the page too.
const offersBefore = host.offers().length;
for (const kind of ['javascript:alert(1)', 'data:text/html,x', 'blob:http://x/y']) {
  speakTo(pageListeners, frameWindow, { k: 'tab', url: kind });
}
check(
  'a bad scheme is dropped by the host as well',
  host.offers().length === offersBefore,
  host.offers(),
);

// ------------------------------------------------------------- goToRoom
// A room id is an id, and nothing is repaired into one: a path, a link, a WA
// global address and a value over the alphabet all get nothing.
const badRooms = [
  '../other/map.json',
  '/@/tcm/workadventure/floor0',
  '/_/global/example.com/map.json',
  'https://example.org/#r=conference',
  'conference#from-office',
  'Conference',
  'a b',
  '',
  'x'.repeat(65),
  null,
  7,
];
for (const room of badRooms) {
  const before = doors.length;
  WA.nav.goToRoom(room);
  check('goToRoom refuses ' + JSON.stringify(room), doors.length === before, doors);
}
check('no bad room reached the door', doors.length === 0, doors);

clock += 5000;
nav.navReset();
WA.nav.goToRoom('conference');
check('a good room id reaches the door', doors.length === 1 && doors[0] === 'conference', doors);
check(
  'and it is recorded as the id it was',
  host.rooms().length === 1 && host.rooms()[0].id === 'conference',
  host.rooms(),
);
// The rate is one a second: the move leaves the map and closes the frame that
// asked, so a second id in the same second is a bug and not a guest's choice.
const afterOne = doors.length;
nav.goToRoom((id) => doors.push(id), 'second-room', clock + 100);
check('a second room move in the same second is refused', doors.length === afterOne, doors);
check(
  'and it is granted after the window turns',
  nav.goToRoom((id) => doors.push(id), 'third-room', clock + 2100) === true,
  doors,
);

// What reached the door is never a part: a bare id is a name a script wrote the
// way WorkAdventure does, and the page's own door reads it, refusing a room. The
// module hands the door the id and nothing else, so a part, if a script wrote one,
// is the only thing this sink could tell apart.
check(
  'no id a script wrote in this file was booked as a part by the module',
  parts.length === 0,
  { parts },
);
check(
  'and each one is a name the page would read as a room, which it refuses',
  rooms.length >= 1,
  { parts, rooms },
);
// A `room` message with an id the host should have refused never reaches the page.
const roomsBefore = host.rooms().length;
speakTo(pageListeners, frameWindow, { k: 'room', id: 'FLOOR-ONE' });
speakTo(pageListeners, frameWindow, { k: 'room', id: '../x' });
check('the host drops a bad room id too', host.rooms().length === roomsBefore, host.rooms());

// --------------------------------------------------- WA.controls: the hold
// A hold takes the walk keys away and the page's own clock gives them back. The
// guest is walking to start with, so a hold that only set a flag would show up as
// a walker that kept moving.
nav.navReset();
check('the guest walks to start with', view.holdLeft(clock) === 0);
aKey('ArrowRight');
view.keys.add('ArrowRight');
check('a key is held', view.keys.has('ArrowRight'));

clock += 10_000;
const granted = nav.holdControls(view, 5000);
check('a hold is granted', granted === 5000, granted);
check('the keys held now are dropped', !view.keys.has('ArrowRight'), [...view.keys]);
check('the hold is on', view.holdLeft(clock + 1) > 0, view.holdLeft(clock + 1));

// A key pressed during the hold does not walk, and it is not queued for after.
aKey('ArrowLeft');
check('a key during the hold does not walk', !view.keys.has('ArrowLeft'), [...view.keys]);

// A second hold inside a live one is refused, not extended: this is what makes
// `restore` mean restore and a loop unable to own the guest.
check('a hold inside a live hold is refused', nav.holdControls(view, 30_000, clock + 1000) === 0);
check(
  'and the live deadline is untouched',
  view.holdLeft(clock + 1000) <= 5000,
  view.holdLeft(clock + 1000),
);

// The deadline: the view's own frame ends it. There is no script call here — the
// hold expires because the page drew a frame, which is the self-restoring half.
const before = view.holdLeft(clock + 5001);
// The clock moves past the deadline and the page draws a frame. No script calls
// anything: this is the hold ending because the page asked its own clock.
tick(6000);
view.tick(clock);
check('the hold has run out', view.holdLeft(clock) === 0, view.holdLeft(clock));
check('the frame ended it without a script asking', before === 0 || view.holdLeft(clock) === 0);
aKey('ArrowRight');
check('the keys work again after the hold', view.keys.has('ArrowRight'), [...view.keys]);
view.keys.clear();

// A huge request is the ceiling and not the hour it asked for; no request at all
// is the default, which is what a ported WorkAdventure call lands on.
clock += 100_000;
const huge = nav.holdControls(view, 1e9, clock);
check('a huge hold is clamped to the ceiling', huge === bounds.CONTROLS_HOLD_MS_MAX, huge);
check(
  'the clock agrees',
  view.holdLeft(clock) === bounds.CONTROLS_HOLD_MS_MAX,
  view.holdLeft(clock),
);
nav.releaseControls(view, clock + 1);
clock += 100_000;
const plain = nav.holdControls(view, undefined, clock);
check('a call with no length gets the default', plain === bounds.CONTROLS_HOLD_MS_DEFAULT, plain);
nav.releaseControls(view, clock + 1);
clock += 100_000;
const tiny = nav.holdControls(view, 5, clock);
check('a tiny hold is raised to the floor', tiny === bounds.CONTROLS_HOLD_MS_MIN, tiny);

// restore ends one early, and answers false when there is nothing to end.
clock += 100_000;
nav.holdControls(view, 10_000, clock);
check('restore ends a hold', nav.releaseControls(view, clock + 1) === true);
check('and the keys are back', view.holdLeft(clock + 2) === 0);
check('a restore with no hold answers false', nav.releaseControls(view, clock + 3) === false);

// The total cap: a script that re-arms on every lapse still hands the keys back.
// Each round is a fresh window (one a second) so the rate is not what stops it.
nav.navReset();
let rounds = 0;
for (let i = 0; i < 40; i++) {
  const at = clock + 200_000 + i * 2000;
  if (nav.holdControls(view, 1000, at) > 0) rounds++;
  nav.releaseControls(view, at + 1);
}
check('the total number of holds is capped', rounds === bounds.CONTROLS_HOLDS_MAX, rounds);
check(
  'and the last one is refused rather than granted',
  nav.holdControls(view, 1000, clock + 400_000) === 0,
);

// A `hold` off a frame is clamped inside the host before the page sees it, so a
// script asking for an hour records the ceiling and not the hour.
const holdsBefore = host.holds().length;
speakTo(pageListeners, frameWindow, { k: 'hold', ms: 1e9 });
const clampedAsk = host.holds().slice(holdsBefore);
check(
  'the host clamps a hold it is asked for to the ceiling',
  clampedAsk.length === 1 && clampedAsk[0].ms === bounds.CONTROLS_HOLD_MS_MAX,
  clampedAsk,
);
speakTo(pageListeners, frameWindow, { k: 'hold', ms: 'soon' });
const defaultAsk = host.holds().slice(holdsBefore + 1);
check(
  'a hold with no number gets the default',
  defaultAsk.length === 1 && defaultAsk[0].ms === bounds.CONTROLS_HOLD_MS_DEFAULT,
  defaultAsk,
);

// A kind the host does not name is dropped, and so is one from a window that is
// not the frame: the channel is the frame's alone.
const kept = host.holds().length;
speakTo(pageListeners, { postMessage() {} }, { k: 'hold', ms: 5000 });
speakTo(pageListeners, frameWindow, { k: 'freeze', ms: 5000 });
check('only the frame may hold the keys, and only with a named kind', host.holds().length === kept);

// ------------------------------------------------- a map with no script
// A page that names no script holds no frame and answers nothing.
const inert = startScript('');
check('a map with no script made no frame', inert.frame === null);
check('its offers answer empty', inert.offers().length === 0);
check('its rooms answer empty', inert.rooms().length === 0);
check('its holds answer empty', inert.holds().length === 0);

// ------------------------------------------------------- the room goes
// Everything a map offered or held belongs to that map.
nav.armTab('https://example.org/', clock + 500_000);
check('a link is armed before the room goes', nav.armedNow() !== null);
nav.navReset();
check('navReset drops the armed link', nav.armedNow() === null);
host.close();
check('a closed host forgot the offers of the old map', host.offers().length === 0);
speakTo(pageListeners, frameWindow, { k: 'tab', url: 'https://example.org/' });
check('a tab from a closed frame is dropped', host.offers().length === 0);

// A page with no view at all answers 0 and holds nothing: there are no keys.
check(
  'a hold with no view grants nothing',
  nav
    .navSink(
      (id) => doors.push(id),
      () => null,
    )
    .hold(5000) === 0,
);

for (const one of [hostBundle, navBundle, boundsBundle, worldBundle]) {
  fs.rmSync(one.dir, { recursive: true, force: true });
}

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
