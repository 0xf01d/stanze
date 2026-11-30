# Race triage — eight reports against `a3141a5`

Read-only. Everything below was re-run or re-read at `a3141a5` (tree is *two* doc
commits ahead on `main`, `2b05702`/`4478dae`, both `QUEUE.md` only — nothing in
code changed since the reports, so no `ALREADY-FIXED` verdicts). Probes under
`/tmp/opencode/raceN` were re-run; scratch at `/tmp/opencode/rtriage/`.

Counts (44 findings): **30 CONFIRMED · 10 CONFIRMED-BUT · 1
CONFIRMED-UNREACHABLE · 2 FALSE · 1 NEEDS-DECISION.**

The headline correction: **race1 #5 is FALSE.** Its probe hand-writes
`state.w = 'B-scalar'` instead of running `enterRoom`, and the real `enterRoom`
derives through the page-global `RoomKey`, whose `stopRun()` settles room A's job
as `superseded` before it can land. The missing `wGen` bump is real but not the
bug claimed. Details in §2.

---

## §1 Verdict table

`Proof` = re-run probe (quoted in the notes) or the line that decides it.
`Blast` = what a user gets.

### race1 — sealed handshake

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| 1 | race1 #1 | `handshake.ts:136`+`:268` | **CONFIRMED** | `probeA`: `after the answering bundle : 3` `peer.pub.id : ""` `RESULT: NO idv after the restart` | a restarted pair is keyed-and-silent for the call; both guests listed, no media/chat, no error |
| 2 | race1 #2 | `gate.ts:332`→`:350`, `:256` | **CONFIRMED** | `probeB`: `steps signed: 2` `auth after: n=1, admins=[111,222]` (333 lost) | role list forks; the losing page can never hand a cold joiner a chain |
| 3 | race1 #3 | `handshake.ts:533`→`:539` | **CONFIRMED** | `probeC`: `peer.keys = PRESENT` `transcript = "transcript-for-sid-1"` `pub.sid = "sid-2"` | stale keys/transcript on the restarted pair; every later frame fails AAD |
| 4 | race1 #4 | `handshake.ts:1004` | **CONFIRMED-BUT** | `probeD`: `frames sent: ok,ok`; but `sealedInitiate` sends `hello` **once** (`:571`), and the socket is ordered — no duplicate `hello` is produced | needs a duplicated control frame; then two `ok`s, one transcript kept. Low today |
| 5 | race1 #5 | `gate.ts:1306`/`:1313` vs `room.ts:261` | **FALSE** | `p5b`: `A was superseded by enterRoom's own derive; its scalar never installs`; disproving line `roomkey.ts` `derive(): this.stopRun()` → `settle(…, superseded())` | none as claimed; the `wGen` gap is a latent smell (§2) |
| 6 | race1 #6 | `handshake.ts:685`→`:687` | **CONFIRMED** | `probeF`: `appPending : 5,6` after a gap reset inside the flush | old-epoch frames replayed into the new pair; `gapResets` climbs to `GAP_RESETS_MAX` → refused |

### race2 — room lifecycle

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| 1 | race2 #1 | `room.ts:316-317` vs `513/497` | **CONFIRMED-BUT** | `lifecycle-probe` G: `G4 clock RUNNING` `G5 speakTimer` `G6 socket opened` on `state.room==="" leaving===true` | real, but the window is **before** `connectWS`; needs a `leave()` during the pre-socket awaits (leftover refused-pass `setTimeout`, or `e2eApp.leave`) |
| 2 | race2 #2 | `signaling.ts:51-58`+`114` | **CONFIRMED** | `lifecycle-probe` B: `scheduled delays: [500,500,500,500]` (the `10`s are the probe's own timers) | constant 500 ms backoff: ≈120 dials/min/tab against a down server, not the 500→10 000 ladder |
| 3 | race2 #3 | `signaling.ts:151` vs `162`, `room.ts:400` | **CONFIRMED** | `lifecycle-probe` D: `D2 onclose===null onmessage===function` `D3 self==="dead-peer-id"` | a queued frame after leave rewrites `state.self`/`waiting`/`mode`. Merged with race8 B |
| 4 | race2 #4 | `roommode.ts:118-122` | **CONFIRMED** | `lifecycle-probe` E: `E2 mode==="call"` while `state.room==="room-e-new"` | a new room renders the old room's app; `worldEnter` is released early |
| 5 | race2 #5 | `room.ts:277` + `gate.ts:141` | **CONFIRMED-BUT** | `lifecycle-probe` C proves the writes; but `own.entering` keeps a second `enterRoom` out until this one's `finally` (`:352`) | needs the stale join's tail + a *later* join; consequence real (B anchored to A's root), same trigger as #1 |
| 6 | race2 #6 | `room.ts:191/198` vs `201` | **NEEDS-DECISION** | `probe` F + the write order at `191/198`; comment at `187-190` says write-before-guard is deliberate | fixing it changes the door-join contract; the "fix" may reintroduce the door case |

