# Navigator — read this before you change /root/stanze

Written at `a3141a5` (six commits past the phase-0 baseline `1ecba22`) from ~25
reports produced the same day, plus `wc -l` and greps against the tree as it
stands. It is not a summary of those reports; it is the pre-flight checklist for
someone about to edit a file. `code-flow.md` is the reference for *how it works*.
This document is about *how it breaks and why your diff will be wrong*.

---

## 1. How to use this document

Read §2 before your first edit: it names the twenty files that own the behaviour
and what each one costs you if you touch it wrongly. Read §4 before you trust a
grep, a comment, or your own reading — sixteen of today's sixty-four sweep
findings were plausible, written by a competent reader, and false in their
consequence; a fresh agent re-derives them at about one an hour. Read §6 before
you write a test, because the assertions that would have caught today's real
defects are not the ones the existing suites make, and three of the eight
"failing" browser suites assert the wrong thing.

Everything here is at `a3141a5` unless it names another commit. Six commits since
the baseline matter and are marked inline: `8f3353e` (a part move keeps the
position stream; the stage's voice is asked after the route), `c3e2095` (a reset
finds the replaced device under another name), `a3141a5` (the stage's outward half
is asked for every pair), `125ef5d` (pq.wasm is replaced, not overwritten),
`907c12a`/`0b2909f` (docs). The working tree carries two modified e2e files
(`tools/e2e/megaphone-e2e.js`, `tools/e2e/world-e2e.js`) — leave them; they are
someone's in-flight probe, not yours.

---

## 2. The map

Twenty rows. Line counts are `wc -l` at `a3141a5`. "Hazard" is the honest
rating after today's races: H means an edit here can produce a user-visible
privacy or availability defect that no current test catches; M means the blast
radius is one feature and a pin catches most mistakes; L means the file is a
paint or a table.

| # | File | Lines | Owns | If you touch it wrongly | Covered by | Hazard |
|---|---|---|---|---|---|---|
| 1 | `client/src/room/roomworld.ts` | 2043 | The world tick (`step` 5 Hz, `startLoop` per-frame), the door, `movePart`, `worldEnter`/`worldLeave`, the avatar sweep, `herePoints` | The sweep at `:1583` forgets a peer's position counters for a peer that is merely on another **part** — every race and defect in today's world failures is here or downstream of it. `startLoop` (`:786-802`) has no `try`: one throw ends remote drawing and media judging for the life of the page. | `dirty-test`, `world-test`, `room-frame-test`, `pos-restore-test`, `move-test`, `tick-tail-test`; e2e `world`, `pos-rate`, `presence-box`, `follow` | **H** |
| 2 | `client/src/room/world.ts` | 1443 | `WorldView`: canvas, camera, avatar drawing, the rAF loop (`:583-700`, `destroy` `:999`) | A throw in `draw` stops the view's own loop; `local` is a cached `self` avatar whose only correct remover is `destroy` | `world-test`, `bands-test` | M |
| 3 | `client/src/room/map.ts` | 1504 | `.tmj`/`.wam` load, collision, zones, nav grid, pre-painted layers | `loadWorld` is pinned at 74 body lines (`complexity-test`); `pickMap` order decides which map a room gets and `OWN_MAPS` decides whether `partsa` exists | `world-test`, `part-test`, `room-api-test` | M |
| 4 | `client/src/state/positions.ts` | 673 | The position frame, `seqIn`/`seqOut`, `openBody`, `posOnMessage`, `posForget`/`posForgetPlaces` | `openBody` can only try `last+1`, `last`, `0`. Clear a sequence row mid-stream and the pair can never name the sender's counter again — a permanent one-way blindness counted as `open` | `1euro-test`, `move-test`, `pos-waiting-test`, `pos-restore-test`, `room-frame-test` | **H** |
| 5 | `client/src/room/presence.ts` | 620 | Routing (`setRouted`), the stage (`setVoiceReach`, `voiceReach`), the presence line, `applyGain` call | `setRouted` is the only place a track reaches an output *and* the only place `attach` is told to send; `route` skips a pair whose answer did not change (`roomworld.ts:1386`), so a detach from `setVoiceReach` has no matching attach | `earshot-gate`, `reach-test`, `megaphone-test`, `audience-test`, `tick-tail-test` | **H** |
| 6 | `client/src/worky/part.ts` | 413 | The two door kinds, `partName`/`partMapPath`/`mapStem`, `doorTarget`, `samePlace`/`acrossWord`, `landingAt` | `samePlace` is the only draw/route filter; `doorTarget` now returns `kind:'room'` for WorkAdventure spellings and `roomworld.door` calls `leaveRoom` — a room door is a real room change | `part-test`, `pos-restore-test`, `door-pass-test`, e2e `door`, `wam` | **H** |
| 7 | `client/src/state/identity.ts` | 1018 | Ed25519 identity, pins, revocations, IndexedDB, the legacy migration | Read-modify-write over IDB with per-page caches: `loadPins` re-keys a revocation in memory and never rewrites the row (`:588-592`); `renamePin`'s delete can land after its put (`:872-875`); `sweepPins` deletes by key from a stale copy (`:640-647`) | `identity-reload`, `pin-reload`, `pin-scope`, `identity-bundle` | **H** |
| 8 | `client/src/p2p/handshake.ts` | 1364 | Pair state machine, SPAKE2 pass, `sealedRestart`, the `idv`/`hello`/`ok` exchange, relay ask | Six of today's handshake races live here. `sealedRestart` does not reset `sentId`, `peer.desc` or `peer.pending`; four functions read a decision before an `await` and install state after it | `pair-harness` consumers: `dispatch-gate`, `badframe`, `restart-track`, `passbudget`, `pass-clock`, `seal-burst`, `gate-async` | **H** |
| 9 | `client/src/p2p/gate.ts` | 1285 | Seat record, claim chain issuance, kick/mute, and the paint tail (`:1119-1285`) | `issueClaim` (`:332`) clears its guard, awaits a signature, then adopts with no re-check — two claims fork the role list. The padding-ladder comment at `:1078-1117` is read by `pad-record-test` and is **immovable** | `dispatch-gate`, `seat-flag`, `seat-order`, `wait-record`, `claim-chain`, `claim-push`, `pad-record` | **H** |
| 10 | `client/src/state/sealed.ts` | 668 | `reachable`/`announceable`/`proved`/`eligible`, AAD, padding, `ENC_MAX` | The four predicates are one word apart and gate different things; `ENC_MAX` mirrors `encMax` in `signaling.go:23` with no shared constant | `reach-test`, `one-pad`, `pad-ladder`, `dispatch-gate`, `pos-waiting` | **H** |
| 11 | `client/src/base/boot.ts` | 1231 | Every listener, the join form, `e2eApp` (`:155`), `restorePrefs` | `e2eApp` is 294 lines and 45 of 58 imports (`q1` §7); `$('path')` binds the first of two duplicate `<select id="path">` nodes; `adoptThisRoot` runs only for an empty field | `roommode-path-test`, e2e `join`, `smoke` | M |
| 12 | `client/src/audio/devices.ts` | 1029 | Device pickers, `adoptCam`/`adoptMic`, `attach`, `enable/disableMic`, `enable/disableCam` | `attach` (`:520-541`) is the one place a track reaches a sender and the one place the routing rule is asked; `adoptCam` writes `state.camTrack` after an `await` with no generation check | `prepare-gate`, `hold-seat`, `gains`, `restart-track`, `mesh-track` | **H** |
| 13 | `client/src/video/look.ts` | 2778 | The drawn camera pipeline, freeze, effects, the one landmarker | `lookStart` guards on `state.lookPipe` *before* two awaits, so two `lookRestart`s build two pipelines; `setFreeze(true)` re-latches after an off | `look-hold`, `backdrop-gate`, `mesh-track`, e2e `tabeffects` (unproven) | **H** |
| 14 | `client/src/audio/screen.ts` | 222 | `startShare`/`stopShare`, screen senders, the ended handler | No "already sharing" guard and no request token: a double-click builds two captures and the orphan survives `stopShare`; a share resolving after `leave()` captures with no call | `multishare`, e2e `screen` | **H** |
| 15 | `client/src/worky/scripthost.ts` + `static/script-host.js` | 1236 + 1100 | The map-script bridge: bounds, `WA.*`, the sandboxed frame | Two validators for one message kind (frame vs page) disagree in four places; `event()` posts before the frame says `ready`; the `/world/` path guard is written twice with no pin | `room-api`, `nav-api`, `ui-api`, `player-api`, `zone-script`, `npc`, `mapstate`; `*_bounds_test.go` | M |
| 16 | `client/src/ui/flags.ts` + `client/src/ui/floor.ts` | 171 + 236 | Toolbar flags, the hand queue, the floor grant | `paintHandQueue` rebuilds the list on every sealed state frame (`flags.ts:90`); `paintFloor` takes the **first** `.hq-head` in the document (`floor.ts:221`), which is the visitors panel | `status-test`, `floor-test`, `visitors-test`; e2e `floor`, `hand`, `mobile` | M |
| 17 | `client/src/ui/sidepanel.ts` + `client/src/ui/stats.ts` | 337 + 1057 | The zone pages/iframes; the stats panel | `pagePaint` `replaceChildren`s the same iframe nodes it already mounted — a detach/reload the comment says it avoids; `updateStats` repaints after `leave()`; `pageWire` stacks a listener per map mount | `sidepanel-test`; e2e `whisper` | M |
| 18 | `client/src/room/room.ts` + `client/src/room/files.ts` | 552 + 1263 | Join/leave, `joinedPass`, the room flow; the data channel, file offers, the `pos` arm | `leave()` stops `state.screen` only if set; `leaveFor` reads `joinedPass`; `fileDropPeer` leaves `dc.onmessage` attached | `join-seat`, `door-pass`, `room-kind`, `file-offer-*`; e2e `join`, `callroom` | M |
| 19 | `signaling.go` + `peer.go` | 1049 + 391 | The WebSocket, frame routing, the relay budget, per-peer queue and bucket | `budgetKey` (`signaling.go:906`) reads `p.room`/`p.leaveRoom` unlocked while `hub.leave`/`sweepIdle` write them under `h.mu`; the 64×96 KiB queue is not bounded by `socketCap` | `go test ./...`, `-race` leg, `protocol_wire_test.go`, `harden_test.go` | **H** |
| 20 | `hub.go` | 875 | Rooms, admission (`seats`, `admitRight`), the kind cache, idle sweep | Admission is interleaved with lifecycle; `kindOrder` does not move a re-remembered id to the back, so a re-remembered kind is evicted first | `admit_room_test.go`, `admit_hold_test.go`, `roommode_test.go` | M |

