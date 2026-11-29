// Un-export the dead ones: a name nothing imports becomes the module's own.
//
//   node tools/trim-exports.mjs -n   plan
//   node tools/trim-exports.mjs      apply
//
// `export function f` -> `function f`, `export const X` -> `const X`, and for a
// re-export (`export { a, b }`) the dead names are dropped from the list while
// the live ones stay. Nothing is deleted: a dead export is still code the module
// may call, it is simply no longer advertised.
//
// The exceptions stay exported and are named in tools/exports-allow.json with a
// reason: a type (erased at build, read by tsc), the bundle entry, and the seams
// a browser test reaches by name.

import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';

const SRC = 'src/';
const dry = process.argv.includes('-n');
const allowPath = 'tools/exports-allow.json';

const mods = new Map();
for (const name of readdirSync(SRC)) {
  if (!name.endsWith('.ts') || name.endsWith('.d.ts')) continue;
  mods.set(name.slice(0, -3), readFileSync(SRC + name, 'utf8'));
}

// The import may span lines: `import {\n  a,\n  b,\n} from './m.js'` is the
// form this tree uses for anything past two names, and matching only the one
// line form read most imports as absent.
const IMPORT = /import\s*(?:type\s*)?\{([\s\S]*?)\}\s*from\s*['"]\.\/([A-Za-z0-9_.\-/]+)\.js['"]/g;
const wanted = new Map([...mods.keys()].map((m) => [m, new Set()]));
for (const [, text] of mods) {
  for (const m of text.matchAll(IMPORT)) {
    const to = m[2].split('/').pop();
    if (!wanted.has(to)) continue;
    for (const raw of m[1].split(',')) {
      const name = raw.trim().replace(/^type\s+/, '');
      if (name) wanted.get(to).add(name.split(/\s+as\s+/)[0].trim());
    }
  }
}

// A re-export barrel asks for names on behalf of whoever reads the barrel, so the
// names in its list count as imported: un-exporting the source would break the
// barrel, which is the public face of the module the barrel names.
const RE_EXPORT = /^export\s*\{([^}]*)\}\s*from\s*['"]\.\/([A-Za-z0-9_.\-/]+)\.js['"]/gm;
for (const [, text] of mods) {
  for (const m of text.matchAll(RE_EXPORT)) {
    const to = m[2].split('/').pop();
    if (!wanted.has(to)) continue;
    for (const raw of m[1].split(',')) {
      const name = raw.trim().replace(/^type\s+/, '');
      if (name) wanted.get(to).add(name.split(/\s+as\s+/)[0].trim());
    }
  }
}

const ALLOW = new Set(
  existsSync(allowPath) ? Object.keys(JSON.parse(readFileSync(allowPath, 'utf8'))) : [],
);

// A browser test reads a name out of the bundle, not out of an import, so a test
// that mentions the name is proof the export is used. The test text is read whole
// and matched as a word: rough, but a false "still used" costs one export that
// stays, while a false "dead" breaks the suite, and only one of those is cheap.
const testText = readdirSync('tools')
  .filter((n) => n.endsWith('.mjs'))
  .map((n) => readFileSync('tools/' + n, 'utf8'))
  .join('\n');
const namedInTests = (name) => new RegExp('\\b' + name + '\\b').test(testText);

// The modules whose every export is public: the bundle entry, and the two files
// whose whole job is to be the page's wiring surface.
const OPEN = new Set(['boot', 'wire']);

let changed = 0;
for (const [mod, text] of [...mods].sort()) {
  if (OPEN.has(mod)) continue;
  // A barrel's export list is its public face; it is not this tool's to trim.
  if (/^export\s+\{[^}]*\}\s*from\s*['"]\.\//m.test(text)) continue;
  const dead = new Set();
  for (const m of text.matchAll(/^export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)) {
    if (!wanted.get(mod).has(m[1]) && !ALLOW.has(mod + '.' + m[1]) && !namedInTests(m[1]))
      dead.add(m[1]);
  }
  for (const m of text.matchAll(/^export\s+(?:const|let|class)\s+([A-Za-z_$][\w$]*)/gm)) {
    if (!wanted.get(mod).has(m[1]) && !ALLOW.has(mod + '.' + m[1]) && !namedInTests(m[1]))
      dead.add(m[1]);
  }
  if (!dead.size) continue;
  if (dry) {
    console.log(mod + ': ' + [...dead].sort().join(' '));
    changed += dead.size;
    continue;
  }
  let out = text;
  for (const name of dead) {
    out = out.replace(
      new RegExp(
        '^export\\s+((?:async\\s+)?function\\s+' + name.replace(/\$/g, '\\$') + '\\b)',
        'm',
      ),
      '$1',
    );
    out = out.replace(
      new RegExp('^export\\s+((?:const|let|class)\\s+' + name.replace(/\$/g, '\\$') + '\\b)', 'm'),
      '$1',
    );
  }
  // A re-export list keeps its live names.
  out = out.replace(/^export\s+\{([^}]*)\};?$/gm, (whole, inner) => {
    const keep = inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .filter((s) => {
        const name = s
          .replace(/^type\s+/, '')
          .split(/\s+as\s+/)
          .pop()
          .trim();
        return !dead.has(name);
      });
    return keep.length ? 'export { ' + keep.join(', ') + ' };' : '';
  });
  out = out.replace(/\n{3,}/g, '\n\n');
  writeFileSync(SRC + mod + '.ts', out, 'utf8');
  changed += dead.size;
  console.log(mod + ': un-exported ' + dead.size);
}
console.log((dry ? 'would un-export ' : 'un-exported ') + changed + ' names');
