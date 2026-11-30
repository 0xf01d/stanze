// Every upward seam has a fill, and the page leaves no seam as a noop.
//
// `src/state/hooks.ts` declares one slot object per seam in `up`, and each slot
// starts as a noop. A module calls a slot, and nothing reports a call that lands
// in a noop: the call returns, the page goes on, and one binding is missing in
// silence. The `up.audio.sendState` row was that class of bug.
//
// This file reads three facts off the tree and fails on each one:
//
//   declare   the slots `hooks.ts` declares and the slots this file knows (SEAMS
//             below). A new slot has to be added here, with its seam, in the
//             change that adds it.
//   fill      every slot `base/wire.ts` assigns, read from its `up.<seam>.<slot> =`
//             lines, plus every slot a test module sets through its own
//             `set…Up` call. The two sets together are the filled set.
//   run       the real bundle, built by esbuild: `wirePage()` fills every slot
//             with a function, `wired()` says so, and a module that calls every
//             slot in `up` through the real `wirePage` fills all of them.
//
// The proof of the "run" part is a seam left as a noop: `HOOKS_SRC` points this
// file at a copy of `src` with one line of `wire.ts` removed, and the same run
// has to fail.
//
//   node client/tools/hooks-wired-test.mjs
//   HOOKS_SRC=/path/to/an/older/src node client/tools/hooks-wired-test.mjs

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import esbuild from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
const srcDir = process.env.HOOKS_SRC ? resolve(process.env.HOOKS_SRC) : join(clientDir, 'src');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// SEAMS is the whole of `up`: one key per seam, one entry per slot. It is a
// copy, and a test asserts that it agrees with the file, so a slot that leaves
// `hooks.ts` or joins it is caught here.
const SEAMS = {
  audio: ['sendState', 'refreshSelf', 'sealedSend'],
  tiles: ['updateButtons', 'wireAdmit', 'wireDots'],
  volume: ['handPlace', 'isRouted'],
  devices: [
    'paintWaiting',
    'attach',
    'paintSelfCam',
    'lookRestart',
    'lookStop',
    'lookTrack',
    'hearsOnly',
    'isRouted',
    'reachesVoice',
    'stageLayoutSoon',
  ],
  look: ['attach', 'paintSelfCam', 'publish'],
  screen: ['attach'],
  sealed: ['sealedSetE2E', 'connectPeer', 'onCandidate', 'onDescription'],
  host: ['admitPeer', 'hostMenu', 'markAdmins', 'paintWaiting', 'ownTile', 'wireAdmit', 'wireDots'],
  identity: ['paintState', 'refreshCodeCard', 'sealedRestart'],
  peers: ['dropPeer', 'wipeKeys'],
  room: ['leave'],
  signaling: ['cancelReconnect', 'connectWS', 'dropPeers'],
};

const key = (seam, slot) => seam + '.' + slot;
const all = Object.entries(SEAMS).flatMap(([seam, slots]) => slots.map((slot) => key(seam, slot)));

// ---------------------------------------------------------------- declare

const hooks = readFileSync(join(srcDir, 'state', 'hooks.ts'), 'utf8');

// The seam blocks are the two-space keys of `up`, each with one four-space line
// per slot. A reader here is a small parser and not a regex over the whole file,
// so a slot with a comment above it is still one slot.
function declaredHooks(text) {
  const found = {};
  let seam = null;
  for (const line of text.split('\n')) {
    const open = /^ {2}([a-z]+): \{\s*$/.exec(line);
    if (open) {
      seam = open[1];
      found[seam] = [];
      continue;
    }
    if (/^ {2}\},?\s*$/.test(line)) {
      seam = null;
      continue;
    }
    const slot = seam && /^ {4}([A-Za-z0-9_]+)\s*[:,]/.exec(line);
    if (slot) found[seam].push(slot[1]);
  }
  return found;
}

const declared = declaredHooks(hooks);
const declaredKeys = Object.entries(declared)
  .flatMap(([seam, slots]) => slots.map((slot) => key(seam, slot)))
  .sort();
check('the reader found the slots of hooks.ts', declaredKeys.length >= 40, {
  slots: declaredKeys.length,
});
check(
  'SEAMS below names exactly the slots hooks.ts declares',
  JSON.stringify(declaredKeys) === JSON.stringify([...all].sort()),
  {
    onlyInFile: declaredKeys.filter((one) => !all.includes(one)),
    onlyInTest: all.filter((one) => !declaredKeys.includes(one)),
  },
);

// ---------------------------------------------------------------- fill

const wire = readFileSync(join(srcDir, 'base', 'wire.ts'), 'utf8');
const boot = readFileSync(join(srcDir, 'base', 'boot.ts'), 'utf8');
check('boot.ts calls wirePage()', /wirePage\(\)/.test(boot));

const assigned = new Set();
for (const m of wire.matchAll(/\bup\.([a-z]+)\.([A-Za-z0-9_]+)\s*=(?!=)/g)) {
  assigned.add(key(m[1], m[2]));
}
check('wire.ts fills at least one slot', assigned.size > 0, { filled: assigned.size });