### race3 — world loop

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| 1 | race3 #1 | `roomworld.ts:1024-1045` | **CONFIRMED-BUT** | report's own status: UNPROVEN as run; control flow read off; needs a map that calls both `WA.room.load` and `WA.nav.goToRoom` (no shipped map does) | loser reports `landed=true`, poisons `partFrom`; generation still keeps one map. Merged with race7 #5 |
| 2 | race3 #2 | `roomworld.ts:1031-1036` | **CONFIRMED-BUT** | `:1035` hard-codes `''` not `baseOn`; `state.room` read at restore time | on a part-load failure + leave → `worldEnter('')` throws, swallowed (`:1035`), blank map no note |
| 3 | race3 #3 | `roomworld.ts:944-953`+`972-976` | **CONFIRMED** | `doorOn = zone.id` at `:946` **before** `if (now < doorCool) return` at `:947`; `leave` clears it (`:943`) | re-enter a just-used door within 3 s → it will not fire until a third crossing. S3 |
| 4 | race3 #4 | `roomworld.ts:1597-1643` vs `1481-1588` | **FALSE** | report itself: "I can not construct a frame … `points` is `new Map(hereView)` in the same turn"; only `run()` calls both, in order (`:795,:798`) | none on the page path |

(#5 `hereView` shared: the report marks it "not a finding" and I agree — every
reader gets a copy or consumes it synchronously.)

### race4 — media / effects

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| F1 | race4 F1 | `devices.ts:265-266,803` vs `989-1004` | **CONFIRMED** | `probe6` R: journal `null` then `second-cam`, `cam=false sender=second-cam:live` | camera button off, light on, peer receives live video. Privacy |
| F2 | race4 F2 | `devices.ts:873-874,980-981` vs `891-900` | **CONFIRMED** | `probe3` A/E/F: `state.mic=true (host asked off)` `gain=1` | a host mute during the prompt is silently undone. Privacy |
| F3 | race4 F3 | `screen.ts:144-197` (no guard/token) | **CONFIRMED** | `probe7` S: `prompts=2` `after stopShare: share-1=live share-2=ended` | a capture survives "stop share" with no handle; runs to tab close. Privacy |
| F4 | race4 F4 | `screen.ts:155-161` vs `room.ts:407-414` | **CONFIRMED** | `probe7` T: `state.screen=set room="" capture=live` | share resolved after leave: capture with no call and no visible stop |
| F5 | race4 F5 | `look.ts:2536-2565,229` | **CONFIRMED** | `probe3` K / `probe7` U: `clocks=2 canvasTracks=2`; `leave() terminates none` | one orphan worker+canvas+capture per lost race; local cost only |
| F6 | race4 F6 | `look.ts:2421-2438` vs `2440-2455` | **CONFIRMED** | `probe5` I2: `finalFreeze=true stillHeld=true` | user unticks freeze, believes live, peers get the still |

