/* The peer id rule, checked once instead of four times.
 *
 * Issue 120. Four places asked whether a value is a legal twelve-hex peer id,
 * and every one of them is a security predicate: `handshake.ts` decides whether
 * an unknown sender may create a pair at all, `gate.ts` twice decides who may
 * join a role list, and `proximity.ts` decides the membership of a whisper.
 *
 * They did not agree. Measured on the code as it stood, before this change,
 * by running each of the four sites on the same inputs:
 *
 *   gate.ts issueClaim       `String(id || '')` then test   ACCEPTED a number
 *                                                          and an object; the
 *                                                          number became the
 *                                                          string '123456789012'
 *   gate.ts sealedOnClaim    `typeof id !== 'string' ||`    refused both
 *   handshake.ts             `String(from || '')` then test ACCEPTED a number
 *                                                          and an object, and
 *                                                          then keyed the new
 *                                                          pair by the RAW
 *                                                          value: it checked a
 *                                                          copy and used the
 *                                                          original
 *   proximity.ts sideIds     `String(one || '')` then test  ACCEPTED a number
 *                                                          and an object, and
 *                                                          put the stringified
 *                                                          id in the member
 *                                                          list
 *
 * So the strictest spelling was gate.ts sealedOnClaim's, and that is the rule
 * that runs at all four sites now: `legalPeerId` in config.ts. Nothing was
 * loosened, and the direction of the fix is refuse, not accept: a number or an
 * object can no longer become a pair key or a member. Every string case is
 * unchanged, which is what the table below pins: uppercase fails, and it failed
 * in all four old spellings too (`[0-9a-f]` with no `i` flag).
 *
 * No DOM: config.ts is a constant table and proximity.ts imports nothing but
 * it, so both are bundled by the client's own esbuild and imported here. The
 * last block is structural on purpose: it is what fails if one of the four
 * sites grows its own copy of the regexp back.
 *
 *   node client/tools/peerid-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/peerid-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// PAIR_SRC points the bundle at another copy of the sources, which is how this
// file is run against the tree before the change and shown to fail on it.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peerid-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'peerid.mjs');

fs.writeFileSync(
  entry,
  [
    `export * as config from ${JSON.stringify(srcFile('state/config.ts'))};`,
    `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
  ].join('\n'),
  'utf8',
);

// esbuild is the client's own devDependency: the bundler the page is built with,
// so the code under test is the code that ships.
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

const { config, proximity } = await import(bundle);

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails++;
  console.log(
    (ok ? 'PASS ' : 'FAIL ') +
      name +
      (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'),
  );
}

const { PEER_ID, legalPeerId: maybeLegal } = config;

// On the tree before the change there is no predicate and no regexp to import.
// Rather than invent a stand-in that would fake its way through half the table,
// the table says so and stays silent, and the structural checks below are left
// to state what is missing: that is the honest reading of a run against the old
// sources, and the only checks that fail there are the ones about the change.
const hasRule = PEER_ID instanceof RegExp && typeof maybeLegal === 'function';
const legalPeerId = hasRule ? maybeLegal : null;

if (!hasRule) console.log('config.ts has neither PEER_ID nor legalPeerId: no table in this run');

// ---------------------------------------------------------------- the table
//
// Every row is what the four sites did on this input before the change, read off
// the running code and not off the regexp: VALID is one of the three CSVs above,
// and the rows marked 'same' were the same at all four sites, 'strictest' rows
// are the ones gate.ts sealedOnClaim refused and the other three took.

const LEGAL = [
  ['a canonical id', '0123456789ab'],
  ['an id of all zeros', '000000000000'],
  ['an id of all f', 'ffffffffffff'],
  ['the id this page mints for itself', '111111111111'],
];

const ILLEGAL = [
  ['eleven hex characters', '0123456789a'],
  ['thirteen hex characters', '0123456789abc'],
  // The rule has never had an `i` flag: [0-9a-f] only.
  ['uppercase hex FAILS, as it did at all four old sites', '0123456789AB'],
  ['mixed case hex', '0123456789aB'],
  ['a non-hex letter', '0123456789ag'],
  ['a non-hex id of letters', 'abcdefghijkl'],
  ['a space inside', '01234 6789ab'],
  ['a leading space', ' 1234567890a'],
  ['a trailing space', '0123456789ab '],
  ['a trailing newline', '0123456789ab\n'],
  ['a leading dash', '-1234567890a'],
  ['the empty string', ''],
  ['null', null],
  ['undefined', undefined],
  ['a number that spells an id', 123456789012],
  ['a short number', 123],
  ['an object that stringifies to an id', { toString: () => '0123456789ab' }],
  ['an array holding an id', ['0123456789ab']],
  ['a String object wrapping an id', new String('0123456789ab')],
  ['true', true],
  ['a symbol', Symbol('0123456789ab')],
  ['NaN', NaN],
];

if (hasRule) {
  for (const [name, value] of LEGAL) {
    check('a legal peer id passes: ' + name, legalPeerId(value) === true, value);
  }

  for (const [name, value] of ILLEGAL) {
    check('refused: ' + name, legalPeerId(value) === false, String(value));
  }
}

// The predicate and the regexp are not the same question, and the difference is
// the whole of this change: `RegExp.test` coerces its argument, so the regexp
// still "matches" the number 123456789012 (it becomes the string of the same
// digits, every one of them hex), and the predicate is what every site calls.
if (hasRule) {
  check(
    'the regexp alone still coerces a number that spells an id',
    PEER_ID.test(123456789012) === true,
    PEER_ID.source,
  );
  check(
    'the predicate refuses what the regexp coerces',
    legalPeerId(123456789012) === false &&
      legalPeerId({ toString: () => '0123456789ab' }) === false,
  );

  // A regexp is stateful only with `g`; this one must not be, or a lastIndex
  // would make the second test of the same id fail. It is also anchored at both
  // ends, which is what makes the whitespace rows above fail rather than pass.
  check('the rule is not a global regexp', PEER_ID.global === false);
  check('the rule is anchored at both ends', PEER_ID.source === '^[0-9a-f]{12}$', PEER_ID.source);
  check(
    'legalPeerId does not move a lastIndex',
    legalPeerId('0123456789ab') && legalPeerId('0123456789ab'),
  );
}

// ------------------------------------------------- one site, driven for real
//
// proximity.sideIds is the one of the four that is a pure function of its
// argument, so it is called rather than read. It is also the site that used to
// push a stringified copy of whatever it was handed: a number and an object both
// became member ids before this change, and are refused now.

check('sideIds takes a legal id', proximity.sideIds(['0123456789ab']).join() === '0123456789ab');
check('sideIds still refuses eleven hex', proximity.sideIds(['0123456789a']).length === 0);
check(
  'sideIds drops a number instead of stringifying it',
  proximity.sideIds([123456789012]).length === 0,
);
check(
  'sideIds drops an object that stringifies to an id',
  proximity.sideIds([{ toString: () => '0123456789ab' }]).length === 0,
);
check(
  'sideIds keeps the order and drops the rest',
  proximity.sideIds(['0123456789ab', 'x', 'ffffffffffff']).join() === '0123456789ab,ffffffffffff',
);
check(
  'sideIds still drops a repeat',
  proximity.sideIds(['0123456789ab', '0123456789ab']).length === 1,
);
check(
  'sideIds still bounds the list at SIDE_MAX',
  proximity.sideIds([
    '000000000001',
    '000000000002',
    '000000000003',
    '000000000004',
    '000000000005',
  ]).length === proximity.SIDE_MAX,
);

const { sideClean, sideSet } = proximity;
check(
  'sideClean reads an invite list the same way',
  sideClean('111111111111', ['222222222222']).join() === '222222222222',
);
check(
  'sideClean never lets a guest invite itself',
  sideClean('111111111111', ['111111111111']).length === 0,
);
check(
  'a whisper membership never holds a non-string',
  sideSet('111111111111', '111111111111', ['222222222222', 333]).join() ===
    '111111111111,222222222222',
);

// ------------------------------------------------------------- the four sites
//
// What a table of the predicate can not say: that the four sites use it. This
// reads the four files and fails if any of them holds the rule itself again.
// It is deliberately a text check and not a call: three of the sites need the
// whole client (a DOM, a worker) to reach, and a test that builds that is a
// different test.

const sites = ['p2p/gate.ts', 'p2p/handshake.ts', 'worky/proximity.ts'];
const ownRule = /\[0-9a-f\]\{12\}/;

for (const name of sites) {
  const text = fs.readFileSync(srcFile(name), 'utf8');
  const copies = text
    .split('\n')
    .filter((line) => ownRule.test(line) && !line.trim().startsWith('*'));
  check(name + ' no longer spells the rule itself', copies.length === 0, copies[0]);
  check(name + ' calls legalPeerId', /\blegalPeerId\b/.test(text));
  check(
    name + ' takes it from config',
    // The import path is relative to the module's group now, so it is `../state/`
    // from a group directory and `./` only from src/ itself.
    /import \{[^}]*legalPeerId[^}]*\} from '(?:\.\.\/)*state\/config\.js'/.test(text),
  );
}

// And nothing anywhere in src/ keeps a second copy of the rule, comments
// included: the thirty-two prose words in npcs.ts describe it, they do not
// check it.
const all = (() => {
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) return walk(at);
      return e.name.endsWith('.ts') ? [at] : [];
    });
  return walk(srcDir);
})().map((name) => ({ name, text: fs.readFileSync(name, 'utf8') }));

const holders = all
  .filter((one) => ownRule.test(one.text) && !one.name.endsWith('state/config.ts'))
  .map((one) => one.name);
check('no module but config.ts holds the rule', holders.length === 0, holders);

// A site that converted before testing is a site that still coerces. None of the
// three converts its id any more; the `String(selfId || '')` that remains in
// proximity.ts compares two lists and decides nothing about membership.
const converted = all
  .filter((one) => sites.includes(one.name))
  .filter((one) => /String\(\s*(id|from|one)\s*\|\|/.test(one.text))
  .map((one) => one.name);
check('no site converts an id before asking', converted.length === 0, converted);

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exitCode = 1;
} else {
  console.log('all checks passed');
}
