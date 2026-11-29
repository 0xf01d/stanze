/* Reap a TypeScript language server whose worktree is gone.
 *
 * A worktree per agent, four to six at a time, and each one gets its own
 * `tsserver`: 130 to 500 MB resident for a job that may be over. When the
 * worktree's directory is removed the server keeps running with a cwd that no
 * longer resolves, and nothing on the box notices. The fleet's ceiling then
 * belongs to the leak instead of to the work, which is the state issue #144
 * measured: eight servers, 1.5 GB, several pointing at directories that no
 * longer existed.
 *
 * So this walks /proc, keeps the processes whose command line names a
 * TypeScript language server (`tsserver`, `typescript`), reads the cwd the
 * kernel holds for them, and reports the ones whose cwd is gone. `--kill`
 * sends SIGTERM, waits for the process to go, and sends SIGKILL to whatever is
 * still there.
 *
 * The one rule that makes this safe is the one the decision function is built
 * around: a process whose cwd still exists is never a candidate, however idle
 * it looks. An idle server is a server somebody's next edit will want, and the
 * language server of the session that runs this tool has a cwd that exists. So
 * the only evidence that is acted on is a cwd that no longer names a
 * directory -- either the path is gone, or the kernel marked it ` (deleted)`.
 * Nothing in this file reads git, a lock file or a timestamp: a directory is
 * there or it is not.
 *
 *   node tools/reapstale.mjs [--kill] [--wait <ms>] [--proc <dir>] [--json]
 *
 * `--proc` points the walk at a fixture that looks like /proc, which is how the
 * test drives it; with a `--proc` other than /proc `--kill` is refused, so the
 * report-only path a test takes can never signal anything. The exit status is 0
 * whether or not it found a server: finding one is the report, not a failure.
 */

'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The kernel appends this to a /proc/<pid>/cwd target whose directory was
// unlinked while the process sat in it. It is the strongest evidence there is,
// because the path is gone at the moment it was read.
const DELETED = ' (deleted)';

// What a language server's command line looks like: the script is `tsserver.js`
// under `typescript/lib/`, or the `typescript` wrapper itself. `tsc` is not in
// this list on purpose -- a compile is a bounded job whose worktree delete would
// already have failed, and a report that mixes the two would bury the servers it
// is about.
const SERVER = /^(tsserver|typescript)(\.(js|mjs|cjs))?$/i;

// The interpreter whose argv[0] is not a candidate: `node .../tsserver.js` and
// a shebanged `.../typescript` are the same process to /proc, one with the
// script at argv[1] and one at argv[0].
const INTERP = /^(node|nodejs|bun|deno)$/i;

/* The decision, as a pure function: a cwd string and a way to ask whether a
 * path exists, nothing else. Returns `{ stale, reason, cwd }`.
 *
 * A path that exists is not stale, full stop: that check comes before the
 * ` (deleted)` marker is believed, so a directory that was recreated under the
 * same name protects the process that still lives in it.
 */
export function classify(cwd, exists) {
  if (typeof cwd !== 'string' || cwd === '') return { stale: false, reason: 'no-cwd' };
  const marked = cwd.endsWith(DELETED);
  const target = marked ? cwd.slice(0, -DELETED.length) : cwd;
  if (!path.isAbsolute(target)) return { stale: false, reason: 'not-absolute' };
  if (exists(target)) return { stale: false, reason: 'cwd-exists' };
  return {
    stale: true,
    reason: marked ? 'cwd-deleted' : 'cwd-gone',
    cwd: target,
  };
}

/* Is this argv a TypeScript language server? Pure, so the test can prove the
 * matcher without a /proc. An interpreter is skipped, because what matters is
 * the script it was told to run; anything else is its own program. */
export function isServer(argv) {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  const script = INTERP.test(path.basename(argv[0])) ? argv.slice(1) : argv;
  return script.some((arg) => SERVER.test(path.basename(arg)));
}

/* `VmRSS:` in kB from a /proc status file, or 0 when the line is missing (a
 * process that died between the readdir and the read). */
export function rssKb(status) {
  const match = /^VmRSS:\s+(\d+)\s+kB$/m.exec(status || '');
  return match ? Number(match[1]) : 0;
}

function readOr(pathname, encoding) {
  try {
    return fs.readFileSync(pathname, encoding);
  } catch {
    return null;
  }
}

function pidDirs(procDir) {
  const names = fs.readdirSync(procDir);
  return names
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => a - b);
}

function cwdOf(procDir, pid) {
  try {
    return fs.readlinkSync(path.join(procDir, String(pid), 'cwd'));
  } catch {
    return null;
  }
}

function argvOf(procDir, pid) {
  const raw = readOr(path.join(procDir, String(pid), 'cmdline'), 'utf8');
  if (raw === null) return null;
  return raw.split('\0').filter(Boolean);
}

function statusOf(procDir, pid) {
  return readOr(path.join(procDir, String(pid), 'status'), 'utf8') || '';
}

function isDir(pathname) {
  try {
    return fs.statSync(pathname).isDirectory();
  } catch {
    return false;
  }
}