Not in the table, read before touching them: `main.go` (910 — routes, CSP, asset
table, archive unpack), `state/state.ts` (154 — the 73-field bag, §3),
`ice.go` (307 — TURN credential mint, one mint per connection),
`p2p/curtain.ts` (190 — the identity curtain), `audio/audio.ts` (581 — the
remote graph, gain gating), `worky/proximity.ts` (318 — `BUBBLE` and the judge),
`state/prefs.ts` (198 — everything kept under `rooms.`).

### 2.1 The two hot paths, as arrows

Almost every defect today lands on one of these two chains. Learn them before
you grep.

**A remote position frame to pixels** (`code-flow.md` §6.5, verified by
`triage-world-surroundings` §1):

```
peer data channel
  files.ts:998 fileOnFrame → files.ts:804 posOnMessage(peer, frame)
  positions.ts:556 posOpened → reachable(peer)? → openBody(:642) tries last+1/last/0
  positions.ts:530 posPlaceLegal → :536 posFresh (seqIn) → :537 markSet → :612 posRemember
  roomworld.ts worldOnPos(:1418) → next rAF: syncPeers(:1463) → herePoints(:1444) → syncAvatars(:1491)
  world.ts WorldView.draw(:1134) → the avatar is painted
```

The three places a guest disappears from that chain: `reachable` false (held,
no keys), `openBody` failing (a counter it cannot name — the stationary-page
part bug), and `samePlace` false (another part). Proximity is **not** on it: an
out-of-earshot peer is drawn grey at its last place (`triage-world-draw` §1).

**A wall-clock to media routing** (`code-flow.md` §6.4, §6.7):

```
startLoop rAF → step(:1310) at 5 Hz
  zoneLoad / tickZones(:1184) → door(:941) / pagesOn / zonesToScript
  judgePairs(:1215) → Proximity.build → near, nearSet, prox.voiceIds()
  route(:1374)          ← setRouted only on a changed answer (:1386)
  setVoiceReach(:358)   ← runs after the route since 8f3353e
  presence.paintPresence, roomworld.paintRowParts
```

Order matters here and is load-bearing: `route` before `setVoiceReach` is the
megaphone fix (`8f3353e`); `setRouted` before `attach` is the only path a track
takes to a sender; `judgePairs` building `guests` from `points` is why a peer on
another part is silent as well as unseen.

---

## 3. The rules of this codebase that are not obvious

