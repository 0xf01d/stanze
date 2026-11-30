# Race hunt — positions, presence, the files channel

Commit `a3141a5`. Slice: `client/src/state/positions.ts`, `client/src/room/presence.ts`,
`client/src/room/files.ts` (wire arm), `client/src/worky/proximity.ts`,
`client/src/state/sealed.ts` (`reachable`).

Probes are in `/tmp/opencode/race5/`: `probe.mjs` (positions + counter),
`probe2.mjs` (waiting room), `probe3.mjs` (voice reach). Each bundles the real
module with a stub that keeps the one promise under test.

**Headline:** the brief's premise holds — `posForgetPlaces` keeps `seqIn`/`seqOut`
and drops only `remotes`, and `client/tools/1euro-test.mjs` (12/12) and
`client/tools/move-test.mjs` (13/13) pass on this commit. The races are not in that
change; they are in the *refusal* paths beside it.

---

## 1. A refused position frame permanently kills that pair's stream — HIGH

`client/src/state/positions.ts:529-537` (`posOnMessage`) and `:642-650` (`openBody`)

`posOnMessage` refuses a frame **before** it records the counter, but the sender
already spent the counter in `posSend` (`:481 markSet(seqOut, … n+1)`). The receiver
then has `seqIn[peer] = k-1` while the sender is at `k+1`. `openBody` can only try
`last+1`, `last`, `0` — it can never name `k+1`, the number the sender put in the AAD
and the plaintext.

Three ways to reach the refusal, all with a **legal, keyed peer**:

* `illegal` — a place outside `0..POS_MAX_POINT` (`:530`). A page of another build,
  or a peer whose walker is unclamped, trips it.
* `replay` — a frame whose `n` is not `> seen` (`:536`). One duplicate on the wire.
* `held` — the waiting-room window, which is finding 2 and needs no hostile peer.

Numbered interleaving (illegal place; probe `probe.mjs`):

```
  sender:  n=0  ──sealed, aad n=0──▶  receiver: accepted, seqIn=0, remotes[p]=…
  sender:  n=1  ──sealed, aad n=1──▶  receiver: posPlaceLegal fails → illegal++, RETURN
                                      (seqIn stays 0; sender already at 2)
  sender:  n=2  ──sealed, aad n=2──▶  receiver: openBody tries 1, 0, 0 → all fail → open++
  sender:  n=3 … n=40                → every frame open++ ; remotes[p] frozen at n=0
```

What breaks: the peer's avatar is frozen at its last good place for the rest of
the call, `posDrops.open` climbs once per frame, and `worldStats.recv` stays flat —
the exact "looks like a pair that never moved" the counters were added to fix, now
permanent. The pair only recovers on a new `sid` (`markOf` → undefined → `openBody`
tries 0 again), i.e. a rejoin or a pair restart. `remotePoints` keeps handing out the
stale place, so `judge` routes the pair on a ghost.

Proven: `node /tmp/opencode/race5/probe.mjs` — after one illegal place, `posDrops.open`
is 8 and `seqIn` is still 1 for the eight following frames; the probe asserts
`'n=2 opens again'` and fails, which is the finding.

Severity: HIGH — one bad frame, from a peer that is otherwise honest, is a permanent
one-way blindness, and the counters report it as `open` (a crypto fault) rather than
as a lost counter.

---

## 2. A guest admitted from the waiting room is invisible to every page — HIGH

`client/src/state/positions.ts:561` (`posOpened`, `held`) vs `:441` (`posSend`, no
self-guard)

`posSend` guards each **peer** with `reachable(peer)` but never checks this page's
own `state.waiting`. A held guest therefore runs its normal send loop and spends a
counter per frame for every inside peer. Every inside page refuses those frames
(`posOpened:561 → held`) without recording a number. When `applySeat`
(`client/src/p2p/gate.ts:739`) clears `peer.waiting`, the first readable frame is
`n = k` while the receiver's `seqIn` has no row at all — so `posFresh` passes
(`seen === undefined`), `markSet` runs, but `openBody` already returned null and
`posOnMessage` returns before `openBody` is ever reached with the right number…

  …which is exactly finding 1's mechanism: `posOpened` returns null on every frame,
  `seqIn` never gets a row, and the pair is dead from admission onward.

Numbered interleaving (probe `probe2.mjs`, real gate ordering):

```
  guest G is held.      G.posSend → fixme: G reaches inside peer P because
                        P.waiting is false on G's page → frames n=0..9 spent
  P: posOpened → reachable(G)? G.waiting true on P → held++ ×10 ; seqIn[G] = ∅
  server: admit G.      P.applySeat → G.waiting = false
  G: n=10 ────────────▶ P: openBody tries 0,0,0 → fail → open++ ; seqIn[G] = ∅
  G: n=11..40 ────────▶ P: open++ ×30 ; G is drawn nowhere on P, forever
```

