// Every browser suite in tools/e2e/, one after another, all of it reported.
//
//   node tools/e2e/run-all.js                 every suite below
//   node tools/e2e/run-all.js whisper world   only the suites whose name matches
//
// `make e2e-all` runs this. Each suite is its own child process, run one after
// another and not in parallel: every suite starts a real browser against one
// server and the box is shared, so overlapping two would report a timing
// failure that is the runner's fault. A failure does not stop the run — every
// suite runs, every failure is printed with the tail of its own output, and a
// one-line `SUITE / PASS-FAIL / duration` is printed for each — because a suite
// that hides the next one behind its own red costs one run per failure.
//
// The list is here and not discovered on disk: a suite in this folder that the
// list does not name is a suite nothing runs, which is exactly the fault this
// file exists to end. `suite-list` below fails the run when `ls` finds one.
//
// A suite passes when its output says so, by the same rule `verdictOf` in
// `client/tools/verdict.mjs` applies to the client suite: a nonzero exit is a
// failure, a `FAIL`/`not ok`/`✗` line is a failure, a `SKIP` with no pass word
// is a skip, and exit 0 with no pass word is a failure. The exit status alone
// is not enough: a suite that prints `FAIL` and exits 0 was counted green by
// that rule before this file read its output.
//
// The child core — own process group, timeout kill, output tail — is
// `./runner.js`, the same one `client/tools/run-tests.mjs` uses. Both runners
// print the same `summary:` line. A suite that times out (`E2E_TIMEOUT`
// seconds, default 900, which is over twice the slowest suite's measured run)
// is killed with its group and reported as a timeout, which is a
// failure like any other.
//
// `omni` is the one suite that needs a model on disk that this tree does not
// ship. It fails loud like everything else already: the page tells the guest
// the engine is not listed, and the suite's own checks go red. The runner says
// why in the table rather than letting a silent skip stand for a pass.
//
// env: PW (path to playwright-core), ROOMSBASE, OUTDIR, CHROME, plus anything
// the suites themselves read (`WORLD_ROOM`, `CLIPS`, ...). Passed through.
//
// The child core — own process group, timeout kill, output tail — is
// `./runner.js`, the same one `client/tools/run-tests.mjs` uses. Both runners
// print the same `summary:` line. A SIGTERM or SIGINT to this runner takes the
// running suite's group down with it.

'use strict';

