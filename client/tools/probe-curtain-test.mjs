/* probeCurtain must answer the question the curtain actually asks.
 *
 * The curtain needs one thing from WebCrypto: an X25519 agreement it can run.
 * A browser can have every other algorithm and accept both key wrappers and then
 * fail the deriveBits — Firefox 130 did exactly that, and the probe that stopped
 * at importKey called it "yes". The page then built a bundle with no identity,
 * failed to derive the key that carries it, never sent `idv`, and the pair held
 * forever with no error anywhere: that is the mixed-engine e2e failure.
 *
 * This pins the rule, not the browser: a `subtle` whose importKey resolves and
 * whose deriveBits throws is a NO.
 *
 *   node client/tools/probe-curtain-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-curtain-'));
const out = path.join(dir, 'curtain.mjs');

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [
    path.join(clientDir, 'src/p2p/curtain.ts'),
    '--bundle',
    '--format=esm',
    '--log-level=error',
    '--outfile=' + out,
  ],
  { stdio: 'inherit' },
);

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // the operating system's problem, not the checks'
  }
});

// The module reads the page at import time; the probe itself needs no DOM, so a
// stub is enough and keeps this a unit test of the probe.
globalThis.document = {
  querySelector: () => null,
  getElementById: () => null,
  addEventListener() {},
};
globalThis.window = globalThis;
const { probeCurtain } = await import(pathToFileURL(out).href);

let fails = 0;
const check = (name, ok, detail) => {
  console.log(
    (ok ? 'PASS  ' : 'FAIL  ') + name + (detail === undefined ? '' : '  [' + detail + ']'),
  );
  if (!ok) fails++;
};

const ok = {
  importKey: async () => ({}),
  deriveBits: async () => new Uint8Array(32).fill(9).buffer,
};
check('an implementation that derives is a yes', (await probeCurtain(ok)) === true);

// The Firefox shape: both wrappers import, the agreement itself throws.
const refusesTheAgreement = {
  importKey: async () => ({}),
  deriveBits: async () => {
    throw new Error('OperationError');
  },
};
check(
  'an import that resolves and a derive that throws is a NO',
  (await probeCurtain(refusesTheAgreement)) === false,
);

const refusesTheImport = {
  importKey: async () => {
    throw new Error('NotSupportedError');
  },
  deriveBits: async () => new ArrayBuffer(32),
};
check(
  'an implementation with no X25519 at all is a NO',
  (await probeCurtain(refusesTheImport)) === false,
);
check('no subtle is a NO', (await probeCurtain(null)) === false);

const allZero = {
  importKey: async () => ({}),
  deriveBits: async () => new ArrayBuffer(32),
};
check('an agreement that comes back all zeroes is a NO', (await probeCurtain(allZero)) === false);

console.log(fails ? fails + ' check(s) failed' : 'all checks passed');
process.exit(fails ? 1 : 0);
