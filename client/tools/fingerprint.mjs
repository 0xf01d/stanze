/* The fingerprint of an identity key, for a test that has to mint one.
 *
 * `pq.Fingerprint` is 100 bits of SHA-256 over the public key, in lower case
 * base32, in five groups of four (`internal/pq/pq.go`, `fpChars = 20`). The
 * page reaches the same string through `identity.ts` `fingerprint`, which is a
 * `pqCall` into `pq.wasm`, so a page-side answer needs the module loaded.
 *
 * Four claim tests need the string before any page exists: they mint keys with
 * node's Ed25519, and the room id a cold page walks from is that key's
 * fingerprint. They cannot ask the page for it either, because what they give
 * the page *is* this function -- `globalThis.stanzePQ.idfp` answers with it, and
 * a test whose stub calls the code under test proves nothing. That is the whole
 * reason this lives in `tools/` and not in `src/`: it is the test's own
 * independent derivation, and the point of it is to be computed by somebody
 * other than the module the claim is checked against.
 *
 * What it must not be is four derivations. Four copies that agree today are
 * exactly the state a real divergence hides in: one `.replace(/-/g, '')`, one
 * lowercase, one grouping of five and the fingerprint is a different string
 * while every copy still reads correct. So the arithmetic is here, once, and
 * the one table it needs (`B32`) is the page's own, taken from `config.ts` with
 * the client's own esbuild rather than pasted a fifth time.
 *
 * Why not in `pair-harness.mjs`: that module is the fixture of a page -- a DOM,
 * a peer connection and the whole client bundled by esbuild -- and importing it
 * to get a pure string function means every test that wants a fingerprint pays
 * for the page and inherits its stubs. This module is a leaf: node's crypto and
 * one constant out of `config.ts`.
 *
 *   import { fpOf } from './fingerprint.mjs';
 */

'use strict';

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// PAIR_SRC points at another copy of the sources, which is how a test is run
// against the tree before a change: the table has to come from the same tree as
// the code being checked.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');

// config.ts is a constant table with no imports of its own, but it is
// TypeScript, so node can not read it directly. esbuild is the client's own
// devDependency, the bundler the page ships with, so the table under test is
// the one that ships.
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-'));
const bundle = path.join(bundleDir, 'config.mjs');

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [
    path.join(srcDir, 'state/config.ts'),
    '--bundle',
    '--format=esm',
    '--log-level=error',
    '--outfile=' + bundle,
  ],
  { stdio: 'inherit' },
);

const { B32 } = await import(bundle);

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// fpOf is pq.Fingerprint's shape and nothing else: the key is base64, the
// digest is SHA-256 of its bytes, a hundred bits of that are read five at a
// time through the page's alphabet, and the twenty letters are grouped for
// reading aloud.
//
// This file is the one derivation a pin test needs too (pin-scope-test.mjs):
// it answers the page's `fingerprint()` with the same string, so "the key whose
// fingerprint was pinned" is the real fingerprint and not a stand-in.
export function fpOf(pub) {
  const digest = createHash('sha256')
    .update(Buffer.from(String(pub), 'base64'))
    .digest();
  let bits = '';
  for (const byte of digest) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < 100; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return (
    out.slice(0, 4) +
    '-' +
    out.slice(4, 8) +
    '-' +
    out.slice(8, 12) +
    '-' +
    out.slice(12, 16) +
    '-' +
    out.slice(16, 20)
  );
}
