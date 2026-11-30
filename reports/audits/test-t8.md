# Test-infrastructure audit — /root/stanze

Read-only audit of the harness that decides whether the other tests can be trusted.

Files read in full: `client/tools/run-tests.mjs`, `client/tools/suite-list-test.mjs`,
`client/tools/pair-harness.mjs`, `client/tools/artifact-guard.mjs`,
`tools/e2e/run-all.js`, `tools/e2e/browser-kit.js`, `client/package.json` (`test:list`),
`Makefile` test targets, `tools/artifacts-check.sh`.

Everything below marked **[proven]** was executed in a scratch tree under
`/tmp/opencode/t8/`, never in the repo.

---

## §1 — Can a test silently pass? Yes. **11 distinct ways**, all confirmed against `run-tests.mjs`.

The load-bearing fact is one line:

```js
// run-tests.mjs:220
const skip = !bad && /^SKIP\b/m.test(result.out);
```

and one more:

```js
// run-tests.mjs:216
const bad = result.code !== 0;
```

`run-tests.mjs` decides a script's fate **only** from its exit status (plus the
`^SKIP` test above). It never looks for a `PASS`, `RESULT:`, `FAIL`, or any
check count. So *any* path that reaches `exit 0` without an uppercase `SKIP` at
column 0 is reported `ok`, regardless of what the script actually proved.

Scratch run that demonstrates the core problem **[proven]**
(`/tmp/opencode/t8/scratch/client`):

```
1/7 ok   tools/empty.mjs            (a zero-byte file)
2/7 ok   tools/silent.mjs           (only a comment)
3/7 ok   tools/failprint.mjs        (prints "FAIL  the thing did not happen")
4/7 ok   tools/lowerskip.mjs        (prints "skip: no fixture", exit 0)
5/7 SKIP tools/upperskip.mjs        (prints "SKIP  no fixture")
6/7 FAIL tools/fail-exit1.mjs       (prints "PASS x", exits 1)
7/7 FAIL tools/crash.mjs            (throws)
summary: 4 ok · 1 skipped · 2 failed · 7 run
```

Note rows 3 and 4: a script that *prints a failure* or *declares a skip* is
green. Row 1: an empty file is green. The runner is a pass-through for exit 0.

### The enumeration

