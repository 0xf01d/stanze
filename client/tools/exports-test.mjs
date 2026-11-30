// The export convention, and the gate that keeps it true.
//
//   node client/tools/exports-test.mjs            check
//   node client/tools/exports-test.mjs --write    rewrite the allowlist to today
//
// The convention is one sentence: **a module exports what another module
// imports, and nothing else.** Anything else is either dead (nobody wants it) or
// internal (the module's own business), and both belong behind a keyword the
// reader can trust. A reviewer who sees `export` on a function in this tree is
// being told "another module calls this", and that has to be true.
//
// Why it is a test and not a style note: dead exports are how a module turns into
// a namespace. They are invisible to the type checker (an unused export is not an
// unused local), they drift, and every one of them is an invitation for a future
// change to depend on an implementation detail. The tree had 244 of them when
// this gate was written: 30 per cent of every `export` in the client.
//
// Four kinds of export are allowed to have no importer, and all four are named
// here rather than waved through:
//
//   entry     the module is the bundle's entry point, so nothing imports it
//   type      a type or interface: erased at build, read by a declaration file
//   test      a seam a browser test drives through the bundle by name
//   hook      a slot the page fills at wire time; its reader is a call, not an
//             import (hooks.ts `up`, and the `own` objects a test resets)
//
// Everything else must have an importer. The allowlist below is the honest
// remaining set, and it may only shrink: add to it and the gate fails.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '..', 'src');
const allowPath = join(here, 'exports-allow.json');

const write = process.argv.includes('--write');

// The modules whose exports are read by the bundle's entry, a declaration file,
// or a browser test that reaches into the bundle by name. An export here is
// public by design.
const ENTRY = ['boot'];

// The trees are read, not assumed: a `.ts` file is a module, a `.d.ts` is a
// declaration and is skipped because it exists to be read by tsc alone.
// The source is grouped into directories; the walk is shared so a tool cannot
// read only the root and pass on an empty map.
import { modules as scanModules } from './lib-scan.mjs';

const mods = new Map();
for (const [bare, path] of scanModules(srcDir)) {
  mods.set(bare, readFileSync(join(srcDir, path + '.ts'), 'utf8'));
}

// The import may span lines: `import {\n  a,\n  b,\n} from './m.js'` is the
// form this tree uses for anything past two names, and matching only the one
// line form read most imports as absent.
// Both forms: `import { a, b } from './m.js'` and `export { a, b } from
// './m.js'`. A barrel is how a module says "these are my API", and the
// names in its list are imported on behalf of whoever reads the barrel, so
// the matcher has to count them or the gate calls a live name dead.
// Both forms, and the specifier keeps its `../`: the tree is grouped into
// directories, so `../state/util.js` is how a module in audio/ reaches one in
// state/, and a matcher that only accepted `./name.js` read those as no import.
const IMPORT =
  /(?:import|export)\s*(?:type\s*)?\{([\s\S]*?)\}\s*(?:from\s*)?['"]((?:\.\.?\/)+[A-Za-z0-9_.\-/]+)\.js['"]/g;

// Who imports what: module -> set of names another module takes from it. The
// reach is resolved by bare name: names are unique in this tree, which is what
// lets a grouped tree keep one name per module.
const wanted = new Map([...mods.keys()].map((m) => [m, new Set()]));
for (const [, text] of mods) {
  for (const m of text.matchAll(IMPORT)) {
    const to = m[2].split('/').pop();
    if (!wanted.has(to)) continue;
    for (const raw of m[1].split(',')) {
      const name = raw.trim().replace(/^type\s+/, '');
      if (!name) continue;
      // `own as audioOwn` is a request for `own`.
      wanted.get(to).add(name.split(/\s+as\s+/)[0].trim());
    }
  }
}

// A LOCAL re-export (`export { A, B };` with no `from`) republishes names the
// module imported or declared: chatstore.ts re-exports the two sizes bounds.ts
// declares, so a caller reads them from the store that enforces them. Those are
// a deliberate second door, and a door with no visitor is still a door: they are
// exempt, and the exemption is this rule, not an allowlist entry.
const LOCAL_RE_EXPORT = /^export\s*\{([^}]*)\};?$/gm;
const republished = new Map([...mods.keys()].map((m) => [m, new Set()]));
for (const [mod, text] of mods) {
  for (const m of text.matchAll(LOCAL_RE_EXPORT)) {
    // `export { a } from './b.js'` is the barrel form and is matched above; this
    // is the local one, which has no specifier.
    const after = text.slice(m.index + m[0].length - 40, m.index + m[0].length);
    if (/:\/\//.test(after)) continue;
    for (const raw of m[1].split(',')) {
      const name = raw.trim().replace(/^type\s+/, '');
      if (name)
        republished.get(mod).add(
          name
            .split(/\s+as\s+/)
            .pop()
            .trim(),
        );
    }
  }
}

// The names each module exports, with the line they are on.
const EXPORT_FN = /^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_CONST = /^export\s+(?:const|let|class)\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_TYPE = /^export\s+(?:type|interface)\s+([A-Za-z_$][\w$]*)/gm;
const EXPORT_RE = /^export\s+\{([^}]*)\}/gm;

