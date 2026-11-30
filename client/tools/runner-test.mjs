// The runner reads the last word of a script, not only its exit code.
//
// `run-tests.mjs` calls a script `ok` when its last non-blank line is a terminal
// token (`RESULT: PASS`, `all checks passed`, ...) and nothing failed. This test
// drives the runner itself, over seven stub scripts, one per silent-pass mode.
// A stub prints what one mode of `reports/audits/test-t8.md` §1 names, exits 0,
// and must land in the failed column. Three passing stubs must land in the ok
// column, so a runner that failed every script also fails here.
//
// How it drives the runner: the runner reads its list from the package.json
// that `RUN_TESTS_PKG` names. This test writes one stub and one package.json
// per case under `node_modules/.q20/`, a directory `suite-list-test.mjs` does
// not scan, and removes both when it ends. The child runs from `client/`, so
// the stub lives there.
//
// Mode 6 is a skip, not a failure: it names no terminal token, so it cannot
// reach the ok column, and the skip column is where it belongs.
//
//   node client/tools/runner-test.mjs

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
const RUNNER = join(here, 'run-tests.mjs');
const STUBS = join(clientDir, 'node_modules', '.q20');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS  ' + name);
  else {
    fails += 1;
    console.log(
      'FAIL  ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'),
    );
  }
}

// writeStub writes a script that prints `out` and exits with `code`. The text is
// base64 JSON: no shell quoting can change it, and a `//` inside it stays in a
// JSON string.
function writeStub(name, out, code = 0) {
  const lines = [
    '#!/usr/bin/env node',
    'process.stdout.write(Buffer.from(' +
      JSON.stringify(Buffer.from(out).toString('base64')) +
      ", 'base64').toString());",
    'process.exit(' + code + ');',
  ];
  const file = join(STUBS, name + '.mjs');
  writeFileSync(file, lines.join('\n') + '\n');
  return 'node_modules/.q20/' + name + '.mjs';
}

// The seven silent-pass modes. Each one exits 0 and proves nothing.
const MODES = [
  ['empty output', ''],
  ['comment only', '// nothing to do\n'],
  ['RESULT: PASS, then death', 'RESULT: PASS\nthe script throws\n0 checks run\n'],
  ['PASS line mid-run, no terminal word', 'PASS  a\nRESULT: PASS\nPASS  b\n'],
  ['a bare FAIL line', 'PASS  a\nFAIL  b\n'],
  ['lowercase skip:, no terminal word', 'skip: no wasm\n', 'skip'],
  ['a stub that runs no check', 'hello\n'],
];

const PASSES = [
  ['a terminal RESULT: PASS', 'PASS  a\nRESULT: PASS\n'],
  ['a terminal all checks passed', 'PASS  a\nall checks passed\n'],
  ['a terminal pass with a skip', 'skip: no wasm\nall checks passed\n'],
];

let made = false;
try {
  try {
    mkdirSync(STUBS);
    made = true;
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  if (!made) {
    check('node_modules/.q20 is a directory this test can use', false, 'already a file');
  } else {
    const tmp = mkdtempSync(join(STUBS, 'pkg-'));
    const run = [];
    for (const [name, out, want] of MODES)
      run.push([want || 'fail', name, writeStub('mode-' + run.length, out)]);
    for (const [name, out] of PASSES) run.push(['ok', name, writeStub('pass-' + run.length, out)]);
    // Mode 8: the same words, but a non-zero exit. It is a failure, so a stub
    // that passes and then crashes cannot hide behind its PASS line.
    run.push(['fail', 'RESULT: PASS and exit 1', writeStub('crash', 'RESULT: PASS\n', 1)]);

    for (const [want, name, stub] of run) {
      const pkgPath = join(tmp, 'package.json');
      writeFileSync(pkgPath, JSON.stringify({ scripts: { 'test:list': 'node ' + stub } }));
      const r = spawnSync(process.execPath, [RUNNER], {
        cwd: clientDir,
        env: { ...process.env, RUN_TESTS_PKG: pkgPath, RUN_TESTS_TIMEOUT: '30' },
        encoding: 'utf8',
      });
      const saidFail = r.status !== 0;
      const saidOk = r.status === 0 && / 1 ok · 0 skipped · 0 failed · 1 run/.test(r.stdout);
      const saidSkip = r.status === 0 && / 0 ok · 1 skipped · 0 failed · 1 run/.test(r.stdout);
      const got = saidOk ? 'ok' : saidFail ? 'fail' : saidSkip ? 'skip' : 'neither';
      check(name + ' -> ' + want, got === want, {
        got,
        status: r.status,
        out: r.stdout.slice(-500),
        err: (r.stderr || '').slice(-1000),
      });
    }
  }
} finally {
  if (made) rmSync(STUBS, { recursive: true, force: true });
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
