// The client's test suite is exactly the scripts `test:list` names.
//
// `client/tools/run-tests.mjs` runs the parts of `scripts["test:list"]` in
// package.json, so that string is the whole suite: a new `tools/*-test.mjs` that
// nobody adds to it is a test that never runs, and nothing else in the tree says
// so. This tool is the guard. It lists the `*-test.mjs` files beside it, reads
// the list from package.json the same way the runner does (split on `&&`), and
// fails on a file that is not named and on a named script that is not there.
//
//   npm test                     (a member of test:list, so it guards the run)
//
// A file that is deliberately not part of the suite belongs in NOT_A_TEST below
// with the reason, the same trade UNHANDLED makes in protocol-wire-test.mjs:
// an exception is named here, and deleting the file makes this fail so the
// exception cannot outlive it.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');

// `*-test.mjs` files in tools/ that are not suite members, with the reason.
const NOT_A_TEST = {
  // This file proves a gap, so it is red by design: the floor is one page's
  // state and reaches no other page. It leaves the suite when the gap closes:
  // the spec is reports/floor-wire-spec.md (queue row, floor over the wire).
  'floor-wire-test.mjs': 'red on purpose: it proves a gap until the floor is wired',
  // Its scenario can not be reached: after a hello this page is the responder,
  // and a responder never calls its own `idKey.sign`, so the restart the file
  // waits for never starts and every check measures a handshake that never
  // paused. The guard this row wanted is on `main` already (`handshake.ts:539`).
  'sealed-signed-test.mjs': 'its restart never starts: the responder signs nothing',
};

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

const pkg = JSON.parse(readFileSync(join(clientDir, 'package.json'), 'utf8'));
const raw = pkg.scripts && pkg.scripts['test:list'];
if (typeof raw !== 'string' || !raw.trim()) {
  console.log('FAIL package.json has no scripts["test:list"] to compare the suite against');
  process.exit(1);
}

// The same split run-tests.mjs makes, so the guard and the runner agree on what
// a member is.
const parts = raw
  .split(/\s*&&\s*/)
  .map((s) => s.trim())
  .filter(Boolean);

// A part is `node tools/<name>` (possibly with arguments); anything else is run
// as a shell command by the runner and names no script here.
const listed = new Set();
const unreadable = [];
for (const part of parts) {
  const m = /^node\s+(?:\.\/)?tools\/([^\s]+)/.exec(part);
  if (m) listed.add(m[1]);
  // A missing test file must not hide inside a part this reader cannot name:
  // `node <something>` that is neither a tools/ script nor node's own bin is a
  // shape this guard does not understand.
  else if (/^node\s+/.test(part) && !/^node\s+(?:-\S+\s+)*$/.test(part)) unreadable.push(part);
}

const onDisk = readdirSync(here)
  .filter((n) => n.endsWith('-test.mjs'))
  .sort();

const unlisted = onDisk.filter((n) => !listed.has(n) && !(n in NOT_A_TEST));
check(
  'every client/tools/*-test.mjs is in test:list, or a named exception',
  unlisted.length === 0,
  {
    unlisted,
    listed: listed.size,
    onDisk: onDisk.length,
  },
);

// The other way: a member whose file is gone is a part the runner reports as a
// failure at run time; this says so before the run, by name.
const missingFiles = [...listed].filter((n) => n.endsWith('.mjs') && !existsSync(join(here, n)));
check('every script test:list names is a file that exists', missingFiles.length === 0, {
  missing: missingFiles,
});

// An exception has to stay a live one: the file is there, and it is still not
// listed. A resolved exception is deleted in the change that resolves it.
const staleExceptions = Object.keys(NOT_A_TEST).filter((n) => !onDisk.includes(n) || listed.has(n));
check('no NOT_A_TEST exception is stale', staleExceptions.length === 0, { stale: staleExceptions });

// The reader's guard: an empty read of either side fails here rather than
// passing because there was nothing to compare, and a part this file cannot
// name is reported instead of silently skipped.
check('the suite was read (not an empty read)', listed.size >= 50 && onDisk.length >= 50, {
  listed: listed.size,
  onDisk: onDisk.length,
});
check('every node part names a tools/ script', unreadable.length === 0, { unreadable });

// The guard on the guard: this file is a member of the list it checks, so it
// has to pass its own two checks. A comment-only stub reads an empty set.
check('this guard is in test:list and reads itself',
  listed.has('suite-list-test.mjs') && onDisk.includes('suite-list-test.mjs'),
  { listed: listed.has('suite-list-test.mjs'), onDisk: onDisk.includes('suite-list-test.mjs') },
);

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
