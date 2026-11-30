// The run/tail/kill core of both runners is one file, and it works.
//
// `client/tools/run-tests.mjs` and `tools/e2e/run-all.js` each had their own
// copy of the same child core: spawn detached, read the output into a buffer,
// kill the process group when the time runs out, print the tail. A fix to one
// copy left the other wrong, and nothing failed when the two drifted.
//
// This test pins the three things that make the extraction real:
//
//   1. `tools/e2e/runner.js` is the only file with the core. Each entry point
//      loads it, and neither one spawns, kills a group, or times out a child by
//      itself.
//   2. Each entry point still parses and still reaches its list. A broken
//      import is a runner that starts nothing.
//   3. The core itself does its job: it answers the exit code and the output of
//      a child, it keeps the tail of a long output, it kills a child of its own,
//      and it kills the child's whole process group on a timeout.
//
//   node client/tools/runner-core-test.mjs

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoDir = resolve(here, '../..');
const require = createRequire(import.meta.url);
const { makeRunner, tailOf, summaryLine } = require(resolve(repoDir, 'tools/e2e/runner.js'));

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

const read = (rel) => readFileSync(resolve(repoDir, rel), 'utf8');
const clientRunner = read('client/tools/run-tests.mjs');
const e2eRunner = read('tools/e2e/run-all.js');
const core = read('tools/e2e/runner.js');

