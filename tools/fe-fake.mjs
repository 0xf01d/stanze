/* Fake modules for tools/fe-gain.mjs: proof the gate goes red on something
 * that is not the filter.
 *
 * A gate that only ever runs the shipped module proves it passes; it does not
 * prove it would go red. The controls in fe-gain.mjs are one way (a mutation
 * applied to the real module). This is the other: a wasm module with the real
 * module's imports and the loader's exports, which is not a filter at all.
 *
 *   node tools/fe-fake.mjs                    the two fakes into a temp dir,
 *                                             then fe-gain.mjs against each,
 *                                             pass only if both are red
 *   node tools/fe-fake.mjs --write DIR        write them into DIR and stop
 *
 *   passthrough.wasm  fe_run copies the input to the output. It initialises
 *                     and runs, and every check about the pass must fail.
 *   empty.wasm        zero bytes. It does not even compile, so fe_init has to
 *                     fail and fe-gain must say so and exit non-zero.
 *
 * The weights and the worker are the real ones (static/fe.q8, the worker's FeWasm
 * block); FE_WEIGHTS/FE_MODULE defaults are what fe-gain reads, so the fakes are
 * passed as FE_MODULE only. No dependency, no network, one temp directory.
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..');
const real = fs.readFileSync(path.join(root, 'static/fe.wasm'));
const imports = WebAssembly.Module.imports(new WebAssembly.Module(real)).filter((i) => i.kind === 'function');

// --- wasm encoding, just enough ---------------------------------------------

const uleb = (n) => {
  const b = [];
  do {
    let x = n & 0x7f;
    n >>>= 7;
    if (n) x |= 0x80;
    b.push(x);
  } while (n);
  return b;
};
const sleb = (n) => {
  const b = [];
  for (;;) {
    const x = n & 0x7f;
    n >>= 7;
    const more = !((n === 0 && (x & 0x40) === 0) || (n === -1 && (x & 0x40) !== 0));
    b.push(more ? x | 0x80 : x);
    if (!more) return b;
  }
};
const str = (s) => [...uleb(Buffer.byteLength(s)), ...Buffer.from(s)];
const section = (id, bytes) => [id, ...uleb(bytes.length), ...bytes];
const i32 = (n) => [0x41, ...sleb(n)];
const body = (locals, code) => {
  const b = [locals.length, ...locals.flatMap(([n, t]) => [n, t]), ...code, 0x0b];
  return [...uleb(b.length), ...b];
};

// A module the worker's loader can run: it exports what the loader asks for,
// imports what the real module imports, and does nothing.

// types: 0 ()->()  1 ()->i32  2 (i32)->i32  3 (i32,i32)->()
const T_NIL = 0;
const T_ONE = 1;
const T_MALLOC = 2;
const T_RUN = 3;
const types = [0x60, 0, 0, 0x60, 0, 1, 0x7f, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x7f, 0];
const importSec = [imports.length];
for (const i of imports) importSec.push(...str(i.module), ...str(i.name), 0, T_NIL);
// free functions, in export order: malloc, fe_web_frame, fe_alloc, fe_run,
// fe_init, fe_reset
const freeTypes = [T_MALLOC, T_ONE, T_MALLOC, T_RUN, T_ONE, T_NIL];
const names = ['malloc', 'fe_web_frame', 'fe_alloc', 'fe_run', 'fe_init', 'fe_reset'];
const first = imports.length;
const exp = [...str('memory'), 2, 0];
names.forEach((n, i) => exp.push(...str(n), 0, ...uleb(first + i)));

// fe_run: out[p] = in[p], p a byte offset, two dwords (fe_run's in/out are
// whatever the loader's malloc said; the fake's is a constant block, so the
// addresses are set here and the pointers it was handed are dropped)
const copy = [
  0x20, 1, 0x1a, 0x20, 0, 0x1a,
  ...i32(0),
  0x21, 2, // p = 0
  0x03, 0x40, // loop
  0x20, 1, 0x20, 2, 0x6a, 0x28, 2, 0, // load in + p
  0x20, 0, 0x20, 2, 0x6a, 0x36, 2, 0, // store at out + p
  0x20, 2, ...i32(4), 0x6a, 0x21, 2, // p += 4
  0x20, 2, ...i32(4096), 0x49, 0x0d, 0, // while p < 4096
  0x0b,
];
const bump = [...i32(65536), 0x20, 0, 0x6a, 0x24, 0, ...i32(65536)]; // heap top += n; return 65536
const bodies = [
  body([], bump),
  body([], [...i32(512)]),
  body([], bump),
  body([[1, 0x7f]], [...i32(65536), 0x21, 0, ...i32(65548), 0x21, 1, ...copy]),
  body([], [...i32(0)]),
  body([], []),
];
const globalSec = [1, 0x7f, 1, ...i32(65536), 0x0b];
const passthrough = [
  0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0,
  ...section(1, [4, ...types]),
  ...section(2, importSec),
  ...section(3, [freeTypes.length, ...freeTypes]),
  ...section(5, [1, 0, 64]), // 64 pages
  ...section(6, globalSec),
  ...section(7, [...uleb(7), ...exp]),
  ...section(10, [bodies.length, ...bodies.flat()]),
];

// --- run --------------------------------------------------------------------

const dir = process.argv[2] === '--write' && process.argv[3]
  ? process.argv[3]
  : fs.mkdtempSync(path.join(os.tmpdir(), 'fe-fake-'));
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'passthrough.wasm'), Buffer.from(passthrough));
fs.writeFileSync(path.join(dir, 'empty.wasm'), Buffer.alloc(0));
console.log('fakes in ' + dir);
if (process.argv[2] === '--write') process.exit(0);

// fe-gain prints PASS/FAIL and exits 1 on any failure: a fake passes this
// selftest only by making it exit non-zero.
const gate = path.join(here, 'fe-gain.mjs');
let bad = 0;
for (const [fake, want] of [['passthrough.wasm', 'red'], ['empty.wasm', 'red']]) {
  const file = path.join(dir, fake);
  let out;
  let code = 0;
  try {
    out = execFileSync(process.execPath, [gate], {
      cwd: root,
      env: { ...process.env, FE_MODULE: file },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    code = err.status ?? 1;
    out = String(err.stdout || '') + String(err.stderr || '');
  }
  const result = (out.match(/RESULT: (PASS|FAIL).*$/m) || ['RESULT: (none)'])[0];
  const fails = (out.match(/^FAIL .*/gm) || []).length;
  console.log((code ? 'PASS  ' : 'FAIL  ') + fake + ' is ' + want + ': ' + result + ', ' + fails + ' failing lines, exit ' + code);
  if (!code) bad++;
}
console.log('');
console.log('RESULT: ' + (bad ? 'FAIL' : 'PASS') + ' (' + (2 - bad) + '/2 fakes make the gate red)');
process.exit(bad ? 1 : 0);
