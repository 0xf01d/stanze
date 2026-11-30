/* The frame half of WA.state: the bridge a map's script actually sees.
 *
 * The page half is driven in mapstate-test.mjs. This one loads the shipped file
 * — static/script-host.js, the same bytes the server sends — into a bare Node
 * module with a `parent` that keeps what the frame says and a `location` that
 * names a script, which is every browser global the file reads. No browser, no
 * Chromium: the frame's own code is what runs, and what it does with a message
 * the page sends is what this test reads.
 *
 *   node client/tools/mapstate-frame-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = path.resolve(here, '../../static/script-host.js');

let fails = 0;
const check = (name, ok, detail) => {
  if (!ok) fails++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
};

// A copy in a temp dir with an .mjs name, because the shipped file is an ES
// module with a top-level await and Node reads a .js file as CommonJS. The one
// edit is the import: the frame runs a /world/ file of its own origin, which
// Node's loader cannot fetch, so the stub pins that path and runs the file here.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scriptframe-'));
const world = path.join(dir, 'world/maps');
fs.mkdirSync(world, { recursive: true });
const modulePath = path.join(dir, 'script-host.mjs');
const scriptPath = path.join(world, 'script.mjs');
fs.writeFileSync(
  modulePath,
  fs
    .readFileSync(source, 'utf8')
    .replace('await import(src)', 'await globalThis.__frameImport(src)'),
);

// What the frame says to the page, oldest first.
const said = [];
const listeners = [];

// The script the frame is told to load: it says one line in the room, so the
// frame reports `ready` at the end of its own body and the test knows the
// bridge finished initialising.
globalThis.__frameImport = async (one) => {
  if (new URL(one).pathname !== '/world/maps/script.mjs')
    throw new Error('the frame asked for ' + one);
  return import(pathToFileURL(scriptPath).href);
};
fs.writeFileSync(scriptPath, "parent.postMessage({ k: 'say', text: 'up' }, '*');\n", 'utf8');

globalThis.parent = { postMessage: (msg) => said.push(msg) };
// The page's origin and the frame's file are one: the `src` the page hands the
// frame is a path, and the frame resolves it against this origin.
globalThis.location = {
  href: 'http://x/script-host.html?src=%2Fworld%2Fmaps%2Fscript.mjs',
  origin: 'http://x',
};
globalThis.addEventListener = (kind, fn) => {
  if (kind === 'message') listeners.push(fn);
};

// deliver is one message from the page, the way the browser would hand it over:
// the source must be `parent` or the frame's own listener drops it.
const deliver = (msg) => {
  for (const fn of listeners) fn({ source: globalThis.parent, data: msg });
};
// from is the same message from a window that is not the page: a stranger.
const from = (msg) => {
  for (const fn of listeners) fn({ source: { postMessage() {} }, data: msg });
};
// posted answers what the frame sent since the last call, and clears it.
const take = () => {
  const out = said.slice();
  said.length = 0;
  return out;
};

await import(modulePath);
const WA = globalThis.WA;

check('the bridge publishes WA', !!WA);
check(
  'the script ran and the frame said ready',
  take().some((one) => one.k === 'ready'),
);
check('the bridge publishes the shared table', !!(WA && WA.state));
check('the bridge publishes the per-player table', !!(WA && WA.player && WA.player.state));

// ---- a shared write leaves the frame as sv, bounded before it goes
{
  take();
  WA.state.saveVariable('score', 3);
  WA.state.saveVariable('flag', true);
  WA.state.saveVariable('label', 'red');
  const out = take();
  check('a shared write is an sv message', out.length === 3 && out.every((one) => one.k === 'sv'), {
    out,
  });
  check(
    'the key and value cross as they were written',
    out[0].name === 'score' && out[0].value === 3,
  );
  check('a boolean crosses as a boolean', out[1].value === true);
  check('a string crosses as a string', out[2].value === 'red');

  take();
  // Every one of these is dropped inside the frame, so nothing leaves it at all.
  WA.state.saveVariable('bad key', 1);
  WA.state.saveVariable('a'.repeat(33), 1);
  WA.state.saveVariable('obj', { a: 1 });
  WA.state.saveVariable('arr', [1, 2]);
  WA.state.saveVariable('nil', null);
  WA.state.saveVariable('nan', NaN);
  WA.state.saveVariable('big', 1e12);
  WA.state.saveVariable('long', 'x'.repeat(257));
  check('every bound is enforced inside the frame', take().length === 0);

  check('a shared read is the value just written', WA.state.loadVariable('score') === 3);
  check(
    'a key that is not in the alphabet reads undefined',
    WA.state.loadVariable('bad key') === undefined,
  );
  check(
    'a key that was never written reads undefined',
    WA.state.loadVariable('absent') === undefined,
  );
}

// ---- the list form, which a ported map may use
{
  take();
  WA.state.saveVariables({ a: 1, b: 'two', 'bad key': 3, c: { no: 1 } });
  const out = take();
  check('saveVariables writes the legal entries and no others', out.length === 2, { out });
  const bag = WA.state.loadVariables(['a', 'b', 'bad key', 'absent']);
  check('loadVariables answers only what it holds', Object.keys(bag).join(',') === 'a,b', { bag });
}

// ---- a value the page adopted arrives, and the frame bounds it again
{
  let heard = [];
  WA.state.onVariableChange((value, previous, meta) => heard.push([meta.key, value, previous]));
  deliver({ k: 'state', n: 'score', v: 9 });
  check('an adopted value updates the table', WA.state.loadVariable('score') === 9);
  check(
    'the listener sees the value, the previous one and the key',
    heard.length === 1 && heard[0][0] === 'score',
    {
      heard,
    },
  );
  heard = [];
  // A page would never send these, but the frame does not trust that it did not.
  deliver({ k: 'state', n: 'not a key', v: 1 });
  deliver({ k: 'state', n: 'score', v: { a: 1 } });
  deliver({ k: 'state', n: 'score', v: 'x'.repeat(300) });
  deliver({ k: 'state', n: 'score', v: NaN });
  check(
    'a bad value from the page is dropped',
    WA.state.loadVariable('score') === 9 && heard.length === 0,
  );

  // A message from a window that is not the page is dropped before the kind is
  // even read: the source is the check, because the origin is opaque.
  from({ k: 'state', n: 'score', v: 77 });
  check('a message from another window is dropped', WA.state.loadVariable('score') === 9);
}

// ---- the per-player table never leaves the frame as a shared write
{
  take();
  WA.player.state.saveVariable('picked', 'blue');
  const out = take();
  check('a per-player write is a pv message', out.length === 1 && out[0].k === 'pv', { out });
  check(
    'a per-player read is the value just written',
    WA.player.state.loadVariable('picked') === 'blue',
  );
  check('a per-player value is not a shared one', WA.state.loadVariable('picked') === undefined);

  // The page hands the table back after a reload, in one message.
  let heard = 0;
  WA.player.state.onVariableChange(() => heard++);
  deliver({
    k: 'pstate',
    d: [
      { n: 'picked', v: 'green' },
      { n: 'bad key', v: 1 },
      { n: 'x', v: [1] },
    ],
  });
  check(
    'a seeded per-player value replaces the one held',
    WA.player.state.loadVariable('picked') === 'green',
  );
  check(
    'a bad entry in a seed is dropped and the rest arrive',
    heard === 1 && WA.player.state.loadVariable('bad key') === undefined,
  );
}

// ---- the tables are capped at 64 keys, so a script cannot grow either
{
  // Every key this file has written so far, so the count below is the real size
  // of each table and not a guess at it.
  const sharedKeys = ['score', 'flag', 'label', 'a', 'b'];
  for (let i = 0; i < 100; i++) {
    WA.state.saveVariable('c' + i, i);
    sharedKeys.push('c' + i);
    WA.player.state.saveVariable('q' + i, i);
  }
  take();
  const shared = sharedKeys.filter((key) => WA.state.loadVariable(key) !== undefined).length;
  // `picked` was written earlier, so the table full of q keys plus it is 64.
  let player = 0;
  for (let i = 0; i < 100; i++) if (WA.player.state.loadVariable('q' + i) !== undefined) player++;
  if (WA.player.state.loadVariable('picked') !== undefined) player++;
  check('the shared table stops at 64 keys', shared === 64, { shared });
  check('the per-player table stops at 64 keys', player === 64, { player });
  // The 65th key is refused rather than replacing one already there.
  take();
  WA.state.saveVariable('zlast', 1);
  WA.player.state.saveVariable('zlast', 1);
  check('a 65th key is refused, not swapped in', take().length === 0);
}

fs.rmSync(dir, { recursive: true, force: true });

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exitCode = 1;
} else {
  console.log('all checks passed');
}
