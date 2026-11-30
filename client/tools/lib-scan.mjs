// One walk of src/, shared by the tools that police the tree.
//
//   import { modules, edgesOf } from './lib-scan.mjs'
//
// The client's source is grouped into directories now (state/, p2p/, audio/, ...),
// and three tools were written against a flat src/. Each of them read
// `readdirSync(srcDir)` and silently found nothing once the modules moved — a
// gate that passes because it saw no files is worse than a gate that fails, so
// the walk lives here once and every tool uses it.
//
// A module is keyed by its bare name (`tiles`) and carries its path from src/
// (`video/tiles`). Bare names are unique in this tree and the grouping tools
// keep them so; the group a module belongs to is the first path segment, or ''
// for a module parked at the root.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Every `.ts` module under src/, recursively. A `.d.ts` is a declaration and is
// not a module: it is read by tsc and never imported at runtime.
export function modules(srcDir) {
  const out = new Map(); // bare name -> path from src/ without .ts
  const walk = (dir, prefix) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, e.name);
      if (e.isDirectory()) {
        walk(path, prefix + e.name + '/');
        continue;
      }
      if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue;
      out.set(e.name.slice(0, -3), prefix + e.name.slice(0, -3));
    }
  };
  walk(srcDir, '');
  return out;
}

// The module a relative specifier reaches, resolved from the importing module's
// own directory. esbuild resolves `./x.js` to `x.ts` in this tree, so the
// extension is stripped rather than swapped.
export function resolveSpec(fromPath, spec) {
  const parts = fromPath.split('/').slice(0, -1);
  for (const bit of spec.split('/')) {
    if (bit === '.' || bit === '') continue;
    if (bit === '..') parts.pop();
    else parts.push(bit.replace(/\.js$/, ''));
  }
  return parts.join('/');
}

// The specifiers of one module's text, in the forms this tree uses: a static
// import or export-from, and a dynamic import (which is how a type position names
// a module).
const SPEC = /(?:from\s*|import\s*\(\s*)['"]((?:\.\.?\/)+[A-Za-z0-9_./-]+)\.js['"]/g;

export function specifiersOf(text) {
  return [...text.matchAll(SPEC)].map((m) => m[1]);
}

// The text of one module, by its path from src/.
export function read(srcDir, path) {
  return readFileSync(join(srcDir, path + '.ts'), 'utf8');
}

// The group stack, top to bottom. A group may import any group AFTER it in this
// list and never one before it: the rule tools/groups-test.mjs enforces and
// tools/group-edges.mjs measures.
//
// The order is the optimum of an exhaustive search over every ordering of these
// eight groups against the real edge counts, not a guess. The first order in this
// tree was a guess and was wrong by 70 per cent — room/ sat above the groups it
// depends on. One copy, because two copies is the drift this whole refactor is
// about: the gate and the edge reporter disagreed for an hour because each had
// its own ORDER array.
export const ORDER = ['base', 'p2p', 'room', 'audio', 'ui', 'video', 'worky', 'state'];
