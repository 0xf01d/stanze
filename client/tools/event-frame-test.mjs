/* WA.event: the frame's emit and the page's `evt` arm agree on the payload.
 *
 * A map script broadcasts a name and a payload. The frame (`static/script-host.js`)
 * turns the payload into text and posts it as one `emit` message. The page
 * (`scripthost.ts`) reads that message again. The two ends must refuse the same
 * payloads.
 *
 * The decision is strict: the frame requires what the page requires. The page
 * runs `JSON.parse` on the payload, so a payload that is not JSON text never
 * reaches a pair. The frame must drop it at the source, and must not post a
 * message the page then throws away.
 *
 *   node client/tools/event-frame-test.mjs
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'eventframe-'));
  const out = path.join(dir, name);
  execFileSync(
    ESBUILD,
    [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
    { stdio: 'inherit' },
  );
  return { dir, out };
};

// ------------------------------------------------------------- the host + frame
// The page and the frame are two windows with their own listener lists. Each
// end drops a message from a window that is not the other end. That is what a
// browser does, so nothing crosses that a browser would have refused.
const pageListeners = [];
const frameListeners = [];
const speakTo = (list, source, data) => {
  for (const fn of list.slice()) fn({ source, data });
};

// Every message the frame posted to the page, oldest first. The test reads it
// to see what the frame let out, before the page bounds it again.
const frameSaid = [];
const frameWindow = {
  postMessage(msg) {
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
      parentNode: {
        removeChild() {},
      },
    };
  },
};

const hostBundle = bundleIn(path.join(clientDir, 'src/worky/scripthost.ts'), 'host.mjs');
const { startScript } = await import(pathToFileURL(hostBundle.out).href);

// The map script runs in the frame. It opens two doors the test calls by name:
// `__say` takes a value the way a map author passes one, and `__sayText` takes
// text the way an author passes text. The handler records what it hears.
const frameWorld = path.join(hostBundle.dir, 'world/maps');
fs.mkdirSync(frameWorld, { recursive: true });
const mapScript = path.join(frameWorld, 'event-fixture.js');
fs.writeFileSync(
  mapScript,
  [
    'globalThis.__heard = [];',
    'globalThis.__say = (data) => WA.event.emit("door", data);',
    'globalThis.__sayText = (text) => WA.event.emit("door", text);',
    'WA.event.on("door", (data) => globalThis.__heard.push(data));',
    'globalThis.__frameReady = true;',
    '',
  ].join('\n'),
);
const frameFile = path.join(frameWorld, 'frame.mjs');
fs.copyFileSync(path.join(repoDir, 'static/script-host.js'), frameFile);
// The frame imports its map script from its own origin. Node's loader can not
// fetch that path, so the import is handed to a stub that runs the fixture.
const frameRun = path.join(frameWorld, 'frame-run.mjs');
fs.writeFileSync(
  frameRun,
  fs
    .readFileSync(frameFile, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);
globalThis.__frameImport = (one) => {
  if (new URL(one).pathname !== '/world/maps/event-fixture.js') {
    throw new Error('the frame asked for ' + one);
  }
  return import(pathToFileURL(mapScript).href);
};
globalThis.parent = parentWindow;
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};
globalThis.location = {
  href: 'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/event-fixture.js'),
  origin: 'http://x',
};

// ---------------------------------------------------------- the page's wiring
// The same shape `roomworld.ts` binds: the host's sink for an event, and one
// record of what the page took. The page's record is the frame a guest sends.
const sent = [];
const host = startScript('/world/maps/event-fixture.js', {
  emit: (name, data) => {
    sent.push({ name, data });
  },
});

await import(pathToFileURL(frameRun).href);
check('the page made a frame and the script said ready', host.phase() === 'ready', host.phase());
check('the bridge publishes WA.event', !!globalThis.WA.event);

const emitsOnTheWire = () => frameSaid.filter((one) => one.k === 'emit').length;
// The frame's answer to one call a map made, drained before the test reads it.
const flush = () => new Promise((done) => setTimeout(done, 0));

// Every case runs in turn, because a `postMessage` is delivered on a later task:
// the test reads the wire after the flush and not before it.
async function run() {
  // ------------------------------------------------------ text that is not JSON
  // The page parses every payload, so a text that is not JSON is dropped there.
  // The frame must drop it too, and post no `emit` at all.
  const before = emitsOnTheWire();
  globalThis.__sayText('hello');
  await flush();
  check(
    'the frame posts no emit for a text that is not JSON',
    emitsOnTheWire() === before,
    frameSaid.slice(-3),
  );
  check('and the page sent no event for it', sent.length === 0, sent);

  // A JSON text is a payload the page accepts, and it crosses both ends.
  globalThis.__sayText('{"n":1}');
  await flush();
  check(
    'the frame posts one emit for JSON text',
    emitsOnTheWire() === before + 1,
    frameSaid.slice(-3),
  );
  check(
    'and the page sends that text as the payload',
    sent.length === 1 && sent[0].data === '{"n":1}',
    sent,
  );

  // A value that is not text is stringified, and both ends read the text. A
  // number serialises to JSON text, so the frame lets it out and the page takes
  // it: a call the page accepts must not be refused at the source.
  const beforeValue = emitsOnTheWire();
  globalThis.__say(7);
  await flush();
  check('a number crosses as one emit', emitsOnTheWire() === beforeValue + 1, frameSaid.slice(-3));
  check('and it arrives as the text "7"', sent.length === 2 && sent[1].data === '7', sent);

  // A value that has no JSON form at all is refused. A function and a cycle
  // both throw inside `JSON.stringify`, and the frame drops the call.
  const beforeBad = emitsOnTheWire();
  globalThis.__say(() => {});
  const cyclic = {};
  cyclic.self = cyclic;
  globalThis.__say(cyclic);
  await flush();
  check(
    'the frame posts no emit for a function or a cycle',
    emitsOnTheWire() === beforeBad,
    frameSaid.slice(-3),
  );

  // ------------------------------------------------------------------ objects
  // An object is the usual call: the frame stringifies it and the page takes it.
  globalThis.__say({ n: 2 });
  await flush();
  check('an object crosses as one emit', emitsOnTheWire() === beforeValue + 2, frameSaid.slice(-3));
  check('and it arrives as JSON text', sent.length === 3 && sent[2].data === '{"n":2}', sent);

  // The page reads its own end of the frame again. A text that is not JSON is
  // dropped there, so a message of that shape sends nothing. This is the page's
  // rule, and it is the rule the frame now holds too.
  speakTo(pageListeners, frameWindow, { k: 'emit', name: 'door', data: 'hello' });
  await flush();
  check(
    'the page drops a text that is not JSON from the frame',
    sent.length === 3 && emitsOnTheWire() === beforeValue + 2,
    sent,
  );
  speakTo(pageListeners, frameWindow, { k: 'emit', name: 'door', data: '{"n":3}' });
  await flush();
  check(
    'and takes JSON text from the frame',
    sent.length === 4 && sent[3].data === '{"n":3}',
    sent,
  );

  // --------------------------------------------------------------- the far end
  // An event the page delivers to the frame is the payload a peer sent. The
  // frame parses it and hands the value to the handler.
  const delivered = host.event('door', '{"n":4}');
  await flush();
  check('the page delivers an event to the frame', delivered === true, delivered);
  check(
    'and its handler hears the parsed payload',
    globalThis.__heard.length === 1 && globalThis.__heard[0] && globalThis.__heard[0].n === 4,
    globalThis.__heard,
  );
  check('a payload that is not JSON is refused by the page', host.event('door', 'hello') === false);
}

await run();

host.close();
fs.rmSync(hostBundle.dir, { recursive: true, force: true });

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