What breaks: the exact failure `movePart`'s comment (`roomworld.ts:1013-1018`) says the
sequence tables exist to prevent — "a guest who walked through a door was missing from
the room until its stream restarted" — but now for **admission**, with no restart path.
`admitPeer` (`room/host.ts:217-247`) hands over media and flags but touches neither
`seqIn` nor `remotes`. Probe shows the only recovery is a new session id.

Proven: `node /tmp/opencode/race5/probe2.mjs` — `'the first frame after admission is
accepted'` FAILS; `posDrops.open` reaches 31 while `posSeqCounts().in` stays 0; the
final check confirms a new `sid` is the only cure.

Severity: HIGH — this is the ordinary "door was shut when I joined" path, not an
attack. Every admitted guest is silently undrawable on every page that held it.

Fix shape (both 1 and 2): treat the counter as *hinted by the plaintext* rather than
only guessed — `openBody` should try the `n` in the opened body on a second pass, or
`posSend` should refuse while `state.waiting`, or `applySeat` should `posForget(peer)`
so the pair starts clean. `posForget` on admission is the smallest of the three.

---

## 3. Stepping off a speaker zone takes the mic off a pair that stays routed — HIGH

`client/src/room/presence.ts:358-375` (`setVoiceReach`) vs
`client/src/room/roomworld.ts:1386` (`route` guard)

`setVoiceReach` does `attach(peer,'audio', next.has(id) ? undefined : null)` for every
id that left the set. Its own devices arm (`audio/devices.ts:531`) only *refuses a new
track* on an unrouted pair — it does not re-attach one that is routed. `route()` only
calls `setRouted` when the answer *differs* (`:1386`), and a speaker who steps off the
zone is usually still inside the listener's bubble, so `near` is unchanged and
`setRouted` is never called. The detach therefore has no matching attach.

```
  tick 1  A on the stage, B in the bubble:
          judge → speaker ; route → setRouted(A,B,true)  [pair routed two-way]
          setVoiceReach([B]) → attach audio live          [mic on]
  tick 2  A steps OFF the zone, still beside B:
          judge → near ; route → isRouted already true, hearsOnly already false
                          → condition false → setRouted NOT called
          setVoiceReach([]) → attach audio null           [mic OFF]
  tick 3+ route still finds nothing to change → mic stays off
```

`attach`'s guard `(!isRouted && !out)` passes because the pair *is* routed, so the
`null` reaches `replaceTrack(null)`. The comment at `presence.ts:354` claims "moves the
one sender whose answer changed" — but `voiceReach` changing is not a routing change, so
`route` never restores the two-way answer. Recovery requires a real routing edge (walk
out of earshot and back), which is why it reads as "my mic randomly died".

Proven: `node /tmp/opencode/race5/probe3.mjs` — real `presence.ts`, `attach` copied
verbatim from `devices.ts:520-536`; asserts the pair stays `isRouted === true` while
`tx.audio.sender.track` is null on five consecutive ticks, and `attach` log shows
`live → none` with no restoring `live` until the deliberate walk-out-and-back.

