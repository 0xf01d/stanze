# race3 — the world loop

Scope: `client/src/room/roomworld.ts` (`worldEnter`, `startLoop`, `syncPeers`,
`syncAvatars`, `step`, `movePart`, `worldLeave`, `door`), `client/src/room/world.ts`,
`client/src/room/follow.ts` at commit `a3141a5`. Read-only; no source touched.

Probes run (both green on the shipped tree, so they do not cover the findings below):

- `node client/tools/room-frame-test.mjs` — all checks passed
- `node client/tools/follow-test.mjs` — all checks passed

Severity: **S1** wrong map/room visible or a move silently lost, **S2** wasted
double load or a stuck view, **S3** cosmetic / self-healing.

---

## 1. Two `movePart`s in one second: the loser reports `landed = true` on an aborted load

`roomworld.ts:1024-1045` + `roomworld.ts:892-915` + `worky/roomapi.ts:115` +
`worky/navapi.ts:242`

**Actors.** `walkToPart` (the sink behind a map script), reached twice by two
*different* callers that keep two *independent* rate windows.

- `WA.room.load` → `roomapi.ts` `loadRoom` → `walkToPart(exit, 'room.load')`
- `WA.nav.goToRoom` / `WA.room.load` via `navSink` → `navapi.ts` `goToRoom` →
  `walkToPart(id, 'goToRoom')`

`loadWindow` (`roomapi.ts:76`) and `roomWindow` (`navapi.ts:84`) are separate
module locals, each `limit = 1`. `walkToPart` itself has **no** `doorCool` guard
— only `door()` (`roomworld.ts:947`) does, and a script door never goes through
`door()`. So a script that calls `WA.room.load('part:A')` and
`WA.nav.goToRoom('part:B')` in one turn passes both gates and calls `movePart`
twice, unsynchronised.

**Steps.**

1. Tick/script turn calls `movePart('room.load', 'A', '')`. It `await partExists(A)`
   (line 1020) — a real `fetch`, so this yields.
2. Before it resumes, `movePart('goToRoom', 'B', '')` starts; `partExists(B)` also
   yields. Both are now in flight.
3. `A` resumes: `was = partHere()` (still the old map), `stopLoop()`,
   `worldLeave(true)` (line 1026) → `generation++`, `view = null`, `walker = null`.
4. `A` `await worldEnter(room, '', 'A', false)`: `gen = ++generation` inside, then
   `await loadWorld(...)`.
5. `B` resumes in the same window: it also reads `partHere()` (now `partOn === ''`
   because `worldLeave` cleared it, line 738) and calls `worldLeave(true)` again
   (a **second** `generation++`, a second teardown of a view that is already null),
   then `await worldEnter(room, '', 'B', false)` → its own `gen`, its own
   `loadWorld('B')`.
6. `A`'s `loadWorld('A')` resolves and reaches `if (gen !== generation) return`
   (`roomworld.ts:418`). `generation` is `B`'s, so **`A` returns silently** — no
   throw, no note.
7. `A`'s caller is `await worldEnter(...).then(() => true, () => false)`
   (`roomworld.ts:1027-1030`). A normal `return` is a *resolved* promise, so
   `landed === true` — even though `A` never built a map.