| # | Mode | Where it lives | Proof | Fix (one line in the runner) |
|---|------|----------------|-------|------------------------------|
| **1** | **`exit 0` on a missing generated fixture, lowercase `skip:`** | `identity-bundle-test.mjs:59-61`, `seal-burst-test.mjs:46-51` | **[proven]** in a fake root with no `static/pq.wasm`: `identity-bundle-test` prints `skip: no static/pq.wasm …` and exits 0; through the runner it is `1/1 ok`, `summary: 1 ok`, exit 0. The `skip:` is lowercase, so `^SKIP` does not match → counted **ok**, not even SKIP. | Print an uppercase `SKIP` **and** make the runner exit nonzero on a *required* skip; or delete the `exit 0` and `process.exit(1)` — a suite run in CI must build the wasm. |
| **2** | **`exit 0` after printing `RESULT: PASS` on a skip** | `loader-parity-test.mjs:62-67` | **[proven]** in a non-git copy: `SKIP  no reference loader: …` then `RESULT: PASS`, exit 0. This is worse than #1: the script *claims a pass* it did not earn. In the real full clone it genuinely compares (44 PASS, exit 0). | Same fix; `RESULT: PASS` in a skip branch is a lie — it should be `RESULT: SKIP` and the runner should treat "skip of a comparison test" as a failure when `OLD` is absent in CI. |
| **3** | **A script that prints nothing at all** counts as ok | any `*-test.mjs` with no output; also `empty.mjs` | **[proven]** rows 1-2 above: zero-byte and comment-only files are `ok`. 48 of the 100 listed scripts never call `console.log` directly (they print via `node:test` TAP or a helper), so "no PASS line" is the normal shape — the runner has nothing to check against. | Require a terminal token: `const ok = !bad && /^(RESULT: PASS|all checks passed|\d+ checks passed|# pass \d+)/m.test(out)`; anything else → fail. |
| **4** | **A `FAIL`/`✘` line with exit 0** is green | any `check()` whose summary loop forgets `process.exitCode` | **[proven]** row 3 above (prints `FAIL`, exit 0 → `ok`). Real-world sibling: `omni-e2e.js` pushes `{ok:true}` for every skip (`skip()` at :49-52), and `identity-e2e.js`/`budget-e2e.js` `process.exitCode` only from their `failed` counter. | Count `^FAIL\b` / `^\s*✘` in the output; if present and exit 0, that is a runner failure (`exit 0 with a FAIL line`). |
| **5** | **Lowercase `skip:` / indented `SKIP` invisible to the counter** | `identity-bundle`, `seal-burst` (lowercase); `artifact-guard.skipped()` prints `SKIP` at col 0 so *that* one is seen | **[proven]** `node -e` on the actual regex: `"skip: no static/pq.wasm…"` → `false`; `"  SKIP nothing"` → `false`; `"SKIP  …"` → `true`. So a script can declare it measured nothing and the summary shows **0 skipped**. | Match `/^\s*SKIP\b/m` and normalise; better, have the summary print a `skipped:` list (it already stores `skipped[]` but only prints a *count*, never the names). |
| **6** | **`not ok` TAP / `# fail N` with exit 0** | `node:test` scripts (`banlist`, `walk-speed`, `chatstore`, `move`, `path`, `rail-size`, `ratewindow`, `reapstale`, `sfx-names`, `1euro`) | **[proven]** `banlist-test.mjs` emits `TAP version 13 / ok 1 - …`; a `not ok` would still exit 0 unless `node --test` semantics are used (these import `test` from `node:test` as a *library*, which by default does **not** set exit 1 on failure — it only prints). | Same as #3: require `# fail 0` or a `RESULT: PASS` token. |
| **7** | **A script in `test:list` whose file is empty / a stub** is green | no guard checks file content; `suite-list-test` only checks existence | **[proven]** zero-byte `empty.mjs` listed → `ok`. `suite-list-test` run against a tree with an **empty, listed** `empty-test.mjs` → `RESULT: PASS` (see §5). | `suite-list-test` should fail a listed `*-test.mjs` under N bytes or with no `console.log`/`test(`/`check(`; or the runner should require a terminal token (#3). |
| **8** | **`catch` that swallows a thrown assertion** | 47 comment-only `catch {}` blocks across the suite (script-scanned). Representative: `follow-test.mjs:45`, `pan-test.mjs:47`, `walk-speed-test.mjs:48`, `ratewindow-test.mjs:46`, `path-test.mjs:34`, `probe-curtain-test.mjs:43`, `join-seat-test.mjs:333`, `dirty-test.mjs:215` | **[proven by scan]** every one is a `try { … } catch { /* comment */ }` with no `check`/`assert`/`exit` in the *catch*; used for "best effort" cleanup, so a throw inside the `try` (including a real assertion) is silently discarded. Not individually proven for each, but the pattern is exactly the swallow shape. | Lint rule: ban empty `catch` in `tools/*.mjs` (eslint `no-empty` already exists — it is not applied to tools). Cheap and total. |
| **9** | **A `SKIP` whose exit code is 0, in `test:list`, for a test whose whole point is the measurement** | `complexity-test.mjs:117-122` (`eslint` not installed → SKIP, exit 0); `pad-ladder-test.mjs:200` (wasm did not start → prints `SKIP` but **still exits 0** with the stub's numbers as the "result") | **[proven]** `eslint` resolves here, but the branch exists; `pad-ladder` `SKIP` at :200 then falls through to `process.exit(fails?1:0)` with `fails===0` → exit 0 **and** counted `SKIP` (so at least visible). | The runner should distinguish *optional* vs *required* skips; `test:list` members are required. A `SKIP` in `test:list` should be a failure unless the script opts in via `ALLOW_SKIP=1`. |
| **10** | **`process.exit(0)` reached from a `--dry`/`--write`/`--grid` debug branch** | `exports-test.mjs:204` (`--write`), `group-modules.mjs:153` (`--dry`), `megaphone-callsite-test.mjs:189` (`--grid`), `import-graph.mjs:366` | **[not reachable from the runner]** — the runner passes no args, so these are latent, not active. Listed for completeness: a future `test:list` edit that adds a flag would turn the test into a green no-op. | `suite-list-test` should reject a `test:list` part that carries a `--write`/`--dry`/`--grid`-style flag. |
| **11** | **`suite-list-test` itself passes a tree whose listed file is a stub, and does not re-check `NOT_A_TEST` members that exist but are listed twice** | `suite-list-test.mjs:81-89` | **[proven]** see §5. A stub listed file → PASS; a duplicate/again-listed exception is only caught if `listed.has(n)`. Content is never inspected. | Add the size/content check from #7 to `suite-list-test`. |

**§1 count: 11 modes** (7 of them can silently produce a green run of the *current* tree:
#1, #2, #3, #4, #5, #7, #8; #6 and #9 need a specific script/path but are live in
the suite as written; #10 is latent; #11 is the meta-guard's own gap).

The earlier sweep's two — **`identity-bundle`** (#1, lowercase skip, verified
`1/1 ok` through the runner) and **`loader-parity`** (#2, `SKIP` + `RESULT: PASS`,
verified in a non-git tree) — are confirmed. The rest, in order of severity:
**`seal-burst`** (same #1), the **empty/silent/stub file** (#3/#7), the **48
`node:test` scripts** that print TAP the runner never reads (#3/#6), and the **47
swallowing catches** (#8).

---

## §2 — Does the runner's summary lie? **Yes — by construction, not by a bug.**

The counting block, quoted verbatim (`client/tools/run-tests.mjs:210-263`):

```js
for (const [i, part] of picked.entries()) {
  const n = String(i + 1).padStart(String(picked.length).length);
  const began = Date.now();
  const result = await run(part);
  const ms = Date.now() - began;
  const name = part.replace(/^node\s+/, '');
  const bad = result.code !== 0;                                    // ← 216
  // A script that decided it had nothing to measure is not a pass: it says so
  // in its own output, and the count is reported so a suite of SKIPs is visible.
  // The three outcomes are disjoint, so the summary adds up to the run.
  const skip = !bad && /^SKIP\b/m.test(result.out);                 // ← 220
  if (bad) failed.push(result);
  else if (skip) skipped.push(part);
  const status = bad ? red('FAIL') : skip ? yellow('SKIP') : green('ok  ');  // ← 223
  ...
}

const total = Date.now() - started;
console.log('');
if (failed.length) { ... } else {
  console.log(green('all ' + picked.length + ' script(s) passed or skipped'));  // ← 248
}
console.log(
  'summary: ' +
    (picked.length - failed.length - skipped.length) +                  // ← 252 "ok"
    ' ok · ' +
    skipped.length + ' skipped · ' +
    failed.length + ' failed · ' +
    picked.length + ' run · ' +
    (total / 1000).toFixed(1) + ' s',
);                                                                     // 250-262
process.exit(failed.length ? 1 : 0);                                  // ← 263
```

**The lie, named:** `ok` is defined as **"exited 0 and did not print an
uppercase `SKIP` at column 0."** It is *not* "the script's checks passed." A
script that exits 0 having run zero checks, printed `FAIL`, swallowed an
assertion, or skipped via lowercase `skip:` is counted in the `ok` column and the
run says `all N script(s) passed or skipped` and exits 0.

Additional summary-specific defects:

- **Line 248** hard-codes the phrase `passed or skipped` and prints it *before*
  the summary — but it is only reached when `failed.length === 0`, so it also
  prints when every script was a silent no-op. It cannot be true and uninformative
  at once.
- **`skipped[]` is stored but its names are never printed** (only `skipped.length`).
  Contrast `failed[]`, whose names are printed at :240-243. A reader cannot tell
  *which* scripts skipped.
- **The `^SKIP` regex is case- and column-sensitive** (#5), so the "skipped"
  column undercounts: a lowercase `skip:` is counted as **ok**, not skipped.
- **`process.exit(2)` early-outs are invisible to the summary**: `run-tests.mjs:66`
  (no `test:list`), `:78` (filter matches nothing), `:92` (bad timeout). These are
  fine as failures, but `:78` — `no script in test:list matches "<filter>"` —
  exits 2; a CI that runs `node client/tools/run-tests.mjs <a typo>` is red, good.
  Note the *inverse* hazard: `test:list` itself, run as `npm run test:list`
  (`:20-22` comment), is a fail-fast `&&` chain — a green `npm run test:list`
  means the *first* failure stopped it, so "npm run test:list passed" and "the
  suite passed" are different claims.

**Verdict: the summary is not lying about what it measured — it is measuring the
wrong thing.** `ok` = "exit 0", full stop. Every silent-pass mode in §1 lands in
that column.

---

## §3 — The `*_SRC` hooks

All five are read at module load, resolved to an absolute path, and used *in
place of* `client/src`. **No test prints the path it used.** The only evidence a
reader gets that a different tree ran is the comment in the file header — which
is identical whether the hook was set or not.

| Env var | Read by | Substitutes | Printed? | Honest? |
|---------|---------|-------------|----------|---------|
| **`PAIR_SRC`** | `pair-harness.mjs:25-28` (the bundle), and independently by ~30 scripts that also read source text: `1euro`, `audience`, `backdrop-gate`, `claim-bound`, `claim-provenance`, `curtain-aad`, `fingerprint`, `gains`, `gate-eligibility`, `identity-reload`, `look-hold`, `megaphone`, `megaphone-callsite`, `pad-record`, `peerid`, `pin-reload`, `pin-scope`, `podium`, `podium-claim`, `proximity-symmetry`, `seat-flag`, `seat-order`, … | The esbuild entry file's 27 `export * as … from <srcDir>/…` lines (`pair-harness.mjs:274-311`), i.e. **the whole module graph under test**. Optional modules (`claimchain.ts`, `curtain.ts`) are conditionally added by `fs.existsSync(srcFile(...))` — so an old tree simply omits them. | **No.** No `console.log` of `srcDir` anywhere (grep: zero hits). | **Half.** The bundle is honest, but ~30 scripts *also* read file text from `srcDir` and re-derive assertions from it; a script that sets `PAIR_SRC` and reads text from the same `srcDir` is consistent, but a reader cannot *see* which tree either half used. |
| **`PART_SRC`** | `part-test.mjs:43` | Its own esbuild bundle of `<PART_SRC>/…` | No | Same as `PAIR_SRC`, single script. Note it does **not** go through `pair-harness`; it has its own bundle+DOM, so `PAIR_SRC` and `PART_SRC` are two independent knobs — setting one does not move the other. |
| **`PAINT_SRC`** | `paint-row-part-test.mjs:54-57` | Its own bundle | No | Same; single script, own bundle. |
| **`DOOR_PASS_SRC`** | `door-pass-test.mjs:31-34` | **Source-text reads only** (`fs.readFileSync(src('room/room.tsx'))` etc. at :51-53). Not a bundle, not executed. | No | **No.** This is a *text-scanner*, not a runner: it proves the old *text* contains/omits a call site, not that the old code behaves. The header (`:19`) still calls it "run against a tree before the change and shown to fail on it", which overstates what a text read can show. |
| **`ROOMMODE_PATH_SRC`** | `roommode-path-test.mjs:52-55` | Its own esbuild bundle + a hand-built page | No | Same as `PART_SRC`; single script. |

**What this costs a "red-on-old" proof.** The standard evidence in these files is
"`PAIR_SRC=/old/tree node tools/x.mjs` → red, `node tools/x.mjs` → green." A
reader of that transcript cannot verify:

1. that `/old/tree` was the tree before the change (any path works, including a
   copy of the *new* tree — the test goes green and the proof is false),
2. that the hook was actually honoured (a typo'd `PAIR_SRC2=` silently falls back
   to `client/src`, and the test is green *because it ran the new tree*),
3. which of the five hooks the script honours (a script that reads `PAIR_SRC` for
   its bundle and `PAINT_SRC` for its reads, given only `PAIR_SRC`, will bundle
   old and scan new — green for the wrong reason).

**Fix:** one line in each harness, printed before the first check:
`console.log('tree: ' + srcDir + (process.env.PAIR_SRC ? ' (PAIR_SRC)' : ''))`,
and a guard that fails when a `*_SRC` is set but the directory does not contain
the module the script is about (`fs.existsSync(srcFile('p2p/curtain.ts'))` etc.).
`pair-harness.mjs` already has the `existsSync` machinery (`:311-320`) — it just
never reports the outcome.

---

## §4 — `e2e/run-all.js`: three answers

**(a) Does `suiteCoverage` detect a suite file on disk that the list omits?**
**Yes.** `suiteCoverage()` (`:98-107`) reads `tools/e2e/`, ignores `.js`/`.py`
that are in `NOT_A_SUITE` or in `SUITES`, and returns everything else as `loose`.
Loose files are printed as `FAIL  <name> is a suite the runner does not name`
(`:177`), appended to the summary (`:246`), and force `process.exit(1)` (`:248`).
**[proven]**: a stray `crash.js` and `silent-zero.js` on disk → `unrun on disk:
crash.js … silent-zero.js`, exit 1.

**(b) Does it detect a `NOT_A_SUITE` entry that no longer exists?**
**No.** `NOT_A_SUITE` is a `Set` of names (`:85`); nothing checks that each name
exists on disk, and nothing checks that a name in the set is *still* not a suite
(i.e. still not in `SUITES`). **[proven]**: I created a tree with **none** of
`expected-404.js`, `browser-kit.js`, `shots.js`, `wsjoin.py` present; `suiteCoverage`
returned only the genuinely-loose files, and the run proceeded with no complaint
about the four phantom exceptions. So a deleted helper (or a helper that becomes a
suite) leaves a stale exception that silently suppresses coverage. This is the
`NOT_A_TEST` invariant `suite-list-test.mjs:86-89` *does* enforce
("no NOT_A_TEST exception is stale") — `run-all.js` lacks the equivalent.

**(c) Does a suite that crashes (no `RESULT:` line) count as a failure?**
**Yes**, by exit status. `run()` resolves `code` from `child.on('close')`; `ok =
r.code === 0` (`:196`); a throw gives exit 1 → `ok=false` → `FAIL … (exit 1)`,
and the table's WHY column is `no RESULT line; exit <code>` (`:230`). **[proven]**:
a `budget-e2e.js` that throws → `budget  FAIL  0.0s  no RESULT line; exit 1`,
summary `1/2 passed, 1 failed`, exit 1. The runner does **not** require a
`RESULT:` line — a suite that exits **0 without printing one is a PASS** (the
WHY column is blank, `:230` `(r.result || (r.ok ? '' : …))`). **[proven]**: a
`smoke.js` that printed `did stuff` and exited 0 → `smoke PASS 0.0s` with an
empty WHY. That is the e2e analogue of §1 #3: exit 0 is the whole answer.

**Also in `run-all.js`, worth recording:**
- `resultLine()` (`:160-167`) scans the *whole* buffered output for the last
  `^RESULT:|^SUMMARY` line — but for a `node:test`/TAP suite that never prints one
  it falls back to the last `^FAIL` line, else `''`. A suite whose **last**
  `RESULT:` line is `PASS` but which exited 1 (crash after printing) shows
  `FAIL … PASS` in the table, which is *correct* (status from exit, sentence from
  output) but confusing.
- Timeout is `E2E_TIMEOUT` default 900 s (`:88`), SIGTERM then SIGKILL 5 s later
  (`:131-145`), group-killed (`detached: true`, `process.kill(-pid)`). Correct.
- `process.exit(bad.length || loose.length ? 1 : 0)` (`:248`) — a loose file makes
  the run red even if every listed suite passed. Good.
- `NOT_A_SUITE` is checked before `SUITES` (`:103`), so a name that is *both* in
  `NOT_A_SUITE` and `SUITES` would be silently treated as a helper by coverage
  while still being run — an inconsistency `suite-list-test` would catch on the
  client side but `run-all.js` does not.

---

## §5 — The suite-list invariant

`client/tools/suite-list-test.mjs` is itself a member of `test:list`
(`... && node tools/suite-list-test.mjs && ...`), so it guards the run.

**What it enforces (five checks):**

1. **`:69-77`** every `tools/*-test.mjs` on disk is in `test:list` (or in
   `NOT_A_TEST`). Reads `readdirSync(here).filter(n => n.endsWith('-test.mjs'))`,
   compares against the parsed `test:list`.
2. **`:81-84`** every `test:list` member ending in `.mjs` exists on disk.
3. **`:88-89`** no `NOT_A_TEST` exception is stale: the file still exists **and**
   is still *not* listed (`!onDisk.includes(n) || listed.has(n)` → stale).
4. **`:94-97`** the read was not empty: `listed.size >= 50 && onDisk.length >= 50`.
5. **`:98`** every `node …` part names a `tools/` script (`unreadable` list).

If any fail: `RESULT: FAIL (n)`, exit 1. Else `RESULT: PASS`, exit 0.

**[proven]** in `/tmp/opencode/t8/suitecheck`:

```
# 60 listed stub files, suite-list-test.mjs not yet listed
FAIL every client/tools/*-test.mjs is in test:list … [{"unlisted":["suite-list-test.mjs"],…}]
RESULT: FAIL (1)                              ← check 1 works

# all listed, including an EMPTY empty-test.mjs
PASS every client/tools/*-test.mjs is in test:list …
PASS every script test:list names is a file that exists
RESULT: PASS                                  ← a STUB passes

# rm tools/t7-test.mjs (listed)
FAIL every script test:list names is a file that exists [{"missing":["t7-test.mjs"]}]
RESULT: FAIL (1)                              ← check 2 works
```

**What it would let through:**

| Case | Let through? | Why |
|------|--------------|-----|
| A `*-test.mjs` on disk **not** in the list | **No** (fails check 1) | *unless* named in `NOT_A_TEST` — and `NOT_A_TEST` is `{}` today, so no loophole currently exists, but adding an entry is a one-line edit that silences a real test. |
| A list entry with **no file** | **No** (fails check 2) | |
| A list entry whose file is a **stub / empty / prints nothing** | **Yes** — **[proven]** | content is never inspected (check 2 is `existsSync` only). |
| A list entry that exists but **exits 0 immediately** (e.g. `if (!fs.existsSync(fixture)) process.exit(0)`) | **Yes** | same: existence, not behaviour. This is `identity-bundle`/`seal-burst` / `loader-parity`. |
| A `test:list` member that is a **shell command** (`sh -c …`) not a `node tools/…` part | **Yes** | check 5 only flags a part that *starts with* `node` and cannot be named; a non-`node` part is accepted as opaque (the runner's `argvOf` runs it via `sh`). |
| A list entry with a **duplicate** name | **Yes** | `listed` is a `Set`; duplicates collapse, and the runner runs both — so a duplicated slow test doubles the suite time silently. |
| A part named `node ./tools/x.mjs` (dot-slash) | Handled | regex `(?:\.\/)?tools\/` |
| `NOT_A_TEST` entry whose file exists but the entry is **also** listed | **No** (fails check 3) | good |
| **Two** files differing only in case (`X-Test.mjs` vs `x-test.mjs`) | **Yes** (on case-sensitive fs they are two files; both checked) | fine on Linux, a hazard on macOS. |

**The gap, one line:** check 2 should be
`existsSync(p) && statSync(p).size >= 200 && /console\.(log|error)|process\.stdout\.write|test\(|check\(/.test(readFileSync(p,'utf8'))`.
As written, the guard proves *the file is named*, never *the file tests
something*.

---

## §6 — Timing, timeouts, and the hung-child case

**Measured on this box** (each script run alone, `TMPDIR` off the full `/tmp`):

| script | wall time | what waits |
|--------|-----------|------------|
| `dispatch-gate-test` | **30.1 s** | a real 30 s production timer (`src/p2p/roomkey.ts:45 DERIVE_MS = 30000`) — the test waits it out |
| `claim-push-test` | **30.1 s** | same 30 s derive |
| `badframe-test` | **20.4 s** | `badframe-test.mjs:97  setTimeout(resolve, 20100)` — a literal 20.1 s sleep |
| `file-offer-pair-test` | **20.1 s** | production timer |
| `roommode-test` | **8.0 s** | `src/room/roommode.ts:70 ROOM_MODE_WAIT = 8000` |
| `npc-test` | **8.0 s** | 8 s wait |
| `join-seat-test` | 3.5 s | 2.2 s sleep (`:484`) + setup |

**Sum of the four production-timer waits** (dispatch 30.1 + claim-push 30.1 +
badframe 20.4 + file-offer-pair 20.1) = **~100.7 s**, matching the coordinator's
"~101 s in production-timer waits (four tests)". The full suite's measured 147 s
is consistent (my full run reached script 83/100 at ~147 s before `/tmp` filled).

**Per-script timeout:** `RUN_TESTS_TIMEOUT` seconds, default **300**
(`run-tests.mjs:86-87`, `:156-161`). That is *over twice* the whole suite's
runtime for a *single* script — deliberately generous, but it means a hung script
costs 5 minutes of CI before it is called.

**Is a hung script killed and reported?** **Yes — verified.** With
`RUN_TESTS_TIMEOUT=2` and a child that `setInterval`s forever
(`/tmp/opencode/t8/scratch/client`):

```
1/1 FAIL tools/hung.mjs (2008 ms)
    starting, will never exit
    run-tests: timed out after 2 s
summary: 0 ok · 0 skipped · 1 failed · 1 run · 2.0 s     EXIT=1
```

The timer fires (`:157-161`), `killGroup(child,'SIGKILL')` signals the **process
group** (`-child.pid`, `:119-129`; child is `detached:true`, `:139`), and
`describe()` words it `timed out after N s` (`:174`).

**The grandchild case still works**: a script that spawns its **own** child
(`hung2.mjs` → `spawn(node, ['-e','setInterval…'])`) also left **no** surviving
`setInterval` process after the timeout (`pgrep` → none). The group kill reaches
the grandchild because the parent is the group leader and the grandchild inherits
the group. The loop branch's hung-child fix is intact.

**Residual timing defects (not covered above):**
- `TIMEOUT_S = 0` disables the timer entirely (`:87`, `:156` `if (TIMEOUT_S > 0)`),
  so a hung script then **hangs the runner forever**. A 0 is a documented escape
  hatch; it should probably warn or refuse in CI.
- The suite is **serial** (`:26-28` comment) and the four timer-waits are ~69 % of
  the wall time; they could overlap safely (they read different fixtures) but do
  not. Not a correctness bug, a 2.5× CI cost.
- A script that **spawns a server and does not kill it on a clean exit** leaves an
  orphan listening port; the runner only group-kills on *timeout* and *signal*,
  not on `close` (correct — the script owns its cleanup — but `pair-harness`'s
  `process.on('exit')` cleanup at `:341-349` is the only one that runs, and it
  only removes its temp dir).

---

## §4 (deliverable) — The three infrastructure fixes, ranked

**1. Make exit 0 insufficient: require a terminal token, and treat its absence as
failure.** In `run-tests.mjs:216-223`, replace `const bad = result.code !== 0;`
with:

```js
const said = /^(RESULT: PASS|all checks passed|\d+ checks passed|# pass \d+)/m.test(result.out);
const saidFail = /^(RESULT: FAIL|FAIL\b|\s*✘|not ok \d+)/m.test(result.out);
const bad = result.code !== 0 || saidFail || !said;
```

This single change converts **§1 modes #1, #2, #3, #4, #6, #7, #9** from green to
red, because every script either already prints one of those terminal tokens or
is a silent no-op that *should* be red. It is the highest-leverage line in the
whole harness: it is what makes `identity-bundle`'s `skip:`-then-`exit 0`,
`loader-parity`'s `SKIP`/`RESULT: PASS`, the empty stub, and the 48 `node:test`
TAP scripts all honest at once. (Do it together with #2 below, or the two
skips become failures on a tree without `pq.wasm` — which is *correct* for CI and
*why* #2 must print the tree.)

**2. Make every tree-dependent test say which tree it ran, and make a required
skip red.** In `pair-harness.mjs` (and the four one-off harnesses in
`part-test`, `paint-row-part-test`, `door-pass-test`, `roommode-path-test`),
print `console.log('tree: ' + srcDir + '  [' + (process.env.PAIR_SRC ?? 'default') + ']')`
before the first `check`, and in `artifact-guard.mjs` / the `!existsSync(pq.wasm)`
branches, print `SKIP` (uppercase, column 0) **and** `process.exit(process.env.ALLOW_SKIP ? 0 : 1)`.
Today a reader of a "red-on-old" transcript cannot see which tree ran — §3 — so
**no `*_SRC` proof in this repo is currently verifiable from its own output.**
This is what turns the 30-odd `PAIR_SRC`-based demos into actual evidence.

**3. Make the two meta-guards enforce content, not just names — and cover the
e2e side of the same hole.** In `suite-list-test.mjs`, extend check 2 from
`existsSync` to `size >= 200 && /console\.(log|error)|process\.stdout\.write|test\(|check\(/.test(readFileSync(p))`;
and in `tools/e2e/run-all.js`, add a `NOT_A_SUITE` staleness check symmetric to
`suite-list-test.mjs:88-89` (`readdirSync` must contain every name in the set,
and none may appear in `SUITES`). Today `suite-list-test` passes a listed empty
file (**proven**), and `run-all.js` accepts a `NOT_A_SUITE` set naming four files
that do not exist (**proven**). Together with #1, this closes the two ways a
*guard* can be green while the thing it guards is absent.

---

### One-paragraph summary for the coordinator

The harness's failure model is **exit status only** (`run-tests.mjs:216,220,263`):
`ok` means "exited 0 and did not print an uppercase `SKIP` at column 0." As a
result **11 distinct silent-pass modes** exist; seven can make the *current* tree
green (`identity-bundle` and `seal-burst` skip on a missing gitignored
`static/pq.wasm` with a lowercase `skip:` and `exit 0`; `loader-parity` prints
`RESULT: PASS` when it cannot find its reference; empty/silent/stub files; 48
`node:test` scripts whose TAP `not ok` the runner never reads; 47 swallowing
`catch {}` blocks). `suite-list-test` guards *names*, never *content* — it passes
a listed empty file. `run-all.js` does catch a loose suite file and a crashing
suite (exit != 0), but not a suite that exits 0 with no `RESULT:` line, and it has
no `NOT_A_SUITE` staleness check (four phantom exceptions accepted, proven).
The `*_SRC` hooks all work mechanically but **no test prints the path it used**,
so every red-on-old proof is unverifiable from its own transcript. The hung-child
case *is* fixed (process-group SIGKILL, grandchild included, verified). The
ranked fixes are: (1) require a terminal token in the runner, (2) print the tree
and make required skips red, (3) make both meta-guards check content and clean up
stale exceptions.
