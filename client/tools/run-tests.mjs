// The client test run, all of it.
//
//   node client/tools/run-tests.mjs              every script in `test:list`
//   node client/tools/run-tests.mjs walk         only scripts whose name matches
//
// `npm --prefix client test` runs this. The `test` script used to be the list
// itself: 100 `node tools/*.mjs` commands joined by `&&`, which stopped at the
// first failure. A single run then reported one broken thing and hid every
// other one behind it, so a fix-and-rerun loop cost one pass per failure, and a
// failure low in the list meant none of the scripts after it had run at all.
//
// The list is not copied here. It is `scripts.test:list` in package.json — the
// same `&&` string it always was, one file over — so a script is added to the
// suite by editing the file that names it, and this tool cannot drift from the
// set it runs. The split is the same one package.json uses: `&&`, with the
// parts trimmed. A part that is not `node <path> [args]` is run as a shell
// command, so the list may name something other than a `.mjs` later without
// this file changing.
//
// `test:list` is still a string, and `npm run test:list` still runs it as a
// shell chain: that is the fail-fast legacy path, not this suite, and it stops
// at the first failure. `npm test` (this file) is the only documented way to
// run the suite; `tools/suite-list-test.mjs` is a member of the list and fails
// when a `tools/*-test.mjs` exists that the list does not name.
//
// Each part is a child process of its own, run one after another — not in
// parallel, because these scripts read and write shared fixtures and a
// concurrency defect here would report as a test failure. A failure does not
// stop the run: every part runs, every failure is reported with the tail of its
// own output, and the exit status is nonzero if any failed. A `SKIP` is not a
// failure (the script decided it has nothing to measure; its own SKIP line says
// why), and it is read in either spelling — an uppercase `SKIP` or a lowercase
// `skip:` — because a suite that spells it the other way used to land in the ok
// column.
//
// A part is not `ok` because it exited 0. It is `ok` when its last word is a
// terminal token — `RESULT: PASS`, `all checks passed`, `# pass N`, `N checks
// passed`, or one of the three scan closings — and any `FAIL` line it printed is
// a failure whatever its exit code. `verdict.mjs` is that reading and
// `verdict-test.mjs` pins it: without it a script that printed `FAIL` and exited
// 0, printed nothing at all, or said `RESULT: PASS` halfway and then never
// finished, was counted green.
//
// The test suite names itself through `RUN_TESTS_PKG`, a path to a package.json.
// Unset, it is this file's own package.json. Set, the same run is made over
// another list; `runner-test.mjs` uses it to drive this file over stub scripts.
//
// Failure output is the tail, not the whole thing: these scripts print a PASS
// line per check, so the useful part of a failed run is the end, and the full
// output of a script that fails is in its own log below. The tail length is a
// constant here so a run is reproducible.
//
// A script that never exits is a failure too, not a hang: each part gets
// `RUN_TESTS_TIMEOUT` seconds (default 300, which is over twice the whole
// suite's measured 140 s) and is killed with its children when it runs out,
// with "timed out after N s" printed in the same place as any other failure.
// The children matter: a script starts timers and servers of its own, and those
// are in the child's process group (it is spawned detached), so the timeout and
// a SIGTERM/SIGINT to this runner signal the whole group and not just the node
// process that happened to be first in the list.

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isatty } from 'node:tty';
import { verdictOf, lastLine } from './verdict.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
const repoDir = resolve(clientDir, '..');
// The run/tail/kill core is shared with tools/e2e/run-all.js: one copy, at the
// repository root, loaded here through require because that file is CommonJS.
const require = createRequire(import.meta.url);
const { makeRunner, summaryLine } = require(resolve(repoDir, 'tools/e2e/runner.js'));
// RUN_TESTS_PKG names the package.json to read, so a test can drive the runner
// against a list of its own. It defaults to this client's.
const pkgPath = process.env.RUN_TESTS_PKG
  ? resolve(process.env.RUN_TESTS_PKG)
  : resolve(clientDir, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));

// The filter is the one positional argument. It is matched against the part's
// script path (and its arguments), case-insensitive, so `walk` selects
// walk-speed-test.mjs and `test` selects every `*-test.mjs`.
const filter = process.argv.slice(2).find((a) => !a.startsWith('-'));

const raw = pkg.scripts && pkg.scripts['test:list'];
if (typeof raw !== 'string' || !raw.trim()) {
  console.error('run-tests: package.json has no scripts["test:list"] to run');
  process.exit(2);
}

const parts = raw
  .split(/\s*&&\s*/)
  .map((s) => s.trim())
  .filter(Boolean);

const picked = filter ? parts.filter((p) => p.toLowerCase().includes(filter.toLowerCase())) : parts;

if (picked.length === 0) {
  console.error('run-tests: no script in test:list matches ' + JSON.stringify(filter));
  process.exit(2);
}

// How many lines of a failed part's output are shown. The scripts in this suite
// print a PASS line per check, so the answer is at the end of a failed run.
const TAIL = 40;