const { readdirSync, mkdirSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { makeRunner, secs, tailOf, summaryLine, pad } = require('./runner');

const HERE = __dirname;

// SUITES is every browser suite, by the file that runs it. The order puts the
// short and the foundational ones first, so the table reads top to bottom as
// the page is built: one page, then two, then the media, then the features.
const SUITES = [
  ['smoke', 'smoke.js', 'a fresh page joins, chats, toggles devices'],
  ['budget', 'budget-e2e.js', 'the passphrase attempt budget survives a reload'],
  ['identity', 'identity-e2e.js', 'the identity survives a reload'],
  ['join', 'join-e2e.js', 'the homepage, one join, from every window size'],
  ['tabmute', 'tabmute-e2e.js', 'the microphone while the tab is hidden, and the return'],
  ['tabeffects', 'tabeffects-e2e.js', 'a hidden tab keeps the drawn track and never hands over the camera'],
  ['zz-stub', 'zz-stub-e2e.js', 'stub'],
  ['water', 'water-e2e.js', 'the meter over the map counts from the join'],
  ['browser', 'browser-e2e.js', 'two users, one room: tiles, media frames, mute, stats'],
  ['mixed-browser', 'mixed-browser-e2e.js', 'one room joined from two engines'],
  ['quartet', 'quartet-e2e.js', 'four guests, six links'],
  ['relay-quartet', 'relay-quartet-e2e.js', 'four guests, every link relayed'],
  ['relay-nodev', 'relay-nodev-e2e.js', 'a machine with no camera and no microphone'],
  ['join-race', 'join-race-e2e.js', 'the join/boot race, varied timing'],
  ['presence-box', 'presence-box-e2e.js', 'the presence line keeps its box'],
  ['pos-rate', 'pos-rate-e2e.js', 'how often a remote avatar is drawn moving'],
  ['screen', 'screen-e2e.js', 'screen share'],
  ['hand', 'hand-e2e.js', 'raised hands'],
  ['deafen', 'deafen-e2e.js', 'deafen closes the microphone and every picture'],
  ['freeze-late', 'freeze-late-e2e.js', 'a freeze frame reaches a late joiner'],
  ['mobile', 'mobile-e2e.js', 'the page fits a phone and a finger can use it'],
  ['whisper', 'whisper-e2e.js', 'a private side conversation a third guest never sees'],
  ['sealed', 'pq-browser-e2e.js', 'the sealed handshake and the media through it'],
  ['pq-mesh', 'pq-mesh-e2e.js', 'a third guest, unsigned and unpinned keys refused'],
  ['pq-file', 'pq-file-e2e.js', 'sealed file transfer'],
  ['gate', 'gate-e2e.js', 'the passphrase changed mid call, and the role root'],
  ['wam', 'wam-e2e.js', 'a .wam world is drawn'],
  ['world', 'world-e2e.js', 'the world contract, case by case'],
  ['maps', 'map-e2e.js', 'the map behaviours a ported map relies on'],
  ['door', 'door-e2e.js', 'a door carries a guest'],
  ['follow', 'follow-e2e.js', 'a tap follows a guest, and a second tap lets them go'],
  ['megaphone', 'megaphone-e2e.js', 'the podium is a place: the room hears the stage'],
  ['floor', 'floor-e2e.js', 'the host gives a raised hand the floor'],
  ['callroom', 'callroom-e2e.js', 'a call room is a grid, and a mid-call guest appears'],
  ['omni', 'omni-e2e.js', 'multilingual transcription through the fake microphone'],
];

// NOT_A_SUITE is every other file in this folder, which the runner does not run
// and which suiteCoverage must still see: a helper, a shared expectation, a
// screenshot tool, or the child core both runners share. Naming them here is
// what lets a new `*-e2e.js` on disk fail the run instead of being silently
// unrun.
const NOT_A_SUITE = new Set([
  'run-all.js',
  'runner.js',
  'expected-404.js',
  'browser-kit.js',
  'shots.js',
  'wsjoin.py',
]);

const OUT = process.env.OUTDIR || '';
const TIMEOUT = Number(process.env.E2E_TIMEOUT || 900) * 1000;
// The last lines of a failed suite are the useful ones: these print a PASS line
// per check, so the end of the run is where its red is.
const TAIL = 40;

// suiteCoverage fails when a suite file is on disk that SUITES does not name, so
// the list above cannot fall behind the folder.
function suiteCoverage() {
  const seen = new Set(SUITES.map((one) => one[1]));
  const loose = [];
  for (const name of readdirSync(HERE)) {
    if (!name.endsWith('.js') && !name.endsWith('.py')) continue;
    if (NOT_A_SUITE.has(name) || seen.has(name)) continue;
    loose.push(name);
  }
  return loose;
}

// verdictOf reads one finished suite: what it said, not only how it exited.
// The one copy of the rule is `client/tools/verdict.mjs`; it is loaded here at
// start-up so the two runners cannot disagree about what a pass is.
let verdictOf = null;
async function loadVerdict() {
  const mod = await import(pathToFileURL(resolve(HERE, '..', '..', 'client', 'tools', 'verdict.mjs')).href);
  verdictOf = mod.verdictOf;
}

// run starts one suite. The child core is `./runner.js`: its own process group
// (detached), the timeout kill of the whole group, and the tail of its output.
// `client/tools/run-tests.mjs` runs its scripts through the same core.
const runner = makeRunner({
  name: 'run-all',
  cwd: dirname(HERE),
  limit: 200000,
  timeout: TIMEOUT,
  killWait: 5000,
  envOf: () => ({ ...process.env, PW: process.env.PW || '' }),
  // Each suite is given by its file name; it runs from this folder by its path.
  create: (file) => ({ cmd: process.execPath, args: [join(HERE, file)] }),
});

// A runner that is told to stop stops its suite too: the group gets the same
// signal, and this process exits the way the shell expects for 143/130.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    runner.stop(sig);
    process.exit(128 + (sig === 'SIGINT' ? 2 : 15));
  });
}

