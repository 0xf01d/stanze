/* The decision a reaper must get right, proved against a fixture proc tree and
 * never against the box.
 *
 * `tools/reapstale.mjs` kills TypeScript language servers whose worktree is
 * gone (#144). The half of that which can be tested safely is the half that
 * decides *which* server: it takes `classify(cwd, exists)`, a string and a
 * predicate, so every interesting case is a two-line arrangement of files and
 * no process is signalled here at any point.
 *
 * What the cases are for:
 *
 *   1. a cwd that exists is not stale -- the live server, the one an idle
 *      reaper would be tempted to call done, has to survive;
 *   2. a cwd that is gone is stale, whether the kernel marked it ` (deleted)`
 *      or the path simply no longer resolves;
 *   3. existence is asked first, so a directory recreated under the same name
 *      protects the process that still lives in it -- the marker alone is not
 *      a death sentence;
 *   4. the matcher only knows language servers: a plain node process and a
 *      one-shot `tsc` are not candidates;
 *   5. the walk over a fixture /proc reports exactly the stale servers, with
 *      their resident size, and skips the live one, a non-server and a process
 *      whose cmdline cannot be read;
 *   6. the CLI in report-only mode prints those and exits 0, and refuses
 *      `--kill` against a fixture at all, which is what keeps this test from
 *      being able to kill anything.
 *
 *   node client/tools/reapstale-test.mjs
 */

'use strict';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { classify, isServer, rssKb, scan } from '../../tools/reapstale.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.resolve(here, '..', '..', 'tools', 'reapstale.mjs');

const never = () => false;
const always = () => true;

test('classify: a cwd that exists is never a candidate', () => {
  const verdict = classify('/opt/data/cache/scratch/w1234/client', always);
  assert.equal(verdict.stale, false);
  assert.equal(verdict.reason, 'cwd-exists');
});

test('classify: a cwd that is gone is stale, and the path is kept', () => {
  const verdict = classify('/opt/data/cache/scratch/gone/client', never);
  assert.deepEqual(verdict, {
    stale: true,
    reason: 'cwd-gone',
    cwd: '/opt/data/cache/scratch/gone/client',
  });
});

test('classify: the kernel deleted mark is stale and stripped from the path', () => {
  const verdict = classify('/opt/data/cache/scratch/gone/client (deleted)', never);
  assert.equal(verdict.stale, true);
  assert.equal(verdict.reason, 'cwd-deleted');
  assert.equal(verdict.cwd, '/opt/data/cache/scratch/gone/client');
});

test('classify: existence is asked before the deleted mark is believed', () => {
  // A directory recreated under the same name, with a server still sitting in
  // one that the kernel marked: the path exists now, so the process is live.
  const asked = [];
  const exists = (head) => {
    asked.push(head);
    return true;
  };
  const verdict = classify('/w/1234/client (deleted)', exists);
  assert.equal(verdict.stale, false);
  assert.equal(verdict.reason, 'cwd-exists');
  assert.deepEqual(asked, ['/w/1234/client']);
});

test('classify: a cwd it cannot use is not stale', () => {
  assert.equal(classify('', never).stale, false);
  assert.equal(classify(null, never).stale, false);
  assert.equal(classify('relative/path', never).reason, 'not-absolute');
});

test('isServer: language servers yes, everything else no', () => {
  const node = '/opt/hermes/tools/node-26.7.0-linux-x64/bin/node';
  assert.equal(isServer([node, '/opt/data/lsp/node_modules/typescript/lib/tsserver.js']), true);
  assert.equal(isServer([node, 'tsserver']), true);
  assert.equal(isServer(['/usr/local/bin/typescript']), true);
  assert.equal(isServer([node, '/opt/data/lsp/node_modules/typescript/lib/tsc.js']), false);
  assert.equal(
    isServer([node, '/opt/data/lsp/node_modules/typescript/lib/tsserverlibrary.js']),
    false,
  );
  assert.equal(isServer([node, '/opt/data/cache/scratch/w144/tools/reapstale.mjs']), false);
  assert.equal(isServer([]), false);
  assert.equal(isServer(null), false);
});

