/* One rate window, one set of edges.
 *
 * `util.ts rateWindow` is the only rate limiter the scripting surface has: the
 * event channel and the state channel both spend from it, and the two copies it
 * replaced had already drifted apart in their own arity (`allow(start, count,
 * now)` against `allow(start, count, limit, now)`). A limiter that disagrees
 * with itself about its arguments is the one a call site bypasses by accident,
 * so the edges are pinned here rather than inferred from the suites that happen
 * to write at a rate.
 *
 * What is pinned is the contract, not a number: exactly `limit` calls pass in
 * one window and the next is refused, the window turns over 1000 ms after its
 * first call and not one millisecond earlier, a refused call never moves the
 * window's start, and a count that is not a finite non-negative number can not
 * spend a slot at all.
 *
 *   node client/tools/ratewindow-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const entry = path.join(clientDir, 'src/state/util.ts');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ratewindow-'));
const bundle = path.join(dir, 'util.mjs');

// esbuild is the client's own devDependency: the function under test is the one
// that ships, bundled by the bundler the page is built with.
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

const { rateWindow } = await import(pathToFileURL(bundle).href);

// A window as a caller holds it: one `{ start, count }` object, reassigned from
// each answer. Every check below drives the function the way a caller does.
const fresh = () => ({ start: 0, count: 0 });

test('exactly `limit` calls pass in one window and the next is refused', () => {
  const limit = 7;
  let win = fresh();
  for (let i = 0; i < limit; i++) {
    const gate = rateWindow(win.start, win.count, limit, 500);
    win = gate;
    assert.equal(gate.ok, true, 'call ' + (i + 1) + ' of ' + limit + ' was refused');
  }
  const over = rateWindow(win.start, win.count, limit, 500);
  assert.equal(over.ok, false, 'call ' + (limit + 1) + ' was allowed');
  win = over;
  // A refused call is still refused: the window does not grow a slot by being
  // asked again.
  assert.equal(rateWindow(win.start, win.count, limit, 500).ok, false);
});

test('one call is the smallest window that exists: limit 1 passes once', () => {
  const first = rateWindow(0, 0, 1, 100);
  assert.equal(first.ok, true);
  assert.equal(rateWindow(first.start, first.count, 1, 100).ok, false);
});

test('the window turns over 1000 ms after its first call', () => {
  const limit = 3;
  let win = fresh();
  for (let i = 0; i < limit; i++) win = rateWindow(win.start, win.count, limit, 1000);
  // One millisecond short: still the same window, still spent.
  assert.equal(rateWindow(win.start, win.count, limit, 1999).ok, false);
  // Exactly at the boundary: a new window, and it starts here.
  const next = rateWindow(win.start, win.count, limit, 2000);
  assert.equal(next.ok, true);
  assert.equal(next.start, 2000);
  assert.equal(next.count, 1);
});

test('a refused call does not move the window it was refused in', () => {
  const spent = rateWindow(0, 0, 1, 0);
  const refused = rateWindow(spent.start, spent.count, 1, 400);
  assert.equal(refused.ok, false);
  assert.equal(refused.start, 0, 'a refusal restarted the window');
});

test('a count that is not a finite, non-negative number can not pass', () => {
  for (const count of [NaN, Infinity, -Infinity, -1]) {
    const gate = rateWindow(0, count, 10, 0);
    assert.equal(gate.ok, false, 'count ' + String(count) + ' was allowed');
  }
});

test('the count is carried forward so a caller never copies it back by hand', () => {
  let win = fresh();
  const seen = [];
  for (let i = 0; i < 4; i++) {
    win = rateWindow(win.start, win.count, 10, 0);
    seen.push(win.count);
  }
  assert.deepEqual(seen, [1, 2, 3, 4]);
});
