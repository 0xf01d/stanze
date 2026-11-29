// Repoint every relative specifier in the client sources to the module it means,
// using the TypeScript parser to find the specifiers and the real file table to
// resolve them.
//
//   node tools/repoint.mjs -n     show what would change
//   node tools/repoint.mjs        apply
//
// Every earlier version of this did it with a regular expression, and each was
// wrong in a way that cost a build: one only matched single-line imports, one
// matched `./x.js` but not `../a/x.js`, one lost the directory when resolving by
// bare name. The correction here is structural: parse the file, walk the import
// and export declarations the parser found, resolve each specifier against the
// importing file's own directory, and write the shortest correct relative path.
//
// A specifier that resolves to no file on disk is left alone and reported: it is
// either a module that does not exist (a real error, the compiler will say so) or
// a string that only looks like a specifier to a parser this simple.

import ts from 'typescript';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

const SRC = 'src/';
const dry = process.argv.includes('-n');

// Every module on disk, by bare name. The tree keeps bare names unique, which is
// what makes a bare-name fallback safe when a specifier cannot be resolved
// (it happens only after a file moves and a sibling still points at the old one).
const files = new Map();
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const at = join(dir, e.name);
    if (e.isDirectory()) {
      walk(at);
      continue;
    }
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue;
    files.set(e.name.slice(0, -3), at);
    files.set(relative(SRC, at).split(sep).slice(0, -1).join('/') + '/' + e.name.slice(0, -3), at);
  }
};
walk(SRC);

// The module a specifier means: the file it resolves to, or — when the path is
// stale because a file moved — the file of that bare name.
function target(fromPath, spec) {
  const bare = spec.split('/').pop().replace(/\.js$/, '');
  const byPath = resolve(dirname(fromPath), spec.replace(/\.js$/, '.ts'));
  if (readFileSync && files.has(bare)) {
    // Prefer the exact path when a file exists there.
    for (const [, at] of files) {
      if (at === byPath) return at;
    }
  }
  return files.get(spec.replace(/^.*\//, '').replace(/\.js$/, '')) || null;
}

function relSpec(fromPath, toPath) {
  let rel = relative(dirname(fromPath), toPath).split(sep).join('/').replace(/\.ts$/, '.js');
  if (!rel.startsWith('.')) rel = './' + rel;
  return rel;
}

let touched = 0;
let unresolved = 0;
for (const path of new Set(files.values())) {
  const text = readFileSync(path, 'utf8');
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const edits = [];
  for (const stmt of sf.statements) {
    let lit = null;
    if (
      (ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt)) &&
      stmt.moduleSpecifier &&
      ts.isStringLiteral(stmt.moduleSpecifier)
    ) {
      lit = stmt.moduleSpecifier;
    } else if (
      ts.isImportEqualsDeclaration(stmt) &&
      ts.isExternalModuleReference(stmt.moduleReference)
    ) {
      const expr = stmt.moduleReference.expression;
      if (ts.isStringLiteral(expr)) lit = expr;
    }
    if (!lit) continue;
    const spec = lit.text;
    if (!spec.startsWith('.')) continue;
    const at = target(path, spec);
    if (!at) {
      unresolved += 1;
      continue;
    }
    const want = relSpec(path, at);
    if (want !== spec) edits.push({ start: lit.getStart(sf) + 1, end: lit.getEnd() - 1, want });
  }
  if (!edits.length) continue;
  edits.sort((a, b) => b.start - a.start);
  let out = text;
  for (const e of edits) out = out.slice(0, e.start) + e.want + out.slice(e.end);
  if (dry) {
    console.log('  ' + path + ': ' + edits.length + ' specifier(s)');
  } else {
    writeFileSync(path, out, 'utf8');
  }
  touched += 1;
}
console.log(
  (dry ? 'would repoint ' : 'repointed ') +
    touched +
    ' files' +
    (unresolved ? ', ' + unresolved + ' specifier(s) unresolved' : ''),
);