**Comments say why, not what. Never "simplify" one that explains a decision.**
This tree's comments are its design record and several are load-bearing prose.
`presence.ts:492-502` says a signature cache over the presence line was measured
and *lost*; deleting that block is how the cache comes back. `roomworld.ts:639-646`
says why `WA.state` survives a part move; `gate.ts:714-727` says why
`peer.waiting` is derived from the seat (with the #184 history). `q7` found the
inverse failure too: `zones.ts:50` names `megaphone.ts hearsAudience`, which does
not exist (it is `inAudience`), and `docs/NAV_CONTROLS.md:17` calls
`WA.nav.openTab` "absent" when it shipped. Rule: when a comment names a symbol,
grep the symbol before believing either of you; when it names a decision, keep
it.

**Several tests read source text, so a rename can pass or fail for the wrong
reason.** `exports-test.mjs` treats *any* mention of a name in any
`client/tools/*.mjs` as proof the export is used (`:156-160`), comments
included — that is why four exports with no importer pass (`q2` item 12). The
four `*_bounds_test.go` files read `static/script-host.js` and `client/src/...`
and compare numbers (32 pins, 0 drift today, `q8`); `nav_bounds_test.go:74`
compares the frame to `config.ts` and never to `part.ts`'s respelled copy.
`pad-record-test.mjs:215` regex-extracts three sentences from
`gate.ts:1078-1117`. `roommode-path-test.mjs:676-677` asserts the *absence* of
`leaveRoom`/`kind === 'room'` in `roomworld.ts` — a guard that now contradicts
the merged door design. Consequence: before renaming or rewording, grep
`client/tools` and `*_test.go` for the literal text.

**`git add -A` is forbidden.** `client/node_modules` shows up as untracked in a
worktree even though `.gitignore:3` lists it — `phase0-baseline.md:181` records
`git worktree remove` refusing on exactly `?? client/node_modules`. Stage named
paths only, and check `git status --short` before every commit.

**The two test suites are different tools and neither replaces the other.**
`client/tools/*-test.mjs` (100 files, `test:list` has 100 members) bundle real
modules with esbuild or stub the DOM and call the function; they run in ~147 s
and are the fast logic gate. `tools/e2e/*-e2e.js` (33 suites) launch Chromium,
join a real room and read `window.e2eApp`; they need a server and `PW`.
`go test ./...` is a third suite and the `-race` leg a fourth
(`code-flow.md` §9). A logic fix is not proven until the node test is red on the
old tree and green on yours; a media fix is not proven by any of them on this box
(§7).

**`PAIR_SRC`, `PART_SRC`, `DIRTY_SRC`, `DOOR_PASS_SRC` … bundle another
checkout.** Each is `process.env.X_SRC ? resolve(...) : join(clientDir,'src')`
(`pair-harness.mjs:23-27`, `part-test.mjs:40-44`). That is how a test is *shown*
red on the pre-fix tree without reverting yours. It is also how you accidentally
test the wrong tree: `PAIR_SRC` set in your shell silently points every
`pair-harness` consumer at an old copy. Unset it, or say so in the commit.

**`state.ts` is one 73-field bag with ownership by convention.**
(`layering-test.mjs:50` pins 73; the brief's "74/78" does not reproduce — `q1`
§3.) Twenty-one modules write it and nothing enforces who may. Most fields cannot
move: ~60 are either genuinely shared or read by a browser test through
`globalThis.state` (`q1` §3, `layering-test.mjs:43-48`). A new field is a new
thing two modules can disagree about. `up.*` in `hooks.ts` is the mechanism for
*calls*; there is no equivalent for fields.

**The server is the only writer of the admission record; the client derives
`peer.waiting` from it.** `signaling.go:950-956` sends a held guest's `admit`
seat *before* the `peer-joined` knock. Reordering those two lines breaks the
waiting room quietly (`code-flow.md` §10).

**Two spellings of one bound exist and must move together.** `encMax` is
`96<<10 + 2` in `signaling.go:23`, `ENC_MAX` the same in `sealed.ts:561`; a
change to one makes the relay refuse a frame after the page spent a sequence on
it. `ROOM_RE`, `ZONE_ID`, `START_RE`, `BUBBLE`/`DEFAULT_PROXIMITY` all have two
or three spellings and only some are pinned (`q6` #2-4).

**Modules call upwards only through `hooks.ts`; `wire.ts` is the only file that
fills the slots.** A new upward call means a slot in `hooks.ts` plus an
assignment in `wire.ts:36-100` — and forgetting the assignment is a silent
no-op, not a compile error. That is exactly what happened to
`up.audio.sendState` (`q1` detail 1): declared, called four times, never
assigned, so the noise filter never told the room. `grep 'up\.audio\.sendState\s*='`
returns 0; the calls at `audio.ts:364,551,567,574` all silently do nothing.
Check both halves of any seam you touch.

**`tsc` is weaker than it reads.** `client/tsconfig.json` has
`strictNullChecks: false` and `noImplicitAny: false` (`review2-secp:180-181`),
and there is no `noUnusedLocals`/`noUnusedParameters` (`debt-latest-branch` §1),
so `npm run check` will not catch a dead local, a dead export, or a `null` read.
`exports-test`, `layering-test`, `groups-test` and `complexity-test` are doing
work the compiler does not. A green `tsc` is not a type-clean tree.

**There is no `TODO`/`FIXME`/`HACK`/`XXX` in the tree** (`refactor.md`,
measured). Debt here is structural and documented in prose comments and
`/tmp/opencode/reports`, not annotated. Do not go looking for a marker; read the
comment above the function.

**Line pins are a ratchet and may only tighten.** `eslint.config.mjs` pins a
700-line file target with named exceptions (`roomworld.ts` 1200,
`handshake.ts` 833 with **4 lines of headroom**, `gate.ts` 835, `look.ts` 2100)
and per-function complexity (`complexity-test.mjs` pins `step`, `judgePairs`,
`zoneLoad`, `tickZones`, `syncOwn`, `paintTick`). An in-file lift in
`handshake.ts` buys **0** pin — only a *move out* helps (`q2` "Non-findings").
Adding lines to an at-pin file fails `lint`; the fix is to move code out, not to
raise the pin.

**The markup ships some ids twice, and `getElementById` takes the first.**
`static/index.html:71` and `:93` are both `<select id="path">`; the advanced one
is inert because `boot.ts:874` binds the first and `$('path').value` reads only
it (`sweep-triage` 9#1-2, `q5` #10). `document.querySelector('.hq-head')` in
`ui/floor.ts:221` hits the **visitors** head at `:419`, not the hand-queue head
at `:424`. Both are the same class of bug: a selector that is unique in intent
and not unique in the document.

**The server keeps nothing.** No database and no file: a restart empties every
room, seat, kind, budget and socket (`code-flow.md` §8.8). The only durable
things are in the browser: identity, pins, bans, the pass-budget, the last room
and name. So "the room forgot me" after a restart is expected; "my pin is gone"
is a store bug (§6.4).

**Test files are the gate's weak point, not its strength.** Today: a suite that
prints lowercase `skip:` and exits 0 counts as `ok` (`run-tests.mjs:220` matches
`/^SKIP\b/m`); `pad-ladder-test.mjs:200` silently passes when the wasm artifact
is absent; `pan-test.mjs:443` asserts `x === x`; `status-test.mjs:184` asserts
the literal `true`. Do not treat "green" as "checked" for those names.

---

## 4. The traps: claims that look true and are not

Each is one sentence of plausible claim, one of correction, and the source. This
is the distilled `sweep-triage.md` §2 plus every FALSE / TRUE-BUT / "not a
finding" row in the other reports. Twenty-two entries.

| # | The plausible claim | What disproves it | Source |
|---|---|---|---|
| T1 | A disable-camera during a camera switch leaves the raw camera track on the senders. | The raw track is **not** left: `disableCam` nulls `camTrack`, `lookStop()` detaches every sender, and the *new* track is the one that gets stopped. What leaks is narrower: an in-flight `adoptCam` re-publishes a track after the disable (race4 F1, which is the real defect). | `sweep-triage.md` §2; `devices.ts:265-266,803` vs `:989-1004` |
| T2 | The gate offers "pin this device" for a revoked key, so one click re-arms it. | It offers that button only when `pinState(peer) === 'new'` (`gate.ts:1266`); a revoked key reads `rollback` and shows "this device was reset". Only the e2e hook `boot.ts:192` can re-pin it. | `sweep-triage.md` §2; `gate.ts:1266-1276` |
| T3 | The script host leaves `said`/`events`/`npcs`/`zonesSent` alive in a reused host, a leak that outlives the map. | The host is never reused: `startScript` builds a fresh `openBox` and `worldLeave` nulls it. The arrays die with the box. | `sweep-triage.md` §2; `scripthost.ts:1126-1142,1226` |
| T4 | The per-address hit table grows without bound. | `pruneLocked` runs at 1024 entries and drops anything older than two windows; growth is bounded by addresses seen in 2×window. | `sweep-triage.md` §2; `peer.go:247-276` |
| T5 | A fast double submit starts a second join because the button is disabled only after an `await`. | `own.entering` is set before the await and the guard refuses the second submit; only the button's paint lags. | `sweep-triage.md` §2; `room.ts:183-184` |
| T6 | The 300 s test timeout turns the whole run into failures. | The timer is armed **per part** and `RUN_TESTS_TIMEOUT` overrides it. | `sweep-triage.md` §2; `run-tests.mjs:167` |
| T7 | Avatar sheets are re-fetched from the server on every map move. | They are re-*decoded*: the HTTP bytes are cache/304; what repeats is a fresh `Image` per sheet per `worldEnter`. | `sweep-triage.md` §2; `world.ts:173` |
| T8 | The presence line's per-tick allocation is an oversight to fix. | `presence.ts:496-501` records a fold/signature cache measured at 8/40/120/300 guests and removed (it saved "nothing to one part in seven" and cost 2× on a rename). The cost is accepted. | `sweep-triage.md` §2; `presence.ts:492-502` |
| T9 | `paintLinkMode` re-captures an overwritten hint text on a second call. | `if (!modeHintHome) modeHintHome = …` captures once; the original survives every call. The single outright FALSE row of 64. | `sweep-triage.md` §1 row 9#5 |
| T10 | The `state.wait` counter has two owners, the shape that broke the waiting room. | Both writers are monotonic and the field only orders/resends; `waitingRoom` has one writer on purpose, and `wait-record-test` pins the drift as deliberate. | `sweep-triage.md` §1 row 1#6; `q2` "state on peer" |
| T11 | The script frame's `UI_PANELS_MAX`/`UI_ROWS_MAX` are unused, so tables are unbounded. | The page enforces 3/5 (`uiapi.ts:162,290`); the frame's cap of 32 is a superset. Two Go pins hold numbers the frame does not use — cosmetic. | `sweep-triage.md` §1 row 6#2; `q6` |
| T12 | A guest who walked through a part door is invisible until its stream restarts — a bug in `herePoints`/`hereView` aliasing. | The aliasing was cleared three times (`race3` §5, `triage-world-draw` §2, `review-perf1:36`). The missing-peer bug is `posForget` firing on `!points.has(id)` and clearing the counters — a *logical* gap, not an alias. | `race3` §5; `triage-world-draw` §2 |
| T13 | A decoded frame that exceeds `POS_MAX_JSON` is silently dropped, hiding a same-map peer. | The largest frame any legal field can build is 136 bytes against a limit of 200; the refusal is unreachable. | `triage-world-draw` §4 |
| T14 | `baseOn` can be unset while `partOn` is set, so `samePlace` fails and the guest vanishes. | They are set together on the first mount (`:409,:413`) and cleared together (`:727-731`); every non-join `worldEnter` is inside `movePart`, after the pair is set. Not reachable. | `triage-world-draw` §2 C3 |
| T15 | Removing the door helpers orphaned `roomLink`/`ROOM_RE`/`leaveRoom`/`setWorldLeave`. | All four are live (`debt-latest-branch` §1). `leaveRoom` is a *name collision* with `Peer.leaveRoom` in Go, not dead code. | `debt-latest-branch.md` §1 |
| T16 | `part.ts`'s `PART_PREFIX` comment still says a door never leaves the room, so it is stale. | On the merged tree the header was rewritten (`part.ts:1-36` now says two kinds); only the *old branch's* `PART_PREFIX` was stale, and the merged copy is correct. | `debt-latest-branch.md` S3 |
| T17 | `attach` and `replaceTrack` have drifted into several "which track" rules. | There is exactly one `replaceTrack` (`devices.ts:535`), inside `attach`, and one `liveTrack`; every other caller passes nothing or an explicit track. No drift. | `q4` A1 |
| T18 | `createMediaStreamSource` is called per frame in the effect pipeline. | Every call is per track (`audio.ts:450`, `screen.ts:187`, `devices.ts:619,627,1015`); `captureStream` is called once per pipeline. | `q4` A2 |
| T19 | `mapstate` should clear on a map change but only `stReset` on a real leave, so a part move leaks values. | A part move is the same room, and `WA.state` is the room's; keeping the tables is deliberate (`roomworld.ts:702-710`, `q6` #13). The only gap is `mapStateStats`, which no reset clears. | `q6` §13, §10 |
| T20 | `.file-image`/`.file-video`/`.ui-box-*` are dead CSS because no source names them. | They are built by string concatenation (`files.ts:229`, `uiapi.ts:215`); a narrow grep false-positives them. | `q5` #13-14 |
| T21 | The maps suite's ellipse check proves the silent zone is broken. | The control guest stands *inside* the ellipse it tests and `judge` reads silence from either side (`proximity.ts:144`), so the pair is `silent` whatever the corner does. The check's premise is wrong. | `e2e-ownership.md` #27 |
| T22 | The identity suite failing after reload proves the identity does not survive a reload. | A plain two-request probe keeps it; the suite's own `crypto.subtle.sign` monkey-patch before the reload is the remaining suspect. Test fault, not product. | `e2e-ownership.md` #3 |

Two more worth carrying in memory, both "a real cost that was already
considered": `state.banned`/`idKey` living in the shared bag is a consistency nit
with no behaviour (`sweep-triage` row 7#6), and `kindOrder` evicting a
re-remembered id is real but only fires at `kindCap` (row 2#5 — and the merged
`hub.go:128-138` now *does* keep a later slot only for a first sighting, so
re-read `rememberKindLocked` before trusting either the sweep or this line).

---

## 5. The live defects

Order is `UNFUCK-PLAN.md`'s, with amendments where a commit or a race report
changed the status. "Proven" means driven or measured; "read" means the control
flow was read off shipped lines.

| # | Symptom a user sees | Code | Status | Fix belongs |
|---|---|---|---|---|
| 1 | Two people in one room, one a footstep away, and the second is absent from the map *and* the presence line. | `roomworld.ts:1576-1584` (`posForget(id)` when `!points.has(id)`) + `positions.ts:270` (clears `seqIn`/`seqOut`) + `part.ts:272` (`samePlace`) | **PROVEN at `014fb37`; the remaining path is UNPROVEN after `8f3353e`.** `8f3353e` fixed the *moving* page (`worldLeave(true)` → `posForgetPlaces`, `roomworld.ts:718`). The **stationary** page still sweeps on `points`, which `herePoints()` has already stripped of away-part guests, and `posForget` clears both sequence tables: the returning peer is at `n=k`, `openBody` can only try `0`, and the pair reads `open` for ever. Sweep probe: 4005/4005 frames dropped; e2e `world`, `pos-rate`, `presence-box` at `37afc18` (before the fix). **Not re-run through a browser since the merge** — re-run those three before claiming it. **The controller is `dirty-test`**: `8f3353e` added a check there ("the old map places are forgotten / and the stream is kept") that must stay green through any change to the sweep. | `roomworld.ts` sweep: forget on **peer membership**, not `points`; keep `samePlace` as the only draw/route filter. Add the assertion no test has: same-map peer `drawn()` **and** named; other-part peer neither. |
| 2 | `budgetKey` — not user-visible; a `-race` CI failure and undefined behaviour. | `signaling.go:906-914` reads `p.room`/`p.leaveRoom`; `hub.go:474,479,527,528` write them under `h.mu` | **PROVEN** by the race detector (`race8` A; `sweep-triage` row 2#2). Still live at `a3141a5`. | Snapshot the room under `h.mu` (a `hub.budgetKeyOf(p)` that locks) or pass the key down from `routeFrame`. |
| 3 | The guest who made the room is not its admin, so the admin menu has no floor row; and a floor grant writes "floor: bob" onto the *visitors* heading. | `ui/floor.ts:221` `document.querySelector('.hq-head')` takes the first head (visitors, `index.html:419`); `handFloor.sync` runs only from `host.ts:281 repaintFloor`, so the menu's `handFloor.head()` can be empty; maker path (`boot.ts:628`) | **PROVEN** by e2e `floor` (four checks); `gate`'s maker *does* get the root, so the two paths disagree. **Worse than the e2e says, and unfixed:** `quality-triage` §5 #1-2 found the floor is **never transmitted at all** — `handFloor` is a per-page singleton, no sealed kind carries the holder, and `paintVisitors` (`host.ts:383-414`) never rewrites `.hq-head`, so the heading is corrupted on *every* page including the host, not transient as `q5` first claimed. | Scope the head to `#hand-queue .hq-head`; then decide whether to ship a `{k:'floor'}` grant (§9 #14) — the cross-page assertions cannot pass without it. |
| 4 | A device reset that should raise "old key came back" writes no revocation. | `identity.ts:888-912`; `c3e2095` added `pinReplaced` (`:778-788`) | **NARROWED, not closed.** A room with exactly one pin now revokes the other key. A room with **two** pins deliberately revokes nothing (the comment at `:772-777` says guessing would revoke a stranger) — so the alarm still silently fails in any room where two devices were pinned. Decide whether that is acceptable. | `identity.ts` / the reset button: revoke the fingerprint the closed pair carried as `peer.fp`, which needs no guessing. |
| 5 | A host mutes a guest, or a guest turns the camera off, and the peer keeps receiving. | `devices.ts:265-266,803` (switch during a prompt), `:873-874,980-981` (enable during a prompt) vs `:891-900,989-1004` | **PROVEN** by probes (`race4` F1/F2). Every finding is the same shape: a decision read before `await openInput`/`adoptCam`, applied after it. | A generation counter on the device state: capture before the await, compare after, and bail (or stop the track) if it moved. |
| 6 | "Stop sharing" removes the tile and the button says off, but the screen is still captured; a share begun then left keeps capturing with no call. | `screen.ts:144-197` (no guard, no token), `:155-161` vs `room.ts:407-414` | **PROVEN** (`race4` F3/F4). | `if (state.screen) return` + a request token; `leave()` must also cancel an in-flight `getDisplayMedia` and stop the result. |
| 7 | The picture the guest sees themselves is not what peers receive: a freeze they turned off stays on; two effect rows build two pipelines and leak a 30 Hz worker. | `look.ts:2421-2455` (freeze), `:229`/`:300`/`:2536-2565` (guard before awaits) | **PROVEN** (`race4` F5/F6). | Generation/`toggle` around `freezeShot`; assign `state.lookPipe` before the awaits or token the start. |
| 8 | A pair restarted once can never handshake again; a role list forks; a queued SDP lands on a new peer connection; one `hello` gets two `ok`s. | `handshake.ts:136` (`sentId` not reset), `gate.ts:332`/`:256`, `handshake.ts:533-539`, `:1004`, `:685-687`; `peers.ts:291-295,357-376` | **PROVEN** by probes (`race1` 1-6, `race8` C). All are the same shape as #5, plus three stale fields in `sealedRestart`. | `sealedRestart` resets `sentId`, `peer.desc`, `peer.pending`; stamp queued work with `peer.gen` and bail in `applyDescription`; a `sigBusy` flag set before the await in `issueClaim`. |
| 9 | A revocation taken back by a click returns on the next load; a rename loses the pin entirely; a second tab's re-pin is deleted by the first tab's sweep. | `identity.ts:588-592` (re-key without rewrite), `:872-875`+`:200-205` (delete retried on a new tx), `:640-647` (delete by key from a stale copy) | **PROVEN** (`race6` 1/2/3). | `loadPins` rewrites the re-keyed row and deletes the bare-fp row; make the delete conditional on the `(last,serial)` the sweep decided on; serialise the delete+put of a rename in one transaction. |
| 10 | The zone panel's framed page reloads whenever another zone opens; a departed room's stats repaint into the hidden panel; a click listener stacks per map mount. | `sidepanel.ts:215` (`replaceChildren` detaches the same iframes), `stats.ts:843-906`, `sidepanel.ts:329-336` | **PROVEN** (`race7` 2/3/4). | Append/remove the delta and use `hidden`; capture the room/generation before `getStats` and bail; a `wired` flag in `pageWire`. |
| 11 | A replaced socket still delivers frames, and a queued `joined` drags `state.self` back to a dead peer id. | `signaling.ts:151` (`ws.onmessage` with no `state.ws === ws` guard), `:113-124`, `room.ts:397-406` | **PROVEN** (`race8` B). | `if (state.ws !== ws) return` first line; `old.onmessage = null` beside `old.onclose = null`. |
| 12 | A peer event is counted as delivered and silently dropped while the map script is still importing. | `scripthost.ts:935-948` (`event()` has no `phase` check) | **PROVEN** (`race7` 1). | Hold or refuse while `box.phase !== 'ready'`. |
| 13 | Turning the noise filter on or off never tells the room. | `hooks.ts:26` `up.audio.sendState` is declared, called 4×, **never assigned**; `flags.ts:168` is what ships `outFilter` | **PROVEN by reading** (`q1` detail 1); a regression from `0899d2e`. No test caught it because every test calls `flags.sendState()` by name. | One line in `wirePage()`: `up.audio.sendState = sendState`. |
| 14 | The map freezes for the whole page: nobody is drawn, no media is judged, but the page looks alive. | `startLoop` (`roomworld.ts:786-802`) has no `try` around `sendPos`/`syncPeers`/`step` | **READ, UNPROVEN** (`triage-world-draw` §4 #1). One throw anywhere in the tick ends the loop for good. | Wrap the body; on a throw, re-arm and report once. |

Amendments to `UNFUCK-PLAN.md`: the megaphone defect (#2 there) is **closed** —
`8f3353e` moved `setVoiceReach` after `route` and `a3141a5` made `Proximity.build`
ask the stage's outward half for every pair (`proximity.ts:218-228`). The plan's
phase 1 is **half done** (defect 1 above). The plan's phase 2 order otherwise
still holds. The race reports add a phase-4 family that the plan names but does
not enumerate: defects 5-9 above are eleven verified instances of one rule, all
listed in §6.1.

---

## 6. Where a change will bite

### 6.1 The await-between-decision-and-effect class

One rule: *if you read state before an `await` and write it after, re-read it.*
Every verified instance today:

| Site | Decision read before | Applied after |
|---|---|---|
| `devices.ts:265` `switchDevice` | `wasOn = state.cam` | `adoptCam` → `:803 state.camTrack = track`, `publishTrack` |
| `devices.ts:860` `enableMic` | `!state.micTrack` (`:873`) | `state.mic = true`, gain 1 |
| `devices.ts:975` `enableCam` | `!state.camTrack` (`:980`) | `state.cam = true`, `enabled = true` |
| `screen.ts:155` `startShare` | (no check at all) | `state.screen = display` |
| `look.ts:229` `lookStart` | `if (state.lookPipe) return` | `:300 state.lookPipe = pipe` |
| `look.ts:2421` `setFreeze(true)` | `on === !!state.freeze` in the off path | `state.freeze = true` after `freezeShot` |
| `handshake.ts:533` `sealedSigned` | `out` (keys, transcript) | `sealedHoldKeys(peer, out)` after `idKey.sign` |
| `handshake.ts:1004` `hello` | `!peer.keys && !peer.keyPromise` | `sealedRespond` after its own await |
| `gate.ts:332` `issueClaim` | `state.auth.n`, the admin list | `adoptClaim` writes `state.auth` (`:256`) |
| `handshake.ts:1306` `deriveRoomW` | `own.wGen` | `state.w = …` after the worker; `room.ts:261` never bumps `wGen` |
| `stats.ts:851` `updateStats` | `state.peers` snapshot, panel open | `:894/:900 replaceChildren` after `getStats` |
| `roomworld.ts:400/418` `worldEnter` | `gen` | **the correct pattern** — copies of this are what the others need |

Fix shape, in order of preference: a generation token compared after the await
(`worldEnter` is the model); a flag set *before* the await and cleared in
`finally` (`sentId` at `handshake.ts:136` is the model of the flag, and its bug
is that `sealedRestart` forgets it); or stop the orphan in the losing path
(`screen.ts` needs this whichever token you pick).

### 6.2 The shared-cache class

`hereView`/`remotePoints` are module-shared mutable maps. They are **clean**
today because every consumer copies or consumes synchronously (`race3` §5,
`race5` "ruled out", `triage-world-draw` §2). The rule that keeps them clean:
never hold either across an `await`, and never let a function that awaits call
`herePoints()`. `presence.ts`'s signature cache is the one cache that was tried
and rejected with numbers.

### 6.3 The two ends of the script bridge validate differently

`static/script-host.js` (the frame) and `client/src/worky/scripthost.ts` (the
page) each bound the same message, and in four kinds the frame is more permissive:

| Kind | Frame | Page | A caller sees |
|---|---|---|---|
| `emit` | any string ≤1024, no parse (`script-host.js:212-221`) | requires `JSON.parse` to succeed (`scripthost.ts:286-308`) | `emit('ping','hello')` counted and dropped |
| `say` | `String(text ?? '')` (`script-host.js:752`) | requires `typeof === 'string'` (`scripthost.ts:622-630`) | `sayChatMessage(42)` dropped |
| zone `name` | strips C0+DEL (`script-host.js:316-319`) | strips `\p{C}` (`scripthost.ts:1076-1078`) | a bidi override survives to a handler |
| `npc` | `Number(x)/Number(y)`, no finite test (`script-host.js:765-772`) | rejects non-finite (`scripthost.ts:852-855`) | `NaN` forwarded then dropped |

Also duplicated and unpinned: the `/world/` script-path guard
(`scripthost.ts:1194-1210` vs `script-host.js:1067-1085`), and `START_RE` is a
third spelling of `ZONE_ID` (`part.ts:80`). Fix shape: make the *frame* the
stricter end (its console is the script's own), then add one bounds row per kind
so the two validators are compared as text — the shape `*_bounds_test.go`
already uses. Do not delete either guard; pin it. `doorTarget`, which is the room
vs part decision, is pinned by `part-test`; `room-api-test` pins the script door.

### 6.4 The store's read-modify-write across migration

Pins and revocations are IndexedDB rows keyed `(room, fingerprint)`, with a
`legacy` store for label-keyed rows and an in-page cache (`own.pins`,
`own.revoked`). Three failure shapes: (a) a load re-keys a row in memory and
never rewrites the store, so the old key survives and re-raises the alarm
(`identity.ts:588-592`); (b) a retried `idbDelete` opens a **new** transaction
after a version change and lands after the `put` it was paired with
(`identity.ts:200-205` with `:872-875`); (c) a sweep deletes *by key* a row that
a second tab has already replaced, because the decision was made on a stale copy
(`:640-647`). Fix shape: every mutation is one transaction that reads the row it
is about to change (or compares the `(last,serial)` it decided on); a load that
migrates writes back.

### 6.5 The identity store's multi-tab disagreements

`race6` proved: a bare-`fp` revocation shared by both tabs is never rewritten
(#1); a second tab's version upgrade is what makes a delete stale (#2); a second
tab's re-pin is deleted by the first tab's sweep (#3); two tabs' `put`s on one
key settle last-writer-win with the loser's page disagreeing until reload (#6).
None is a torn row; all are lost updates. The invariant to hold: *the store is
the truth; the page cache is a snapshot; a write re-reads the row it replaces.*

---

## 7. The gates and how to read them

From `phase0-baseline.md` (all run at `1ecba22`, then `a3141a5` adds only client
commits). Run in this order, quiet box:

```
go vet ./...                                              # no output
go test -count=1 ./...                                    # ok stanze ~28s
CGO_ENABLED=1 GOFLAGS=-race go test -json ./... \
  && go run ./cmd/goskipcount -log race.json -v            # exit 0, "no test skipped"
make artifacts-check                                       # "none tracked, all ignored, embed placeholder present"
make readme-check                                          # "overview ok: 80 modules"
npm --prefix client run check                              # tsc, no output
npm --prefix client run lint                               # eslint, empty
npm --prefix client run format:check                       # prettier
npm --prefix client test                                   # "101 ok · 0 skipped · 0 failed", ~146s
./build.sh all                                             # packed 183 files; bin/stanze, bin/selftest
bin/stanze -listen 127.0.0.1:8171 -turn-port 0 -static-dir static && bin/selftest   # 47 checks, 0 failed
make smoke PW=/opt/pw/node_modules/playwright-core         # 1/1 passed
```

```sh
make verify                                                # the whole gate, in one target
```

`make verify` is the gate: `artifacts-check`, `typecheck`, `lint`, `readme-check`,
`gotest`, `gorace`, `clienttest`, `build`, then a selftest against a server it
starts and stops. The individual legs are the twelve commands above if you want
to see one at a time; `make gotest`, `make gorace`, `make clienttest` are the
three that used to have no target at all.

`make check` is still the cheap one — `artifacts-check typecheck lint readme-check
gotest clienttest smoke` (`Makefile:294`). It does not include the race leg, the
build, or `e2e-all`, so "make check green" is not "the gate is green"; run
`make verify` before you believe the tree.

**Green looks like:** the twelve commands above, `uptime` low, no stray
`bin/stanze` (`ss -ltnp | grep ':8[01][0-9][0-9]'`). `phase0` found a load
average of 8.6 on 12 cores and still passed; a single run is not a verdict on a
loaded box.

**Load-sensitive flakes, and how to tell a flake from a break.** Three are named:
two-browser smoke "timeout waiting for a connected remote peer",
`gate-async-test`, and `internal/pq TestRelaySeesOnlyCiphertext`. None fired in
the baseline. Two more from today: `status-test.mjs` flakes ~1 in 8
(`residual-sec.md:528`: 20/20 clean on a quiet run); `join-race`'s `videoMs=15000`
failed at 15.5 s while its own good attempts decoded in 1.4 s (`e2e-ownership`
"Test bugs"). Procedure: re-run the *single* suite once, record both outcomes,
and only then decide. A flake moves; a break is in the same place twice.

**Browser suites that are environment-only on this box — a red there is not
evidence.** `browser`, `join-race`, `deafen` (no remote video decodes; the pair
is `connected/stable` with `w=0`); `mixed-browser` (firefox not installed);
`freeze-late` (pins a repo-local chromium path that does not exist);
`omni` (348 MB model absent). And the eight whose red is their own bug, so the
feature has **no gate**: `budget` (opens IDB v4, client is at v6), `identity`
(its own reload), `hand` (asserts an admin an unrooted room does not have),
`mobile` (flags the deliberate `left:-9999` skip link), `maps` (control guest
stands inside the ellipse), `sealed`/`pq-mesh` (a 26-char room-id regex for a
29-group id, and `joinPage` reads the room before the click), `pq-file` (same
regex; the third guest's frame unproven). `door`/`follow`'s parts check are
**branch behaviour** that merged in `ed99336`; re-read them before calling them
red.

Twelve suites pass and are real coverage: `smoke`, `join`, `tabmute`, `water`,
`quartet`, `relay-quartet`, `relay-nodev`, `screen`, `whisper`, `gate`, `wam`,
`callroom`.

### 7.1 The 33-suite verdict table, in one place

Read this before you interpret a red. From `e2e-ownership.md` §"The 33-row
table"; re-check against the merged tree for `door`/`follow`, whose failures
were branch conflicts that `ed99336` merged away.

| Verdict | Suites | What a red there means |
|---|---|---|
| PASS | smoke, join, tabmute, water, quartet, relay-quartet, relay-nodev, screen, whisper, gate, wam, callroom | a real regression |
| ENV | browser, mixed-browser, join-race, deafen, freeze-late, omni | nothing about the code on this box |
| TEST-BUG | budget, identity, hand, mobile, sealed, pq-mesh, pq-file, maps | the feature has no gate; fix the test first |
| BRANCH | door, follow (one check) | encodes behaviour that has now merged; re-run |
| REAL | world, pos-rate, presence-box, megaphone, floor | a defect; megaphone's is closed by `a3141a5`, and 8 of `world`'s 9 reds were the door/part branch conflict (§9 #12) |

### 7.2 A worked red→green, because "it passes" is not proof

The shape every commit in this tree is expected to show (`phase0` records it
for `look-hold-test`):

```
# 1. red on the pre-fix tree, from a copy, without touching yours:
git archive <pre-fix-sha> client/src | tar -x -C /tmp/opencode/base-<sha>
PAIR_SRC=/tmp/opencode/base-<sha>/client/src node client/tools/<x>-test.mjs   # expect FAIL, note the checks
# 2. green on your tree:
node client/tools/<x>-test.mjs                                               # expect "1 ok · 0 skipped · 0 failed"
# 3. the same on the browser half if the defect is user-visible:
make <suite> PW=/opt/pw/node_modules/playwright-core ROOMSBASE=http://127.0.0.1:8095
```

`_SRC` env vars are how step 1 is done without a `git stash` (`PAIR_SRC`,
`PART_SRC`, `DIRTY_SRC`, `DOOR_PASS_SRC`, `ROOM_SRC`, `MARKS_SRC`, …; the list
is `code-flow.md` §9.1). A fix with no red-on-old run is a claim, not a proof —
and for anything in §6.1 the browser half cannot prove it here, so say
"node-proven, browser-unproven" the way `phase0` does for `tabeffects`.

**One build trap that cost the baseline an hour:** `static/pq.wasm` was corrupt
on arrival — `go build -o` over an existing larger file left one trailing byte
and `WebAssembly.instantiate` refused it, failing five client tests with a
decode error that looks like a source bug. Fixed in `125ef5d` (`build.sh` removes
the file first). If five wasm-dependent client tests fail together, check the
module before the diff.

---

## 8. What is verified clean

Do not re-walk these.

| Thing | Established by |
|---|---|
| `hereView`/`herePoints` aliasing — no mutation or alias bug across the tick | `race3` §5; `triage-world-draw` §2; `review-perf1:36` (three independent passes) |
| No `innerHTML`/`outerHTML`/`insertAdjacentHTML` in `client/src` or `ui/` | `q5` #15, confirmed by grep — every text write is `textContent` |
| The artifact-integrity gate: `pq.wasm` digest checked at pack and at `-static-dir` | `sweep-triage` §3 (`audit/residual-sec` `773f744`, `internal/artifact`); the `static.tgz` archive itself is still unchecked |
| 32 bounds pins across four `*_bounds_test.go`, 0 drift | `q8` "Bounds pins" |
| The face landmarker is one page-wide task, not per-pipeline state, and it stops on a hidden tab | `q4` D3 (`meshOpenTask:144`); `tab-effects.md:81` |
| The presence signature cache was measured and lost; `paintPresence`'s walk is deliberate | `presence.ts:492-502`; `code-flow.md` §10; `tick-tail-test` |
| A burst position frame can never exceed `POS_MAX_JSON` (max legal 136 < 200) | `triage-world-draw` §4 |
| `attach`/`replaceTrack` is one rule asked in one place | `q4` A1 |
| `createMediaStreamSource` is per-track, never per-frame | `q4` A2 |
| One `AudioContext` even under two concurrent `enableMic` | `race4` "checked clean" L |
| No stopped track reaches a sender (`lookPublish` swaps all in one act) | `race4` P/Q |
| `filePump` across a restart is not a hazard (`fileDropPeer` sets `st.dead` first) | `race8` rejected G |
| No relay-bucket leak when `budgetKey` answers `peer:<id>` mid-leave | `race8` rejected F |
| Iterating `state.peers` in this slice has no mutation hazard | `race8` rejected |
| `posSend`/`posOnMessage` contain no `await`, so the counter cannot be torn | `race5` "ruled out" |
| The part-move sequence tables survive (`posForgetPlaces` keeps `seqIn`/`seqOut`) | `race5` headline; `8f3353e` + `dirty-test` |
| The server cannot see names, chat, files, position, media or SDP | `code-flow.md` §4 table |
| CSP meta equals the header policy minus `frame-ancestors` | `WRAP-UP.md` list item 3; `csp_test.go` |
| `peerid-test`, `protocol-wire-test`, `roommode_test.go` pin their vocabularies | `debt-latest-branch` §3 |
| `exports-test` passes (18 seams) and no new dead export | `debt-latest-branch` "Verified clean" |
| The `part.ts` two-door header matches `doorTarget` after the merge | `part.ts:1-36,87-140`; `part-test` |

---

## 9. Open questions worth a decision

There **is** a `quality-triage.md` in `/root/stanze/reports/` (it did not exist
when this document was first drafted, so the whole of this section was written
from the other reports and then reconciled against it). Its `NEEDS-DECISION`
list is four items; three are folded in below (#7, #14, #15), and its §3 is the
shortest version of the decisions the corpus leaves open. The rest are from the
reports themselves, ordered by how much they change the code.

1. **Defect 1: forget on membership, or on part?** `UNFUCK-PLAN` says
   membership. The stationary page's sweep (`roomworld.ts:1583`) still forgets a
   peer on another part; `8f3353e` chose "keep the sequence, drop the places"
   for the mover. Doing the same on the stationary side is the consistent answer
   and is what the plan asserts; confirm that a peer on another part should keep
   its counters (it is not drawn there, so the only cost is table growth).
2. **The reset with two pins.** `pinReplaced` refuses to guess, so a reset in a
   room with two pinned devices writes no revocation. That is defensible
   security (never revoke a stranger) but it is the one path where the alarm the
   pin store exists for stays silent. Decision: accept it, or revoke `peer.fp`
   from the closed pair (no guessing needed).
3. **Audio is attached and gated by gain, not detached.** `setRouted` attaches
   and `applyGain` writes 0 (`volume.ts:64-76`; `audio.ts:431`). That is why
   turning a guest down still lights their talking dot and why `deaf` is a gain,
   not a detach. An agent who "fixes" this by detaching breaks the talking light
   and the deaf toggle. Leave it.
4. **`mapstate` deliberately survives a part move.** `stReset` runs only on
   `worldLeave(false)` (`roomworld.ts:702-710`). A part is a map of the same
   room; `WA.state` is the room's. Do not "fix" the apparent leak; the one real
   gap is `mapStateStats`, which no reset clears.
5. **The door split: part vs room.** On `main` a `part:` door keeps the call; a
   WorkAdventure spelling (`conference.tmj#from-office`, a full address, a
   `#r=` link) *joins another room* via `leaveRoom`. `part.ts`'s header, the
   code, and the reworked `roommode-path-test` say so; `docs/WORLD_CONTRACT.md`
   §7 still reads as if parts were the only kind. A script may name a part and
   never a room. This is the merged design (`ed99336`); do not re-derive the
   old one from the docs.
6. **`state.wait` has two writers on purpose.** `gate.ts:644` (from a sealed
   admin frame) and `:754` (from `applySeat`) both increment it; `wait-record-test`
   pins that the wire does not move `waitingRoom`. Do not "single-source" it
   without reading that test.
7. **`waiting-banner` does not exist in the markup.** `host.ts:191` and
   `dom.ts:116` name an id `index.html` never ships, so `paintWaiting`'s notice
   never draws and `body.self-waiting` styles nothing. Either add the node or
   delete the branch — `join-seat-test` mentions the id, so it was intended.
8. **`dead-code.json` is stale and read by nothing** (7 of 28 line numbers
   already wrong). Delete it, or add the checker that makes it real; do not leave
   it looking authoritative (`UNFUCK-PLAN` phase 3; `debt-latest-branch` U1).
9. **The world kind cache.** A room re-created after an idle sweep takes its kind
   from `Hub.kinds`, not from the join, when the join sends no mode — by design,
   and a popular server can forget the kind and resurrect a call as a world. Keep
   the behaviour, but decide whether "a call room that empties keeps its kind"
   should be a lease rather than old-entries-out.
10. **`-behind-proxy` now refuses to start without `-allowed-origin` /
    `-trusted-proxy-cidr`.** Deliberately breaking, documented in README and both
    `deploy/*.json`; verify the CIDR matches the real proxy before deploying. No
    migration shim, correctly.
11. **`tabeffects` has never passed on this box.** The logic half is proven
    red-on-old/green-on-new (`look-hold-test`); the browser half's only failing
    check is "the new peer decodes a picture at the canvas size", an ENV decode.
    Record it as unproven, never as green.
12. **`world`'s 8 door/part failures on `main` were branch conflicts, not bugs.**
    The table above keeps them in `REAL` because that is what `e2e-ownership`
    ran against. Re-running `world` on the merged tree showed **1** failure
    ("the gate leaves the audio sender alone"), unrelated to doors
    (`e2e-ownership` "Branch check"). Do not treat a red `door`/`follow` from a
    pre-`ed99336` log as live.
13. **The server's CSP and header order are load-bearing.** `securityHeaders`
    (`main.go:774-850`) drops `X-Frame-Options` only for `script-host.html`;
    `csp_test.go` pins the meta tag to the header policy. A new route or a new
    static file is a CSP change — read `main.go:701-757` before adding either.
14. **Does the floor cross the wire at all?** `quality-triage` §5 #1: `handFloor`
    is a per-page singleton (`ui/floor.ts:212`), `grant()` mutates only the
    host's copy, and no sealed kind carries a holder — so `floor-e2e`'s premise
    ("every page reads the same holder") cannot hold. Ship a `{k:'floor'}`
    grant, or drop the e2e's cross-page assertions. This is the decision that
    makes defect 3 fixable; without it the head-lookup fix only stops the
    corruption.
15. **The device picker's label-less policy.** `quality-triage` §3: the
    `<select>` drops a stored camera with no label yet (`devices.ts:103-109`,
    guarded on `complete`) and the toolbar menu keeps it (`:171`, guarded on
    `!seen`). Pick one; extracting the shared row builder (`q4` item 1) only
    makes the choice visible, it does not make it.
16. **`insideFps` is not quite dead.** `quality-triage` §5 #3: `pq-browser-e2e.js:222`
    spreads it into `snapshot()`. Deleting the field needs that line removed too,
    so `q1`'s "safe delete" is a two-file change, not one.

---

### Appendix: the one-paragraph version

If you read nothing else: the tree is green on the phase-0 gate, the biggest
live defect is the stationary page's position sweep forgetting a peer on another
part (`roomworld.ts:1576-1584`), the biggest unfixed security defect is the
`budgetKey` data race (`signaling.go:906`), the most common shape of a new bug is
a decision read before an `await` and applied after it (§6.1), and the most
common way to waste a day is to trust a comment, a "green" test, or a browser
suite on this box without reading §4 and §7 first.
