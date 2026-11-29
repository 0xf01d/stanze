// Group the client's modules into directories, one group per concern.
//
//   node tools/group-modules.mjs -n     plan
//   node tools/group-modules.mjs        apply
//
// A group is a directory under src/. The rule the groups are built for is the one
// that kills spaghetti at the source: a group's members import downwards into
// lower groups, and never sideways into a sibling. `base/` sits at the top and
// may import anything; `state/` sits at the bottom and imports nothing above it.
//
// The move is mechanical: each module keeps its name, its contents and its public
// exports; only the specifier that reaches it changes. The map is built once, the
// files move, and every specifier in the tree is then resolved against the final
// map — so a module that moves twice lands on the right path without a second
// pass of guesses.

import {
  readdirSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  unlinkSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';

const SRC = 'src/';
const dry = process.argv.includes('-n');

// The groups, in dependency order: a group may import any group BELOW it and must
// not import one above it or a sibling.
const GROUPS = {
  base: ['boot', 'wire'],
  ui: [
    'menu',
    'lobby',
    'chat',
    'whisper',
    'sidepanel',
    'stats',
    'status',
    'floor',
    'badge',
    'phone',
  ],
  p2p: [
    'peers',
    'sealed',
    'handshake',
    'roomkey',
    'identity',
    'claimchain',
    'curtain',
    'frame',
    'signaling',
    'wasm',
    'bans',
    'banlist',
    'audit',
    'gate',
  ],
  video: ['tiles', 'look', 'backdrop', 'fawkes'],
  audio: ['audio', 'devices', 'media', 'screen', 'sfx', 'volume', 'asr', 'water', 'clock', 'keys'],
  worky: [
    'scripthost',
    'roomapi',
    'uiapi',
    'navapi',
    'playerapi',
    'mapstate',
    'npcs',
    'zones',
    'part',
    'proximity',
    'path',
    'events',
    'megaphone',
  ],
  room: [
    'room',
    'host',
    'presence',
    'positions',
    'follow',
    'map',
    'mapdraw',
    'world',
    'roomworld',
    'files',
    'roommode',
    'prefs',
  ],
  state: [
    'state',
    'bounds',
    'config',
    'util',
    'dom',
    'chatstore',
    'hooks',
    'metrics',
    'trust',
    'buildtag',
  ],
};
// lab.ts is the in-page proof harness, loaded by a query string; it belongs to no
// concern the tree is grouped by and stays where it is.
const UNGROUPED = new Set(['lab']);

const targetOf = new Map();
for (const [group, members] of Object.entries(GROUPS)) {
  for (const m of members) targetOf.set(m, group + '/' + m);
}

// Every module on disk, wherever it currently lives, keyed by its bare name.
const current = new Map();
function walk(dir, prefix) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      walk(join(dir, e.name), prefix + e.name + '/');
      continue;
    }
    if (!e.name.endsWith('.ts') || e.name.endsWith('.d.ts')) continue;
    current.set(e.name.slice(0, -3), prefix + e.name.slice(0, -3));
  }
}
walk(SRC, '');

const moves = [];
const orphans = [];
for (const [bare, where] of current) {
  if (UNGROUPED.has(bare)) {
    orphans.push(where);
    continue;
  }
  const to = targetOf.get(bare);
  if (!to) {
    orphans.push(where);
    continue;
  }
  if (where !== to) moves.push({ bare, from: where, to });
}

console.log(
  moves.length +
    ' to move, ' +
    orphans.length +
    ' ungrouped' +
    (orphans.length ? ': ' + orphans.join(' ') : ''),
);
if (dry) {
  for (const m of moves) console.log('  ' + m.from + '.ts -> ' + m.to + '.ts');
  process.exit(0);
}

// 1. move, keeping the content byte for byte
for (const m of moves) {
  const from = SRC + m.from + '.ts';
  const to = SRC + m.to + '.ts';
  mkdirSync(SRC + m.to.split('/')[0], { recursive: true });
  if (existsSync(to)) unlinkSync(to);
  writeFileSync(to, readFileSync(from, 'utf8'), 'utf8');
  unlinkSync(from);
}

// 2. the map after the move: bare name -> its path from src/
const finalOf = new Map();
for (const [bare, where] of current) {
  finalOf.set(bare, targetOf.get(bare) || where);
}

// 3. repoint every specifier against the final map
const SPEC = /(from\s*|import\s*\(\s*)['"]((?:\.\.?\/)+[A-Za-z0-9_./-]+)\.js['"]/g;

function relative(fromRel, toRel) {
  const fromDir = fromRel.split('/').slice(0, -1);
  const toDir = toRel.split('/').slice(0, -1);
  let common = 0;
  while (common < fromDir.length && common < toDir.length && fromDir[common] === toDir[common]) {
    common += 1;
  }
  const parts = Array.from({ length: fromDir.length - common }, () => '..');
  parts.push(...toDir.slice(common), toRel.split('/').pop());
  const rel = parts.join('/');
  return rel.startsWith('.') ? rel : './' + rel;
}

let touched = 0;
for (const where of finalOf.values()) {
  const path = SRC + where + '.ts';
  if (!existsSync(path)) continue;
  const before = readFileSync(path, 'utf8');
  const after = before.replace(SPEC, (whole, lead, spec) => {
    const target = spec.split('/').pop();
    const real = finalOf.get(target);
    if (!real) return whole;
    return lead + "'" + relative(where, real) + ".js'";
  });
  if (after !== before) {
    writeFileSync(path, after, 'utf8');
    touched += 1;
  }
}
console.log('repointed ' + touched + ' modules');