### race5 — positions / presence

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| 1 | race5 #1 | `positions.ts:529-537` vs `:481`, `:642-650` | **CONFIRMED-BUT** | `probe`: `FAIL n=2 opens again` `open=8`; but `posFrame` clamps `x/y` to `POS_MAX_POINT` (`:378-379`), so a **this-build** peer cannot send an illegal place | mechanism real; the *honest* daily trigger is #2 (admission). Needs another build/hostile sender for the illegal-place form |
| 2 | race5 #2 | `positions.ts:561` vs `:441` | **CONFIRMED** | `probe2`: `FAIL the first frame after admission is accepted` `open=31 in=0` | every admitted-from-waiting guest is undrawable on every page until a new sid. Daily |
| 3 | race5 #3 | `presence.ts:358-375` vs `roomworld.ts:1386` | **CONFIRMED** | `probe3`: `routed=true mic=false`, `5 later ticks: 0 touched`, restored only by walk-out-and-back | stepping **off** a speaker zone takes the mic and nothing puts it back; "my mic died" |
| 4 | race5 #4 | `roomworld.ts:1026-1031`+`:718` | **CONFIRMED-BUT** | report: UNPROVEN; mechanism is `posForgetPlaces` then frames during `loadWorld`; saved by `awayPart` except for a no-part frame | a base-map peer drawn once at its base pixel on part B. One tick |
| 5 | race5 #5 | `peers.ts:385` vs `:394` | **CONFIRMED** | `paintPresence()` at `:385` before `state.peers.delete(id)` at `:394` | "N others"/`hearing` names a guest for ≤1 tick. Cosmetic |

### race6 — identity / stores

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| 1 | race6 #1 | `identity.ts:588-592,833-836` | **CONFIRMED** | `p1`: `after reload keys:[…]` `pinState: rollback` | a taken-back revocation returns on reload; the security click is undone |
| 2 | race6 #2 | `identity.ts:872-875,200-205` | **CONFIRMED** | `p5`: `store keys after rename: []` `pinState: new` | renamed pin deleted by a retried delete on a stale handle |
| 3 | race6 #3 | `identity.ts:640-647,796-799` | **CONFIRMED** | `p6`: `A swept; fp-0 row left: false` `B map has fp-0: true` | a second tab's re-pin is deleted; tabs disagree until reload |
| 4 | race6 #4 | `identity.ts:557-599` | **CONFIRMED** | `p9`: 40 rows before load, 40 in map, 40 on disk after two loads | over-cap store never swept; storage hygiene only |
| 5 | race6 #5 | `bans.ts:111,78` | **CONFIRMED-UNREACHABLE** | `p12` mechanical; only caller `room.ts:287` runs before `connectWS`, so no peer exists to ban during the read | would need a second `banLoad` caller without a socket teardown |
| 6 | race6 #6 | `identity.ts:921` vs `875` | **CONFIRMED** | `p11`: store label `reset`, A `reset`, B `renamed`, reload `reset` | two tabs disagree on one label until reload. Cosmetic |

### race7 — script host / painted DOM

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| 1 | race7 #1 | `scripthost.ts:935-948`, `roomworld.ts:592` | **CONFIRMED** | `probe-event-early`: `handler ran 0 times for the event the page acknowledged` | a map `evt` arriving while the frame imports is counted `recv` and lost |
| 2 | race7 #2 | `sidepanel.ts:215` | **CONFIRMED** | `probe-sidepanel-reload`: `attached:2 detached:1`; tab click `detached:2` | every repaint reloads each panel iframe (scroll/form lost) |
| 3 | race7 #3 | `stats.ts:843-906` vs `room.ts:501-503` | **CONFIRMED** | `probe-stats-after-leave`: 2 writes after clear, panel hidden | in-flight stats round repaints a hidden panel; stale rows leak into next room |
| 4 | race7 #4 | `sidepanel.ts:329-336` | **CONFIRMED** | `probe-pagewire-leak`: listeners `[1,2,3,4,5]` | one click listener per map mount; `pageCloseAll` runs N times. Leak |
| 5 | race7 #5 | `roomworld.ts:1019,892` | **CONFIRMED-BUT** | `probe-double-move`: structural, `roomLoads:1 navRooms:1`, generation keeps final state | two teardowns/HEADs for one move; self-healing. Same defect as race3 #1 |
| 6 | race7 #6 | `navapi.ts:181-195` | **CONFIRMED-BUT** | report: UNPROVEN live; `armed=null; paint(null)` before the staleness test | a stale click is consumed and opens nothing; needs browser event timing |