// A solution that fills a slot with the value it already holds is a noop with a
// longer name. The reader names every slot wire.ts writes, so the run part below
// proves that none of them is still the noop.
const leftover = all.filter((one) => !assigned.has(one));
check('every slot in up is filled by wire.ts or a test set…Up call', leftover.length === 0, {
  noop: leftover,
});

const unknown = [...assigned].filter((one) => !all.includes(one));
check('wire.ts fills no slot that up does not declare', unknown.length === 0, { unknown });

// ---------------------------------------------------------------- run

// The real bundle: `hooks.ts`, `wire.ts`, and every module `wire.ts` imports, so
// the run reads the shipped `up` object and the shipped `wirePage`. The page
// needs a browser at import time (`document.currentScript`, `matchMedia`), so a
// small fake is put in place first, and nothing else on the page runs: `boot.ts`
// is not imported and no listener is wired.
const noop = () => {};
const fakeNode = (tag = 'div') => ({
  tagName: String(tag).toUpperCase(),
  children: [],
  dataset: {},
  style: {},
  classList: { add: noop, remove: noop, contains: () => false, toggle: () => false },
  appendChild: (child) => child,
  append: noop,
  insertBefore: (child) => child,
  replaceChildren: noop,
  removeChild: noop,
  remove: noop,
  setAttribute: noop,
  getAttribute: () => null,
  removeAttribute: noop,
  addEventListener: noop,
  removeEventListener: noop,
  dispatchEvent: () => true,
  querySelector: () => null,
  querySelectorAll: () => [],
  closest: () => null,
  focus: noop,
  play: () => Promise.resolve(),
  pause: noop,
  canPlayType: () => '',
  getContext: () => null,
  getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 }),
});
globalThis.window = globalThis;
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode('div'),
  createTextNode: (text) => ({ textContent: String(text) }),
  dispatchEvent: () => true,
  documentElement: fakeNode('html'),
  body: fakeNode('body'),
  head: fakeNode('head'),
  currentScript: { src: 'https://stanze.test/app.js?v=test' },
  visibilityState: 'visible',
  readyState: 'complete',
};
globalThis.localStorage = {
  _v: new Map(),
  getItem(k) {
    return this._v.has(k) ? this._v.get(k) : null;
  },
  setItem(k, v) {
    this._v.set(k, String(v));
  },
  removeItem(k) {
    this._v.delete(k);
  },
  clear() {
    this._v.clear();
  },
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'https://stanze.test/',
  origin: 'https://stanze.test',
  search: '',
  hash: '',
  pathname: '/',
};
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;

const dir = mkdtempSync(join(tmpdir(), 'hookswired-'));
const entry = join(dir, 'entry.ts');
const bundle = join(dir, 'hooks.mjs');
writeFileSync(
  entry,
  [
    `import { up, wired } from ${JSON.stringify(join(srcDir, 'state', 'hooks.ts'))};`,
    `import { wirePage } from ${JSON.stringify(join(srcDir, 'base', 'wire.ts'))};`,
    'export { up, wired, wirePage };',
  ].join('\n'),
  'utf8',
);
await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  logLevel: 'silent',
  outfile: bundle,
});

const { up, wired, wirePage } = await import(pathToFileURL(bundle).href);

// The noops of a fresh module, read before the page fills anything. A slot that
// is still equal to its noop after `wirePage` is a seam with no fill.
const noopBefore = new Map();
const fresh = [];
for (const seam of Object.keys(up)) {
  for (const slot of Object.keys(up[seam])) fresh.push(key(seam, slot));
}
for (const seam of Object.keys(up)) {
  for (const slot of Object.keys(up[seam])) noopBefore.set(key(seam, slot), up[seam][slot]);
}

check('wired() is false before wirePage()', wired() === false);
wirePage();
check('wired() is true after wirePage()', wired() === true);

const stillNoop = [];
const notFunction = [];
for (const seam of Object.keys(up)) {
  for (const slot of Object.keys(up[seam])) {
    const fn = up[seam][slot];
    if (typeof fn !== 'function') notFunction.push(key(seam, slot));
    else if (fn === noopBefore.get(key(seam, slot))) stillNoop.push(key(seam, slot));
  }
}
check('every slot in up is a function after wirePage()', notFunction.length === 0, {
  notFunction,
});
check('no slot in up is still the noop after wirePage()', stillNoop.length === 0, {
  noop: stillNoop,
});

// The row this workspace was opened for, named on its own so a failure reads as
// one slot and not as a list: `audio.sendState` had no fill and no test.
const sendState = [
  up.audio.sendState !== noopBefore.get('audio.sendState'),
  fresh.includes('audio.sendState'),
];
check('audio.sendState is filled after wirePage()', sendState[0] && sendState[1], {
  inBundle: sendState[1],
});

// A run that found no slot would pass every loop above with nothing to compare.
// The fresh set is the count that makes that impossible.
check(
  'the bundle declared the slots of up',
  fresh.length >= 40 && noopBefore.size === fresh.length,
  {
    slots: fresh.length,
  },
);

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
