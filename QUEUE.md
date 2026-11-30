# QUEUE

One line per item. Status is what the evidence says, not what an agent claimed.
The `main` base at write time was `a3141a5` after wave one. The "Wave one
landed" and "Browser-suite / test work" tables name the newer commits on
`main`. A row is `DONE` only when a commit on `main` proves it. Last updated
by the wave-two queue pass.

Status words: `TODO` not started · `RUNNING` an agent is on it now · `DONE` landed
and gated · `BLOCKED` waiting on a decision or an environment · `DROP` decided
against, with the reason.

## Wave one landed (proof: the commit on `main`)

| Status | Item | Commit on `main` |
|---|---|---|
| DONE | The avatar sweep keeps a peer's stream when the peer moves to another part (the other half of `8f3353e`) | `6812030` (`client/src/room/roomworld.ts:1583`) |
| DONE | `connectWS` keeps the reconnect backoff instead of resetting it on every dial | `6812030` (`signaling.ts`) |
| DONE | `budgetKey` is a locked getter under `h.mu` | `6812030` (`hub.go:546`) |
| DONE | The door marker is set after the cool check, so a re-entered door opens | `6812030` (`client/src/room/roomworld.ts:947`) |
| DONE | `up.audio.sendState` is assigned in `wire.ts`, so a filter change ships | `6812030` (`client/src/base/wire.ts:49`) |
| DONE | The floor scopes its visitors head to `#hand-queue .hq-head` | `6812030` (`client/src/ui/floor.ts:231`) |
| DONE | The runner reads the script output by `verdictOf`, not exit 0 alone | `6812030` (`run-tests.mjs`) |
| DONE | `emit` requires JSON text, as the page does | `80d165c` (`script-host.js`), boxed `3dbd1b2` |
| DONE | A restarted pair clears `sentId`/`sentBundle`, so it can handshake again | `c3870d5` (`client/src/p2p/handshake.ts:284`) |
| DONE | `sealedSigned` checks the peer generation after its `await` | `c3870d5` (`client/src/p2p/handshake.ts`) |
| DONE | A double-click share drops the losing capture | `c3870d5` (`client/src/audio/screen.ts:146`) |
| DONE | Stepping off a stage keeps audio on every routed pair | `c3870d5` (`client/src/room/presence.ts:373`) |
| DONE | The floor grant crosses the wire as a sealed `floor` frame | `c3870d5` (`client/src/p2p/handshake.ts`), `57eb275` (`sealedFloor`) |
| DONE | `sidepanel` keeps the same iframe on a second zone enter | `c3870d5` (`client/src/ui/sidepanel.ts:208`) |
| DONE | `adoptCam` in flight when `disableCam` lands stops the capture | `119cbf8` (`devices.ts`) |
| DONE | The pin store sweeps once after the load | `a991ee0` (`client/src/state/identity.ts:596`) |
| DONE | A test holds the scoped visitors head | `fd8753a` (`floor-head-test.mjs`) |
| DONE | Two new client tests are back in `test:list` after the merges | `1286d1c`, `c68d3cd` |

## In flight (agents running now)

| Status | Item | Report when done |
|---|---|---|
| RUNNING | Second-opinion quality triage — re-check the eight quality reports and find what they missed | `/tmp/opencode/reports/quality-triage-2.md` |
| RUNNING | First quality triage — confirm/refute all eight quality reports | `/tmp/opencode/reports/quality-triage.md` |
| RUNNING | Race triage — confirm/refute all eight race reports, rank by reachability | `/tmp/opencode/reports/race-triage.md` |
| RUNNING | Aggregate of all sixteen — one table, the clusters, the repair order | `/tmp/opencode/reports/AGGREGATE.md` |
| RUNNING | Navigator guide for agents — how to work in this tree without repeating today | `/tmp/opencode/reports/navigator.md` |
| RUNNING | Test audit 1 — are the sealed/p2p tests real or synthetic (mutation-proven) | `/tmp/opencode/t1/report.md` |
| RUNNING | Test audit 2 — world/presence tests; the `posForget` bug passed the whole suite | `/tmp/opencode/t2/report.md` |
| RUNNING | Test audit 3 — identity/store tests; `pin-scope` passed through three store bugs | `/tmp/opencode/t3/report.md` |
| RUNNING | Test audit 4 — media tests; does any test fail if the raw camera reaches a sender | `/tmp/opencode/t4/report.md` |
| RUNNING | Test audit 5 — UI/script tests; does a widened bounds pin fail | `/tmp/opencode/t5/report.md` |
| RUNNING | Test audit 6 — the 12 passing browser suites; stub the feature, does it still pass | `/tmp/opencode/t6/report.md` |
| RUNNING | Test audit 7 — Go tests; coverage of the 0% security functions, why `-race` misses `budgetKey` | `/tmp/opencode/t7/report.md` |
| RUNNING | Test audit 8 — the runner itself; every way a test can silently pass | `/tmp/opencode/t8/report.md` |

