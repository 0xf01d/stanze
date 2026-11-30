/* What the runner reads out of a finished script.
 *
 * The runner counted a script `ok` when it exited 0. Two suites printed no
 * check at all and were counted green through that rule, and one printed a
 * `FAIL` line and was counted green with it. This pins the reading instead:
 * a script says it passed, or it has not.
 *
 *   node client/tools/verdict-test.mjs
 */
import { verdictOf } from './verdict.mjs';

let fails = 0;
function check(name, got, want) {
  const ok = got === want;
  if (!ok) fails++;
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  [got ' + got + ', want ' + want + ']'));
}

const run = (code, out) => verdictOf({ code, out });

// ---- a script that proved something
check('a RESULT: PASS is a pass', run(0, 'PASS  a\nRESULT: PASS\n'), 'ok');
check('all checks passed is a pass', run(0, 'PASS  a\nall checks passed\n'), 'ok');
check('node TAP is a pass', run(0, 'ok 1 - a\nRESULT: PASS\n1..1\n# tests 1\n# pass 1\n# fail 0\n# duration_ms 3.1\n'), 'ok');
check('a node:test spec tail is a pass', run(0, '✔ a\nRESULT: PASS\nℹ tests 2\nℹ pass 2\nℹ duration_ms 9.5\n'), 'ok');
check('a node:test spec tail with a failure is a failure', run(0, '✔ a\nRESULT: PASS\n✖ the rule\nℹ pass 1\nℹ fail 1\n'), 'fail');
check('the clock suite wording is a pass', run(0, '12 checks passed\n'), 'ok');
check('a suite may name what it checked', run(0, 'all floor checks passed\n'), 'ok');
check('a named pass is not a pass', run(0, 'all the things went fine\n'), 'fail');
check('the layering scan says so in its own words', run(0, 'PASS no function body is repeated\n  every ratchet holds\n'), 'ok');
check('the exports scan says so in its own words', run(0, 'PASS the allowlist\n  export convention holds (18 allowed seams)\n'), 'ok');
check('the groups scan says so in its own words', run(0, 'groups: base 2, p2p 12\n  the groups only import downwards\n'), 'ok');
check('a word that is not one of the pass words is a failure', run(0, 'some words\n'), 'fail');

// ---- the ways it used to lie
check('a FAIL line with exit 0 is a failure', run(0, 'PASS  a\nFAIL  b\nRESULT: FAIL\n'), 'fail');
check('a bare FAIL line is a failure', run(0, 'PASS  a\nFAIL  b\n'), 'fail');
check('printing nothing is a failure', run(0, ''), 'fail');
check('comment-only output is a failure', run(0, '// nothing to do\n'), 'fail');
check('TAP not ok is a failure', run(0, 'ok 1 x\nnot ok 2 y\n'), 'fail');
check('a crash is a failure even if it said PASS first', run(1, 'RESULT: PASS\n'), 'fail');

// ---- the skip, in either spelling, which used to reach the ok column
check('an uppercase SKIP is a skip', run(0, 'SKIP  no fixture\n'), 'skip');
check('a lowercase skip: is a skip', run(0, 'skip: no wasm\n'), 'skip');
check('an indented SKIP is a skip', run(0, '  SKIP  no fixture\n'), 'skip');
check('a skip that also says PASS is a pass', run(0, 'SKIP  no wasm\nPASS  the rule\nall checks passed\n'), 'ok');

// ---- the token in the middle of a run is not a verdict (runner-test drives the
// runner itself over one stub per silent-pass mode; this pins the reading)
check('a RESULT: PASS and then more output is a failure', run(0, 'RESULT: PASS\nPASS  b\n'), 'fail');
check('a RESULT: PASS and then a crash line is a failure', run(0, 'RESULT: PASS\nthe script throws\n'), 'fail');
check('a RESULT: PASS above node:test counters is a pass', run(0, 'RESULT: PASS\n# tests 2\n# pass 2\n'), 'ok');

// ---- node:test's own failure marker, which the runner did not read
check('node:test error marker is a failure', run(0, '▶ the rule\n  ✖ 1/1\n    > the rule\n'), 'fail');
check('a skip with a FAIL line is a failure', run(0, 'SKIP  no wasm\nFAIL  a rule\n'), 'fail');

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
