/* The browser-test hook, read off the page.
 *
 * `window.e2eApp` is the object the browser suite drives: a person never uses
 * it. It is a set of getters and small calls that read the page state and hand
 * one fact of the page to a test. The hook has no listener and no timer: it is a
 * seam, so it must behave the same wherever it is built.
 *
 * This test bundles `src/base/boot.ts` twice. The first bundle is the page and
 * the second reads `window.e2eApp` from it. The stub globals are the ones the
 * page reads at load time, and no network is reachable. A hook that the boot
 * module no longer installs, or a call that returns another shape, fails here.
 *
 *   node client/tools/e2eapp-test.mjs
 */
'use strict';

import { buildSync } from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// E2EAPP_SRC points the bundle at another copy of the sources, which is how
// this test is shown to fail on the code before a change.
const srcDir = process.env.E2EAPP_SRC
  ? path.resolve(process.env.E2EAPP_SRC)
  : path.join(clientDir, 'src');
console.log('TREE ' + srcDir + ' (' + (process.env.E2EAPP_SRC ? 'E2EAPP_SRC' : 'default') + ')');

const noop = () => {};

// ---- the stubs a module-level read touches, as the page loads them
function fakeNode(tag = 'div') {
  const node = {
    tagName: String(tag).toUpperCase(),
    className: '',
    style: { setProperty: noop, removeProperty: noop },
    classList: { add: noop, remove: noop, toggle: noop, replace: noop, contains: () => false },
    dataset: {},
    value: '',
    hidden: false,
    checked: false,
    textContent: '',
    title: '',
    disabled: false,
    children: [],
    parentElement: null,
    querySelector: () => fakeNode(),
    querySelectorAll: () => [],
    closest: () => null,
    setAttribute: noop,
    getAttribute: () => null,
    removeAttribute: noop,
    options: [],
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    append(...next) {
      node.children.push(...next);
    },
    prepend(...next) {
      node.children.unshift(...next);
    },
    replaceChildren(...next) {
      node.children.length = 0;
      node.children.push(...next);
    },
    insertBefore(child) {
      node.children.unshift(child);
      return child;
    },
    removeChild() {},
    remove() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 0, height: 0, right: 0, bottom: 0 }),
    focus: noop,
    blur: noop,
    scrollTo: noop,
    getContext: () => null,
    addEventListener: noop,
    removeEventListener: noop,
    click: noop,
  };
  node.firstChild = null;
  node.lastChild = null;
  return node;
}

const byId = new Map();
const element = (id) => {
  if (!byId.has(id)) byId.set(id, fakeNode(id));
  return byId.get(id);
};

globalThis.window = globalThis;
globalThis.addEventListener = noop;
globalThis.removeEventListener = noop;
globalThis.document = {
  getElementById: element,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode(),
  createTextNode: (text) => ({ textContent: String(text) }),
  documentElement: { style: { setProperty: noop }, classList: { add: noop, remove: noop } },
  body: fakeNode(),
  head: fakeNode(),
  currentScript: { src: 'http://e2eapp/app.js?v=test' },
  readyState: 'complete',
  hidden: false,
};
globalThis.localStorage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  clear: noop,
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'http://e2eapp/',
  origin: 'http://e2eapp',
  search: '',
  hash: '',
  pathname: '/',
};
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = noop;
globalThis.getComputedStyle = () => ({ display: 'block', getPropertyValue: () => '' });
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));
globalThis.RTCPeerConnection = function () {
  return {};
};

// ---- the bundle of the page, with the hook read back out of it
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2eapp-'));
const entry = path.join(dir, 'entry.mjs');
const out = path.join(dir, 'app.mjs');
fs.writeFileSync(
  entry,
  [
    `import ${JSON.stringify(path.join(srcDir, 'base/boot.ts'))};`,
    'export const hook = globalThis.e2eApp;',
    'export const state = globalThis.state;',
  ].join('\n'),
);
buildSync({
  absWorkingDir: clientDir,
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  outfile: out,
  legalComments: 'none',
  logLevel: 'error',
});

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

const app = await import(out);
const hook = app.hook;

// ---- the hook is on the page, and it is the shape the browser suite drives
check('boot installs window.e2eApp', !!hook && typeof hook === 'object');
check('presenceDebug is off for a person', hook.presenceDebug === false);
check('the state getter is the page state', hook.state === app.state, {
  got: hook.state === app.state,
});

for (const [name, kind] of [
  ['peers', 'array'],
  ['peerGains', 'array'],
  ['counters', 'object'],
  ['screens', 'object'],
  ['side', 'object'],
  ['status', 'object'],
  ['effects', 'object'],
  ['wire', 'array'],
  ['pinCount', 'object'],
]) {
  let got;
  try {
    got = hook[name]();
  } catch (err) {
    got = 'threw: ' + err.message;
  }
  const ok =
    kind === 'array'
      ? Array.isArray(got)
      : typeof got === 'object' && got !== null && !Array.isArray(got);
  check(name + '() answers a ' + kind, ok, got);
}

// ---- a pair that answers "no peer" answers it the same way through every call
for (const name of ['pin', 'resetDevice', 'rename', 'pinState']) {
  let got;
  try {
    got = hook[name]('404', 'x');
  } catch (err) {
    got = 'threw: ' + err.message;
  }
  check(name + '(unknown) answers no peer', got === 'no peer', got);
}

// ---- the few plain numbers the suite reads
check('pinCount counts no pair', hook.pinCount().total === 0, hook.pinCount());
check('passBudget starts with no refusal', hook.passBudget().refusals === 0, hook.passBudget());
check('roomMode names the default it falls back to', typeof hook.roomMode().mode === 'string');

// ---- the setter shortens the idle window, which is the one way to see it
hook.setIdle(50);
check(
  'setIdle writes the idle window',
  app.state !== undefined && hook.status().idle === 50,
  hook.status().idle,
);

// ---- sealedSize refuses a page with no proved pair
const sealed = hook.sealedSize(16);
check(
  'sealedSize refuses a page with no pair',
  sealed && sealed.error === 'no proved pair',
  sealed,
);

// ---- the hook is its own module, and boot.ts only installs it
//
// The old code held the whole hook in `boot.ts`, where it was 294 lines and 45
// of the module's imports. The hook now lives in `src/base/e2eapp.ts`, and the
// entry module calls `installE2EApp()` and nothing else of it. A copy that
// comes back into the entry module fails here.
const bootText = fs.readFileSync(path.join(srcDir, 'base/boot.ts'), 'utf8');
const modulePath = path.join(srcDir, 'base/e2eapp.ts');
const moduleText = fs.existsSync(modulePath) ? fs.readFileSync(modulePath, 'utf8') : '';
const bootLines = bootText.split('\n').length;
check('boot.ts installs the hook from its own module', /installE2EApp\(\)/.test(bootText));
check('boot.ts holds no copy of the hook', !/e2eApp\s*=\s*\{/.test(bootText));
check('the hook module holds the hook', /e2eApp\s*=\s*\{/.test(moduleText));
check('boot.ts is shorter than the hook the old one held', bootLines < 1100, bootLines);

// The page's own module graph leaves timers behind once the boot has run (its
// init arms clocks a real tab would keep), so the run ends here. Nothing below
// this line is a check.
fs.rmSync(dir, { recursive: true, force: true });
console.log(fails ? fails + ' failure(s)' : 'all checks passed');
process.exit(fails ? 1 : 0);
