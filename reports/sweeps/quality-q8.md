# Client test tooling — code-quality review (read-only)

Repo `/root/stanze` @ `a3141a5`. Scope: `client/tools/*.mjs` (100 `*-test.mjs` + shared/support), `run-tests.mjs`, `suite-list-test.mjs`, `pair-harness.mjs`, and the Go source-reading tests (`client_src_test.go`, `*_bounds_test.go`).

Measured with `npm --prefix client test` (1 run, 147.0 s, 100/100 ok), `node client/tools/<script>`, `go test ./...`, and direct source greps. No files modified.

## Table

| # | file:line | change | measured win | risk | weakens gate? |
|---|---|---|---|---|---|
| 1 | `badframe-test.mjs:97` | the 20.1 s literal `setTimeout` waiting out the real `BAD_FRAME_PROBE_MS = 20000` (`src/p2p/signaling.ts:83`): inject/export the window and set it to ~50 ms | 20.45 s → ~0.35 s; **~20 s off the 147 s suite** | must thread the constant through `signaling.ts` (one exported knob); the probe-window logic itself is unchanged | **No** — same assertion, shorter clock; the "inside/outside the window" cases keep both sides |
| 2 | `file-offer-pair-test.mjs` (wait lands on `fileArmIn`, `src/room/files.ts:851`) | the 20.0 s arm timer (`FILE_ARM_MS`, hard-coded `20000` at `files.ts:859`) keeps the child alive: inject/export it, drain or `clearTimeout` at end | 20.12 s → ~0.2 s; **~20 s** | one exported constant in `files.ts`; the test still exercises the cancel path | **No** |
| 3 | `dispatch-gate-test.mjs:1-…` (via `pair-harness.mjs`) | a real `RoomKey.derive` runs and its `DERIVE_MS = 30000` watchdog (`src/p2p/roomkey.ts:45`) is left live, so the process sleeps 30 s past "all checks passed" | 30.18 s → ~0.2 s; **~30 s** | make `RoomKey` expose/accept the watchdog, or stop the run in the harness teardown | **No** — every assertion already ran before the idle |
| 4 | `claim-push-test.mjs` (same `RoomKey`) | identical 30 s `DERIVE_MS` leak | 30.16 s → ~0.2 s; **~30 s** | same knob as #3; do #3 and #4 together | **No** |
| 5 | `client/tools/{pin-reload,pin-scope,identity-reload}-test.mjs` | three **byte-identical** 25-line `fakeNode` + identical esbuild prelude: extract `tools/fake-node.mjs` / `tools/bundle.mjs` | **75 lines deleted**, 3 files shrink ~50 each | shared helper must keep the same selector/append semantics; all three already agree byte-for-byte | **No** — same stub, one copy |
| 6 | 13 files with `function fakeNode` (1087 lines total) | the 3 in #5 prove the helper; the other 10 (77–151 lines each) can adopt it incrementally | up to **~1000 lines** across 13 files; still ~900 after the safe start | the larger stubs add `videoWidth`, `_found` memo, etc. — helper needs those as options or they stay | **No** |
| 7 | 48 esbuild sites (37 spawn `.bin/esbuild`, 11 `import('esbuild')`) | one `bundle(entries, out)` helper in `pair-harness.mjs`-style module; **12 of the `execFileSync(...)` 4-line blocks are byte-identical**, argv `[entry,'--bundle','--format=esm','--log-level=error','--outfile='+out]` repeated 13+7+6× | **~12 blocks** collapse; ~250 prelude lines (mkdtemp/srcFile/on-exit) sharable | helper must preserve `PAIR_SRC`/`JOIN_SEAT_SRC` env override and per-test entries | **No** |
| 8 | 38 files define `check(` | single `tools/check.mjs`; today **4 spellings** (30 print PASS only on success, 10 print `(ok?'PASS ':'FAIL ')`), 3 trailers (`RESULT:`, `all checks passed`, `process.exit(fails)`) | **38 definitions → 1**; 2 output shapes → 1 | trailer text is read by humans/greps; keep both accepted or standardise in one change | **No** — same pass/fail semantics |
| 9 | `pan-test.mjs:443` | `check('and keeps the same answer', bare.local === bare.local)` — **x === x always true**; assert identity across a real second read or delete-and-merge into :442 | **1 dead check** | none | **Loosening if deleted without a replacement**; merge it into :442's assertion (keep coverage) |
| 10 | `status-test.mjs:184` | `tiles.paintStatus(null,'busy',false); check('…is a no-op', true)` — **asserts a literal**, never checks "does not throw" | **1 fake check** | wrap in try/catch and assert `didNotThrow`, or assert observable state unchanged | **Loosening if removed**; convert to a real no-op assertion |
| 11 | `pan-test.mjs:431` | "and keeps looking until it has one" asserts the **same** `bare.local === undefined` as :430 — name overclaims | **1 redundant check** | merge into :430 or assert a second lookup after a paint | **No** |
| 12 | `pad-ladder-test.mjs:292` | "every padded frame reads back as the object it was" collapses N frames into one `all` bool; a failure names no frame | **1 opaque check → N named** | none; the loop already has `name` | **No** (strengthens reporting) |
| 13 | `client_src_test.go:31` `findClientSrc` | `filepath.WalkDir` over all `client/src` on **every** call, per test — 4 bounds files call it ~8× | small (0.00 s each, `go test` 1.5 s total) but repeated walks | cache the index once per test run (`sync.Once`) | **No** |
| 14 | `mapstate_bounds_test.go`, `nav_bounds_test.go`, `ui_bounds_test.go`, `room_bounds_test.go` | 4 near-identical readers (each re-declares local `read()` over `static/script-host.js`, own `plain()` normaliser, own `t.Run` loop): one `bounds_common_test.go` table | **4 copies → 1**; ~40 lines each | table must keep per-field source (`bounds.ts`/`zones.ts`/`config.ts`) selection | **No** — all 32 pins preserved |
| 15 | `run-tests.mjs` (263 L) vs `tools/e2e/run-all.js` (252 L) | same core re-implemented: detached spawn, 40-line `TAIL`, per-child timeout+group kill, summary — **79 vs 68 lines** of it; one `tools/run-children.mjs` could serve both | **~70 duplicated lines → 1**; one bug fixed twice today | they differ in **discovery** (`package.json` `&&` split vs `SUITES` array + `suiteCoverage`) and output (`ok/SKIP`+ms vs `SUITE/RESULT/TIME`); the shared part is run/tail/kill only | **No** if discovery+formatting stay per-runner |

