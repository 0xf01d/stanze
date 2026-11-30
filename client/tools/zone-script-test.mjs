/* WA.room.onEnterZone / onLeaveZone reach the map's script, checked without a
 * browser.
 *
 * The boundary itself is already `ZoneWatch.update` in `zones.ts`, and the tick
 * that runs it is `roomworld.ts` `step`. What this pins is the two ends either
 * side of that: the page-side host (`client/src/worky/scripthost.ts`) re-bounds a
 * boundary the tick hands it and posts one message into the frame, and the
 * frame's own bridge (`static/script-host.js`) keeps the handlers a map
 * registered and calls only the ones that asked for that zone.
 *
 * So the real files are run and the frame is wired to the host through one
 * loopback of `postMessage`. There is no DOM, no iframe and no server: the two
 * ends of the channel are the two files, and what is asserted is the shape that
 * crosses between them.
 *
 *   node client/tools/zone-script-test.mjs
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
const HOST = path.join(clientDir, 'src/worky/scripthost.ts');
const FRAME = path.join(repoDir, 'static/script-host.js');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the loopback
//
// Two windows, each with its own listener list, as a page and a frame have. The
// host registers on `window` (the page) and the bridge registers on its own
// `globalThis` (the frame), and each drops a message whose `source` is not the
// window it trusts. Both checks are live here, so a message the page sends
// reaches the bridge only if it looks like it came from the frame's parent, and
// the other way round.
const pageListeners = [];
const frameListeners = [];

function speakTo(list, source, data) {
  for (const fn of list.slice()) {
    try {
      fn({ source, data });
    } catch (err) {
      fails++;
      console.log('FAIL a listener threw [' + String((err && err.message) || err) + ']');
    }
  }
}

// The page's window. Its listener is the host's; nothing posts into it but the
// frame, and then the source is the frame's window.
const pageWindow = {
  addEventListener(type, fn) {
    if (type === 'message') pageListeners.push(fn);
  },
  removeEventListener(type, fn) {
    const at = pageListeners.indexOf(fn);
    if (at >= 0) pageListeners.splice(at, 1);
  },
};

// The frame's window. What the host posts into lands here with the page as the
// source, which is what the bridge's `event.source !== parent` check wants.
const frameWindow = {
  sent: [],
  postMessage(msg) {
    this.sent.push(msg);
    speakTo(frameListeners, parentWindow, msg);
  },
};

// The frame's `parent`: the page, as seen from inside the frame. The bridge
// posts into it, and the page hears it with the frame as the source.
const parentWindow = {
  postMessage(msg) {
    speakTo(pageListeners, frameWindow, msg);
  },
};

// ---------------------------------------------------------------- the page end
const bundle = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zonescript-')), 'host.mjs');
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [HOST, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

// Only what startScript touches: one element with the shape of an iframe, and
// one window to listen on. Nothing here is a DOM; the code under test is the
// code that ships.
let frames = 0;
globalThis.window = pageWindow;
globalThis.document = {
  createElement(tag) {
    if (tag !== 'iframe') throw new Error('unexpected element ' + tag);
    frames++;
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

const { startScript } = await import(bundle);

// The frame loads a file the bridge imports: a map script, in the one place a
// map script runs, which registers its handlers on the WA the bridge publishes.
const mapScript = path.join(path.dirname(bundle), 'map.mjs');
fs.writeFileSync(
  mapScript,
  [
    'const log = (side) => (zone) => globalThis.__zoneCalls.push({ side, ...zone });',
    'globalThis.__zoneCalls = [];',
    'WA.room.onEnterZone("lobby", log("enter"));',
    'WA.room.onLeaveZone("lobby", log("leave"));',
    '// A handler under the display name, and one for a zone the map never enters.',
    'WA.room.onEnterZone("Quiet Room", log("enter"));',
    'WA.room.onEnterZone("elsewhere", log("enter"));',
    'globalThis.__frameReady = true;',
    '',
  ].join('\n'),
);

// The bridge, run as the frame runs it. The one thing it reads is `location`,
// whose `src` is the file above; everything else it touches is the channel.
// The frame refuses a `src` of another origin, so the file above is one of this
// origin's under /world/ as well: a frame comes from a map script the tree
// lists, and that is the shape the page hands it.
const frameDir = path.join(path.dirname(bundle), 'world', 'maps');
fs.mkdirSync(frameDir, { recursive: true });
const frameMap = path.join(frameDir, 'lobby.js');
fs.copyFileSync(mapScript, frameMap);
const frameFile = path.join(path.dirname(bundle), 'frame.mjs');
// The bridge body with the import handed to a stub: Node's loader answers
// http(s) with a refusal, and what is asserted here is the file it asks to run.
const frameStub = frameFile.replace(/\.mjs$/, '-stub.mjs');
fs.writeFileSync(
  frameStub,
  fs
    .readFileSync(FRAME, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);
// The boot below runs the map script the frame resolved: one path, checked by
// the per-`src` runs further down.
globalThis.__frameImport = () => import(pathToFileURL(frameMap).href);

globalThis.parent = parentWindow;
globalThis.addEventListener = (type, fn) => {
  if (type === 'message') frameListeners.push(fn);
};
globalThis.location = {
  href: 'http://x/script-host.html?src=' + encodeURIComponent('http://x/world/maps/lobby.js'),
  origin: 'http://x',
};

const host = startScript('/world/maps/lobby.js');
check('the map named a script, so a frame was made', frames === 1, frames);
check(
  'the frame is handed the resolved /world/ path',
  host.frame &&
    host.frame.src ===
      '/script-host.html?src=' + encodeURIComponent('http://x/world/maps/lobby.js'),
  host.frame && host.frame.src,
);
check('a script that has not answered yet is loading', host.phase() === 'loading', host.phase());

// The host is the page's end of the bridge. On the code before this feature
// there is no `zone` at all, and a test that crashes on the missing member
// proves less than one that fails and says so, so the surface is checked once
// and the rest is skipped with it.
if (typeof host.zone !== 'function' || typeof host.zones !== 'function') {
  check('the host carries a zone boundary', false, 'startScript has no zone/zones');
  console.log('\nRESULT: FAIL (1)');
  process.exit(1);
}

// A boundary that arrives while the frame is still loading is held, not lost:
// the first tick of a room can cross a zone before the script has said hello.
check('a held boundary is recorded', host.zone('enter', 'lobby', 'Lobby') === false);
check('a held boundary is not posted yet', frameWindow.sent.length === 0, frameWindow.sent.length);
check('the observable names it', host.zones().length === 1, host.zones());

// The frame's own boot: the bridge imports the map script, publishes WA, and
// says it is ready. This is the same file the page serves.
await import(pathToFileURL(frameStub).href);
check('the map script ran in the frame', globalThis.__frameReady === true);
check('the host saw the frame say ready', host.phase() === 'ready', host.phase());

const posted = frameWindow.sent.filter((one) => one && one.k === 'zone');
check('the held boundary went out when the frame said ready', posted.length === 1, posted);
check(
  'the boundary carries the side, the id and the name',
  posted.length === 1 &&
    posted[0].side === 'enter' &&
    posted[0].id === 'lobby' &&
    posted[0].name === 'Lobby',
  posted,
);
check(
  'the held boundary reached the handler registered under the id',
  globalThis.__zoneCalls.filter((one) => one.side === 'enter' && one.id === 'lobby').length === 1,
  globalThis.__zoneCalls,
);

// ---- a boundary the guest walks out of, and one by display name
globalThis.__zoneCalls.length = 0;
check('a leave is delivered', host.zone('leave', 'lobby', 'Lobby') === true);
check(
  'only the leave handler ran',
  globalThis.__zoneCalls.length === 1 && globalThis.__zoneCalls[0].side === 'leave',
  globalThis.__zoneCalls,
);
check(
  'the handler got the zone as an object with id and name',
  globalThis.__zoneCalls[0].id === 'lobby' && globalThis.__zoneCalls[0].name === 'Lobby',
  globalThis.__zoneCalls,
);

globalThis.__zoneCalls.length = 0;
host.zone('enter', 'quiet-room', 'Quiet Room');
check(
  'a handler registered under the display name hears its zone',
  globalThis.__zoneCalls.length === 1 && globalThis.__zoneCalls[0].id === 'quiet-room',
  globalThis.__zoneCalls,
);

globalThis.__zoneCalls.length = 0;
host.zone('enter', 'somewhere-else', 'Somewhere Else');
check(
  'a zone nobody registered for calls nobody',
  globalThis.__zoneCalls.length === 0,
  globalThis.__zoneCalls,
);

// ---- every field crossing the boundary is bounded
globalThis.__zoneCalls.length = 0;
const before = frameWindow.sent.length;
check(
  'an id outside the loader alphabet is refused',
  host.zone('enter', 'Not An Id', 'x') === false,
);
check('an id with a slash is refused', host.zone('enter', '../lobby', 'x') === false);
check('an empty id is refused', host.zone('enter', '', 'x') === false);
check(
  'a side this tree does not name is refused',
  host.zone('sideways', 'lobby', 'Lobby') === false,
);
check(
  'a refused boundary is never posted',
  frameWindow.sent.length === before,
  frameWindow.sent.length,
);

host.zone('enter', 'long-' + 'x'.repeat(80), 'A'.repeat(200));
const long = frameWindow.sent.filter((one) => one && one.k === 'zone').pop();
check(
  'an id is cut to 32',
  long && long.id.length <= 32 && /^[a-z0-9-]+$/.test(long.id),
  long && long.id,
);
check('a name is cut to 64', long && long.name.length <= 64, long && long.name);

host.zone('enter', 'odd', 'play\u0000bells\u0007');
const odd = frameWindow.sent.filter((one) => one && one.k === 'zone').pop();
check(
  'a control character never reaches the frame',
  odd && odd.name === 'playbells',
  odd && odd.name,
);

// The frame re-checks the id even though the page just did, because the page is
// not the only writer on this channel in a page that has a bug.
globalThis.__zoneCalls.length = 0;
speakTo(frameListeners, parentWindow, { k: 'zone', side: 'enter', id: 'Not An Id', name: 'x' });
speakTo(frameListeners, parentWindow, { k: 'zone', side: 'sideways', id: 'lobby', name: 'Lobby' });
check(
  'the frame drops a boundary the page should not have sent',
  globalThis.__zoneCalls.length === 0,
  globalThis.__zoneCalls,
);

// ---- the frame runs one file, of its own origin, under /world/
//
// The page already resolves a map's script to a /world/ path, but
// /script-host.html?src=... is a link anyone can hand a guest, so the frame
// checks the target itself before it imports. The frame's body is run again for
// each `src`, with `import()` captured instead of executed: what is asserted is
// the one path it was about to import, or that it refused.
const frameSource = fs.readFileSync(FRAME, 'utf8');
check(
  'the frame still imports one src',
  frameSource.includes('await import(src)'),
  'the frame body moved: this check reads it',
);

async function frameRun(href) {
  const out = { imported: [], said: [] };
  const body = frameSource.replace('await import(src)', 'await __import(src)');
  const fn = new Function(
    'location',
    'parent',
    'addEventListener',
    '__import',
    '(async () => {\n' + body + '\n})();\n//# sourceURL=frame.mjs',
  );
  // The page's location is only a base here, and its `origin` a string: the
  // body runs against `new URL(href)` and this origin, as the browser's would.
  globalThis.location = { href: 'http://x/' + href, origin: 'http://x' };
  globalThis.parent = { postMessage: (msg) => out.said.push(msg) };
  globalThis.addEventListener = () => {};
  await fn(globalThis.location, globalThis.parent, globalThis.addEventListener, async (one) =>
    out.imported.push(one),
  );
  return out;
}

for (const [name, href, want] of [
  [
    'the frame runs its own /world/ script',
    'http://x/script-host.html?src=' + encodeURIComponent('/world/maps/lobby.js'),
    'http://x/world/maps/lobby.js',
  ],
  [
    'an mjs under a folder is a map script too',
    'http://x/script-host.html?src=%2Fworld%2Fmaps%2Fa%2Fb.mjs',
    'http://x/world/maps/a/b.mjs',
  ],
  [
    'a query on the target is dropped, not run',
    'http://x/script-host.html?src=%2Fworld%2Fx.js%3Fv%3D1',
    'http://x/world/x.js',
  ],
  [
    'another origin is refused',
    'http://x/script-host.html?src=' + encodeURIComponent('https://elsewhere/x.js'),
    '',
  ],
  [
    'a same-origin file outside /world/ is refused',
    'http://x/script-host.html?src=' + encodeURIComponent('/app.js'),
    '',
  ],
  [
    'a climb out of /world/ is refused',
    'http://x/script-host.html?src=%2Fworld%2F..%2F..%2Fapp.js',
    '',
  ],
  [
    'a protocol-relative target is refused',
    'http://x/script-host.html?src=' + encodeURIComponent('//elsewhere/x.js'),
    '',
  ],
  [
    'a data target is refused',
    'http://x/script-host.html?src=' + encodeURIComponent('data:text/javascript,1'),
    '',
  ],
  [
    'a non-js file is refused',
    'http://x/script-host.html?src=' + encodeURIComponent('/world/README.md'),
    '',
  ],
]) {
  const got = await frameRun(href);
  const ran = got.imported[0] || '';
  check(
    'frame: ' + name,
    ran === want && got.said[0] && got.said[0].k === (want ? 'ready' : 'failed'),
    {
      imported: ran,
      said: got.said,
    },
  );
}

// ---- the page refuses to make a frame for a target outside its own /world/
//
// The frame checks the same rule (below); this half keeps the frame from being
// built at all, so a map loader bug is a map with no script rather than one
// request for somebody else's address.
for (const [name, target] of [
  ['another origin is not framed', 'https://elsewhere/x.js'],
  ['a protocol-relative target is not framed', '//elsewhere/x.js'],
  ['a data target is not framed', 'data:text/javascript,1'],
  ['a file outside /world/ is not framed', '/app.js'],
  ['a climb out of /world/ is not framed', '/world/../../app.js'],
  ['a non-js file is not framed', '/world/README.md'],
]) {
  const before = frames;
  const refused = startScript(target);
  check(
    'page: ' + name,
    frames === before && refused.frame === null && refused.phase() === 'outside',
    {
      frames: frames - before,
      phase: refused.phase(),
    },
  );
}

// ---- a room with no script pays nothing and never throws
const inert = startScript('');
check('a map with no script holds no frame', inert.frame === null);
check('its zone answers false', inert.zone('enter', 'lobby', 'Lobby') === false);
check('its observable is empty', inert.zones().length === 0);

// ---- the map going away: a boundary after the room is left reaches nobody
globalThis.__zoneCalls.length = 0;
const beforeClose = frameWindow.sent.filter((one) => one && one.k === 'zone').length;
host.close();
check('a closed host refuses a boundary', host.zone('enter', 'lobby', 'Lobby') === false);
check(
  'a closed host posts nothing',
  frameWindow.sent.filter((one) => one && one.k === 'zone').length === beforeClose,
  frameWindow.sent.length,
);
check(
  'no handler ran after the map went',
  globalThis.__zoneCalls.length === 0,
  globalThis.__zoneCalls,
);

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