### race8 — sockets / peer

| id | source | file:line | verdict | proof | blast |
|---|---|---|---|---|---|
| A | race8 A | `signaling.go:906-914` vs `hub.go:474/479/527/528` | **CONFIRMED** | my `-race` probe (below): `budgetKey signaling.go:907` vs `Hub.leave hub.go:531`; `:910` vs `joinMode hub.go:401` | data race (UB) + a future `-race` test turns CI red; **green today** because no test drives it |
| B | race8 B | `signaling.ts:151` vs `113-124`, `room.ts:397-406` | **CONFIRMED** | `client-probe`: `queued frame from the replaced socket drags state.self back` | a live session bound to a dead peer id; every pair's AAD re-keys. Merged with race2 #3 |
| C | race8 C | `handshake.ts:268-323` vs `peers.ts:291-295` | **CONFIRMED** | `client-probe-c`: `queued SECOND OFFER applied to the NEW peer connection` | a restart leaves `peer.desc`/`pending`; new pair clobbered by old SDP |
| E | race8 E | `signaling.ts:312-319`, `:330` | **CONFIRMED** | `client-probe-e`: `leftover enc re-created the peer that just left` `ghost has no connection` | permanent phantom guest in the count/roster until next churn |
| D | race8 D | `files.ts:1039-1054` | **CONFIRMED-BUT** | `client-probe-d2`: `dc.onmessage SURVIVED`, but `D4` **fails** — no state kept (`!peer.keys` guards) | dangling handler only; latent trap, no corruption today |

---

## §2 False, unreachable, already-fixed — bluntly

**FALSE — race1 #5.** The report and `probeE` claim `enterRoom` writing
`state.w` lets room A's scalar install into room B. The probe simulates
`enterRoom` by writing `state.w = 'B-scalar-from-enterRoom'` by hand; the real
`enterRoom` (room.ts:260) calls `deriveRoomW(pass, room)`, which is
`roomKeys.derive` on the **page-global** `RoomKey`. `derive()` begins
`if (this.queued) settle(…); this.stopRun();` and `stopRun` does
`settle(held.job, '', superseded())` + `worker.terminate()` — so room A's run is
settled *rejected* the instant room B asks, and `adoptGate`'s `.catch` hits
`if (tookSuperseded(err)) return;` before writing anything (handshake.ts:1320).
My corrected probe (`p5b.mjs`, capturing every worker) shows it:

```
after A adopt: workers = 1  A.dead = false  busy = true
after B derive: workers = 2  A.dead = true
after A worker answers late, state.w = ""
B derive answered = "B-scalar"
final state.w = "B-scalar"
RESULT: A was superseded by enterRoom's own derive; its scalar never installs
```

The missing `wGen` bump is a real inconsistency (the guard at :1313 is not what
protects this path — the singleton is), and I'd still add the bump as
belt-and-braces, but **the reported bug does not exist**. Do not spend a fix on
the reported interleaving; if anything, the one-line `own.wGen++` in
`enterRoom` is cheap insurance, not a repair.

**FALSE — race3 #4.** The author says it themselves: "I can **not** construct a
frame where an NPC lands on a guest … `points` in `step` is `new Map(hereView)`
… same synchronous turn." Only `run()` calls `syncPeers` then `step`, in order.

**CONFIRMED-UNREACHABLE — race6 #5.** `banLoad`'s `clear()` can wipe a
concurrent `banPeer`, mechanically (`p12`), but the only caller is `room.ts:287`
before `connectWS()`. There is no peer to click "ban" on and no rail to click it
from. It becomes real the day a second `banLoad` caller exists.

**False severity — race3 #1 / race7 #5 / race5 #4** are the same `movePart`
family: real control-flow holes, but the *generation counter still installs one
correct map*. What breaks is accounting (`partFrom`, a redundant frame) or, for
the `state.room` restore, one tick of a wrong avatar. Not the "wrong map" the
`High` labels imply.

