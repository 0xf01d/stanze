// Draw the client's import graph as one SVG, and as the text a reviewer reads.
//
//   node client/tools/import-graph.mjs            write docs/import-graph.svg
//   node client/tools/import-graph.mjs --check    fail if the drawing is stale
//
// The picture is a layered graph: every module is placed by its depth in the
// import DAG, high modules on top, low modules at the bottom, so an arrow always
// points down. Nodes are grouped into the bands the refactor named (page, gate,
// media, map, chrome) and coloured by band, and any module that still sits in an
// import cycle is drawn in warning red with its cycle members listed.
//
// The numbers in the caption are the ones the ratchet pins: modules, edges,
// modules in a cycle. They are read from the tree, never typed, so the drawing
// cannot claim a shape the code does not have.
//
// Nothing here is installed: the layout is a longest-path layering over the SCC
// condensation, and the SVG is written with the node's own string building.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
const srcDir = join(clientDir, 'src');
const outPath = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : join(clientDir, '..', 'docs', 'import-graph.svg');

// The tree is grouped into directories, so a specifier is `./x.js` or
// `../state/x.js`; the reach is the bare module name.
const SPEC = /(?:from|import)\s*\(?\s*['"](?:\.\.?\/)+([A-Za-z0-9_.\-/]+)\.js['"]/g;

// The source is grouped into directories; the walk is shared so a tool cannot
// read only the root and pass on an empty map.
import { modules as scanModules } from './lib-scan.mjs';

const mods = new Map();
for (const [bare, path] of scanModules(srcDir)) {
  mods.set(bare, readFileSync(join(srcDir, path + '.ts'), 'utf8'));
}

const edges = new Map();
for (const [name, text] of mods) {
  const out = new Set();
  for (const m of text.matchAll(SPEC)) {
    const to = m[1].split('/').pop();
    if (to !== name && mods.has(to)) out.add(to);
  }
  edges.set(name, out);
}

// Tarjan, iterative: one SCC of 76 modules would blow a recursive walk's stack on
// a bigger tree.
function sccs(nodes) {
  const index = new Map();
  const low = new Map();
  const on = new Set();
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
        on.add(v);
      }
      const children = [...edges.get(v)];
      let down = false;
      for (let k = i; k < children.length; k += 1) {
        const w = children[k];
        if (!index.has(w)) {
          frame[1] = k + 1;
          work.push([w, 0]);
          down = true;
          break;
        }
        if (on.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
      }
      if (down) continue;
      if (low.get(v) === index.get(v)) {
        const comp = [];
        for (;;) {
          const w = stack.pop();
          on.delete(w);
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

const comps = sccs([...mods.keys()]);
const compOf = new Map();
comps.forEach((c, i) => c.forEach((m) => compOf.set(m, i)));
const rings = comps.filter((c) => c.length > 1);
const inRing = new Set(rings.flat());

// Longest-path layering over the condensation: a component sits one below its
// deepest dependency, so every arrow points down and the bands read top to
// bottom in the order the modules depend.
const cadj = new Map(comps.map((_, i) => [i, new Set()]));
for (const [from, tos] of edges) {
  for (const to of tos) {
    const a = compOf.get(from);
    const b = compOf.get(to);
    if (a !== b) cadj.get(a).add(b);
  }
}
const depth = new Map();
function depthOf(c) {
  if (depth.has(c)) return depth.get(c);
  depth.set(c, 0);
  let d = 0;
  for (const n of cadj.get(c)) d = Math.max(d, depthOf(n) + 1);
  depth.set(c, d);
  return d;
}
for (const c of cadj.keys()) depthOf(c);

// Bands: the names the report used, matched by membership, so the drawing says
// what the code says rather than what a list once said.
const BAND = [
  [
    'page',
    [
      'boot',
      'wire',
      'hooks',
      'room',
      'menu',
      'lobby',
      'phone',
      'chat',
      'whisper',
      'sfx',
      'stats',
      'status',
      'water',
      'clock',
      'floor',
      'prefs',
      'dom',
      'buildtag',
      'lab',
    ],
  ],
  [
    'gate',
    [
      'gate',
      'sealed',
      'handshake',
      'identity',
      'peers',
      'roomkey',
      'claimchain',
      'curtain',
      'frame',
      'wasm',
      'bans',
      'banlist',
      'audit',
      'trust',
      'mapstate',
    ],
  ],
  [
    'media',
    [
      'audio',
      'devices',
      'media',
      'screen',
      'look',
      'backdrop',
      'fawkes',
      'tiles',
      'volume',
      'presence',
      'proximity',
      'follow',
      'positions',
      'asr',
    ],
  ],
  [
    'map',
    [
      'world',
      'roomworld',
      'map',
      'mapdraw',
      'path',
      'part',
      'zones',
      'npcs',
      'megaphone',
      'events',
      'host',
      'scripthost',
      'sidepanel',
      'navapi',
      'playerapi',
      'roomapi',
      'uiapi',
      'roommode',
      'keys',
    ],
  ],
  [
    'base',
    [
      'state',
      'util',
      'config',
      'bounds',
      'chatstore',
      'signaling',
      'files',
      'badge',
      'idle-status',
    ],
  ],
];
const bandOf = (m) => (BAND.find(([, ms]) => ms.includes(m)) || ['other', []])[0];
const COLOR = {
  page: '#7aa2f7',
  gate: '#bb9af7',
  media: '#9ece6a',
  map: '#e0af68',
  base: '#7dcfff',
  other: '#c0caf5',
};

// --- layout
const byDepth = new Map();
for (const [c, d] of depth) {
  if (!byDepth.has(d)) byDepth.set(d, []);
  byDepth.get(d).push(...comps[c]);
}
const depths = [...byDepth.keys()].sort((a, b) => a - b);
const COL_W = 132;
const ROW_H = 26;
const NODE_W = 116;
const NODE_H = 18;
const PAD = 28;
const maxRow = Math.max(...[...byDepth.values()].map((v) => v.length));
const width = Math.max(960, PAD * 2 + maxRow * COL_W);
const height = PAD * 2 + depths.length * ROW_H + 90;

// A component's depth is the longest chain of imports below it, so the deepest
// importers (the page) go at the TOP and the leaves at the bottom: an arrow from
// an importer to what it imports then points down the page.
const pos = new Map();
let dIdx = 0;
for (const d of depths) {
  const row = byDepth.get(d).sort();
  const x0 = (width - row.length * COL_W) / 2;
  const y = PAD + 60 + (depths.length - 1 - dIdx) * ROW_H;
  row.forEach((m, i) => {
    pos.set(m, { x: x0 + i * COL_W + (COL_W - NODE_W) / 2, y });
  });
  dIdx += 1;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const parts = [];
parts.push(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">`,
);
parts.push(`<rect width="100%" height="100%" fill="#16161e"/>`);
parts.push(
  `<text x="${PAD}" y="${PAD + 4}" fill="#c0caf5" font-size="15" font-weight="bold">stanze client — import graph</text>`,
);
const cycleText = rings.length
  ? `${inRing.size} modules in ${rings.length} import cycle${rings.length === 1 ? '' : 's'}`
  : 'no import cycles';
parts.push(
  `<text x="${PAD}" y="${PAD + 24}" fill="#565f89" font-size="11">${mods.size} modules, ${[...edges.values()].reduce((n, s) => n + s.size, 0)} edges, ${cycleText} — arrows point down, so an edge that points up closes a ring</text>`,
);
BAND.forEach(([name], i) => {
  const x = PAD + i * 118;
  parts.push(
    `<rect x="${x}" y="${PAD + 32}" width="10" height="10" fill="${COLOR[name] || COLOR.other}"/>`,
  );
  parts.push(`<text x="${x + 15}" y="${PAD + 41}" fill="#c0caf5" font-size="10">${name}</text>`);
});

// Edges first, so nodes sit on top. An edge between two modules on the SAME row
// is drawn faint: it is a sibling call inside one band, and drawing 400 of them
// at full strength is what turned the first attempt into a wall of lines.
for (const [from, tos] of [...edges].sort()) {
  const a = pos.get(from);
  for (const to of [...tos].sort()) {
    const b = pos.get(to);
    const sibling = Math.abs(a.y - b.y) < 1;
    const up = b.y < a.y;
    const x1 = a.x + NODE_W / 2;
    const y1 = a.y + NODE_H;
    const x2 = b.x + NODE_W / 2;
    const y2 = b.y;
    const stroke = up ? '#f7768e' : sibling ? '#22273a' : '#414868';
    const w = up ? 1.1 : sibling ? 0.4 : 0.7;
    parts.push(
      `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)} C${x1.toFixed(1)} ${(y1 + 12).toFixed(1)} ${x2.toFixed(1)} ${(y2 - 12).toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}" fill="none" stroke="${stroke}" stroke-width="${w}"/>`,
    );
  }
}

for (const [m, p] of [...pos].sort()) {
  const band = bandOf(m);
  const ring = inRing.has(m);
  const fill = ring ? '#f7768e' : COLOR[band] || COLOR.other;
  parts.push(
    `<rect x="${p.x}" y="${p.y}" width="${NODE_W}" height="${NODE_H}" rx="4" fill="${fill}" fill-opacity="${ring ? 0.95 : 0.16}" stroke="${fill}" stroke-width="${ring ? 1.4 : 0.9}"/>`,
  );
  parts.push(
    `<text x="${(p.x + NODE_W / 2).toFixed(1)}" y="${p.y + 13}" fill="${ring ? '#16161e' : '#c0caf5'}" font-size="10" text-anchor="middle">${esc(m)}</text>`,
  );
}

const legend = rings.length
  ? `cycles: ${rings.map((c) => c.sort().join(' ')).join('  |  ')}`
  : 'no import cycles';
parts.push(
  `<text x="${PAD}" y="${height - 24}" fill="${rings.length ? '#f7768e' : '#9ece6a'}" font-size="11">${esc(legend)}</text>`,
);
parts.push(
  `<text x="${PAD}" y="${height - 8}" fill="#565f89" font-size="10">regenerate: node client/tools/import-graph.mjs</text>`,
);
parts.push(`</svg>`);

const svg = parts.join('\n') + '\n';
const dir = dirname(outPath);
if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(outPath, 'utf8');
  } catch {
    console.log('FAIL no import graph at ' + outPath + '; run without --check');
    process.exit(1);
  }
  if (current !== svg) {
    console.log('FAIL the import graph is stale; run: node client/tools/import-graph.mjs');
    process.exit(1);
  }
  console.log('PASS the import graph matches the tree');
  process.exit(0);
}

writeFileSync(outPath, svg, 'utf8');
console.log(
  `wrote ${outPath}: ${mods.size} modules, ${[...edges.values()].reduce((n, s) => n + s.size, 0)} edges, ${inRing.size} in cycles`,
);