### Bounds pins: still current? (all 32, `python3` cross-read)

| test file | pins | count | drift |
|---|---|---|---|
| `mapstate_bounds_test.go` | STATE_KEY, STATE_TEXT_MAX, STATE_NUM_MAX, STATE_MAX↔KEYS_MAX, EVENT_NAME, EVENT_MAX↔EVENT_DATA_MAX, ZONE_ID, ZONE_NAME_MAX, PLAYER_POS_MAX, PLAYER_SPEED_MIN, PLAYER_SPEED_MAX, PLAYER_HANDLERS, PLAYER_TAGS_MAX, PLAYER_TAG_MAX, BOUNDS.name↔CHAT_NAME_MAX, BOUNDS.text↔CHAT_TEXT_MAX | 16 | **0** |
| `nav_bounds_test.go` | NAV_URL_MAX, CONTROLS_HOLD_MS_MIN, CONTROLS_HOLD_MS_MAX, CONTROLS_HOLD_MS_DEFAULT, NAV_SCHEMES, NAV_ROOM↔ROOM_RE | 6 | **0** |
| `ui_bounds_test.go` | UI_TEXT_MAX, UI_LABEL_MAX, UI_BUTTONS_MAX, UI_PANELS_MAX, UI_ROWS_MAX, UI_ID | 6 | **0** |
| `room_bounds_test.go` | ROOM_LOAD_MAX, ROOM_TILES_MAX, ROOM_GID_MAX (0x1fffffff), ROOM_LAYER | 4 | **0** |

Every pinned number still equals the code (`static/script-host.js` vs `client/src/state/bounds.ts` / `worky/zones.ts` / `state/config.ts`). **No dead pins.** `go test -run 'Bounds|Bridge|…' ./...` passes.

### Slowest five scripts (`npm --prefix client test`, total **147.0 s**)

| # | script | ms | cause |
|---|---|---|---|
| 1 | `dispatch-gate-test.mjs` | 30176 | `RoomKey` `DERIVE_MS=30000` watchdog left live |
| 2 | `claim-push-test.mjs` | 30159 | same `RoomKey` watchdog |
| 3 | `badframe-test.mjs` | 20455 | literal `setTimeout(…, 20100)` for `BAD_FRAME_PROBE_MS` |
| 4 | `file-offer-pair-test.mjs` | 20123 | `fileArmIn` `20000` ms arm timer |
| 5 | `roommode-test.mjs` | 8064 | real esbuild+derive(?) — next after fixing 1–4 |
| — | next | `join-seat-test` 3519, `identity-bundle` 2964, `npc` 8053, `derive-room` 2497 | |