**No ALREADY-FIXED.** `main` is `a3141a5` + two `QUEUE.md` doc commits. Nothing
in code has moved.

**One structural note on race8 A:** CI (`build.yml:379-386`) runs
`CGO_ENABLED=1 GOFLAGS=-race go test -json ./...` and fails on non-zero. But
`go test -race ./...` on the untouched tree is **green** (I ran it: `ok stanze
54.909s`). So "CI would fail" is only true of a test that drives `spend` vs
`leave`/`sweepIdle` from two goroutines — which none does today. It is a real
latent UB and a hair-trigger for the next `-race` soak, not a red gate now.

---

## §3 Needs a decision

**race2 #6 — `enterRoom` writes `worldStart`/`joinedPass` before the
`own.entering` guard** (room.ts:191/198 before 201). The comment at 187-190 says
this is *deliberate*: a door join runs after `leave()` and must still be handed
its start area and passphrase, so those two writes have to precede the guard.
The cost is that a second submit refused by the guard still overwrites the
in-flight join's start area/passphrase. You cannot "just move the writes below
the guard" without breaking the door path. Options:

- split the guard: capture the door's `(start, pass)` into a per-join local
  rather than module fields, and keep the guard first; or
- keep the writes and have `join-form` check `own.entering` and say "a join is
  already loading" instead of silently swallowing the click.

Recommendation: the second (UI honesty) is smaller and does not touch the door
contract.

---

## §4 Root-cause clusters — one fix shape, all call sites

### (a) `await` with no re-check (the big one)

**Shape:** before the `await`, capture a token (room id / generation / `sid` /
`seqOut`); after it, bail if the token changed. `worldEnter` already does this
correctly (roomworld.ts:400/404/418/420) — copy that shape.

Members and their post-await re-check site:

- **race1 #3** `handshake.ts:533` — `sealedSigned` awaits `idKey.sign`, then
  installs `peer.keys`/`transcript`. Fix: capture `peer.gen` before the await,
  bail if `peer.gen !== gen` (the counter already exists, `:271`).
- **race1 #6** `handshake.ts:685` — `sealedFlushApp` snapshots `held` and loops
  across a possible `sealedGapReset`. Fix: capture `peer.gen` and break the
  loop when it changes (same token as #3).
- **race1 #4** `handshake.ts:1004` — guard `!peer.keys && !peer.keyPromise`
  read before `sealedRespond`'s await. Fix: set a `peer.responding` flag before
  the await, as `sealedSendIdentity` already sets `sentId` (`:136`). Low.
- **race2 #1/#5** `room.ts:316-317,277` — `callClock.begin()`/`startSpeaking()`/
  `setRoot` run after the join's awaits with no `state.leaving`/room check. Fix:
  `if (state.leaving) return;` after the last await before the timers, and
  `if (state.room !== room) return;` before `setRoot`.
- **race4 F1/F2** `devices.ts:265-266,803,873-874,980-981` — `adoptCam`/
  `enableMic`/`enableCam` write state after a `getUserMedia` await. Fix: read the
  intent (`state.cam`/`state.mic`) *again* after the await and if it flipped off,
  stop the freshly opened track and return (do not adopt).
- **race5 #2** `positions.ts:441` — `posSend` has no self-waiting guard. Fix:
  `if (state.waiting) return;` at the top of `posSend` (cheapest, closes the
  admission hole), and/or `posForget(peer)` in `applySeat` on `wasHeld && !waiting`.
- **race3 #1/#2** `roomworld.ts:1027,1035` — `movePart`'s `.then(()=>true)` turns
  a stale-generation *return* into success. Fix: `worldEnter` should reject (or
  return a sentinel) when `gen !== generation`, so `landed` is false; and restore
  `baseOn`, not `''`, at `:1035`.
- **race7 #3** `stats.ts:854→894` — capture a generation before `getStats()`,
  bail after it, as `worldEnter` does.
- **race7 #1** `scripthost.ts:935` — `event()` posts into a non-`ready` frame.
  Fix: hold via `seedHold` (as `state` does) or return `false` while
  `box.phase !== 'ready'` so `eventIn` does not count it.

### (b) `movePart` raced by two doors

**Sources:** race3 #1, race7 #5 (same defect).
**Shape:** one in-flight move guard on `movePart` (an `own.moving` boolean set
before the first await, cleared in `finally`), so the second door's move is
refused rather than starting a second `worldLeave`. Additionally make
`worldEnter`'s stale return *not* count as landed (cluster (a)). Call sites:
`walkToPart` (roomworld.ts:892) and `door` (roomworld.ts:982) both funnel into
`movePart` (1019); the two independent rate windows
(`roomapi.ts:loadWindow`, `navapi.ts:roomWindow`) are the reason both get
through, so the guard belongs at `movePart`, not in either script gate.

### (c) a stale socket frame after leave / replace

**Sources:** race2 #3, race2 #4 (both need the late frame), race8 B (same).
**Shape:** two lines. In `connectWS` (signaling.ts:118) and `leave`
(room.ts:400) set `old.onmessage = null` alongside `old.onclose = null`; and as
belt-and-braces, first line of `ws.onmessage` (`signaling.ts:151`):
`if (state.ws !== ws) return;`. That single guard also kills race2 #4 (the old
room's `joined`→`adoptRoomMode` can no longer land) without touching
`roommode.ts`. Call sites: `connectWS`'s replace path and `leave`'s close path
are the only two places a socket is detached.

### (d) the identity store's read-modify-write

**Sources:** race6 #1, #2, #3 (and #4 as hygiene).
**Shape:** the store is authoritative; the page's map is a cache. Concretely:

- **#1** `loadPins`: when it re-keys a bare-`fp` `revoked` row, *write* the
  re-keyed row (`idbPut`) and *delete* the old key, instead of only filling
  `own.revoked` (identity.ts:591).
- **#2** `renamePin`: do the delete and the put in **one transaction** (or
  `put` first then `delete` only if the row still matches the old label), so a
  stale-handle retry cannot reorder past the put. The retry in `idbRequest`
  (`:200-205`) is the reordering agent.
