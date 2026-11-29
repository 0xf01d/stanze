// Move the counters of a call out of the page state object and into one
// `counters` object in metrics.ts.
//
//   node tools/make-metrics.mjs      apply
//   node tools/make-metrics.mjs -n   dry run, print the plan
//
// Why this removes coupling and not just fields: a counter is a number every
// module that raises it reports, and none of them agrees a value with anybody.
// In the page state it looked like twenty couplings; in one object grouped by
// what it counts, it is one import and twenty plain numbers. No read becomes a
// call, no write becomes a method, so nothing gains indirection.
//
// The declarations move verbatim, minus the trailing comma the object literal
// put on them: each line's comment travels with it, because the comment is
// where the meaning of a counter is written down.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const SRC = 'src/';
const dry = process.argv.includes('-n');

// Grouped by what they count, not by which module raises them: the stats panel
// reports them in these groups, so the object reads like the panel.
const GROUPS = {
  call: [
    'chatSent',
    'chatRecv',
    'sideSent',
    'sideRecv',
    'confirmFailures',
    'identityFailures',
    'replayDrops',
  ],
  file: [
    'fileOffers',
    'fileRecv',
    'fileChunksSent',
    'fileChunksRecv',
    'fileRefused',
    'fileCancelled',
  ],
  wire: ['wireFrames', 'clearSignaling', 'encryptFrames', 'decryptFrames'],
  seal: ['oversizeFrames', 'seqGaps'],
};
const ALL = [...new Set(Object.values(GROUPS).flat())].sort();

// --- read the declarations out of state.ts
const statePath = SRC + 'state.ts';
const stateText = readFileSync(statePath, 'utf8');
const start = stateText.indexOf('export const state = {');
const head = stateText.slice(0, start);
let body = stateText.slice(start);

const decls = new Map();
let missing = 0;
for (const name of ALL) {
  const re = new RegExp('^ {2}' + name + ':\\s*[^\\n]*\\n', 'm');
  const m = body.match(re);
  if (!m) {
    console.log('  !! state.ts has no declaration for ' + name);
    missing += 1;
    continue;
  }
  // The object literal's trailing comma is not part of the declaration.
  decls.set(name, m[0].trimEnd().replace(/,$/, ''));
  body = body.replace(re, '');
}
if (missing) {
  console.log('aborting: ' + missing + ' declaration(s) not found, nothing written');
  process.exit(1);
}

const after = (body.match(/^ {2}[A-Za-z_$][\w$]*:/gm) || []).length;
console.log('counters: ' + decls.size + ', state fields ' + (after + decls.size) + ' -> ' + after);
if (dry) {
  for (const [group, names] of Object.entries(GROUPS)) {
    console.log('  ' + group + ': ' + names.join(' '));
  }
  process.exit(0);
}

writeFileSync(statePath, head + body, 'utf8');

// --- metrics.ts
const out = [];
out.push('/*');
out.push(' The numbers of a call: what was sent, what was refused, what failed.');
out.push('');
out.push(' A counter is not shared state. Every one of these starts at zero on the');
out.push(' page and only ever rises, and a module that raises one is reporting');
out.push(' something it just did rather than agreeing a value with another module.');
out.push(' They sat in the page state object because that is where a shared number');
out.push(' used to go, which made twenty counters read like twenty couplings. They');
out.push(' are one object here, grouped the way the stats panel reports them, and a');
out.push(' module reads them through `counters` exactly as it read them through');
out.push(' `state` — no read became a call.');
out.push(' */');
out.push('');
out.push('// One rising number, so a group can be summed without naming every field.');
out.push('export class Counter {');
out.push('  value = 0;');
out.push('');
out.push('  add(n = 1): number {');
out.push('    this.value += n;');
out.push('    return this.value;');
out.push('  }');
out.push('}');
out.push('');
out.push("// The call's counters, flat: `counters.chatSent`, not a path through a");
out.push('// group. The grouping below is only the order they are declared in and the');
out.push('// order the stats panel reports them, so a reader sees the families without');
out.push('// every call site paying for the nesting.');
out.push('export const counters = {');
for (const names of Object.values(GROUPS)) {
  for (const name of names) {
    out.push('  ' + decls.get(name) + ',');
  }
  out.push('');
}
if (out[out.length - 1] === '') out.pop();
out.push('};');
out.push('');
writeFileSync(SRC + 'metrics.ts', out.join('\n'), 'utf8');
console.log('wrote metrics.ts');

// --- repoint every reader, and add the one import
let touched = 0;
for (const file of readdirSync(SRC)) {
  if (!file.endsWith('.ts') || file === 'state.ts' || file === 'metrics.ts') continue;
  const path = SRC + file;
  const before = readFileSync(path, 'utf8');
  let text = before;
  for (const name of ALL) {
    text = text.replace(new RegExp('\\bstate\\.' + name + '\\b', 'g'), 'counters.' + name);
  }
  if (text === before) continue;
  if (!text.includes("from './metrics.js'")) {
    const anchor = text.match(/^import [^\n]*from '\.\/[a-z0-9]+\.js';$/m);
    if (!anchor) {
      console.log('  !! no import anchor in ' + file + ', left untouched');
      continue;
    }
    text = text.replace(anchor[0], anchor[0] + "\nimport { counters } from './metrics.js';");
  }
  writeFileSync(path, text, 'utf8');
  touched += 1;
}
console.log('files repointed: ' + touched);
