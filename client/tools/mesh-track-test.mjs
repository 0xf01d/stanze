/* The face landmarker's script sink, and the state a guest reads when it fails.
 *
 * The reported symptom was "effects work but they do not follow the face". The
 * cause was measured, not guessed: `FaceLandmarker.createFromOptions` dies with
 *
 *   TypeError: Failed to set the 'src' property on 'HTMLScriptElement':
 *   This document requires 'TrustedScriptURL' assignment.
 *
 * because MediaPipe starts its wasm loader as a `<script src=wasmLoaderPath>` of
 * its own, and the page's CSP is `require-trusted-types-for 'script';
 * trusted-types stanze` (main.go, pinned by csp_test.go). `client/src/state/trust.ts`
 * already had the policy, and MediaPipe's loader never called it. The landmarker
 * therefore never opened, `meshOpen()`'s `.catch(() => null)` swallowed it, and
 * `lookDraw` fell back to the 64x48 skin-tone box for the whole session — a mask
 * that draws and does not track. This file pins the four things that make that
 * either impossible or visible:
 *
 *   1. THE SINK. `withScriptSink` runs a load with every `<script>` element it
 *      creates handing its src to the same `stanze` policy. A URL of this origin
 *      loads; a URL off the policy's rule — another origin, a javascript: — is
 *      refused, so the fix is the existing allowlist and not a looser one. The
 *      sink is put back afterwards, so a page that is not loading a model has
 *      the browser's own `createElement`.
 *
 *   2. THE SILENCE. A landmarker that does not open leaves `look.own.meshState` as
 *      'no model' and puts a sentence in the effects menu, so a guest can tell a
 *      tracked mask from a guessed one. Before this it was `.catch(() => null)`.
 *
 *   3. THE ANCHOR. An anchor from the colour test carries `place: 'box'`, so the
 *      mask, the note and this test can tell a guess from a mesh. `maskPlace` is
 *      the state's word for what placed the last painted mask.
 *
 *   4. THE PACING. `meshDue` is the whole detect-or-skip rule, driven here over
 *      a tick loop for a counter that advances, a counter that never moves (the
 *      live srcObject case the brief names), and a CPU delegate whose detect
 *      costs most of a frame period. The old rule reached 3 detections a second
 *      and a 300 ms gap on a frozen counter; the bound is 3 ticks, so it can not
 *      drop below 10 a second at a camera at 30.
 *
 * What this can NOT prove, and a browser still has to: that a real Firefox
 * reports a frozen `totalVideoFrames` for a live srcObject stream (the frozen
 * case here is driven, not observed), that MediaPipe's assignments all pass
 * through the prototype setter this wraps, and that the loader's script really
 * executes — node has no WebGL, so the load is followed to the sink and no
 * further. The wasm and the model are fetched from this origin either way.
 *
 *   node client/tools/mesh-track-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const repoDir = path.resolve(clientDir, '..');
// MESH_SRC points the bundle at another copy of the sources, which is how this
// file is run against the code before the fix and shown to fail on it.
const srcDir = process.env.MESH_SRC
  ? path.resolve(process.env.MESH_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

// In the page `/facemesh/vision_bundle.mjs` is a fetch from the static server on
// this origin. Node has no such server, so the one path look.ts asks for is
// resolved to the file the server would have answered. It is the only mapping
// here, and it is the server's job, not the app's.
const STATIC = path.join(repoDir, 'static');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('/facemesh/')) {
      return { url: new URL('file://' + path.join(STATIC, specifier)).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the page
//
// A page with the CSP's rule in force: a script element whose src is an accessor
// on HTMLScriptElement.prototype, which refuses a plain string exactly as the
// browser does, and a trustedTypes who both creates and counts policies.
const ORIGIN = 'http://meshproof';
const MESH_DIR = '/facemesh/';

class TrustedScriptURL {
  constructor(url) {
    this.url = url;
  }
  toString() {
    return this.url;
  }
}

let policies = 0;
let policyNames = [];
globalThis.window = globalThis;
globalThis.location = { href: ORIGIN + '/', origin: ORIGIN, search: '', hash: '', pathname: '/' };
globalThis.trustedTypes = {
  createPolicy(name, rules) {
    policies++;
    policyNames.push(name);
    return { createScriptURL: (url) => new TrustedScriptURL(rules.createScriptURL(url)) };
  },
};

// The sink. A separate class, so the element really owns no `src` of its own and
// the wrapper has to find the prototype accessor the way trust.ts does.
class HTMLScriptElement {
  constructor() {
    this._src = '';
    this.tagName = 'SCRIPT';
    this._listeners = {};
  }
  addEventListener(kind, fn) {
    this._listeners[kind] = fn;
  }
  removeEventListener() {}
}
Object.defineProperty(HTMLScriptElement.prototype, 'src', {
  configurable: true,
  enumerable: true,
  get() {
    return this._src;
  },
  set(value) {
    if (typeof value === 'string') {
      throw new TypeError(
        "Failed to set the 'src' property on 'HTMLScriptElement': This document requires 'TrustedScriptURL' assignment.",
      );
    }
    this._src = String(value);
  },
});
globalThis.HTMLScriptElement = HTMLScriptElement;

const noop = () => {};
const fakeNode = (tag = 'div') => ({
  tagName: String(tag).toUpperCase(),
  style: { setProperty: noop, removeProperty: noop },
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  dataset: {},
  hidden: false,
  textContent: '',
  appendChild: noop,
  setAttribute: noop,
  getAttribute: () => null,
  addEventListener: noop,
  removeEventListener: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
  getContext: () => null,
});

// The elements the page keeps by id. Only the three a note or the menu writes
// are real enough to read back.
const byId = new Map();
function element(id) {
  if (!byId.has(id)) byId.set(id, fakeNode('div'));
  return byId.get(id);
}

// What MediaPipe asks a page for when it starts its loader. Recorded, so the
// path handed to the sink is the path the tree really builds.
const appended = [];
globalThis.document = {
  getElementById: element,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) =>
    String(tag).toLowerCase() === 'script' ? new HTMLScriptElement() : fakeNode(tag),
  createDocumentFragment: () => fakeNode(),
  createTextNode: (text) => ({ textContent: String(text) }),
  documentElement: fakeNode('html'),
  body: {
    appendChild(el) {
      appended.push(el._src);
      // The load stops at the sink, which is as far as this test goes: node has
      // no WebGL, so the shell the script would install can not start. The
      // element's own error handler is fired, which is what a script that could
      // not run would do, so a loader waiting on it settles instead of hanging.
      // That the script got this far — appended, as a TrustedScriptURL — is the
      // claim; whether it then ran is the browser's.
      setImmediate(() => {
        const fn = el._listeners && el._listeners.error;
        if (fn) fn(new Error('this test has no WebGL, so the loader script is not run'));
      });
      return el;
    },
  },
  head: { appendChild: noop },
  currentScript: { src: ORIGIN + '/app.js?v=test' },
  hidden: false,
  visibilityState: 'visible',
  readyState: 'complete',
};
globalThis.localStorage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  clear: noop,
  key: () => null,
  length: 0,
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.Worker = function () {
  return { postMessage: noop, terminate: noop, addEventListener: noop };
};
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));

// ---------------------------------------------------------------- the bundle
//
// trust.ts on its own, so the sink is tested without a landmarker behind it, and
// look.ts for the state and the pacing. look.ts reaches the network and the DOM
// on its own terms, and everything it reads at import time is above.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'meshproof-'));
const out = path.join(dir, 'meshproof.mjs');
const entry = path.join(dir, 'entry.ts');
fs.writeFileSync(
  entry,
  [
    `export * as trust from ${JSON.stringify(srcFile('state/trust.ts'))};`,
    `export * as look from ${JSON.stringify(srcFile('video/look.ts'))};`,
    `export * as clientState from ${JSON.stringify(srcFile('state/state.ts'))};`,
  ].join('\n'),
  'utf8',
);
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
  { stdio: 'inherit' },
);

const client = await import(out);
const { trust, look } = client;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ---------------------------------------------------------------- 1. the sink
//
// The bug, first: with no wrapper, an assignment throws. That is the measured
// failure, and it is what everything below has to remove.

check(
  'the page really refuses a plain string at a script sink',
  (() => {
    const el = globalThis.document.createElement('script');
    try {
      el.src = MESH_DIR + 'vision_wasm_internal.js';
      return false;
    } catch (e) {
      return e instanceof TypeError;
    }
  })(),
);

// The policy is created once, under the name the CSP names.
check(
  'the trust module created exactly one policy, named stanze',
  policies === 1 && policyNames[0] === 'stanze',
  {
    policies,
    policyNames,
  },
);

// The one call the fix adds. Everything below needs it, so a tree without it
// reports here and the section says so instead of throwing.
const sink = typeof trust.withScriptSink === 'function' ? trust.withScriptSink : null;
check('the trust module carries a script sink the landmarker can borrow', !!sink);

if (sink) {
  const got = await sink(async () => {
    const el = globalThis.document.createElement('script');
    el.src = MESH_DIR + 'vision_wasm_internal.js';
    return el.src;
  });
  check(
    'a script of this origin goes through the sink to the policy',
    got === MESH_DIR + 'vision_wasm_internal.js',
    got,
  );
}

// The rule is the existing one: this origin, or a blob of it. Off it is refused,
// and the refusal is a throw and not a silently rewritten address.
for (const [what, url] of [
  ['another origin', 'https://cdn.example.com/vision_wasm_internal.js'],
  ['a protocol relative address off origin', '//evil.example/vision_wasm_internal.js'],
  ['a javascript: address', 'javascript:alert(1)'],
  ['a data: address', 'data:text/javascript,alert(1)'],
]) {
  let threw = null;
  let value = null;
  try {
    value = await sink(async () => {
      const el = globalThis.document.createElement('script');
      el.src = url;
      return el.src;
    });
  } catch (e) {
    threw = e;
  }
  check(
    `${what} is refused by the same policy`,
    !!sink && threw instanceof TypeError && value === null,
    {
      threw: threw && threw.message,
      value,
    },
  );
}

// A blob of this origin is the other half of the rule trust.ts states, and it is
// the one address shape a worklet needs.
{
  const got = await sink(async () => {
    const el = globalThis.document.createElement('script');
    el.src = 'blob:' + ORIGIN + '/9a1f';
    return el.src;
  });
  check('a blob of this origin is admitted', got === 'blob:' + ORIGIN + '/9a1f', got);
}

// A TrustedScriptURL is already a pass and must not be policed twice: the
// wrapper calls the native setter, which accepts it.
{
  const trusted = trust.scriptURL('/facemesh/x.js');
  const got = await sink(async () => {
    const el = globalThis.document.createElement('script');
    el.src = trusted;
    return el.src;
  });
  check('a TrustedScriptURL is passed through untouched', got === '/facemesh/x.js', got);
}

// The install is for one call. A page that is not loading a model must hold the
// browser's own createElement, or the fix has widened the page for ever.
{
  const before = globalThis.document.createElement;
  await sink(async () => {
    check(
      'the sink is installed for the length of the call',
      globalThis.document.createElement !== before,
    );
  });
  check(
    "createElement is the browser's own again after the call",
    globalThis.document.createElement === before,
  );
  const el = globalThis.document.createElement('script');
  let threw = null;
  try {
    el.src = '/facemesh/x.js';
  } catch (e) {
    threw = e;
  }
  check(
    'and a plain string is refused again, so the policy was not loosened',
    threw instanceof TypeError,
  );
}

// A load that throws still puts it back, and two overlapping loads share it.
{
  const before = globalThis.document.createElement;
  try {
    await sink(async () => {
      throw new Error('a load that failed');
    });
  } catch {
    // the failure is the point
  }
  check('a load that throws restores the sink', globalThis.document.createElement === before);

  const inner = async () => {
    const el = globalThis.document.createElement('script');
    el.src = '/facemesh/a.js';
    return el.src;
  };
  const both = await Promise.all([sink(inner), sink(inner)]);
  check(
    'two loads at once both reach the policy',
    both.every((u) => u === '/facemesh/a.js'),
    both,
  );
  check(
    'and the sink is put back once, when the last one ends',
    globalThis.document.createElement === before,
  );
}

// A non-script element is not decorated: the wrapper has to leave it alone, or
// every div on the page grows an accessor for the length of the load.
{
  await sink(async () => {
    const div = globalThis.document.createElement('div');
    check(
      'a div comes back as the browser made it',
      !Object.prototype.hasOwnProperty.call(div, 'src'),
    );
  });
}

// ---------------------------------------------------------------- 2. the load
//
// First the failure itself, on a loader with no sink around it. This is the
// measurement the brief started from, reproduced here so the fix is answering a
// fact and not a description of one: the same bundle, the same page, and
// createFromOptions dying on the assignment.

{
  const bundle = await import('file://' + path.join(STATIC, 'facemesh/vision_bundle.mjs'));
  let threw = null;
  try {
    const files = await bundle.FilesetResolver.forVisionTasks(MESH_DIR.slice(0, -1));
    await bundle.FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: MESH_DIR + 'face_landmarker.task', delegate: 'CPU' },
      runningMode: 'VIDEO',
      numFaces: 1,
    });
  } catch (e) {
    threw = e;
  }
  check(
    'without the sink, createFromOptions dies on the TrustedScriptURL assignment (the reported failure)',
    threw instanceof TypeError && /TrustedScriptURL/.test(threw.message),
    { threw: threw && threw.name + ' | ' + threw.message },
  );
}

// Now the real path: meshOpen, the landmarker's own loader, against this page.
// The wasm loader path is the one the tree builds, and it reaches the sink as a
// TrustedScriptURL instead of dying on a string.

{
  const before = appended.length;
  const open = typeof look.meshOpenForTest === 'function' ? look.meshOpenForTest : null;
  if (!open) check('look.ts exposes the landmarker load for a test', false);
  const fm = open ? await open() : null;
  // node has no WebGL, so the landmarker does not open here: that is the
  // environment, not the page. What matters is that the script got past the
  // sink and was appended, which is where the bug stopped it.
  const loaded = appended.slice(before);
  const wanted = MESH_DIR + 'vision_wasm_internal.js';
  check('the wasm loader script reached the sink of the page', loaded.includes(wanted), {
    loaded,
    wanted,
    opened: !!fm,
  });
  check('and it went in as a TrustedScriptURL, not a string', appended.length > before);
}

// ---------------------------------------------------------------- 3. the word
//
// A landmarker that did not open is 'no model', and the menu says so in one line
// that names the colour test. This is the silence the brief is about.

if (typeof look.meshOpenForTest === 'function') {
  await look.meshOpenForTest();
  check('a landmarker that did not open says so in the state', look.own.meshState === 'no model', {
    meshState: look.own.meshState,
  });
}
const note = typeof look.meshNoteForTest === 'function' ? look.meshNoteForTest : () => {};

{
  const box = element('mask-note');
  look.own.masks = ['big'];
  look.own.maskPlace = 'box';
  note();
  check(
    'the masks line says the mask is placed by a colour test',
    /colour test/.test(box.textContent),
    {
      text: box.textContent,
    },
  );
  check('and the line is showing, so a guest can read it', box.hidden === false);
}

{
  // A ready landmarker on a guessed anchor has its own sentence: the model is
  // there and has not found a face yet, which is not a failure.
  const box = element('mask-note');
  look.own.meshState = 'ready';
  look.own.maskPlace = 'box';
  note();
  const boxed = box.textContent;
  look.own.maskPlace = 'mesh';
  note();
  const meshed = box.textContent;
  check('a ready landmarker on a colour box says so', /colour test/.test(boxed), { boxed });
  check('a tracked mask says it follows the mesh', /mesh/.test(meshed) && meshed !== boxed, {
    meshed,
  });
  check('the two lines a guest can read are different', boxed !== meshed);
}

{
  // With no mask chosen there is nothing to say, and no line is left over.
  const box = element('mask-note');
  look.own.masks = [];
  note();
  check('no mask, no line', box.textContent === '' && box.hidden === true, {
    text: box.textContent,
    hidden: box.hidden,
  });
  look.own.masks = ['big'];
  look.own.maskPlace = 'mesh';
  look.own.meshState = 'ready';
}

// ---------------------------------------------------------------- 4. the stride
//
// The governor's decision, as a pure function: a detect that costs most of a
// frame period may serve three ticks, and nothing may serve more than
// MESH_STRIDE_MAX. The cap is what bounds the wait.

const PERIOD = 1000 / 30;

const stride = typeof look.meshStrideFor === 'function' ? look.meshStrideFor : null;
check('look.ts exposes the stride governor for a test', !!stride);
check('a cheap detect serves every tick', !!stride && stride(2, PERIOD) === 1);
check(
  'a detect at half a period serves every second tick',
  !!stride && stride(PERIOD * 0.6, PERIOD) === 2,
);
check(
  'a detect most of a period long serves every third tick',
  !!stride && stride(PERIOD * 0.95, PERIOD) === 3,
);
check(
  'a detect longer than a period is still every third tick',
  !!stride && stride(PERIOD * 3, PERIOD) === 3,
  {
    stride: stride ? stride(PERIOD * 3, PERIOD) : null,
  },
);
check(
  'the stride can never exceed MESH_STRIDE_MAX',
  !!stride && stride(1e6, PERIOD) === look.MESH_STRIDE_MAX,
);
check('and a period of nothing does not divide by it', !!stride && stride(5, 0) === 1);

const due = typeof look.meshDue === 'function' ? look.meshDue : null;
check('look.ts exposes the detect-or-skip rule for a test', !!due);

// ---------------------------------------------------------------- 5. the pacing
//
// The whole rule, over a tick loop. The state is the state lookMesh keeps:
// meshAt, meshSkips, meshMark and meshStride. `markOf` is the frame identity the
// element reports, and costMs is what one detect costs.

function runLoop({ fps = 30, costMs, markOf, seconds = 5 }) {
  const period = 1000 / fps;
  const st = { meshAt: 0, meshSkips: 0, meshMark: undefined, meshStride: 1, meshCost: 0 };
  let detects = 0;
  let gap = 0;
  let worst = 0;
  const ticks = Math.round(seconds * fps);
  for (let i = 0; i < ticks; i++) {
    const at = 1000 + i * period;
    // frameMark: the counter, or nothing when the engine has none, and quiet
    // when the mark itself has gone stale.
    const mark = markOf(i);
    const quiet = !st.meshAt || at - st.meshAt > 300;
    const fresh = mark !== undefined && mark !== st.meshMark;
    const run = due
      ? due({
          quiet,
          skips: st.meshSkips,
          fresh: fresh || mark === undefined,
          stride: st.meshStride,
        })
      : true;
    if (!run) {
      st.meshSkips++;
      if (mark !== undefined) st.meshMark = mark;
      gap += period;
      continue;
    }
    st.meshSkips = 0;
    st.meshMark = mark;
    st.meshAt = at;
    detects++;
    st.meshCost = st.meshCost ? st.meshCost * 0.75 + costMs * 0.25 : costMs;
    st.meshStride = stride ? stride(st.meshCost, period) : 1;
    if (detects > 1) worst = Math.max(worst, gap);
    gap = 0;
  }
  return { perSec: detects / seconds, worstGap: worst };
}

const ADVANCING = (i) => i;
const FROZEN = () => 7;
const NONE = () => undefined;

// The step the fix is for: a frozen counter must no longer hold the mask back.
{
  const frozen = runLoop({ costMs: 2, markOf: FROZEN });
  check('a frozen counter still detects at least ten times a second', frozen.perSec >= 10, {
    perSec: +frozen.perSec.toFixed(1),
  });
  check('and never leaves the mask longer than three ticks', frozen.worstGap <= 3 * PERIOD + 0.5, {
    worstGapMs: Math.round(frozen.worstGap),
  });
  // 300 ms / 33.3 ms = 9 ticks was the old rule's worst case. This is the claim
  // that it can not come back.
  check('the 300 ms freeze of the old repeat rule is gone', frozen.worstGap < 100, {
    worstGapMs: Math.round(frozen.worstGap),
  });
}

// A detector that costs most of a frame period may not starve either.
{
  const slow = runLoop({ costMs: PERIOD * 0.95, markOf: ADVANCING });
  check('a detect most of a period long still lands ten times a second', slow.perSec >= 10, {
    perSec: +slow.perSec.toFixed(1),
  });
  check('and its worst gap is three ticks', slow.worstGap <= 3 * PERIOD + 0.5, {
    worstGapMs: Math.round(slow.worstGap),
  });
  // A detect longer than a whole period is the machine, not the rule: the clock
  // can not run faster than the work. It still holds the same bound in ticks.
  const over = runLoop({ costMs: PERIOD * 2, markOf: ADVANCING });
  check(
    'a detect longer than a period holds the same three-tick bound',
    over.worstGap <= 3 * PERIOD + 0.5,
    {
      perSec: +over.perSec.toFixed(1),
    },
  );
}

// The fast paths must not be made slower by the bound.
{
  const fast = runLoop({ costMs: 2, markOf: ADVANCING });
  check(
    'an advancing counter on a cheap detect detects every tick',
    Math.round(fast.perSec) === 30,
    {
      perSec: +fast.perSec.toFixed(1),
    },
  );
  check('and never skips', fast.worstGap === 0);
  const none = runLoop({ costMs: 2, markOf: NONE });
  check(
    'an engine with no frame counter at all detects every tick',
    Math.round(none.perSec) === 30,
    {
      perSec: +none.perSec.toFixed(1),
    },
  );
}

// A camera at 60 has the same rule in its own ticks, not fewer detections.
{
  const sixty = runLoop({ fps: 60, costMs: 2, markOf: FROZEN });
  check(
    'at a camera at 60 the bound is still three ticks, so twenty a second',
    sixty.perSec >= 20,
    {
      perSec: +sixty.perSec.toFixed(1),
    },
  );
}

// And the rule itself, directly: on a repeat the third tick measures.
{
  const q = (skips, fresh = false) => due({ quiet: false, skips, fresh, stride: 3 });
  check('a repeat with no skip yet is held back', q(0) === false);
  check('a repeat with one skip is held back', q(1) === false);
  check('a repeat with two skips measures', q(2) === true);
  check('a stale mark is never held back', due({ quiet: true, skips: 0, fresh: false, stride: 3 }));
  check('a fresh frame at stride 3 lands on its tick', q(2, true) === true);
}

// ---------------------------------------------------------------- the report

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