The top four (≈ 100.9 s of 147 s) are **production timers, not test work**: fixing #1–#4 takes the suite toward ~47 s with no assertion lost.

## Detail

### Per-file boilerplate (measured)

- **100** `*-test.mjs`; **38** define their own `check(`; **4 spellings**; **11** end `process.exit(fails… )`, **13** print `RESULT:`, **26** print `all checks passed`.
- **48** files shell/import esbuild themselves: **37** `execFileSync(node_modules/.bin/esbuild)`, **11** `import('esbuild')` (overlap 0 → union 48). **12** `execFileSync` call blocks are byte-identical (`102c90` ×12).
- **13** files define `function fakeNode`, **1087 lines** total. Three are **byte-identical** (`1f2028fd`): `pin-reload`, `pin-scope`, `identity-reload` — these three prove a shared `fake-node.mjs` works with zero semantic change. The rest: `tick-tail` 151, `status-marks` 140, `paint-row-part` 111, `room-api` 102, `visitors` 91, `join-seat` 91, `role-reading` 88, `room-frame` 83, `pair-harness` 78, `roommode-path` 77.
- **54** use `mkdtempSync`, **57** compute `here`/`clientDir` the same way, **31** register `process.on('exit')` cleanup — the bundle/temp prelude (#7).

### Which 3 files prove a shared helper

`pin-reload-test.mjs`, `pin-scope-test.mjs`, `identity-reload-test.mjs`: identical 25-line `fakeNode`, identical esbuild argv, one import path each. Extracting those two helpers removes ~75 lines with **zero** behavioural change, and gives the other 10 a target.

### Self-assertions / computed-expected

- **`pan-test.mjs:443`** — `check('and keeps the same answer', bare.local === bare.local)` → tautology (`x === x`). Merge into `:442` (`bare.local && bare.local.id === 'self'`) or re-read after a frame.
- **`status-test.mjs:184`** — `tiles.paintStatus(null,'busy',false); check('painting a mark with no tile is a no-op', true)` → the expected value is the literal `true`; the code's own "must not throw" claim is never asserted. Wrap in try/catch.
- Computed-by-the-code-under-test expected values (weaker, but intentional cross-checks): `gate-async-test.mjs:270` `beforeScalar === roomW(pass, room)` (fallback vs shipped `roomW`); `seat-order-test.mjs:139` `sealed.reachable(guest) === gate.insideOf(GUEST)` (two independent paths — acceptable); `curtain-aad-test.mjs:66-77` pins a **hand-written literal** AAD, which is the correct shape.
- No other `fn(a) === fn(a)` or `JSON.stringify(x) === JSON.stringify(x)` found.

### Names that say more than the assertion

- `pan-test.mjs:431` "and keeps looking until it has one" → the same `bare.local === undefined` as `:430`.
- `pad-ladder-test.mjs:292` "every padded frame reads back as the object it was" → one `all` bool, names no failing frame.
- `status-test.mjs:184` "is a no-op" → `true`.
- `audience-test.mjs:442` "the place has a microphone gate of its own" → `typeof … === 'function'` only (presence, not behaviour) — defensible as a guard.
- `mesh-track-test.mjs:463`, `identity-bundle-test.mjs:290` use `false` as an explicit "missing seam" failure — honest, not overclaims.

### `run-tests.mjs` vs `tools/e2e/run-all.js`

Same shape: sequential children, `detached: true` process group, `TAIL = 40`, timeout→group-kill, tail-on-failure, summary, exit nonzero on any fail. Differences are only **discovery** (package.json `&&` split, 100 parts vs `SUITES` array of 34 + `suiteCoverage()` over `readdirSync`) and **formatting** (`n/N ok name (ms)` vs `SUITE/RESULT/TIME` table). One `tools/run-children.mjs` (spawn/keep/tail/kill + summary callback) could back both; the two runners keep their own list and printer. Both can be run in one process today only by nesting; a shared core makes that a flag, and fixes the group-kill bug once.

### Gates not weakened

Nothing above deletes a test: #9–#12 merge the assertion into a neighbour or convert a literal to a real check; #5–#8 move code, not coverage; #1–#4 shorten a clock while keeping the window's both sides; #14 keeps all 32 pins. The only *loosening* risks are #9/#10 if "fixed" by deletion — the correct change is merge/convert, which keeps or raises coverage.
