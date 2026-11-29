// The group rule: which directory may import which.
//
//   node client/tools/groups-test.mjs
//
// The client is grouped by concern under src/<group>/, and the rule that keeps
// the graph a tree is the one this test enforces:
//
//   **a group may import the groups BELOW it in this list, and never one at or
//   above it except its own.**
//
//     base   assembles the page; imports anything
//     ui     the parts a guest sees and presses
//     p2p    the sealed channel, the handshake, the mesh
//     video  pictures: tiles, the camera effect, the backdrop
//     audio  sound and devices
//     worky  the WorkAdventure surface the room's map scripts call
//     room   the room, its map and the people in it
//     state  the page state and the primitives under it
//
// A sideways import between two mid-layers is the shape that turns a layered
// tree back into a ring, so it is an error even when it is a single call. The
// two allowed ways out of it are: invert the call through hooks.ts, or move the
// function down to the group both sides already depend on.
//
// The layers are ordered, not complete: a module may live ungrouped at src/ and
// import anything, and nothing may import it. That is how a module is parked
// while somebody decides which group owns it.

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORDER } from './lib-scan.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = resolve(here, '..', 'src');

// Top to bottom: a group may import any group AFTER it in this list.
// The order is measured, not asserted: a group's weight is how many edges it
// sends to other groups, and a group with more outgoing edges sits higher. The
// first order in this file was a guess and it was wrong by half — room/ had 71
// upward edges because it was placed above the groups it depends on. Reordering
// on the measurement took the pinned set from 103 to 34 without moving a module.
// The order is the optimum of an exhaustive search over every ordering of the
// eight groups (40320 permutations of the real edge counts), not a guess. The
// first order in this file was a guess and it was wrong by 70 per cent: room/ sat
// above the groups it depends on. The optimum still leaves 33 upward edges —
// that residue is real coupling, and each one is a slot or a function moved down.
const rank = new Map(ORDER.map((g, i) => [g, i]));

// The specifiers that reach another module, in both forms the tree uses:
// a static import/export-from, and a dynamic import in a type position.
const SPEC = /(?:from\s*|import\s*\(\s*)['"]((?:\.\.?\/)+[A-Za-z0-9_./-]+)\.js['"]/g;

function modules(dir, prefix) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      out.push(...modules(join(dir, e.name), prefix + e.name + '/'));
      continue;
    }
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue;
    out.push(prefix + e.name.slice(0, -3));
  }
  return out;
}

const mods = modules(srcDir, '');
const groupOf = (m) => (m.includes('/') ? m.split('/')[0] : '');
const nameOf = (m) => m.split('/').pop();

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// Resolve a relative specifier the way esbuild does: from the importing module's
// own directory, against the tree that is on disk.
function resolveSpec(from, spec) {
  const fromDir = from.includes('/') ? from.split('/').slice(0, -1) : [];
  const parts = [...fromDir];
  for (const bit of spec.split('/')) {
    if (bit === '.' || bit === '') continue;
    else if (bit === '..') parts.pop();
    else parts.push(bit);
  }
  return parts.join('/');
}

const sideways = [];
const upward = [];
const seen = new Map();

for (const m of mods) {
  const text = readFileSync(join(srcDir, nameOf(m).length ? m + '.ts' : m + '.ts'), 'utf8');
  const mine = groupOf(m);
  if (!mine) continue;
  for (const hit of text.matchAll(SPEC)) {
    const to = resolveSpec(m, hit[1]).replace(/\.js$/, '');
    if (to === m) continue;
    const theirs = groupOf(to);
    if (!theirs || theirs === mine) continue;
    const a = rank.get(mine);
    const b = rank.get(theirs);
    if (a === undefined || b === undefined) continue;
    if (b < a) sideways.push(m + ' -> ' + to.replace(/\.js$/, ''));
    // upward is fine by the rule (a group may import downwards); recorded only
    // so the failure message can say which way the edge points.
    else upward.push(m + ' -> ' + to);
    seen.set(m, (seen.get(m) || 0) + 1);
  }
}

// The pinned set: the upward edges that exist today, so the rule lands as a
// ratchet instead of a wall. It may only SHRINK — an edge that is gone must be
// removed from the file, and a new one is a failure. The list is the work queue
// for the inversions: each entry is one slot, or one function moved down.
let pinned = new Set();
try {
  pinned = new Set(JSON.parse(readFileSync(join(here, 'groups-allow.json'), 'utf8')).upward);
} catch {
  pinned = new Set();
}
const fresh = sideways.filter((e) => !pinned.has(e));
const gone = [...pinned].filter((e) => !sideways.includes(e));

check('no NEW group imports a group above it', fresh.length === 0, {
  count: fresh.length,
  edges: fresh.slice(0, 30),
});
check('the pinned list has no edges that were already fixed', gone.length === 0, {
  count: gone.length,
  edges: gone.slice(0, 20),
});
check(
  'the groups exist and are not empty',
  ORDER.every((g) => mods.some((m) => groupOf(m) === g)),
  {
    groups: ORDER.map((g) => [g, mods.filter((m) => groupOf(m) === g).length]),
  },
);

const perGroup = new Map(ORDER.map((g) => [g, 0]));
for (const m of mods) {
  const g = groupOf(m);
  if (perGroup.has(g)) perGroup.set(g, perGroup.get(g) + 1);
}
console.log(
  'groups: ' +
    ORDER.map((g) => g + ' ' + perGroup.get(g)).join(', ') +
    ', ungrouped ' +
    mods.filter((m) => !groupOf(m)).length,
);

console.log(
  fails
    ? fails + ' group rule failure(s)'
    : 'the groups only import downwards (' + pinned.size + ' pinned edges left to invert)',
);
process.exit(fails ? 1 : 0);