// How long one part may run. A number of seconds, or 0 to wait forever.
const rawTimeout = process.env.RUN_TESTS_TIMEOUT;
const TIMEOUT_S = rawTimeout === undefined ? 300 : Number(rawTimeout);
if (!Number.isFinite(TIMEOUT_S) || TIMEOUT_S < 0) {
  console.error(
    'run-tests: RUN_TESTS_TIMEOUT must be a number of seconds, got ' + JSON.stringify(rawTimeout),
  );
  process.exit(2);
}

const tty = isatty(1);
const paint = (code) => (tty ? (s) => `\x1b[${code}m${s}\x1b[0m` : (s) => s);
const red = paint(31);
const green = paint(32);
const yellow = paint(33);
const dim = paint(2);

// `node tools/x.mjs` runs through this process's node, from client/, which is
// the directory `npm --prefix client test` uses and every script assumes. Any
// other command is handed to sh.
function argvOf(part) {
  const m = /^node\s+(.+)$/.exec(part);
  if (!m) return { cmd: 'sh', args: ['-c', part] };
  return { cmd: process.execPath, args: m[1].match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [] };
}

// The child core: its own process group, a timeout that kills the group, and
// the tail of its output. `tools/e2e/run-all.js` runs its suites through the
// same object, so the kill order and the tail length are one decision.
const runner = makeRunner({
  name: 'run-tests',
  cwd: clientDir,
  limit: 32 * 1024,
  timeout: TIMEOUT_S * 1000,
  create: (part) => {
    const { cmd, args } = argvOf(part);
    return { cmd, args, cwd: clientDir, env: process.env };
  },
});

async function run(part) {
  const result = await runner.run(part);
  return { part, ...result };
}

// describe says how a part ended, once, so the live failure line and the
// summary list cannot word the same ending differently.
function describe(result) {
  if (result.timedOut) return 'timed out after ' + TIMEOUT_S + ' s';
  if (result.signal) return 'killed by ' + result.signal;
  if (result.code === -1) return 'could not start';
  return 'exit ' + result.code;
}

function tail(text) {
  const lines = text.replace(/\s+$/, '').split('\n');
  if (lines.length <= TAIL) return lines.join('\n');
  return [
    '… ' + (lines.length - TAIL) + ' earlier line(s) not shown …',
    ...lines.slice(-TAIL),
  ].join('\n');
}

// A runner that is told to stop stops its child too: the group gets the same
// signal, and then this process exits the way the shell expects for 143/130.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    runner.stop(sig);
    process.exit(128 + (sig === 'SIGINT' ? 2 : 15));
  });
}

const started = Date.now();
const failed = [];
const skipped = [];
console.log(
  'running ' +
    picked.length +
    ' script' +
    (picked.length === 1 ? '' : 's') +
    (filter ? ' matching ' + JSON.stringify(filter) : '') +
    ' from test:list',
);

for (const [i, part] of picked.entries()) {
  const n = String(i + 1).padStart(String(picked.length).length);
  const began = Date.now();
  const result = await run(part);
  const ms = Date.now() - began;
  const name = part.replace(/^node\s+/, '');
  // What the script said, not only how it exited. A script that printed a FAIL
  // line, or printed nothing at all, is a failure however it exited — the old
  // rule here was `code !== 0`, and two suites were green for months through it.
  const verdict = verdictOf(result);
  const bad = verdict === 'fail';
  const skip = verdict === 'skip';
  if (bad) failed.push(result);
  else if (skip) skipped.push(part);
  const status = bad ? red('FAIL') : skip ? yellow('SKIP') : green('ok  ');
  console.log(n + '/' + picked.length + ' ' + status + ' ' + name + dim(' (' + ms + ' ms)'));
  if (bad) {
    // The failure is printed as it happens, so a long run shows it where it
    // occurred, and again in the summary so nothing scrolls away. A child that
    // printed nothing gets its reason and no empty indented block.
    const body = tail(result.out);
    if (body) console.log(body.replace(/^/gm, '    '));
    const how = describe(result);
    const last = lastLine(result);
    // The last word is printed with the ending. A script that said nothing has
    // no word, and the line says so.
    console.log(
      '    run-tests: ' + how + (last ? ' · last line: ' + last : ' · it printed nothing'),
    );
  }
}

const total = Date.now() - started;
console.log('');
if (failed.length) {
  console.log(red(failed.length + ' of ' + picked.length + ' script(s) failed:'));
  for (const f of failed) {
    console.log(
      '  ' + red('✗') + ' ' + f.part.replace(/^node\s+/, '') + dim(' (' + describe(f) + ')'),
    );
  }
  console.log('');
  console.log('re-run one on its own:  node client/tools/run-tests.mjs <filter>');
  console.log('');
} else {
  console.log(green('all ' + picked.length + ' script(s) passed or skipped'));
  console.log('');
}
// The summary is the same shape every runner prints (`tools/e2e/runner.js`).
// The clock is a line of its own, so a script that reads the summary by field
// does not read the time as one of them.
console.log(
  summaryLine({
    passed: picked.length - failed.length - skipped.length,
    skipped: skipped.length,
    failed: failed.length,
    total: picked.length,
  }),
);
console.log('total: ' + (total / 1000).toFixed(1) + ' s');
process.exit(failed.length ? 1 : 0);