/* One pass over a proc tree. Returns every process it looked at, every one that
 * was a language server, and the servers whose cwd is gone. */
export function scan(procDir, exists = isDir) {
  const stale = [];
  let servers = 0;
  const pids = pidDirs(procDir);
  for (const pid of pids) {
    // Never this process, never its parent: the tool's own shell is the one
    // thing it must not reap on a box where the agent's cwd was once deleted.
    if (pid <= 1 || pid === process.pid || pid === process.ppid) continue;
    const argv = argvOf(procDir, pid);
    if (!isServer(argv)) continue;
    servers += 1;
    const cwd = cwdOf(procDir, pid);
    if (cwd === null) continue;
    const verdict = classify(cwd, exists);
    if (!verdict.stale) continue;
    stale.push({
      pid,
      rssKb: rssKb(statusOf(procDir, pid)),
      cwd: verdict.cwd,
      reason: verdict.reason,
    });
  }
  return { scanned: pids.length, servers, stale };
}

function mb(kb) {
  return (kb / 1024).toFixed(1);
}

function report({ scanned, servers, stale }, jsonMode) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify({ scanned, servers, stale }, null, 2)}\n`);
    return;
  }
  for (const hit of stale) {
    process.stdout.write(`${hit.pid}\t${mb(hit.rssKb)} MB\t${hit.cwd}\t${hit.reason}\n`);
  }
  const total = stale.reduce((sum, hit) => sum + hit.rssKb, 0);
  process.stdout.write(
    `reapstale: ${scanned} processes, ${servers} language servers, ` +
      `${stale.length} stale (${mb(total)} MB)\n`,
  );
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/* Is the pid still a live process? A zombie is not: it has exited, and its
 * parent has not collected it yet, so `kill(pid, 0)` succeeds for a process
 * that is already dead. Every child the sweep reaps is a child of somebody
 * else, so counting a zombie as "did not exit" would report a KILL that never
 * happened. */
function stillThere(pid) {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = readOr(`/proc/${pid}/stat`, 'utf8');
  if (stat === null) return false;
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return fields[0] !== 'Z';
}

function signal(pid, sig) {
  try {
    process.kill(pid, sig);
    return null;
  } catch (err) {
    return err.code || String(err);
  }
}

/* SIGTERM, then a bounded wait, then SIGKILL for what is left. The wait polls,
 * because a server that handles SIGTERM exits in tens of milliseconds and
 * sleeping the whole budget would make a sweep of eight cost a minute. */
function reap(stale, waitMs) {
  const refused = [];
  for (const hit of stale) {
    const err = signal(hit.pid, 'SIGTERM');
    if (err) {
      refused.push({ ...hit, err });
      continue;
    }
    process.stdout.write(`TERM\t${hit.pid}\t${hit.cwd}\n`);
  }
  const targets = stale.filter((hit) => !refused.some((r) => r.pid === hit.pid));
  const deadline = Date.now() + waitMs;
  while (targets.some((hit) => stillThere(hit.pid)) && Date.now() < deadline) sleep(50);
  let killed = 0;
  for (const hit of targets) {
    if (!stillThere(hit.pid)) continue;
    if (signal(hit.pid, 'SIGKILL') === null) {
      killed += 1;
      process.stdout.write(`KILL\t${hit.pid}\t${hit.cwd}\n`);
    }
  }
  for (const bad of refused) {
    process.stderr.write(`reapstale: ${bad.pid} not signalled: ${bad.err}\n`);
  }
  return { termed: targets.length, killed, refused: refused.length };
}

function parseArgs(argv) {
  const opts = { kill: false, wait: 5000, proc: '/proc', json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--kill') opts.kill = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--wait') opts.wait = Number(argv[++i]);
    else if (arg === '--proc') opts.proc = String(argv[++i] || '');
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!Number.isFinite(opts.wait) || opts.wait < 0) throw new Error('--wait needs milliseconds');
  return opts;
}

const USAGE = 'usage: node tools/reapstale.mjs [--kill] [--wait <ms>] [--proc <dir>] [--json]';

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`reapstale: ${err.message}\n${USAGE}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const procDir = path.resolve(opts.proc);
  if (procDir !== '/proc' && opts.kill) {
    process.stderr.write('reapstale: --kill needs the real /proc; a fixture is read only\n');
    return 2;
  }
  let result;
  try {
    result = scan(procDir);
  } catch (err) {
    process.stderr.write(`reapstale: cannot read ${procDir}: ${err.code || err.message}\n`);
    return 1;
  }
  report(result, opts.json);
  if (!opts.kill) return 0;
  const counts = reap(result.stale, opts.wait);
  if (!opts.json) {
    process.stdout.write(
      `reapstale: ${counts.termed} TERM, ${counts.killed} KILL, ` +
        `${counts.refused} not signalled\n`,
    );
  }
  return 0;
}

// Importable for the test: the walk runs only when this file is the program.
function invokedDirectly() {
  const self = fs.realpathSync(fileURLToPath(import.meta.url));
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return fs.realpathSync(argv1) === self;
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = main();
