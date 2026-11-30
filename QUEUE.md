# QUEUE

One line per item. Status is what the evidence says, not what an agent claimed.
`main` = `a3141a5`. Last updated by the coordinator.

Status words: `TODO` not started · `RUNNING` an agent is on it now · `DONE` landed
and gated · `BLOCKED` waiting on a decision or an environment · `DROP` decided
against, with the reason.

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

## Landed today (for reference, nothing to do)

| Status | Item | Evidence |
|---|---|---|
| DONE | Phase 0 — four branches merged, a full green baseline on a quiet box | `1ecba22`, `/tmp/opencode/reports/phase0-baseline.md` |
| DONE | A part move keeps every peer's position stream (`posForgetPlaces`) | `8f3353e`, red-on-old in `dirty-test.mjs` |
| DONE | `resetDevice` revokes the device it replaced under another name | `c3e2095`, red-on-old in `pin-scope-test.mjs` |
| DONE | `build.sh` removes `pq.wasm` before rebuilding (stale trailing byte) | `125ef5d` |
| DONE | The stage is written after the route, so a guest stepping on is heard | `7c…`/`a3141a5`, `megaphone-test` |
| DONE | The stage's voice is asked for every pair, not only unrouted ones | `a3141a5` |
| DONE | The hidden-tab effects privacy fix and its node gate are in the suite | `1ecba22` (merge of `audit/effects-hidden`) |
| DONE | `tools/e2e/` holds all 38 browser suites, with a runner that does not stop early | `17b02c6` |
| DONE | Two dead scripts removed, `tools/` no longer mixes shells with browser suites | `17b02c6` |

## Fixes ready to brief (evidence in hand, no agent yet)

