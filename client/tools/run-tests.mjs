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

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isatty } from 'node:tty';
import { verdictOf, lastLine } from './verdict.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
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

// live is the part running now, if any. The signal handlers below need it: a
// SIGTERM to the runner should take the child's group down with it rather than
// leave an orphaned script printing into a closed pipe.
let live = null;

// killGroup signals the child's whole process group (it is spawned detached, so
// its pid is the group id). The direct kill is the fallback for a child that
// never made it into a group.
function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

function run(part) {
  return new Promise((done) => {
    const { cmd, args } = argvOf(part);
    // detached: the child leads its own process group, so a timeout or a
    // signal to this runner can take down the whole tree it started.
    const child = spawn(cmd, args, {
      cwd: clientDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
    live = child;
    let out = '';
    let timedOut = false;
    let timer = null;
    const keep = (b) => {
      out += b.toString();
      // Bound what a runaway script can make this process hold: keep only the
      // last TAIL lines' worth of bytes plus some slack.
      if (out.length > 64 * 1024) out = out.slice(out.length - 32 * 1024);
    };
    const finish = (result) => {
      if (timer) clearTimeout(timer);
      if (live === child) live = null;
      done(result);
    };
    if (TIMEOUT_S > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killGroup(child, 'SIGKILL');
      }, TIMEOUT_S * 1000);
    }
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (err) => {
      finish({ part, code: -1, signal: null, timedOut, out: out + '\n' + err.message });
    });
    child.on('close', (code, signal) => finish({ part, code, signal, timedOut, out }));
  });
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
    if (live) killGroup(live, sig);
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
} else {
  console.log(green('all ' + picked.length + ' script(s) passed or skipped'));
}
console.log(
  'summary: ' +
    (picked.length - failed.length - skipped.length) +
    ' ok · ' +
    skipped.length +
    ' skipped · ' +
    failed.length +
    ' failed · ' +
    picked.length +
    ' run · ' +
    (total / 1000).toFixed(1) +
    ' s',
);
process.exit(failed.length ? 1 : 0);
