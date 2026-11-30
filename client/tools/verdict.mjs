// The problems of one test script, as the runner sees them.
//
// The runner's one job used to be `result.code !== 0`, so a script that printed
// `FAIL` and exited 0, or printed nothing at all, was counted `ok`. Two of this
// tree's suites went green that way for months. The rule here is the opposite:
// a script has to say that it passed, and anything it says about failing wins.
//
// The words are the two terminal tokens the suites end with — `RESULT: PASS`
// and `all checks passed` — plus three that a few scanners use in place of
// them: node's TAP `# pass N`, the clock's `N checks passed`, and the closing
// line of the layering, exports and groups scans (`every ratchet holds`,
// `export convention holds`, `groups only import downwards`). A script that
// prints none of them did not prove anything, however it exited.
//
// A terminal token must be the last line that carries a verdict. A token in the
// middle of a run is not a verdict: a script that says `RESULT: PASS` and then
// dies proves nothing. node:test prints its `# tests N` counters after the
// script's own last line, so a token directly above them counts. The scan
// closings are read anywhere: `exports-test.mjs` and `groups-test.mjs` print
// one and then `process.exit`.
const TERMINAL_WORDS = [
  // A token may carry a note after it: `RESULT: PASS (client/tools/x.mjs)`.
  /^RESULT:\s*PASS\b/,
  /^all [a-z ]*checks? passed\b/,
  /^\d+ checks? passed\b/,
  /^(?:# pass \d+|ℹ pass \d+|1\.\.\d+)\s*$/,
];

const SCAN_CLOSINGS = [
  /^every ratchet holds\b/,
  /^export convention holds\b/,
  /^the? groups? only import downwards\b/,
];

// NOT_A_VERDICT is the shape of a line that carries no verdict, so a terminal
// token above it still counts. It is checked first: TAP's counters, node:test's
// channel labels and its plan line are not a result.
// NOT_A_VERDICT is the shape of a line that carries no verdict, so a terminal
// token above it still counts. It is checked first: TAP's counters, node:test's
// channel labels and its plan line are not a result, and neither are TAP's own
// `...` and `---` structure lines, which a verbose run prints after every
// subtest and after the counters.
const NOT_A_VERDICT =
  /^(?:# (?:tests|pass|fail|cancelled|skipped|todo|suites|duration_ms)\b|ℹ\s|1\.\.\d+\s*$|\[(?:stderr|stdout)\]|\[exit code [^\]]*\]|(?:\.\.\.|---)\s*$|(?:duration_ms|type):)/;

// terminalSaid is true when a terminal token is the last line that carries a
// verdict, or when a scan closing stands anywhere in the tail.
function terminalSaid(out) {
  const lines = String(out || '')
    .split('\n')
    .map((l) => l.trim());
  let i = lines.length - 1;
  while (i >= 0 && !lines[i]) i--;
  if (i < 0) return false;
  const isToken = (line) => TERMINAL_WORDS.some((re) => re.test(line));
  const isClosing = (line) => SCAN_CLOSINGS.some((re) => re.test(line));
  if (isToken(lines[i])) return true;
  if (isClosing(lines[i])) return true;
  const earlier = lines.slice(0, i + 1).join('\n');
  if (SCAN_CLOSINGS.some((re) => re.test(earlier))) return true;
  // TAP counters run to the end: skip them, and a token above them still counts.
  // A line that is both a counter and a token (`# pass N`) is a verdict, so the
  // walk stops on it before it treats it as noise.
  if (!NOT_A_VERDICT.test(lines[i]) || isToken(lines[i])) return isToken(lines[i]) || isClosing(lines[i]);
  let j = i;
  while (j >= 0 && (!lines[j] || (NOT_A_VERDICT.test(lines[j]) && !isToken(lines[j])))) j--;
  if (j < 0) return false;
  return isToken(lines[j]) || isClosing(lines[j]);
}

// FAIL_WORDS are the ways a suite says a check failed. `FAIL` at the start of a
// line is the pair-harness shape, `✗` the runner's own, `✖` node:test's, `not
// ok` TAP's. The `>` line is node:test's error marker, and `ℹ fail N` its
// counter.
const FAIL_WORDS = [
  /^RESULT:\s*FAIL\b/m,
  /^FAIL\b/m,
  /^\s*✗/m,
  /^\s*✖/m,
  /^not ok \d+/m,
  /^\s*>\s/m,
  /^ℹ fail [1-9]/m,
];

// skipWords is the suite saying it had nothing to measure. It is matched
// case-insensitively and anywhere on the line, because a suite that skips must
// not be able to reach the ok column by spelling it `skip:`. A bare `skip:` and
// a bare `skip` both count: the suffixed spelling is what the old runner missed.
const SKIP_WORDS = /^\s*SKIP\b/im;

// lastLine is the last non-blank line of `out`, cut to 80 characters. The runner
// prints it beside a failure, so the reader can see the word the script ended
// with instead of guessing from an exit code.
function lastLine(result) {
  const lines = String(result.out || '')
    .replace(/\s+$/, '')
    .split('\n')
    .filter((l) => l.trim());
  if (!lines.length) return '';
  const line = lines[lines.length - 1].trim();
  return line.length > 80 ? line.slice(0, 77) + '…' : line;
}

// verdictOf reads one finished script: what it said, not only how it exited.
//
//   'fail'  it said a check failed, or it exited non-zero, or its last word was
//           not a terminal pass token
//   'skip'  it said SKIP, and its last word was not a terminal pass token
//   'ok'    its last word was a terminal pass token, and nothing failed
//
// A non-zero exit is always a failure, so a crash is never read as a skip. The
// order matters: fail first, then skip, then the terminal word.
function verdictOf(result) {
  const out = String(result.out || '');
  if (result.code !== 0) return 'fail';
  if (FAIL_WORDS.some((re) => re.test(out))) return 'fail';
  const said = terminalSaid(out);
  if (SKIP_WORDS.test(out)) return said ? 'ok' : 'skip';
  return said ? 'ok' : 'fail';
}

export { verdictOf, lastLine };