Severity: HIGH — a talk silently loses the speaker's voice, and it is the mirror of
`a3141a5`, which fixed the *other* direction (the stage's half never being asked).

---

## 4. `movePart` forgets every place before the map is loaded, so frames land on the wrong map — MEDIUM

`client/src/room/roomworld.ts:1026-1031` (`movePart`) and `:718-719` (`worldLeave` →
`posForgetPlaces`)

`movePart` calls `worldLeave(true)` (`:1026`), which runs `posForgetPlaces()`
(`:718`), and only *then* `await worldEnter(...)` (`:1027`) — two awaits
(`roomModeSettled`, `loadWorld`, `loadSheets`). `stopLoop` has stopped the tick, but
`fileOnFrame` → `posOnMessage` runs off the **data channel**, not the tick, so it keeps
delivering during the whole load. Those frames are accepted (`seqIn` survived, by
design) and written into the empty `remotes` with the *old* map's part field. Nothing
paints them until the new view exists, but `remotePoints()` then hands them out and
`spawnFor`/`herePoints` read them on the very first frame of the new map.

```
  movePart(to=partB):  worldLeave(true) → remotes.clear()  ; seqIn/seqOut kept
  await loadWorld(partB) …  during this, peer P (still on partA) sends n=41,p='A'
  posOnMessage: reachable, fresh(41 > 40), legal → remotes[P] = (x,y of partA), part='A'
  new view mounts; first herePoints(): P is filtered by awayPart (part 'A' ≠ B) → ok
```

What breaks: it is *mostly* saved by `awayPart`/`samePlace` (`part.ts:272`), which
drops a frame naming another part. The hole is a peer whose frame names **no** part
(`p` absent), because `posPartOf('')` returns `''`, which `samePlace` reads as "the map
the room joined on" (`part.ts:274`). A peer on the *base* map while this page moves to
part B is therefore drawn at its base-map pixel on part B's map — the wall/skyline
confusion `posForgetPlaces` exists to prevent — for one tick, until its next frame.

Severity: MEDIUM. Needs a peer mid-stream on the base map at the instant another page
takes a door. Not a permanent state, but it is a visibly wrong avatar for a tick and it
contradicts the comment at `positions.ts:206-208` ("a place is a pixel of one map and
means nothing on the next one").

Unproven in the harness: **UNPROVEN**. `move-test.mjs` passes, but it does not feed a
frame during the `loadWorld` window. To prove: bundle `roomworld.ts`, stub
`loadWorld` with a deferred promise, call `movePart`, push one `posOnMessage` for a
peer with no `p`, then resolve — and assert `herePoints()` contains that peer at the
old coordinates. I did not build that harness; the code path is read, not driven.

---

## 5. `dropPeer` paints the presence line before it deletes the peer — LOW

`client/src/p2p/peers.ts:385` vs `:394`

`dropPeer` calls `paintPresence()` at `:385`, then `state.peers.delete(id)` at `:394`.
`paintPresence` reads `state.peers.size` (`presence.ts:567`) and walks `routed`
(`:571`), so it paints the departing guest as still present. Nothing repaints after the
delete: `updateCount` (`host.ts:306`) writes `peer-count`, not `presence-room`.

Interleaving: `dropPeer` → `paintPresence` (N others, guest still named) → `delete` →
line stays "room: N others" and "hearing: … guest …" until the next world tick
(≤ 200 ms, `JUDGE_DELAY`) or the next `route()`.

Severity: LOW — cosmetic, self-correcting within one tick, no wrong routing (the peer
is gone from `state.peers` before `route` next runs). Worth the one-line move
(`paintPresence()` after `state.peers.delete`) because the same pattern is what makes
`room: you alone` flash on the last guest's leave.

Confirmed by reading; no probe. Trivially provable by asserting `presence-near`
textContent immediately after `dropPeer`.

---

## Ruled out (checked, not reachable)

* **`posOnMessage` / `posSend` interleaving on the counter** — `positions.ts:525-542`
  and `:440-483` contain no `await`; `pqCall` is a synchronous wasm call
  (`sealed.ts:294`). A frame cannot land "between the read and the write" because
  there is no suspension point. The real counter bug is finding 1, which is a
  *logical* gap, not a torn read.
* **`posForget`/`posForgetPlaces` mid-open** — `openBody` has no await either;
  `posForget` (`:270`) cannot run between `markOf` and `markSet` inside one call. A
  `posForget` from `syncAvatars` (`roomworld.ts:1583`) or `worldDrop` (`:1653`) is a
  separate synchronous task and sees a consistent table.
* **`remotePoints()` aliasing across an await** — the map is shared and mutated in
  place (`:306-323`), but every caller consumes it synchronously: `spawnFor`
  (`roomworld.ts:458`, no await inside `spawnFor`), `herePoints` (`:1445`, sync),
  `worldHook().points()` (`:2002`, sync). `step()`/`syncPeers()`/`route()` are all
  sync. No reader holds it across a suspension. Safe as documented.
* **`reachable` changing between check and use** — `reachable` (`sealed.ts:168`) is a
  pure read of `peer.keys`/`peer.waiting`. In `posSend:444` and `posOpened:561` the
  check and the use are in the same synchronous function; `applySeat` (`gate.ts:739`)
  writes `waiting` from a websocket handler, never mid-call. The TOCTOU is real only
  across the *waiting-room window*, which is finding 2 and is reported there.
* **`routed`/`voiceReach`/`near` mutated while `paintPresence` iterates** —
  `paintPresence` (`presence.ts:561`) copies `[...routed.keys()]` before iterating, and
  every mutator (`setRouted`, `setVoiceReach`, `forgetRoute`) is synchronous from the
  same tick or an event, never from inside the loop. No re-entrancy.
* **Double-painting the line from two paths in one tick** — `route()` paints
  (`:1391`) after `paintTick` (`:1300`) already wrote status marks, but `putText`
  (`:503`) compares before writing, so the second is a no-op. Not a correctness race.
* **Drop counters incremented twice for one frame** — every `posDrop` call site
  (`positions.ts:529,530,536,557,561,563,564`) is a `return`, so one frame increments
  exactly one reason. No dual count.
* **`posForgetPlaces` keeping the sequence tables (the brief's claim)** — verified:
  `positions.ts:209-211` clears only `remotes`; `1euro-test.mjs` 12/12 and
  `move-test.mjs` 13/13 pass. Correct as written.
