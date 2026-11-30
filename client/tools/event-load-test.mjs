/* A map `evt` that reaches the page while the frame loads: held for `ready`, never lost.
 *
 * A map script can register its handler after an await, so the frame's script
 * body has not finished when the page already holds a peer's event. The frame's
 * listener exists (it is installed at the top of the bridge), but its handler
 * table does not, so the frame drops the event. The page must hold that event
 * and post it again when the frame says ready.
 *
 * The two ends are the real host (src/worky/scripthost.ts) and the real frame
 * (static/script-host.js), wired the way event-frame-test.mjs wires them.
 *
 *   node client/tools/event-load-test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventload-'));
  const out = path.join(dir, name);
  execFileSync(
    ESBUILD,
    [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
    { stdio: 'inherit' },
  );
  return { dir, out };
};

// The page and the frame are two windows with their own listener lists. Each
// end drops a message from a window that is not the other end.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

// Every message the frame posted to the page, oldest first.
const frameSaid = [];
const pageWindow = {
  addEventListener(type, fn) {
    if (type === 'message') pageListeners.push(fn);
  },
  removeEventListener(type, fn) {
    const at = pageListeners.indexOf(fn);
    if (at >= 0) pageListeners.splice(at, 1);
  },
};
const frameWindow = {
  postMessage(msg) {
    // The page speaks to the frame: the frame sees `parent` as the source.
    frameSaid.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};
const parentWindow = {
  postMessage(msg) {
    // The frame speaks; the page receives, with the frame as the source.
    speakTo(pageListeners, frameWindow, msg);
  },
};

globalThis.window = pageWindow;
globalThis.parent = parentWindow;
globalThis.document = {
  createElement(tag) {
    if (tag !== 'iframe') throw new Error('unexpected element ' + tag);
    return {
      style: {},
      tabIndex: 0,
      src: '',
      contentWindow: frameWindow,
      setAttribute() {},
      removeAttribute() {},
      parentNode: { removeChild() {} },
    };
  },
};

const hostBundle = bundleIn(path.join(clientDir, 'src/worky/scripthost.ts'), 'host.mjs');
const { startScript } = await import(pathToFileURL(hostBundle.out).href);

// The map script finishes its setup on a later task: its handler is registered
// then, so an event that arrives before it has no handler and the frame drops
// it. The frame sends `ready` after the same wait, so this is a map that awaits
// its own setup.
const frameWorld = path.join(hostBundle.dir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
const mapScript = path.join(frameWorld, 'event-fixture.js');
fs.writeFileSync(
  mapScript,
  [
    'globalThis.__heard = [];',
    'await globalThis.__setupGate;',
    'WA.event.on("door", (data) => globalThis.__heard.push(data));',
    '',
  ].join('\n'),
);
const frameFile = path.join(frameWorld, 'frame.mjs');
fs.copyFileSync(path.join(repoDir, 'static/script-host.js'), frameFile);
// The frame imports its map script from its own origin. Node's loader can not
// fetch that path, so the import is handed to a stub that runs the fixture.
const frameRun = path.join(frameWorld, 'frame-run.mjs');
const frameSource = fs
  .readFileSync(frameFile, 'utf8')
  .replace('await import(src)', 'await globalThis.__frameImport(src)');
fs.writeFileSync(frameRun, frameSource);
globalThis.__frameImport = (one) => {
  if (new URL(one).pathname !== '/world/maps/event-fixture.js') {
    throw new Error('the frame asked for ' + one);
  }
  return import(pathToFileURL(mapScript).href);
};
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};
globalThis.location = {
  href: 'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/event-fixture.js'),
  origin: 'http://x',
};

// The page's wiring, as roomworld.ts binds it: the host's sink sends the event
// to the room.
const host = startScript('/world/maps/event-fixture.js', {});

// The fixture waits on this promise before it registers its handler, so the
// page can take an event in that window.
let openGate = null;
globalThis.__setupGate = new Promise((done) => (openGate = done));
const running = import(pathToFileURL(frameRun).href);
await new Promise((done) => setTimeout(done, 0));
const atPost = host.phase();
const early = host.event('door', '{"n":2}');
check('the page is loading when the event arrives', atPost === 'loading', atPost);
check('the page takes it', early === true, early);

openGate();
await running;
await new Promise((done) => setTimeout(done, 0));

check('the frame said ready', host.phase() === 'ready', host.phase());
check(
  'the script hears the event the page took while the frame loaded',
  globalThis.__heard.some((one) => one && one.n === 2),
  { heard: globalThis.__heard, events: host.events() },
);

// A later event is the plain case and arrives.
const late = host.event('door', '{"n":3}');
check('a later event reaches the frame', late === true, late);
check(
  'and the script heard it',
  globalThis.__heard.some((one) => one && one.n === 3),
  globalThis.__heard,
);

host.close();
fs.rmSync(hostBundle.dir, { recursive: true, force: true });

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