// resultLine is the suite's own last word, if it printed one, so the table
// carries the suite's own sentence and not only its exit status.
function resultLine(out) {
  const lines = out.split('\n').map((one) => one.trim());
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^RESULT:|^SUMMARY /.test(lines[i])) return lines[i];
  }
  const failedLine = [...lines].reverse().find((one) => /^FAIL /.test(one));
  return failedLine || '';
}

const tail = (out) => tailOf(out, TAIL);

(async () => {
  await loadVerdict();
  const loose = suiteCoverage();
  if (loose.length) {
    for (const name of loose) console.log('FAIL  ' + name + ' is a suite the runner does not name');
  }

  const want = process.argv.slice(2);
  let picked = SUITES;
  if (want.length) {
    picked = SUITES.filter(([name, file]) => want.some((w) => name === w || file === w || file === w + '.js'));
    const missing = want.filter((w) => !picked.some(([name, file]) => name === w || file === w || file === w + '.js'));
    if (missing.length) {
      for (const name of missing) console.log('FAIL  no suite named ' + name);
      console.log('suites: ' + SUITES.map(([name]) => name).join(' '));
      process.exit(2);
    }
  }

  const rows = [];
  for (const [name, file, says] of picked) {
    process.stdout.write('running ' + name + ' (' + file + ') ... ');
    const r = await runner.run(file);
    const verdict = verdictOf({ code: r.code, out: r.out });
    const ok = verdict === 'ok';
    const skip = verdict === 'skip';
    rows.push({ name, file, says, ok, skip, ms: r.ms, result: resultLine(r.out), code: r.code });
    console.log(
      ok
        ? 'PASS ' + secs(r.ms)
        : skip
          ? 'SKIP ' + secs(r.ms)
          : 'FAIL ' + secs(r.ms) + (r.code === 'timeout' ? ' (timed out)' : ' (exit ' + r.code + ', ' + verdict + ')'),
    );
    // A failed suite's own tail is printed now, beside the line, so a reader
    // scrolling the run sees why it was red without waiting for the table.
    if (!ok) {
      console.log('--- ' + name + ' tail ---');
      console.log(tailOf(r.out));
      console.log('--- end ' + name + ' ---');
    }
    if (OUT) {
      try {
        mkdirSync(OUT, { recursive: true });
        writeFileSync(join(OUT, 'e2e-' + name + '.log'), r.out);
      } catch (_) {
        /* a log is a convenience, never a failure */
      }
    }
  }

  // The table: one line per suite, in the order they ran, then the totals.
  console.log('');
  const nameW = Math.max(4, ...rows.map((r) => r.name.length));
  const durW = 7;
  console.log(pad('SUITE', nameW) + '  ' + pad('RESULT', 6) + '  ' + pad('TIME', durW) + '  WHY');
  for (const r of rows) {
    console.log(
      pad(r.name, nameW) +
        '  ' +
        pad(r.ok ? 'PASS' : r.skip ? 'SKIP' : 'FAIL', 6) +
        '  ' +
        pad(secs(r.ms), durW) +
        '  ' +
        (r.result || (r.ok ? '' : r.skip ? 'no pass word; skipped' : 'no pass word; exit ' + r.code)),
    );
  }
  const bad = rows.filter((r) => !r.ok && !r.skip);
  const skipped = rows.filter((r) => r.skip);
  console.log('');
  console.log(
    summaryLine({
      passed: rows.length - bad.length - skipped.length,
      skipped: skipped.length,
      failed: bad.length,
      total: rows.length,
      ms: runner.totalMs(),
    }) +
      (bad.length ? '; failed: ' + bad.map((r) => r.name).join(' ') : '') +
      (skipped.length ? '; skipped: ' + skipped.map((r) => r.name).join(' ') : '') +
      (loose.length ? '; unrun on disk: ' + loose.join(' ') : ''),
  );
  process.exit(bad.length || loose.length ? 1 : 0);
})().catch((err) => {
  console.log('FAIL  runner: ' + (err && err.stack ? err.stack : err));
  process.exit(2);
});