// 1. One core, and both entry points load it.
check(
  'client/tools/run-tests.mjs loads tools/e2e/runner.js',
  /tools\/e2e\/runner\.js/.test(clientRunner),
);
check('tools/e2e/run-all.js loads ./runner', /require\(['"]\.\/runner['"]\)/.test(e2eRunner));
for (const [name, src] of [
  ['client/tools/run-tests.mjs', clientRunner],
  ['tools/e2e/run-all.js', e2eRunner],
]) {
  check(name + ' does not spawn a child of its own', !/child_process/.test(src));
  check(name + ' does not kill a process group of its own', !/process\.kill\(-/.test(src));
  check(
    name + ' does not set a timeout of its own',
    !/setTimeout\(\s*\(\s*\)\s*=>\s*\{\s*\n\s*timedOut/.test(src),
  );
}
for (const [name, re] of [
  ['spawns detached', /detached:\s*true/],
  ['kills the process group', /process\.kill\(-child\.pid/],
  ['sets the timeout timer', /setTimeout\(/],
  ['keeps an output buffer', /out \+= buf\.toString\(\)/],
]) {
  check('tools/e2e/runner.js ' + name, re.test(core));
}

// 2. Both entry points still parse, and each one answers its own list.
function nodeRun(args, opts) {
  return spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 30000, ...(opts || {}) });
}
const parseClient = nodeRun(['--check', resolve(here, 'run-tests.mjs')]);
check('client/tools/run-tests.mjs parses', parseClient.status === 0, parseClient.stderr);
const parseE2e = nodeRun(['--check', resolve(repoDir, 'tools/e2e/run-all.js')]);
check('tools/e2e/run-all.js parses', parseE2e.status === 0, parseE2e.stderr);
const parseCore = nodeRun(['--check', resolve(repoDir, 'tools/e2e/runner.js')]);
check('tools/e2e/runner.js parses', parseCore.status === 0, parseCore.stderr);

// A name that matches no part: the client runner loads its core, reads the
// list, and says so. It exits 2 before it runs anything.
const noPart = nodeRun([resolve(here, 'run-tests.mjs'), '__no_such_part__'], {
  cwd: resolve(repoDir, 'client'),
});
check(
  'client runner reaches its list through the core',
  /no script in test:list matches/.test(noPart.stderr),
  noPart.stderr,
);
check('client runner exits 2 on an empty selection', noPart.status === 2, noPart.status);

// A name that matches no suite: the e2e runner levels its list, ignores the
// core file as a suite, and says which names it knows. It exits 2.
const noSuite = nodeRun([resolve(repoDir, 'tools/e2e/run-all.js'), '__no_such_suite__']);
check(
  'e2e runner reaches its list through the core',
  /FAIL {2}no suite named __no_such_suite__/.test(noSuite.stdout),
  noSuite.stdout,
);
check('e2e runner lists runner.js as no suite', !/runner\.js/.test(noSuite.stdout));
check('e2e runner exits 2 on an unknown suite', noSuite.status === 2, noSuite.status);
check('e2e runner names tools/e2e/runner.js in NOT_A_SUITE', /'runner\.js'/.test(e2eRunner));

// 3. The core itself. An item that names `cmd` is a spawn spec.
const nodeSpec = (code) => ({
  cmd: process.execPath,
  args: ['-e', code],
  cwd: repoDir,
  env: process.env,
});
const okRun = await makeRunner({ cwd: repoDir, timeout: 10000 }).run(
  nodeSpec("console.log('hello core'); process.exit(0)"),
);
check('the core answers exit 0', okRun.code === 0, okRun.code);
check('the core keeps the output', /hello core/.test(okRun.out), okRun.out);

const badRun = await makeRunner({ cwd: repoDir, timeout: 10000 }).run(nodeSpec('process.exit(3)'));
check('the core answers a nonzero exit', badRun.code === 3, badRun.code);

// A long output is cut to its last `limit` bytes, so a runaway child cannot
// grow what the runner holds without a bound.
const longRun = await makeRunner({ cwd: repoDir, timeout: 10000, limit: 100 }).run(
  nodeSpec("for (let i = 0; i < 2000; i++) console.log('line ' + i); process.exit(0)"),
);
check('the core bounds a long output', longRun.out.length <= 200, longRun.out.length);
check('the core keeps the end of a long output', /line 1999/.test(longRun.out));

// A child that never exits is killed at the timeout, and the answer says so.
const began = Date.now();
const slow = await makeRunner({ cwd: repoDir, timeout: 300 }).run(
  nodeSpec('setInterval(() => {}, 1000)'),
);
check('the core marks a timeout', slow.timedOut === true && slow.code === 'timeout', slow.code);
check('the core kills at the timeout, not later', Date.now() - began < 5000, Date.now() - began);

// The child's own children go with it: the child starts a grandchild that
// sleeps, writes its pid, and then hangs. After the timeout the grandchild is
// gone from the process table.
const grandRun = await makeRunner({ cwd: repoDir, timeout: 500 }).run({
  cmd: process.execPath,
  args: [
    '-e',
    "const { spawn } = require('node:child_process');" +
      "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });" +
      "console.log('kid ' + g.pid);" +
      'setInterval(() => {}, 1000);',
  ],
  cwd: repoDir,
  env: process.env,
});
const kid = Number((/kid (\d+)/.exec(grandRun.out) || [])[1]);
await new Promise((r) => setTimeout(r, 300));
let kidAlive = false;
if (kid) {
  try {
    process.kill(kid, 0);
    kidAlive = true;
  } catch {
    /* gone, which is the point */
  }
}
check("the timeout kills the child's group too", kid > 0 && !kidAlive, { kid, kidAlive });

// Each runner object has its own live child, so the two entry points can run in
// one process without one stopping the other's child. A signal to one runner
// stops only its own work.
{
  const one = makeRunner({ cwd: repoDir, timeout: 10000 });
  const two = makeRunner({ cwd: repoDir, timeout: 10000 });
  const [r1, r2] = await Promise.all([
    one.run(nodeSpec("console.log('one'); process.exit(0)")),
    two.run(nodeSpec("console.log('two'); process.exit(0)")),
  ]);
  check('two runners run side by side', /^one$/m.test(r1.out) && /^two$/m.test(r2.out), [
    r1.out,
    r2.out,
  ]);
}

// The tail is the end of a failed run, and the summary is one shape.
check(
  'tailOf keeps the last lines',
  tailOf('a\nb\nc\nd\ne', 2) === 'd\ne',
  tailOf('a\nb\nc\nd\ne', 2),
);
check(
  'summaryLine has one shape',
  summaryLine({ passed: 3, skipped: 1, failed: 2, total: 6 }) ===
    'summary: 3 ok · 1 skipped · 2 failed · 6 run',
  summaryLine({ passed: 3, skipped: 1, failed: 2, total: 6 }),
);

console.log(fails === 0 ? 'RESULT: PASS' : 'RESULT: FAIL');
process.exit(fails === 0 ? 0 : 1);