## Landed before wave one (for reference, nothing to do)

| Status | Item | Evidence |
|---|---|---|
| DONE | Phase 0 — four branches merged, a full green baseline on a quiet box | `1ecba22`, `/tmp/opencode/reports/phase0-baseline.md` |
| DONE | A part move keeps every peer's position stream (`posForgetPlaces`) | `8f3353e`, red-on-old in `dirty-test.mjs` |
| DONE | `resetDevice` revokes the device it replaced under another name | `c3e2095`, red-on-old in `pin-scope-test.mjs` |
| DONE | `build.sh` removes `pq.wasm` before rebuilding (stale trailing byte) | `125ef5d` |
| DONE | The stage is written after the route, so a guest stepping on is heard | `a3141a5`, `megaphone-test` |
| DONE | The stage's voice is asked for every pair, not only unrouted ones | `a3141a5` |
| DONE | The hidden-tab effects privacy fix and its node gate are in the suite | `1ecba22` (merge of `audit/effects-hidden`) |
| DONE | `tools/e2e/` holds all 38 browser suites, with a runner that does not stop early | `17b02c6` |
| DONE | Two dead scripts removed, `tools/` no longer mixes shells with browser suites | `17b02c6` |

## Fixes ready to brief (evidence in hand, no agent yet)

Rows that wave one fixed are in the "Wave one landed" table. This table holds
only the open rows.

| Status | Item | Evidence |
|---|---|---|
| TODO | `posSend` spends the counter for a refused frame. The reachable trigger is the held form, not an illegal place (`posFrame` clamps x/y). | race5 #1 narrowed, race-triage |
| TODO | A held guest spends counters on refused frames. On admission the pair never opens. | race5 #2, probe reproduced |
| TODO | `setVoiceReach` keeps audio on a routed pair (`c3870d5`). A test for the unwired case is the follow-up. | race5 #3, fixed in `c3870d5` |
| TODO | Bump `own.wGen` in `enterRoom`. This is insurance only, not a repair. | race-triage §settled 2 |
| TODO | A replaced socket's `onmessage` can rewrite `state.self` on a page that left. | race8 B, node probe |
| TODO | `peer-left` then a late `enc` leaves a permanent ghost peer. | race8 E, node probe |
| TODO | `enableMic`/`enableCam` parked on a prompt re-enable after a host mute. | race4 F2, probe |
| TODO | A map `evt` posted while the iframe is still loading is counted as delivered and lost. | race7 #1, 9/9 probe |
| NEEDS-DECISION | The floor now crosses the wire as a sealed `floor` frame (`c3870d5`, `57eb275`). `floor-e2e` still holds the old per-page premise. Spec: `reports/floor-wire-spec.md`; proof: `client/tools/floor-wire-test.mjs`. | quality-triage, frame fixed in `c3870d5` |
| TODO | The identity store: a taken-back revocation returns on reload. A stale-handle retry deletes a renamed pin. | race6 #1/#2, probes |

## Browser-suite / test work

