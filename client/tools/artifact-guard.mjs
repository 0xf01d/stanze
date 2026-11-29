/* One guard for the generated, gitignored artifacts, and one sentence for the
 * tree that has none of them.
 *
 * static/app.js, static/pq.wasm, static/fe.wasm, static/fe.q8, static/fe.tier
 * and packed/static.tgz are made by ./build.sh and never committed (build.sh:
 * "git cannot merge a binary"). A fresh clone therefore has none of them, which
 * is the normal case and not a fault of the tree.
 *
 * Whichever a suite does about it, the sentence a fresh clone reads is this one,
 * so every suite says the same thing and names the one target that helps:
 *
 *   skip: no static/pq.wasm in this tree; run ./build.sh wasm to enable this test
 *
 * Which is why the target is looked up per artifact: a reader is never sent to
 * build five files to run one test. curtain-fallback-test, identity-bundle-test,
 * seal-burst-test and identity-reload-test print this sentence already; this
 * module is that sentence in one place, so a suite added later says it without
 * retyping it - and a suite that can still prove half itself (as
 * gate-async-test does) proves that half and marks the rest with skipped(),
 * which is a gap named and not a pass and not a failure.
 */
'use strict';

import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Every artifact ./build.sh makes, by the target that makes it.
export const ARTIFACTS = {
  'static/pq.wasm': 'wasm',
  'static/app.js': 'artifacts',
  'static/fe.wasm': 'artifacts',
  'static/fe.q8': 'artifacts',
  'static/fe.tier': 'artifacts',
  'packed/static.tgz': 'artifacts',
};

const target = (name) => ARTIFACTS[name] || 'artifacts';

// Path of an artifact in this checkout, and whether it has been built.
export const artifactPath = (rootDir, name) => join(rootDir, name);
export const present = (path) => existsSync(path);

// What is missing, where it comes from, and what it costs: the whole message.
export function skipNote(name) {
  return (
    'skip: no ' + name + ' in this tree; run ./build.sh ' + target(name) + ' to enable this test'
  );
}

// A check the artifact would have decided: printed by name, counted as neither a
// pass nor a failure. Silence would read as coverage.
export function skipped(name, why) {
  console.log('SKIP  ' + name + (why === undefined ? '' : '  [' + JSON.stringify(why) + ']'));
}