8. `if (!landed || !view)` at 1031 is therefore **false as long as `B` has already
   installed a view**. `A` falls through to 1038-1045: it writes `partFrom = was`
   (the *old* map's name, captured in step 3), notes `door … to part A`, and calls
   `sendPos(performance.now())` (1045).
9. `sendPos` (811) reads the **global** `walker` — which is `B`'s walker — and
   sends a position frame stamped `posFrame(..., sendPart())` where `partOn` is
   `B`. So the frame is *correct for B* but was emitted by `A`'s move, and
   `partFrom` is `A`'s source map, poisoning `partStep`'s bounce guard for the
   next door in either direction.

**Real trigger.** A shipped fixture map whose script asks for two part moves in
one turn, or any authored map that calls `WA.room.load` then `WA.nav.goToRoom`
(or two `WA.nav.goToRoom`s a millisecond apart). Both are inside the documented
1/sec allowance because the allowance is per-module.

**What breaks.** Not a double map load (generation still keeps exactly one map).
What breaks is the *accounting around* the abort: `movePart` treats a stale-
generation return as success, so the loser overwrites `partFrom` with a map the
guest is no longer arriving from, and emits a redundant frame. Effect: the
bounce guard is wrong — a guest can be bounced straight back through the door it
"came from" when it did not come from there, or the way back is refused when it
should be open. Severity **S2** (a wrong move/note and a stale guard, not a wrong
map).

**Proof.** Deterministic and headless-able: the whole path is `walkToPart` +
`movePart`, both reachable from `roomworld`'s own `worldHook` once a script asks.
To prove it, bundle `roomworld.ts` as `room-api-test.mjs` already does, stub
`fetch` for `partExists` so it resolves on a promise the test controls, call
`walkToPart('A', …)` then `walkToPart('B', …)` without awaiting the first, resolve
`A`'s fetch *after* `B`'s `worldEnter` has installed its view, and assert
`partFrom === 'A'` while `hook().map().part === 'B'`. I have **not** run this
probe — status **UNPROVEN** as an execution, though the control flow above is
read off the shipped lines and does not depend on timing beyond "both fetches
resolve before either `loadWorld` completes", which is the normal case for two
same-turn calls.

---

## 2. `movePart`'s fallback re-enters `worldEnter` without re-checking the room it is restoring

`roomworld.ts:1031-1036`

**Actors.** `movePart`'s failure branch vs. the room flow.

**Steps.**

1. `movePart` `await`s `worldEnter(room, start, to, false)` (1027) and it fails
   for a real reason (map 404, `loadWorld` throw).
2. `landed === false` (the `.then(_, () => false)` arm), so 1031 is taken.
3. It calls `await worldEnter(String(state.room || ''), '', '', false)` (1035) to
   put "the map this call joined on" back.
4. `state.room` is read *at this moment*. If a room-level `leave()` ran during the
   failed load (`room.ts:519` sets `state.room = ''`), this becomes
   `worldEnter('', …)`, which throws `bad room name` in `loadWorld` and is
   swallowed by `.catch(() => {})` (1035). The page is left with `view === null`
   and no note.
5. If instead a *different* room's join has already started, `state.room` is the
   **new** room, and this line starts a second `worldEnter` for the new room
   competing with the join that is already loading it — a second full map fetch,
   resolved by generation but wasted.

**Real trigger.** Network failure on a part move concurrent with the guest hitting
Leave, or with a room door firing.

**What breaks.** S1-shaped in the leave case (blank map, no note, no recovery),
S2 in the rejoin case (duplicate fetch). The comment claims "the room it was in is
put back under it, from the map this call joined on" — but `baseOn` is the value
that means "the map this call joined on", and this line hard-codes `''` (the
room's own map) instead of restoring `baseOn`. For a guest who had already walked
to a part before the failed move, the restore lands on the wrong map even on the
happy path.

**Proof.** Pure unit: call `movePart` with a `to` that `partExists` accepts but
`loadWorld` rejects, with `state.room` set to `''`, and assert `view === null` and
`proxNote` was not called with a "could not load" line. **UNPROVEN** as run;
the `state.room = ''` ordering is read off `room.ts:519` vs `roomworld.ts:1035`.

---

## 3. `doorOn` is set before the cool-window test, so a door refused by `partStep` is remembered as "stood in"

`roomworld.ts:944-953` + `roomworld.ts:972-976`

**Actors.** `door()`'s enter scan vs. `partStep`'s refusal.

**Steps.**

1. Guest stands in door `X` (exit `part:Y`), no cool spent yet.
2. `door()` picks `X`, sets `doorOn = 'X'` (946), `now >= doorCool`, classifies to a
   `part`, and `movePart` starts (982).
3. The move lands; `partFrom = was`. While still inside `X`, the next tick's
   `ZoneWatch` reports `X` in neither `enter` nor `leave` (it never left), so `door`
   is not called for it again — fine.
4. But if the guest *leaves* `X` and re-enters **within `DOOR_COOL_MS`**: `leave`
   clears `doorOn` (943), the next `enter` sets `doorOn = 'X'` again (946), then
   `now < doorCool` returns at 947 — the door is now marked "stood in" while the
   cool window is still running.
5. When the cool window expires the guest is *already inside* `X`, so `ZoneWatch`
   never reports `enter` again; the door will not fire until the guest steps out
   and back a third time.

**Real trigger.** A guest stepping out of a just-used door and back inside the
3 s cool window (walking back and forth in a doorway — very easy on a small
landing).

**What breaks.** The door silently will not fire on the step back in, until an
extra out-and-in. Severity **S3**: self-healing on the next crossing, no wrong
map, no frame. Worth fixing only because the comment at 969-971 explicitly claims
the cool window "is not spent" on a refusal — `doorOn` is spent, which is the
half the comment does not cover.

**Proof.** `worldHook().door(id)` twice with a stubbed clock, or a zone fixture
driven through `ZoneWatch.update` with an out/in pair inside `DOOR_COOL_MS`;
assert the second `door()` call leaves `worldStats.doors` unchanged and a third
call (after the cool) also unchanged because no `enter` is produced. **UNPROVEN**
as run; mechanism read off 943-947 and `ZoneWatch.update` (`zones.ts:250-264`).

---

## 4. `syncNpcs` and `syncAvatars` both write `view.avatars` from two different clocks

`roomworld.ts:1597-1643` (tick) vs `roomworld.ts:1491-1588` (frame)

**Actors.** `step()`'s `syncNpcs` (5 Hz, `step` at 1335) and `run()`'s
`syncPeers` → `syncAvatars` (60 Hz, 795/1466).

**Steps.**

1. On a frame, `syncAvatars` sweeps `view.avatars` (1576-1586) and deletes every
   key that is `!peers.has(id) || !points.has(id)` — but it explicitly spares
   `id.startsWith(NPC_KEY)` (1580).
2. `syncNpcs` (1597) then adds `npc:` keys and, separately, sweeps its own stale
   `npc:` keys (1635-1640).
3. Both run in `run()` (795 `syncPeers`, then 798 `step` → `syncNpcs`), so within
   one frame they are ordered. The hazard is the *other* ordering: `step` is also
   callable directly via `worldHook().step()` (1779) and via the `worldHook`
   test surface, with no `syncPeers` before it.

**Real trigger.** A script calls `addNpc` (so `host.npcs()` changes) between the
frame's `syncPeers` and its `step`; or the test hook drives `step()` alone. The
figure is added by `syncNpcs` at a place computed from `points` that the *last*
`syncPeers` built, which is one frame stale — this is the documented "same tick"
claim at 1329-1334.

**What breaks.** In the shipped path (only `run()` calls both, in order) I can
**not** construct a frame where an NPC lands on a guest: `points` in `step` is
`new Map(hereView)` (1323) taken from the `herePoints()` that `syncPeers` just
refilled (1465), same synchronous turn. Severity **S3**, and I am marking it
**not a reachable bug** in the shipped page — recorded only because the hook's
`step()` (1779) can be called out of band and the comment at 1329 asserts an
ordering the function signature does not enforce. **UNPROVEN** as a bug; I
believe it is *not* one on the page path.

---

## 5. `hereView` is module-global and shared by `step` and `syncPeers`

`roomworld.ts:1437-1458` + `roomworld.ts:1323`

**Actors.** `herePoints()` (mutates `hereView` in place, returns the same object)
and `step()`'s `const points = new Map(hereView)`.

**Steps.** `herePoints` is documented (1441-1443) as "refills `hereView`" and
returns it; `step` copies it (1323) precisely because "the slice is new because
the tick hands it on across its awaits" (1322). I checked every reader: `step`
copies; `worldHook().here()` (1926) copies via `[...herePoints().entries()]`;
`syncPeers` (1465) consumes it immediately. There is no await inside `run()`
between the refill and the copy.

**Verdict.** **Not a finding.** Every reader is given the copy it thinks it has,
or consumes the shared map before anything else can refill it. The comment at
1441 is accurate. Recorded so the coordinator knows it was checked, not skipped.

---

## Checked and clean (no finding, for the record)

- `worldEnter`'s four awaits (401, 417, 419, 1020) each re-check
  `gen !== generation || state.leaving` immediately after (404, 418, 420); the
  `partExists` await at 1020 is guarded by `worldLeave`'s `generation++`, and a
  stale `movePart` cannot install a map (see finding 1 for what it *does* break).
- `startLoop`'s rAF: `run` (788) returns on `!view || !walker || state.leaving`
  and re-arms only at the end (800); `worldLeave` always runs from a task or
  microtask, never synchronously inside `run`, so the in-flight frame finishes on
  the old view before the next callback sees `!view`. No loop on a dead view.
- `view.destroy()` + `new WorldView` at 444-445: no await between them, and a
  concurrent `worldEnter` is stopped by the generation check at 418, so no
  orphaned `WorldView` with a live `this.raf`. (`WorldView`'s second rAF loop is
  cancelled by `destroy()`, `world.ts:999`.)
- `follow` across a map change: `worldLeave` calls `follow.stop()` (656), which
  nulls `id`, `aim`, `tile`, `settled`, `from` and clears `end` (follow.ts:355-365),
  so no `follow.id` survives to point at a peer of the old room, and the new
  `Walker` (458) starts with `route.on === false`, so `follow.ts:415`'s
  foreign-route test cannot fire against the new map.
- `worldDrop` (`peers.ts:383`) deleting from `view.avatars` between the frame's
  `herePoints()` and `step`'s copy: same synchronous turn, unreachable.
- Late position frames during `movePart`'s `await worldEnter`: `posForgetPlaces`
  (718) clears `remotes`, and any frame that lands in the gap carries a `part`
  field that `awayPart`/`samePlace` (`roomworld.ts:1431-1435`,
  `part.ts:272`) filter against the new `partOn`, so it is drawn nowhere until
  the peer re-sends. No cross-map ghost.
