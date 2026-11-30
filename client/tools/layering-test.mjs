// The layering ratchet: the client's import graph and its page state.
//
// The restructure had one measurable goal — no rings, one direction of import —
// and three numbers that can only get better. This file is those numbers, read
// off the tree, with the value each may not go above written next to it. A
// change that adds an edge into a cycle, adds a module to one, or grows the page
// state past its pin fails here, and the fix is to cut the edge, not to raise
// the pin: every number below may only fall.
//
//   node client/tools/layering-test.mjs
//
// The three numbers:
//
//   cycles     the modules that sit in an import cycle, as one count. It is the
//              whole point of the refactor and the hardest to see by reading: a
//              new `import` from a low module to a high one is one line and it
//              silently rejoins two rings.
//   state      the fields of the one page state object, `state.ts`. A field is
//              shared by definition, so this number is the page's coupling. The
//              single-owner fields that used to sit here were moved into the
//              modules that own them; a new shared field here is a new thing two
//              modules can disagree about.
//   restated   the functions whose body another module repeats instead of
//              calling. It is zero and must stay zero; a copy cannot be caught by
//              a type check and drifts in silence.
//
// What it does not do: it does not forbid a cycle it already permits, and it does
// not try to decide whether an edge is *good*. It is a ratchet, so the tree it
// guards is the tree that is here, and a wave that lowers a number lowers the pin
// in the same commit.

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '..', 'src');

// The pins. Each number is the value measured when this file was written, and a
// change that lowers one lowers the pin here too.
const PIN = {
  rings: 0, // modules in an import cycle
  // 74, not 69: four fields the browser tests read off the page global came
  // back. `wasmOk`, `statsTimer`, `micAway`, `muteOnHidden` and `lostSource`
  // were swept into module-local objects, and a test outside the bundle cannot
  // see those - it reads globalThis.state. A field with a reader that is not a
  // module belongs on the page state; the sweep's rule needed that clause and
  // did not have it. These are the page's, and they may fall again only when
  // the test reads them some other way.
  state: 74, // fields of the page state object
  restated: 0, // a function body repeated in another module
};

// ---------------------------------------------------------------- the graph
const SPEC = /(?:from|import)\s*\(?\s*['"]\.\/([A-Za-z0-9_.\-/]+)\.js['"]/g;

// The walk is shared: the source is grouped into directories, and a tool that
// read only the root would silently see nothing and pass.
import { modules as scanModules } from './lib-scan.mjs';

function modules() {
  const out = new Map();
  for (const [bare, path] of scanModules(srcDir)) {
    out.set(bare, readFileSync(join(srcDir, path + '.ts'), 'utf8'));
  }
  return out;
}

function edgesOf(name, text, known) {
  const out = new Set();
  for (const m of text.matchAll(SPEC)) {
    const to = m[1].split('/').pop();
    if (to !== name && known.has(to)) out.add(to);
  }
  return out;
}

// Tarjan, iterative, because a recursive walk of 76 modules in one SCC is fine
// today and is a stack overflow waiting for a bigger tree.
function sccs(nodes, edges) {
  const index = new Map();
  const low = new Map();
  const onStack = new Set();
  const stack = [];
  const out = [];
  let next = 0;

  for (const root of nodes) {
    if (index.has(root)) continue;
    const work = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, i] = frame;
      if (i === 0 && !index.has(v)) {
        index.set(v, next);
        low.set(v, next);
        next += 1;
        stack.push(v);
        onStack.add(v);
      }
      const children = [...(edges.get(v) || [])];
      let descended = false;
      for (let k = i; k < children.length; k += 1) {
        const w = children[k];
        if (!index.has(w)) {
          frame[1] = k + 1;
          work.push([w, 0]);
          descended = true;
          break;
        }
        if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
      }
      if (descended) continue;
      if (low.get(v) === index.get(v)) {
        const comp = [];
        for (;;) {
          const w = stack.pop();
          onStack.delete(w);
          comp.push(w);
          if (w === v) break;
        }
        out.push(comp);
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(v)));
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- the checks
let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

const mods = modules();
const known = new Set(mods.keys());
const edges = new Map([...mods].map(([name, text]) => [name, edgesOf(name, text, known)]));

// 1. the rings.
const rings = sccs([...known], edges).filter((c) => c.length > 1);
const inRings = rings.reduce((n, c) => n + c.length, 0);
check('no module joins an import cycle that was not already in one', inRings <= PIN.rings, {
  modules: inRings,
  pin: PIN.rings,
  rings: rings.map((c) => c.length).sort((a, b) => b - a),
});

// 2. the page state.
const stateText = mods.get('state');
const stateBlock = stateText.slice(
  stateText.indexOf('export const state = {'),
  stateText.lastIndexOf('\n};'),
);
const stateFields = (stateBlock.match(/^ {2}[A-Za-z_$][\w$]*:/gm) || []).length;
check('the page state does not grow', stateFields <= PIN.state, {
  fields: stateFields,
  pin: PIN.state,
});

// 3. no rule spelled twice. A function of a module whose body appears verbatim in
// another module is a copy: it cannot be caught by a type check, and the copies
// drift. The bodies are compared as text with whitespace folded, which is what a
// copy-paste leaves behind.
const BODIES = new Map();
for (const [name, text] of mods) {
  for (const m of text.matchAll(/^(?:export )?(?:async )?function ([A-Za-z_$][\w$]*)\s*\(/gm)) {
    const start = m.index;
    // A return type may be an object literal, so the body is not the first `{`
    // after the parameter list: it is the last top-level group that starts
    // before the next function on the page.
    let paren = 0;
    let afterParams = -1;
    for (let i = text.indexOf('(', start); i < text.length; i += 1) {
      if (text[i] === '(') paren += 1;
      else if (text[i] === ')') {
        paren -= 1;
        if (paren === 0) {
          afterParams = i;
          break;
        }
      }
    }
    if (afterParams < 0) continue;
    const nextFn = /^(?:export )?(?:async )?function /gm;
    nextFn.lastIndex = start + 1;
    const after = nextFn.exec(text);
    const limit = after ? after.index : text.length;
    let open = -1;
    let close = -1;
    for (let i = afterParams; i < limit; i += 1) {
      if (text[i] !== '{') continue;
      let depth = 0;
      let end = i;
      for (let k = i; k < limit; k += 1) {
        if (text[k] === '{') depth += 1;
        else if (text[k] === '}') {
          depth -= 1;
          if (depth === 0) {
            end = k + 1;
            break;
          }
        }
      }
      open = i;
      close = end;
      i = end - 1;
    }
    if (open < 0) continue;
    const end = close;
    const body = text.slice(open, end).replace(/\s+/g, ' ');
    // A body under 40 characters is a one-liner every module may hold: getters,
    // delegations and the empty hook. Only a real body is a copy.
    if (body.length < 40) continue;
    if (!BODIES.has(body)) BODIES.set(body, []);
    BODIES.get(body).push(name + '.' + m[1]);
  }
}
const copies = [...BODIES.entries()]
  .filter(([, where]) => new Set(where).size > 1)
  .map(([, where]) => where);
check('no function body is repeated in two modules', copies.length <= PIN.restated, {
  copies,
});

console.log(fails ? fails + ' pin(s) broken' : 'every ratchet holds');
process.exit(fails ? 1 : 0);