test('rssKb: the field the report prints, and nothing from a dead process', () => {
  const status = 'Name:\tnode\nVmPeak:\t  900000 kB\nVmRSS:\t  181368 kB\nThreads:\t11\n';
  assert.equal(rssKb(status), 181368);
  assert.equal(rssKb(''), 0);
  assert.equal(rssKb(null), 0);
});

/* A /proc that is only a directory tree: numbered directories with a cmdline,
 * a status and a cwd symlink, which is every file the walk reads. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'reapstale-'));
  const proc = path.join(root, 'proc');
  const live = path.join(root, 'live', 'client');
  const goneParent = path.join(root, 'gone');
  fs.mkdirSync(proc, { recursive: true });
  fs.mkdirSync(live, { recursive: true });

  const node = '/opt/hermes/tools/node-26.7.0-linux-x64/bin/node';
  const server = '/opt/data/lsp/node_modules/typescript/lib/tsserver.js';
  const add = (pid, argv, cwd, rss) => {
    const dir = path.join(proc, String(pid));
    fs.mkdirSync(dir, { recursive: true });
    if (argv) fs.writeFileSync(path.join(dir, 'cmdline'), `${argv.join('\0')}\0`);
    if (rss !== undefined)
      fs.writeFileSync(path.join(dir, 'status'), `Name:\tnode\nVmRSS:\t  ${rss} kB\n`);
    if (cwd) fs.symlinkSync(cwd, path.join(dir, 'cwd'));
  };

  // 100: a server in a worktree that is gone. 101: one in a worktree that is
  // there. 102: a server whose path the kernel marked deleted. 103: not a
  // server at all. 104: a server with no cmdline, as one that just died.
  add(100, [node, server], path.join(goneParent, 'w1000', 'client'), 255272);
  add(101, [node, server], live, 130000);
  add(102, [node, server], `${path.join(goneParent, 'w1002', 'client')} (deleted)`, 90000);
  add(103, [node, '/opt/data/cache/scratch/w144/tools/reapstale.mjs', '--json'], live, 20000);
  add(104, null, live, 30000);
  return { root, proc, live };
}

test('scan: a fixture proc tree reports the stale servers and only those', (t) => {
  const { root, proc } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = scan(proc);
  assert.equal(result.scanned, 5);
  assert.equal(result.servers, 3);
  assert.deepEqual(
    result.stale.map((hit) => [hit.pid, hit.rssKb, hit.reason]),
    [
      [100, 255272, 'cwd-gone'],
      [102, 90000, 'cwd-deleted'],
    ],
  );
  assert.equal(result.stale[0].cwd, path.join(root, 'gone', 'w1000', 'client'));
});

test('scan: a live server is not reported however many are stale beside it', (t) => {
  const { root, proc, live } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const result = scan(proc);
  assert.equal(
    result.stale.some((hit) => hit.pid === 101),
    false,
  );
  assert.equal(fs.existsSync(live), true);
});

test('cli: report-only against a fixture prints the pid, the size and the path', (t) => {
  const { root, proc } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const out = execFileSync(process.execPath, [tool, '--proc', proc], { encoding: 'utf8' });
  const lines = out.trim().split('\n');
  assert.match(lines[0], /^100\t249\.3 MB\t.*gone\/w1000\/client\tcwd-gone$/);
  assert.match(lines[1], /^102\t87\.9 MB\t.*gone\/w1002\/client\tcwd-deleted$/);
  assert.match(lines[2], /^reapstale: 5 processes, 3 language servers, 2 stale \(337\.2 MB\)$/);
  assert.equal(lines.length, 3);
});

test('cli: nothing is signalled against a fixture, --kill is refused', (t) => {
  const { root, proc } = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.throws(
    () =>
      execFileSync(process.execPath, [tool, '--proc', proc, '--kill'], {
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    (err) => {
      assert.equal(err.status, 2);
      assert.match(String(err.stderr), /--kill needs the real \/proc/);
      return true;
    },
  );
});

test('cli: an unknown argument is a usage error, not a sweep', () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, [tool, '--reap-everything'], {
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    (err) => {
      assert.equal(err.status, 2);
      assert.match(String(err.stderr), /unknown argument/);
      return true;
    },
  );
});
