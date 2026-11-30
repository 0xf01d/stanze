// The client test run, all of it.
//
//   node client/tools/run-tests.mjs              every script in `test:list`
//   node client/tools/run-tests.mjs walk         only scripts whose name matches
//
// `npm --prefix client test` runs this. The `test` script used to be the list
// itself: 90 `node tools/*.mjs` commands joined by `&&`, which stopped at the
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
// Each part is a child process of its own, run one after another — not in
// parallel, because these scripts read and write shared fixtures and a
// concurrency defect here would report as a test failure. A failure does not
// stop the run: every part runs, every failure is reported with the tail of its
// own output, and the exit status is nonzero if any failed. A `SKIP` is not a
// failure (the script decided it has nothing to measure; its own SKIP line says
// why).
//
// Failure output is the tail, not the whole thing: these scripts print a PASS
// line per check, so the useful part of a failed run is the end, and the full
// output of a script that fails is in its own log below. The tail length is a
// constant here so a run is reproducible.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isatty } from 'node:tty';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
const pkg = JSON.parse(readFileSync(resolve(clientDir, 'package.json'), 'utf8'));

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

function run(part) {
  return new Promise((done) => {
    const { cmd, args } = argvOf(part);
    const child = spawn(cmd, args, { cwd: clientDir, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const keep = (b) => {
      out += b.toString();
      // Bound what a runaway script can make this process hold: keep only the
      // last TAIL lines' worth of bytes plus some slack.
      if (out.length > 64 * 1024) out = out.slice(out.length - 32 * 1024);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', (err) => {
      done({ part, code: -1, signal: null, out: out + '\n' + err.message });
    });
    child.on('close', (code, signal) => done({ part, code, signal, out }));
  });
}

function tail(text) {
  const lines = text.replace(/\s+$/, '').split('\n');
  if (lines.length <= TAIL) return lines.join('\n');
  return [
    '… ' + (lines.length - TAIL) + ' earlier line(s) not shown …',
    ...lines.slice(-TAIL),
  ].join('\n');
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
  const bad = result.code !== 0;
  // A script that decided it had nothing to measure is not a pass: it says so
  // in its own output, and the count is reported so a suite of SKIPs is visible.
  // The three outcomes are disjoint, so the summary adds up to the run.
  const skip = !bad && /^SKIP\b/m.test(result.out);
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
    const how = result.signal
      ? 'killed by ' + result.signal
      : result.code === -1
        ? 'could not start'
        : 'exit ' + result.code;
    console.log('    run-tests: ' + how);
  }
}

const total = Date.now() - started;
console.log('');
if (failed.length) {
  console.log(red(failed.length + ' of ' + picked.length + ' script(s) failed:'));
  for (const f of failed) {
    const how = f.signal
      ? 'killed by ' + f.signal
      : f.code === -1
        ? 'could not start'
        : 'exit ' + f.code;
    console.log('  ' + red('✗') + ' ' + f.part.replace(/^node\s+/, '') + dim(' (' + how + ')'));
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
