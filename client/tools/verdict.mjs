// The problems of one test script, as the runner sees them.
//
// The runner's one job used to be `result.code !== 0`, so a script that printed
// `FAIL` and exited 0, or printed nothing at all, was counted `ok`. Two of this
// tree's suites went green that way for months. The rule here is the opposite:
// a script has to say that it passed, and anything it says about failing wins.
//
// The words are the three the suites already use — `RESULT: PASS`,
// `all checks passed`, and node's TAP `# pass N` — plus the clock's own
// `N checks passed`. A script that prints none of them did not prove anything,
// however it exited.
//
// A few scanners in this tree state their result in their own words instead
// (`every ratchet holds`, `export convention holds`, `the groups only import
// downwards`). Those are read too, because the alternative is rewriting a
// sentence that already says what it means — and a suite is free to name what it
// checked, so the checks word is not anchored to one spelling.
const PASS_WORDS = [
  /^RESULT:\s*PASS\b/m,
  /^all [a-z ]*checks? passed\b/m,
  /^\d+ checks? passed\b/m,
  /^# pass \d+/m,
  /every ratchet holds\b/m,
  /export convention holds\b/m,
  /groups only import downwards\b/m,
  /^\w+ ok:/m,
];

// FAIL_WORDS are the ways a suite says a check failed. `FAIL` at the start of a
// line is the pair-harness shape, `✗` the runner's own, `not ok` TAP's.
const FAIL_WORDS = [/^RESULT:\s*FAIL\b/m, /^FAIL\b/m, /^\s*✗/m, /^not ok \d+/m];

// skipWords is the suite saying it had nothing to measure. It is matched
// case-insensitively and anywhere on the line, because a suite that skips must
// not be able to reach the ok column by spelling it `skip:`.
const SKIP_WORDS = /^\s*SKIP\b/im;

// verdictOf reads one finished script: what it said, not only how it exited.
//
//   'fail'  it said a check failed, or it exited non-zero, or it said nothing
//   'skip'  it said SKIP and nothing failed
//   'ok'    it said PASS and nothing failed
//
// A non-zero exit is always a failure, so a crash is never read as a skip. The
// order matters: fail first, then skip, then the terminal word.
function verdictOf(result) {
  const out = String(result.out || '');
  if (result.code !== 0) return 'fail';
  if (FAIL_WORDS.some((re) => re.test(out))) return 'fail';
  const said = PASS_WORDS.some((re) => re.test(out));
  if (SKIP_WORDS.test(out)) return said ? 'ok' : 'skip';
  return said ? 'ok' : 'fail';
}

export { verdictOf };