- **#3** `sweepPins`: delete by the `(last,serial)` it decided on, inside the
  same transaction that re-reads the row, not by key against a stale
  `own.pins` copy (`:640-647`).
- **#4** call `sweepPins()` at the end of `loadPins`, as `banLoad` calls
  `sweepBans()`.

Call sites: `pinWrite` (796), `pinPeer` (833), `renamePin` (872), `resetDevice`
(921), `loadPins` (557).

### (e) one-way latch (not in the brief's clusters, but the same shape)

**race5 #3** `setVoiceReach` (presence.ts:358-375) detaches the mic on *leaving*
a speaker zone and `route()` (`roomworld.ts:1386`) has no edge to re-attach,
because `wanted`/`hearsOnly` did not change. Fix: move the re-attach into
`route`'s condition — treat `reachesVoice(peer) !== voiceReach.has(peer)` as a
reason to call `setRouted` (or simply re-`attach` audio for every id whose
`voiceReach` membership changed *and* whose route is on). The `setVoiceReach`
call must stay **after** `route` (8f3353e's ordering), so this is an *addition*
to `route`, not a move back. Note the brief attributes the move to `a3141a5`;
it was `8f3353e` — `a3141a5` only changed `proximity.build` to ask `speaksTo`
for every pair (which is what makes the on-path attach work and the off-path
hole visible).

### (f) position counter spent before a possible refusal

**Sources:** race5 #1 + #2. **Shape:** `posSend` records `seqOut` only for a
blob that came back (`:481`, already conditional on `sealBatch`), so the send
side is not the hole: the hole is the *receiver* refusing a fresh `n` before
`markSet(seqIn)`. Two correct fixes, either is enough: (i) `posSend` returns
early while `state.waiting` (kills #2, the reachable one), or (ii) `openBody`
tries the `n` carried in the *opened* plaintext on a second pass, so a receiver
that refused k can still open k+1 (kills #1 and #2 and any future refusal). (ii)
is the durable one; (i) is the one-line daily win.

### (g) Go budget key

**race8 A.** Shape: read `p.room`/`p.leaveRoom` under `h.mu` in `budgetKey`
(turn it into `h.budgetKeyOf(p)`), or snapshot both into locals once at the top
of `routeFrame` and thread them to `spend`/`delivered`/`nothingReached`/`forget`.
`hub.go:461-483` already documents exactly this hazard for the peer map — this
is the missed sibling. Call sites: `signaling.go:703,737,748,930`.

---

## §5 The eight to fix first, ranked

Ranked by (a) proven, (b) reachable, (c) blast radius. Every one below is
**reproduced**, not inferred.

1. **race5 #2 (+#1) — a guest admitted from the waiting room is invisible
   forever.** `positions.ts:441` (no self-waiting guard) / `:561` (`held`
   refusal) / `:642` (`openBody` can only guess `last+1,last,0`). Proven by
   `probe2` (`open=31 in=0`, only a new sid recovers). Every held guest hits it.
   Fix: `if (state.waiting) return;` in `posSend`, and/or `posForget` on admit.

2. **race5 #3 — stepping *off* a speaker zone kills the mic for the call.**
   `presence.ts:358-375` detaches; `roomworld.ts:1386` never re-attaches because
   the route did not change. Proven by `probe3` (`routed=true mic=false`,
   restored only by walk-out-and-back). Fix: let `route` see the `voiceReach`
   change. (`setVoiceReach` after `route` is correct — keep it.)

3. **race4 F2 — a host mute during the permission prompt is undone.**
   `devices.ts:873-874` (and `980-981`). Proven by `probe3` A/E/F
   (`mic=true gain=1` after the host asked off). A guest never touched a button.
   Fix: re-read `state.mic`/`state.cam` after the `await`; stop the new track and
   return if it flipped off.

4. **race1 #1 — a restarted pair can never handshake again.**
   `handshake.ts:136` (`if (peer.sentId) return`) vs `:268` (`sealedRestart`
   clears everything *but* `sentId`/`initiating`/`sentPub`/`sentBundle`).
   Proven by `probeA` (`peer.pub.id : ""` after the answering bundle). Any gap,
   bad-frame or "device was reset" leaves both guests listed and silent. Fix:
   reset `sentId` (and the sibling flags) in `sealedRestart`, or key `sentId` on
   `peer.pub.sid`. **No existing test catches it** — `restart-track-test` checks
   keys/tx/gen only, `identity-bundle-test` drives a single first handshake.

5. **race4 F1 — the camera button says off while live video reaches peers.**
   `devices.ts:265-266` reads `wasOn` before `await adoptCam`; `:803` writes
   `state.camTrack` unconditionally. Proven by `probe6` R (`cam=false
   sender=second-cam:live`). Privacy, and the next press reuses the orphan with
   no prompt (`probe5` G3). Fix: same post-await re-check as #3.

6. **race4 F3 — a double-click on share leaves a capture running with no
   handle.** `screen.ts:144-197` has no "already sharing" guard and no request
   token. Proven by `probe7` S (`after stopShare: share-1=live`). The orphan is
   in no state field, so `leave()` cannot stop it. Fix: an in-flight token; drop
   a stream whose request is no longer current.

7. **race2 #2 — the reconnect backoff is a constant 500 ms.**
   `signaling.ts:114` (`connectWS` starts `cancelReconnect()`) vs `:64`
   (`cancelReconnect` sets `state.reconnectDelay = 500`), undoing `:54`'s
   doubling one statement later. Proven by `lifecycle-probe` B
   (`[500,500,500,500]`). A down server is dialled ~120×/min/tab. Fix: clear the
   timer without resetting the delay; reset only on `onopen` (`:136`).

8. **race8 A — `budgetKey` reads peer state unlocked; a `-race` test fires the
   detector.** `signaling.go:906-914` vs `hub.go:474/479/527/528`. Proven with
   my own `-race` test: `budgetKey signaling.go:907` vs `Hub.leave hub.go:531`,
   and `:910` vs `joinMode hub.go:401`. CI is **green today** only because no
   test drives both goroutines; it is a real latent UB and the next `-race`
   soak turns the gate red. Fix: lock the two field reads, or snapshot them at
   the top of `routeFrame`.