| Status | Item | Evidence |
|---|---|---|
| TODO | `megaphone-e2e` stage-side track check: reads a stale peer id; fixture question unresolved | two uncommitted edits in `tools/e2e/` |
| TODO | `world-e2e` audio assertion changed to "all three leave the sender" — needs committing with the reason | uncommitted edit, user's rule |
| TODO | Eight e2e suites are **test bugs**, so their features have no gate (`budget`, `identity`, `hand`, `mobile`, `maps`, `sealed`, `pq-mesh`, `pq-file`) | `e2e-ownership.md` |
| TODO | Six e2e features are **environment-only** on this box (remote video decode, firefox, omni, freeze-late) — recorded, not gated | `e2e-ownership.md` |
| TODO | Four tests spend ~101 s of a 147 s suite waiting out production timers; inject the constants | q8 |
| DONE | The runner reads the script output by `verdictOf` (a terminal PASS word, any FAIL line, skip in either spelling) | `6812030` (`run-tests.mjs`, `verdict.mjs`) |
| DONE | `suite-list-test` names itself in `test:list` | `412075d` |
| DONE | Each `*_SRC` harness prints the tree it ran | `2ac8bdc` |
| DONE | `room-frame-test` drains the loop's rAF queue | `dc32f3b` |
| TODO | Store invariants with no test: load-vs-write, over-cap load, second tab/stale handle, reload after rename/forget/reset | t3, 10 invariants |
| TODO | The whole ban store (`bans.ts`), the root/budget stores, and `ChatBook.sweep()`'s LRU have no test | t3 #5/#8/#9 |
| DONE | `paintFloor` has a test (`floor-paint-test.mjs` fails when it returns); the `.hq-floor` class now has a CSS rule | `58eaaef`, `60d6579` |
| TODO | **The frame's outbound `say`/`emit` is tested by nothing** — stubbing both leaves all seven tests green; `emit`'s frame/page mismatch is fixed (`80d165c`) but the gate is still absent | t5 (c) |
| DONE | The four `*_bounds_test.go` pins are named drift pins; `bounds_pin_drift_test.go` holds the name | `34aa87c` |
| TODO | Fixture faults: `sidepanel-test` fabricates `world-page-head` as an id (it is a class), `status-test` has `check(..., true)`, `podium-test`'s panel check passes on a default-`hidden:false` stub | t5 §D |
| TODO | `run-tests.mjs` and `e2e/run-all.js` duplicate their run/tail/kill core | q8 #15 |
| DONE | `checkOrigin` refuses what it must (disabling its rejection now fails the test) | `e780732` (`checkorigin_test.go`) |
| DONE | `requireServeOrigin` has a test that sets `AllowedOrigin` | `39142b9` (`config_test.go`) |
| DONE | The security lifecycle functions (`runSweeper`, `waitSweeper`, `pruneLocked`, `broadcast`, `startTURN`, `ReadFrom`) have tests | `55a6909` (`security_lifecycle_test.go`) |
| DONE | The relay-budget refusal fails the test, it does not hang | `2fc116c` (`relay_budget_hang_test.go`) |
| TODO | `TestRelaySeesOnlyCiphertext` flakes 6/300 and only the `"bob"` needle ever hits (22× vs 0 for `alice`/`secret words`) — assert the decoded body, not base64 substrings | t7 §5 |
| DONE | `make check` now runs `gotest clienttest smoke`; `make verify` adds `gorace build selftest` | `6812030` (`Makefile:294`, `:304`) |

## Decisions — all made by the user

| Decision | Answer |
|---|---|
| Audio out of earshot | **detached** (overrides the aggregate's gain-gate) |
| `mapstate` on a part move | **kept** — same room, same map script |
| `part:` / map door split | **kept** as merged |
| `emit` strictness | **strict** — the frame requires what the page requires |
| Pin-store migration | **rewrite on load** — one shape, no dual read |
| Room's maker | **is its admin** |
| `budgetKey` | **locked getter** under `h.mu` |
| Eight red browser suites | **delete two** (`maps`, `mobile`) **fix six** |
| Floor over the wire | **wire it** |
| `audit/perf2-sealed-frames` | **drop** the state-frame half |

## Debt, deliberately deferred

| Status | Item | Why deferred |
|---|---|---|
| TODO | `gate.ts` paint tail → `p2p/sealedpaint.ts` (705→569 lines, 8 imports dropped) | after the race fixes, in its own branch |
| TODO | `e2eApp` extraction from `boot.ts` (294 of 1232 lines, 45 of 58 imports) | same |
| TODO | `roomworld.ts` module-level `let`s → one `world` object and one `clock` | highest blast radius; own quiet branch |
| TODO | `state.ts` ownership: `waiting` has 4 writers and 21 readers | after the seat logic is covered by tests |
| TODO | `hub.go` admission split, `main.go` asset/HTTP split | after the tree is green and gated |
| DROP | `perf2`'s presence cache | measured slower; reverted with numbers |
| DROP | `batch-merge.sh`, `green_commit.sh` | removed on the e2e branch |

## Unverified, stated plainly

| Status | Item | Why |
|---|---|---|
| BLOCKED | A real two-browser run of the whole tree on a quiet box | this box has run at load 4–19 all day; every red is ambiguous |
| BLOCKED | `make tabeffects` green | one honest red (the joiner's decoded frame), media timing |
| BLOCKED | The camera-switch case in `tabeffects` | needs two camera inputs; this box exposes one |
| TODO | `t1`: ten commits reachable from nothing else (the ts-strict experiment) | awaiting a decision |
| TODO | `t6`/`audit-sech`: a dirty worktree that reverts fe84 | someone else's in-progress work, left untouched |
