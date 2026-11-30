/* WA.ui: a message box and a menu row, without a browser.
 *
 * Issue 9's proof. The three files a browser runs are driven here on their own:
 * the shipped frame (static/script-host.js), the page's end of the channel
 * (client/src/worky/scripthost.ts, bundled by esbuild) and the module that draws
 * (client/src/worky/uiapi.ts), each against the other rather than against a copy.
 *
 * The claims:
 *   - a box is text and buttons the PAGE builds: a message of `<b>x</b>` shows
 *     those characters, and no markup reaches a node;
 *   - every field is bounded at both ends: a huge message, a long label, too
 *     many buttons and too many boxes are cut or refused, never drawn whole;
 *   - a link in a box goes through the one allowlist `navUrl`, so a
 *     `javascript:`, a `data:`, a `file:`, a `blob:` URL and a credential are
 *     refused at BOTH ends and the box still draws;
 *   - a menu row returns a handle whose `remove()` drops the row, and a row a
 *     map registered last reload is gone with the frame it belonged to;
 *   - a click on a button or a row leaves the page as one message and the map's
 *     own callback runs in the frame, once, with the argument WA promises.
 *
 * The DOM is a small recording one: enough of an element to build nodes,
 * append them, remove them and click them, and no browser anywhere.
 *
 *   node client/tools/ui-api-test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uiapi-'));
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
// One node type for every tag: what a box needs is class, dataset, text,
// children, append/appendChild/remove and a click. Nothing here parses markup,
// and `innerHTML` is deliberately absent so a module that reached for it would
// throw rather than quietly work in the test and not in a page.
function node(tag) {
  const one = {
    tag,
    tagName: String(tag).toUpperCase(),
    className: '',
    type: '',
    href: '',
    target: '',
    title: '',
    rel: '',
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
    removeEventListener(type, fn) {
      const list = this.handlers[type] || [];
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
    },
    append(...kids) {
      for (const kid of kids) this.appendChild(kid);
    },
    appendChild(kid) {
      if (kid && kid.parentNode) kid.remove();
      if (kid) kid.parentNode = this;
      this.children.push(kid);
      return kid;
    },
    remove() {
      if (this.parentNode) {
        const at = this.parentNode.children.indexOf(this);
        if (at >= 0) this.parentNode.children.splice(at, 1);
        this.parentNode = null;
      }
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
const worldBox = make('div', 'world-box');
const mapList = make('div', 'menu-map-list');
const mapSlot = make('div', 'menu-map-slot');
// The panel and its button are in the document the page binds, so a row's click
// has the nodes the real one has.
make('div', 'menu-map');
make('button', 'menu-map-btn');

globalThis.document = {
  visibilityState: 'visible',
  getElementById: (id) => byId.get(id) || null,
  createElement(tag) {
    if (tag !== 'iframe') return node(tag);
    // The host's frame: one node with a window of its own, which is the loopback
    // this test uses in place of a browser.
    const iframe = node('iframe');
    iframe.contentWindow = frameWindow;
    return iframe;
  },
};

// Two windows with their own listener lists, as a page and a frame have.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

// ------------------------------------------------------- two windows, one page
// The page and the frame are two windows, and each speaks to the other. A
// message the host posts arrives in the frame with the PAGE as its source, and a
// message the frame posts arrives in the host with the FRAME as its source — the
// two checks `scripthost.ts` and `static/script-host.js` both make, live here.
const frameSaid = [];
const frameWindow = {
  postMessage(msg) {
    frameSaid.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};
const pageWindow = {
  sent: [],
  addEventListener(type, fn) {
    if (type === 'message') pageListeners.push(fn);
  },
  removeEventListener(type, fn) {
    const at = pageListeners.indexOf(fn);
    if (at >= 0) pageListeners.splice(at, 1);
  },
};
// The page as its frame sees it: the same page, the other side of the check.
const parentWindow = {
  postMessage(msg) {
    frameSaid.push(msg);
    speakTo(pageListeners, frameWindow, msg);
  },
};

globalThis.window = pageWindow;

// ------------------------------------------------------------- the three files
const hostBundle = bundleIn(path.join(clientDir, 'src/worky/scripthost.ts'), 'host.mjs');
const { startScript } = await import(pathToFileURL(hostBundle.out).href);
const uiBundle = bundleIn(path.join(clientDir, 'src/worky/uiapi.ts'), 'uiapi.mjs');
const ui = await import(pathToFileURL(uiBundle.out).href);
const boundsBundle = bundleIn(path.join(clientDir, 'src/state/bounds.ts'), 'bounds.mjs');
const bounds = await import(pathToFileURL(boundsBundle.out).href);

// The frame: the shipped static/script-host.js, loaded as a module with a
// loopback for postMessage and the two globals a frame has.
// The frame runs one of its own origin's files, under /world/ as a map script
// is: this file lives at the path the page hands the frame.
const frameWorld = path.join(hostBundle.dir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
const mapScript = path.join(frameWorld, 'ui-fixture.js');
fs.writeFileSync(mapScript, 'globalThis.__frameReady = true;\n');
// The bridge with the import handed to a stub: the file it imports is a
// /world/ file of an origin Node's loader cannot fetch, so this records the
// path it asked to run and runs the fixture that lives at it.
const frameFile = path.join(frameWorld, 'frame.mjs');
const frameRun = path.join(frameWorld, 'frame-run.mjs');
fs.copyFileSync(path.join(repoDir, 'static/script-host.js'), frameFile);
fs.writeFileSync(
  frameRun,
  fs
    .readFileSync(frameFile, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);
globalThis.__frameImport = (one) => {
  if (new URL(one).pathname !== '/world/maps/ui-fixture.js') {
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
  href: 'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/ui-fixture.js'),
  origin: 'http://x',
};

// ------------------------------------------------------------- the page's wiring
// What `roomworld.ts` binds: the sink of `uiapi.ts`, the containers, and the two
// click paths into the frame. Warnings and errors are collected, because "no
// console errors" is one of the acceptance lines.
const warned = [];
const errored = [];
const realWarn = console.warn;
const realError = console.error;
console.warn = (...args) => warned.push(args.join(' '));
console.error = (...args) => errored.push(args.join(' '));

// The picks the page posts, in order, and the click the guest made for each.
const picks = [];
ui.uiBindHost({
  boxes: worldBox,
  rows: mapList,
  pick: (box, button) => {
    picks.push(box + '/' + button);
    host.pick(box, button);
  },
  menu: (row) => {
    picks.push(row);
    host.pick(row, '');
  },
  changed: () => {
    if (mapSlot) mapSlot.hidden = !mapList.children.length;
    worldBox.hidden = !worldBox.children.length;
  },
});

const host = startScript('/world/maps/ui-fixture.js', { ...ui.uiSink() });
await import(pathToFileURL(frameRun).href);
check('the page made a frame and the script said ready', host.phase() === 'ready', host.phase());

const WA = globalThis.WA;
check('the bridge publishes WA.ui', !!(WA && WA.ui));
check('it publishes openPopup', typeof WA.ui.openPopup === 'function');
check('it publishes registerMenuCommand', typeof WA.ui.registerMenuCommand === 'function');

// ------------------------------------------------ a box is text the page builds
const pop = WA.ui.openPopup('card', 'Hello <b>world</b>', [
  { label: 'Close', className: 'primary' },
]);
check('openPopup answers a handle with close()', !!(pop && typeof pop.close === 'function'));
let boxes = ui.uiBoxes();
check('the page holds one box', boxes.length === 1, boxes);
check(
  'its words came through as text',
  boxes.length === 1 && boxes[0].text === 'Hello <b>world</b>',
  boxes,
);
check(
  'its button label came through',
  boxes.length === 1 && boxes[0].buttons[0] === 'Close',
  boxes,
);
check('the box container is shown', worldBox.hidden === false && worldBox.children.length === 1);

// The node really is text and not markup: the paragraph holds the string, and
// the only child of the box is that paragraph, a paragraph that would have
// parsed `<b>` into an element had it been an HTML sink.
const boxNode = worldBox.children[0];
const textNode = boxNode.children[0];
check(
  'the message is one text node',
  textNode.tag === 'p' && textNode.textContent === 'Hello <b>world</b>',
);
check(
  'there is no element named b anywhere in the box',
  boxNode.children.every((kid) => kid.tag !== 'b'),
);
check('nothing was logged by a well-formed box', errored.length === 0 && warned.length === 0, {
  errored,
  warned,
});

// ---------------------------------------------------------------- the bounds
const longText = 'x'.repeat(5000);
WA.ui.openPopup('long', longText, [], { id: 'long' });
boxes = ui.uiBoxes();
const long = boxes.find((one) => one.id === 'long');
check(
  'a huge message is cut to the page cap',
  !!long && long.text.length === bounds.UI_TEXT_MAX,
  long,
);
const manyButtons = Array.from({ length: 12 }, (_, i) => ({ label: 'b' + i }));
WA.ui.openPopup('many', 'pick one', manyButtons, { id: 'many' });
boxes = ui.uiBoxes();
const many = boxes.find((one) => one.id === 'many');
check(
  'a box carries at most the button cap',
  !!many && many.buttons.length === bounds.UI_BUTTONS_MAX,
  many,
);
ui.uiReset();
check(
  'a label over the label cap is cut, not dropped',
  (() => {
    WA.ui.openPopup('lbl', 'label test', [{ label: 'L'.repeat(400) }], { id: 'lbl' });
    const heldOne = ui.uiBoxes().find((one) => one.id === 'lbl');
    // The label is cut to the cap, and the cut is on code units exactly as the
    // page's `uiLabel` cuts it: 40 Ls, not 39 and not 400.
    const ok =
      !!heldOne &&
      heldOne.buttons.length === 1 &&
      heldOne.buttons[0] === 'L'.repeat(bounds.UI_LABEL_MAX);
    ui.uiReset();
    return ok;
  })(),
);

// A box with no words, or under an id outside the alphabet, is refused at the
// frame and the page is not touched.
const before = ui.uiBoxes().length;
WA.ui.openPopup('', 'no id', [], { id: 'bad id!' });
WA.ui.openPopup('empty', '   ', [], { id: 'empty' });
check(
  'an id outside the alphabet and a box with no words draw nothing',
  ui.uiBoxes().length === before,
  ui.uiBoxes(),
);
// A box opened with no id at all is not refused: WA's own call names an anchor
// rectangle and no id, so the frame makes a counter word and hands back a handle
// the map can close with.
WA.ui.openPopup('anchor-only', 'no id given', []);
const anon = ui.uiBoxes();
check(
  'a box opened with no id is given a counter word by the frame',
  anon.length === before + 1 && /^box-\d+$/.test(anon[anon.length - 1].id),
  anon,
);

// The cap on boxes: a script that opens one per line of chat covers nothing.
ui.uiReset();
for (let i = 0; i < 10; i++) WA.ui.openPopup('cap' + i, 'box ' + i, [], { id: 'cap' + i });
check(
  'the page holds at most the box cap',
  ui.uiBoxes().length === bounds.UI_PANELS_MAX,
  ui.uiBoxes(),
);
ui.uiReset();

// ------------------------------------------------------------------ the link
// A box may carry one link, and it is the same allowlist `WA.nav.openTab` uses:
// refused at both ends, and refused silently — the words still draw.
for (const bad of [
  'javascript:alert(1)',
  'JaVaScRiPt:alert(1)',
  'data:text/html,<script>x</script>',
  'file:///etc/passwd',
  'blob:http://x/y',
  '/relative',
  'https://user:pass@evil.example/',
  'https://exa mple.com/',
]) {
  ui.uiReset();
  WA.ui.openPopup('link', 'read this', [], { id: 'link', link: bad });
  const held = ui.uiBoxes();
  check(
    'a box refuses the link ' + JSON.stringify(bad.slice(0, 30)),
    held.length === 1 && held[0].link === '',
    held,
  );
  check('and still draws its words', held.length === 1 && held[0].text === 'read this', held);
}
ui.uiReset();
WA.ui.openPopup('link', 'read this', [], { id: 'link', link: 'https://www.example.org/a?q=1' });
const linked = ui.uiBoxes();
check(
  'an https link is kept in its canonical form',
  linked.length === 1 && linked[0].link === 'https://www.example.org/a?q=1',
  linked,
);
const anchor = worldBox.children[0].children[1];
check('the link is an anchor, not a window', anchor && anchor.tag === 'a', anchor && anchor.tag);
check(
  'it opens a new tab with no opener and no referrer',
  anchor.target === '_blank' && anchor.rel === 'noopener noreferrer',
  anchor && { target: anchor.target, rel: anchor.rel },
);
check(
  'and it names the host it goes to',
  anchor.textContent === 'www.example.org',
  anchor.textContent,
);
check('opening a box opened no window', !('open' in pageWindow));
ui.uiReset();

// ------------------------------------- a click is a message, the callback is the map's
// The map's callback runs in the frame and nowhere else. This is the same shape
// WA promises, and the reason a row in this page's menu can not run map code.
ui.uiReset();
WA.ui.openPopup(
  'greet',
  'say hello?',
  [
    {
      id: 'yes',
      label: 'Yes',
      className: 'primary',
      callback: (p) => {
        globalThis.__said = (globalThis.__said || 0) + 1;
        globalThis.__harg = !!p && typeof p.close === 'function';
      },
    },
    {
      id: 'no',
      label: 'No',
      callback: () => {
        globalThis.__no = true;
      },
    },
  ],
  { id: 'greet' },
);
const greetBox = worldBox.children[0];
const buttonBar = greetBox.children[1];
check(
  'the box has its two buttons',
  buttonBar && buttonBar.children.length === 2,
  buttonBar && buttonBar.children.length,
);
const beforePicks = picks.length;
buttonBar.children[0].click();
check('a click on Yes left the page as one pick', picks.length === beforePicks + 1, picks);
check('the pick names the box and the button', picks[picks.length - 1] === 'greet/yes', picks);
check('the map callback ran in the frame', globalThis.__said === 1, globalThis.__said);
check('it was handed the popup handle WA promises', globalThis.__harg === true);
check('the other button did not run', globalThis.__no === undefined);
const saidSoFar = globalThis.__said;
buttonBar.children[1].click();
check(
  'the second button runs its own callback once',
  globalThis.__no === true && globalThis.__said === saidSoFar,
);

// A button the box never had is dropped by the page and never reaches the frame.
const kept = host.picked().length;
speakTo(pageListeners, frameWindow, { k: 'pick', id: 'greet', b: 'nope' });
check(
  'a click on a button the box never had is not posted',
  host.picked().length === kept,
  host.picked(),
);
ui.uiReset();

// -------------------------------------------------------- closePopup and the handle
ui.uiReset();
const closable = WA.ui.openPopup('bye', 'closing', [], { id: 'bye' });
check('the box is open', ui.uiBoxes().length === 1, ui.uiBoxes());
closable.close();
check('the handle closes its box', ui.uiBoxes().length === 0, ui.uiBoxes());
check(
  'and the container is hidden again',
  worldBox.hidden === true && worldBox.children.length === 0,
);
ui.uiReset();
WA.ui.openPopup('bye2', 'closing', [], { id: 'bye2' });
WA.ui.closePopup('bye2');
check('closePopup with the id closes it too', ui.uiBoxes().length === 0, ui.uiBoxes());
check(
  'closing a box that is not there answers nothing and logs nothing',
  WA.ui.closePopup('nothing') === undefined && errored.length === 0,
  errored,
);
ui.uiReset();

// ------------------------------------------------------------- a menu row
const row = WA.ui.registerMenuCommand('Say hi', {
  callback: (text) => {
    globalThis.__menu = (globalThis.__menu || 0) + 1;
    globalThis.__menuText = text;
  },
});
check('registerMenuCommand answers a handle', !!(row && typeof row.remove === 'function'));
check('the page holds one row', ui.uiRows().length === 1, ui.uiRows());
check("its words are the map's", ui.uiRows()[0].text === 'Say hi', ui.uiRows());
check('the row slot is shown only now', mapSlot.hidden === false && mapList.children.length === 1);
mapList.children[0].click();
check('a click on a row left the page', picks[picks.length - 1] === ui.uiRows()[0].id, picks);
check('the map callback ran in the frame', globalThis.__menu === 1, globalThis.__menu);
check(
  "with the row's words, as WA passes them",
  globalThis.__menuText === 'Say hi',
  globalThis.__menuText,
);
row.remove();
check('remove() drops the row', ui.uiRows().length === 0, ui.uiRows());
check('and the slot goes back to hidden', mapSlot.hidden === true && mapList.children.length === 0);
row.remove();
check(
  'a second remove() is harmless and logs nothing',
  errored.length === 0 && warned.length === 0,
  { errored, warned },
);

// The row cap and the id alphabet.
for (let i = 0; i < 12; i++)
  WA.ui.registerMenuCommand('row ' + i, { key: 'k' + i, callback: () => {} });
check('the page holds at most the row cap', ui.uiRows().length === bounds.UI_ROWS_MAX, ui.uiRows());
ui.uiReset();
WA.ui.registerMenuCommand('bad key', { key: 'not a key', callback: () => {} });
check('a key outside the alphabet draws no row', ui.uiRows().length === 0, ui.uiRows());
ui.uiReset();

// The iframe form of a menu is refused, and the reason is one console line.
warned.length = 0;
const iframed = WA.ui.registerMenuCommand('frame me', { iframe: 'https://example.org/' });
check('a menu with an iframe draws no row', ui.uiRows().length === 0, ui.uiRows());
check(
  'and says why, once, naming the document',
  warned.length === 1 && /WA_UI_INVENTORY/.test(warned[0]),
  warned,
);
check(
  'the handle still exists, so a map that calls remove() keeps working',
  !!(iframed && typeof iframed.remove === 'function'),
);
warned.length = 0;

// ------------------------------------------------------- the members refused
for (const [name, call] of [
  ['displayActionMessage', () => WA.ui.displayActionMessage({ message: 'x', callback: () => {} })],
  ['modal.openModal', () => WA.ui.modal.openModal({ src: 'https://example.org/' })],
  ['website.open', () => WA.ui.website.open({ url: 'https://example.org/' })],
]) {
  warned.length = 0;
  call();
  check(
    name + ' is refused with one line naming the inventory',
    warned.length === 1 && /WA_UI_INVENTORY/.test(warned[0]),
    warned,
  );
}
warned.length = 0;
check(
  'the no-ops of a UI this tree lacks do not warn',
  (() => {
    WA.ui.actionBar.addButton({ id: 'x', label: 'x' });
    WA.ui.banner.openBanner({ id: 'x', text: 'x' });
    return warned.length === 0;
  })(),
  warned,
);
check(
  'getMenuCommand answers null instead of hanging',
  (await WA.ui.getMenuCommand('profile')) === null,
);

// ------------------------------------------------ a reload drops the old map's rows
ui.uiReset();
WA.ui.openPopup('old', 'from the old map', [], { id: 'old' });
WA.ui.registerMenuCommand('old row', { callback: () => {} });
check('the old map left a box and a row', ui.uiBoxes().length === 1 && ui.uiRows().length === 1);
host.close();
ui.uiReset();
const afterClose = { boxes: ui.uiBoxes(), rows: ui.uiRows(), picked: host.picked() };
check('closing the host forgets the picks it recorded', afterClose.picked.length === 0, afterClose);
check(
  "and the page reset takes the old map's box and row down",
  afterClose.boxes.length === 0 && afterClose.rows.length === 0,
  afterClose,
);
check(
  'uiReset leaves both containers empty and both slots hidden',
  ui.uiBoxes().length === 0 &&
    ui.uiRows().length === 0 &&
    worldBox.children.length === 0 &&
    mapList.children.length === 0,
);

// A map with no script at all draws nothing: the inert host has no members and
// the page is not touched. This is the "degrades cleanly" half of the issue.
const inert = startScript('');
check('a map with no script made no frame', inert.frame === null);
check('and answers no picks', inert.picked().length === 0);
check('and its pick answers false', inert.pick('x', 'y') === false);
check(
  'the page still holds nothing after an inert map',
  worldBox.children.length === 0 && mapList.children.length === 0,
);
check('no console error was raised anywhere in this run', errored.length === 0, errored);

console.warn = realWarn;
console.error = realError;

for (const one of [hostBundle, uiBundle, boundsBundle]) {
  fs.rmSync(one.dir, { recursive: true, force: true });
}

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
