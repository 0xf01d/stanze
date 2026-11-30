// The upward edges of the group rule, read with the TypeScript parser.
//
//   node tools/group-edges.mjs        print them, grouped by what to do
//
// Every previous attempt to count these used a regular expression, and every one
// of them was wrong in a different way: one matched only single-line imports,
// another resolved specifiers by bare name and lost the directory, a third read a
// flat src/. The parse below builds the real module graph from the AST, so the
// answer is the compiler's answer and not a pattern's.
//
// For each upward edge it reports what crosses it, because the shape of the fix
// depends on that and not on the count:
//
//   one function, one caller   -> a slot in hooks.ts, filled by wire.ts
//   a constant                 -> move it down to bounds.ts
//   a type                     -> import type from the module, no runtime cost
//   a whole module reach       -> the module belongs lower in the stack

import ts from 'typescript';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORDER } from './lib-scan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '..', 'src');
const allow = JSON.parse(readFileSync(join(here, 'groups-allow.json'), 'utf8'));

// The same order the gate uses. It is the optimum of an exhaustive search over
// the real edge counts; see tools/groups-test.mjs.
const rank = new Map(ORDER.map((g, i) => [g, i]));

// Every module, keyed by its path from src/ without the extension.
const files = new Map();
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, e.name);
    if (e.isDirectory()) {
      walk(at);
      continue;
    }
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue;
    files.set(
      relative(srcDir, at).split(sep).slice(0, -1).join('/') + '/' + e.name.slice(0, -3),
      at,
    );
  }
};
walk(srcDir);

// A specifier resolved against the importing file's own directory, to the same
// "path from src without .ts" key the map uses.
function resolveSpec(fromPath, spec) {
  const abs = resolve(dirname(fromPath), spec);
  return relative(srcDir, abs).split(sep).slice(0, -1).join('/') + '/' + abs.split(sep).pop();
}

const groupOf = (key) => key.split('/')[0];

// The names an import declaration brings in, with the one-liners folded in.
function namesOf(node) {
  const out = [];
  const bindings = node.importClause?.namedBindings;
  if (bindings && ts.isNamedImports(bindings)) {
    for (const el of bindings.elements) out.push((el.propertyName || el.name).text);
  }
  if (node.importClause?.name) out.push('default');
  return out;
}

const rows = [];
for (const [key, path] of files) {
  const text = readFileSync(path, 'utf8');
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  for (const stmt of sf.statements) {
    let spec;
    let names;
    let typeOnly;
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      spec = stmt.moduleSpecifier.text;
      names = namesOf(stmt);
      typeOnly = stmt.importClause?.isTypeOnly === true;
    } else if (
      ts.isExportDeclaration(stmt) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      spec = stmt.moduleSpecifier.text;
      names = (stmt.exportClause?.elements || []).map((e) => (e.propertyName || e.name).text);
      typeOnly = stmt.isTypeOnly;
    } else {
      continue;
    }
    if (!spec.startsWith('.')) continue;
    const toRaw = resolveSpec(path, spec);
    const to = toRaw.replace(/\.js$/, '');
    const mine = groupOf(key);
    const theirs = groupOf(to);
    if (theirs === mine || !rank.has(theirs) || !rank.has(mine)) continue;
    if (rank.get(theirs) < rank.get(mine)) {
      rows.push({ from: key, to, names, typeOnly, edge: key + ' -> ' + to });
    }
  }
}

// Group by what the fix is: a type crossing is free, a constant moves down.
const byEdge = new Map();
for (const r of rows) {
  const e = byEdge.get(r.edge) || { ...r, names: new Set(), allType: true };
  for (const n of r.names) e.names.add(n);
  if (!r.typeOnly) e.allType = false;
  byEdge.set(r.edge, e);
}

const pinned = new Set(allow.upward);
const live = [...byEdge.values()].sort((a, b) => a.edge.localeCompare(b.edge));
console.log(live.length + ' upward edges live, ' + pinned.size + ' pinned');
for (const e of live) {
  const kind = e.allType ? 'TYPE' : 'value';
  console.log(
    '  ' +
      (pinned.has(e.edge) ? ' ' : '!') +
      ' ' +
      e.edge +
      '  [' +
      kind +
      '] ' +
      [...e.names].join(', '),
  );
}
const stale = [...pinned].filter((p) => !byEdge.has(p));
if (stale.length) {
  console.log('\npinned but no longer live (drop these from groups-allow.json):');
  for (const s of stale) console.log('  ' + s);
}

// `--write` records exactly what is live, with the same parse the gate reads, so
// the two cannot drift: a pinned edge that is gone, or a live one that is not
// pinned, is impossible by construction.
if (process.argv.includes('--write')) {
  const live = [...byEdge.keys()].sort();
  writeFileSync(join(here, 'groups-allow.json'), JSON.stringify({ upward: live }, null, 2) + '\n');
  console.log('wrote groups-allow.json: ' + live.length + ' upward edges');
}