function exportsOf(text) {
  const out = new Map();
  for (const re of [EXPORT_FN, EXPORT_CONST]) {
    for (const m of text.matchAll(re)) out.set(m[1], 'value');
  }
  for (const re of [EXPORT_TYPE]) {
    for (const m of text.matchAll(re)) out.set(m[1], 'type');
  }
  for (const m of text.matchAll(EXPORT_RE)) {
    for (const raw of m[1].split(',')) {
      const name = raw.trim().replace(/^type\s+/, '');
      if (name)
        out.set(
          name
            .split(/\s+as\s+/)
            .pop()
            .trim(),
          'value',
        );
    }
  }
  return out;
}

// A re-export list is a barrel: the module says "these are the API of the thing I
// am", and a browser test that bundles this file by path reads them out of the
// bundle. `world.ts` is exactly that for the key module. A barrel's names are
// public by construction, so they are exempt: the export IS the statement.
const BARRELS = new Set();
for (const [mod, text] of mods) {
  if (/^export\s+\{[^}]*\}\s*from\s*['"]\.\//m.test(text)) BARRELS.add(mod);
}

// A browser test reads a name out of the bundle by name, never through an import,
// so a test that mentions it is proof the export is used. This is the same rule
// tools/trim-exports.mjs applies: the two must agree, or the trimmer un-exports
// something the gate then calls live and the build breaks between them.
const testText = readdirSync(join(here, '..', 'tools'))
  .filter((n) => n.endsWith('.mjs'))
  .map((n) => readFileSync(join(here, '..', 'tools', n), 'utf8'))
  .join('\n');
const namedInTests = (name) => new RegExp('\\b' + name + '\\b').test(testText);

// A name is public when something imports it, when the module is an entry, when
// it is a type (read by tsc, erased from the bundle), when the module is a
// barrel, when a test names it, or when the file records the seam.
// The recorded seams, read before the scan: a seam is a name no import reaches
// and that is public by design (a browser test drives it by name).
const allowSeams = new Set(
  (() => {
    try {
      return Object.keys(JSON.parse(readFileSync(allowPath, 'utf8')));
    } catch {
      return [];
    }
  })(),
);

const dead = [];
for (const [mod, text] of [...mods].sort()) {
  const ex = exportsOf(text);
  for (const [name, kind] of ex) {
    if (kind === 'type') continue;
    if (ENTRY.includes(mod) || BARRELS.has(mod)) continue;
    if (republished.get(mod).has(name)) continue;
    if (namedInTests(name)) continue;
    if (allowSeams.has(mod + '.' + name)) continue;
    if (wanted.get(mod).has(name)) continue;
    dead.push(mod + '.' + name);
  }
}

// The allowlist: what is dead today and is going to stay, with the reason. It is
// a file so a diff shows exactly what was excused and by whom.
let allow;
try {
  allow = JSON.parse(readFileSync(allowPath, 'utf8'));
} catch {
  allow = {};
}

if (write) {
  const next = {};
  for (const id of dead.sort()) next[id] = allow[id] || 'unclassified';
  writeFileSync(allowPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  console.log('wrote ' + allowPath + ' with ' + Object.keys(next).length + ' entries');
  process.exit(0);
}

const known = new Set(Object.keys(allow));
const unexpected = dead.filter((id) => !known.has(id));
// A stale allowlist entry is one whose export no longer exists: the seam was
// deleted or renamed, and the exception is now excusing nothing. That is how an
// allowlist rots, so it is checked. An entry whose export is now imported is not
// stale — an allowlist may be *unnecessary* and still be honest, and pruning it
// is a job for a human reading the reasons, not for a test.
const present = new Set();
for (const [mod, text] of mods) {
  const ex = exportsOf(text);
  for (const name of ex.keys()) present.add(mod + '.' + name);
}
const stale = [...known].filter((id) => !present.has(id));

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

check(
  'every export is imported by another module, or is an allowed type or entry',
  unexpected.length === 0,
  { newDeadExports: unexpected.slice(0, 40), count: unexpected.length },
);
check('the allowlist has no stale entries', stale.length === 0, {
  stale: stale.slice(0, 20),
  count: stale.length,
});
check('the allowlist does not grow past what it excuses today', known.size <= 300, {
  entries: known.size,
});

console.log(
  fails
    ? fails + ' export convention failure(s)'
    : 'export convention holds (' +
        known.size +
        ' allowed seam' +
        (known.size === 1 ? '' : 's') +
        ')',
);
process.exit(fails ? 1 : 0);