| Status | Item | Evidence |
|---|---|---|
| TODO | The **other half** of the neighbour bug: the avatar sweep still calls `posForget(id)` on `!points.has(id)` (`roomworld.ts:1581`), so a peer scrolled off the map loses the pair's stream — `8f3353e` fixed only the part-move path | navigator §5 #1, read at the line |
| TODO | `posSend` spends the counter for a refused frame; the reachable trigger is the **held** form, not an illegal place (`posFrame` clamps x/y) | race5 #1 narrowed, race-triage |
| TODO | A held guest spends counters on refused frames; on admission the pair never opens | race5 #2, probe reproduced |
| TODO | `setVoiceReach` detaches the mic and nothing re-attaches it on the way **off** a stage | race5 #3, probe reproduced |
| TODO | A restarted pair never re-sends `idv`, so it can never handshake again | race1 #1, probe reproduced |
| DROP | ~~`state.w` crossing rooms~~ — **refuted**: `deriveRoomW` is a singleton, `stopRun` supersedes room A and `adoptGate` returns on `tookSuperseded`; the probe hand-wrote `state.w` | race-triage §settled 2 |
| TODO | (insurance only) bump `own.wGen` in `enterRoom` — one line, not a repair | race-triage §settled 2 |
| TODO | `sealedSigned` installs stale keys/transcript after its await (no generation check) | race1 #3, probe reproduced |
| TODO | `budgetKey` reads `p.room` unlocked; the race detector fires and `-race` is a CI gate | race8 A, `-race` |
| TODO | A replaced socket's `onmessage` can rewrite `state.self` on a page that left | race8 B, node probe |
| TODO | `peer-left` then a late `enc` leaves a permanent ghost peer | race8 E, node probe |
| TODO | `movePart`'s door marker is set before the cool check, so a re-entered door stays shut | race3 #3, read off the code |
| TODO | `adoptCam` in flight when `disableCam` lands puts the camera back on the senders | race4 F1, probe journal |
| TODO | `enableMic`/`enableCam` parked on a prompt re-enable after a host mute | race4 F2, probe |
| TODO | A double-click share leaves a capture running with no handle to stop it | race4 F3, probe |
| TODO | `route()` has no edge for a `voiceReach` change, so stepping **off** a stage leaves the mic detached for the call — fix is an addition to `route`, **not** moving `setVoiceReach` back | race5 #3, race-triage |
| TODO | A map `evt` posted while the iframe is still loading is counted as delivered and lost | race7 #1, 9/9 probe |
| TODO | `sidepanel` re-inserts the same iframe on a second zone enter, reloading the page | race7 #2, probe |
| TODO | `up.audio.sendState` is declared and called but never assigned, so a filter change never ships | q1, one line |
| TODO | `ui/floor.ts:221` writes the visitors heading on every non-host page | q5 #1, confirmed by the floor e2e |
| TODO | `.hq-floor` has no CSS rule; the "answered" mark paints nothing while a test reads the class | q5 #12, confirmed |
| TODO | `ui/floor.ts:221` uses `document.querySelector('.hq-head')`; scope it to `#hand-queue`. On a host the visitors head is overwritten **permanently**, not transiently | q5 #1, confirmed-but |
| TODO | `up.audio.sendState` is never assigned in `wire.ts`, so a noise-filter change never reaches the room; no test can see it (every test calls `flags.sendState` by name) | q1, confirmed |
| NEEDS-DECISION | **The floor never crosses the wire** — `handFloor` is a per-page singleton and the sealed ladder has no floor kind, so `floor-e2e`'s premise cannot hold | found by quality-triage |
| TODO | `emit`: the frame accepts any string, the page requires `JSON.parse` — `emit('ping','hello')` is silently dropped. (`say` is **fine**: the frame stringifies, the page's `typeof` passes) | q6 #5 confirmed, #6 FALSE |
| TODO | The identity store: a taken-back revocation returns on reload; a stale-handle retry deletes a renamed pin | race6 #1/#2, probes |
| TODO | The pin store is never swept on load; an over-cap store stays over cap for ever | race6 #4 |
| TODO | `connectWS` calls `cancelReconnect`, which resets the backoff, so it is a constant 500 ms | race2 #2, probe |

## Browser-suite / test work

| Status | Item | Evidence |
|---|---|---|
| TODO | `megaphone-e2e` stage-side track check: reads a stale peer id; fixture question unresolved | two uncommitted edits in `tools/e2e/` |
| TODO | `world-e2e` audio assertion changed to "all three leave the sender" — needs committing with the reason | uncommitted edit, user's rule |
| TODO | Eight e2e suites are **test bugs**, so their features have no gate (`budget`, `identity`, `hand`, `mobile`, `maps`, `sealed`, `pq-mesh`, `pq-file`) | `e2e-ownership.md` |
| TODO | Six e2e features are **environment-only** on this box (remote video decode, firefox, omni, freeze-late) — recorded, not gated | `e2e-ownership.md` |
| TODO | Four tests spend ~101 s of a 147 s suite waiting out production timers; inject the constants | q8 |
| TODO | **The runner never reads the output**: `run-tests.mjs:216` counts `ok` on exit 0 alone. Require a terminal token (`RESULT: PASS`/`all checks passed`), fail on a `FAIL` line, and match `skip:` case-insensitively | t8 §1, 7 silent-pass modes |
| TODO | `suite-list-test` checks a file exists, not that it does anything; a comment-only stub passes | t8 #7 |
| TODO | Every `*_SRC` harness must print which tree it ran, or a red-on-old proof cannot be verified from its output | t8 #2 |
| TODO | **No test runs the loop**: `room-frame-test` never drains its rAF queue, so an empty `startLoop`, a tick without `draw`, or a `posSend` that returns all pass | t2, world audit |
| TODO | Store invariants with no test: load-vs-write, over-cap load, second tab/stale handle, reload after rename/forget/reset | t3, 10 invariants |
| TODO | The whole ban store (`bans.ts`), the root/budget stores, and `ChatBook.sweep()`'s LRU have no test | t3 #5/#8/#9 |
| TODO | **Floor and podium paint are decoration**: `floor-test` never calls `paintFloor`; `paintFloor→return`, the `hq-floor` toggle and `paintPodium→return` all pass | t5 (a) |
| TODO | **The frame's outbound `say`/`emit` is tested by nothing** — stubbing both leaves all seven tests green; that is why `emit`'s frame/page mismatch exists | t5 (c) |
| TODO | The four `*_bounds_test.go` pins compare two text copies for **equality**, so widening both ends passes; only `zone_script_test.go` anchors an absolute value. Keep them as drift pins, stop calling them bound guards | t5 (b), verified at `mapstate_bounds_test.go:36-45` |
| TODO | Fixture faults: `sidepanel-test` fabricates `world-page-head` as an id (it is a class), `status-test` has `check(..., true)`, `podium-test`'s panel check passes on a default-`hidden:false` stub | t5 §D |
| TODO | `run-tests.mjs` and `e2e/run-all.js` duplicate their run/tail/kill core | q8 #15 |
| TODO | **`checkOrigin` has no test**: disabling its entire rejection logic leaves all 139 Go tests green; the one websocket test replaces `CheckOrigin` with `return true` itself. 20% coverage, lines 198–222 never run | t7 mutation 1 |
| TODO | `requireServeOrigin` 10% — no test sets `AllowedOrigin` at all | t7 §1 |
| TODO | 0% security/lifecycle: `runSweeper`, `waitSweeper`, `pruneLocked`, `broadcast`, `startTURN`, `ReadFrom` | t7 §1 |
| TODO | The relay-budget guard is caught only as a **hang**, not an assertion | t7 mutation 4 |
| TODO | `TestRelaySeesOnlyCiphertext` flakes 6/300 and only the `"bob"` needle ever hits (22× vs 0 for `alice`/`secret words`) — assert the decoded body, not base64 substrings | t7 §5 |
| TODO | **`make check` is not the gate**: `Makefile:282` runs `artifacts-check typecheck lint readme-check smoke` — no `go test`, no client suite, no `e2e-all` | navigator §7 |

## Decisions only the user can make

| Status | Question | Recommendation |
|---|---|---|
| DECIDED | Out of earshot: audio detached like video. The aggregate recommends gain-gating; overruled by the user's rule "no audio/video/screenshare when out of earshot". Both readings agree on the fix: `route()` must notice a `voiceReach` change | detach |
| DECIDED | `mapstate` survives a part move — same room, same map script | keep |
| DECIDED | The `part:` door / map door split stays as merged | keep |
| BLOCKED | `emit`: should the frame require what the page requires (`JSON.parse`), or the page accept raw text? (`say` is fine — the frame stringifies) | frame strict: the page is the trust boundary |
| BLOCKED | The pin-store migration: rewrite the re-keyed row on load, or dual-read the old shape for ever (today)? Dual-read is how a taken-back revocation reverts silently | rewrite on load |
| BLOCKED | The room's maker: is it its admin (as `gate` grants for a rooted id), or admin only by claim chain? Today the two paths disagree, so `floor` and `hand` assert an admin the room may not have | maker is admin |
| BLOCKED | `budgetKey`: a locked getter under `h.mu`, or snapshot room/leaveRoom once in `routeFrame`? | locked getter |
| BLOCKED | The eight red browser suites: fix all, or delete the two whose premise the product contradicts (`maps`' control guest, `mobile`'s skip-link) and fix six? | delete two, fix six |
| BLOCKED | The floor never crosses the wire (`handFloor` is per-page, the ladder has no floor kind), so `floor-e2e` cannot pass. Wire it, or drop the feature and its suite? | wire it, or drop both — do not leave a suite that cannot pass |
| BLOCKED | `audit/perf2-sealed-frames`: fix the three review regressions, or drop the branch? | drop the state-frame half; keep the seal if re-measured |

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
