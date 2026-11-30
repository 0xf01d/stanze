# Slice 2 audit — world / position / presence tests

Scope: `client/tools/{world,room-frame,part,dirty,pos-restore,pos-waiting,move,click-walk,
zone-script,mapstate,mapstate-frame,paint-row-part,status-marks,status,tick-tail,reach,
proximity-symmetry,follow,follow-earshot,reapstale,npc,path,walk-speed,pan,rail-size,1euro}-test.mjs`.

All 27 files pass on the current tree (`node client/tools/<name>-test.mjs`, no env).
`1euro` = 12/12 pass, `move` = 13/13 pass.

Method: `cp -a` copies of `client/src` under `/tmp/opencode/t2`, one product mutation at a
time, run through the test's own `*_SRC` env var where it has one (otherwise through a full
`client/` tree copy so the relative esbuild path resolves). Every "still passes" claim below
was observed, and the passing output is quoted.

---

## The table

| file | claim | what it actually asserts | verdict | missed mutation (test still passes) | severity |
|---|---|---|---|---|---|
| **room-frame** | "drives the page … the page's frame, in the page's order"; `drawn` "fails when the drawing breaks" | Calls `roomworld.syncPeers()` / `roomworld.step()` **by hand** 14×; never extracts or runs the `requestAnimationFrame` callback. `drawn(id)` is `worldHook().drawn()` = `view.avatars.get(id)`, i.e. the list the bookkeeping filled — not a paint. | **synthetic at the page level.** It is a good *bookkeeping* test dressed as a page test. | 1. Empty the whole per-frame body of `startLoop` (`return` before `sendPos/syncPeers/step`): 27/27 PASS. 2. `WorldView.tick` no longer calls `draw()`: 27/27 PASS. 3. `posSend` returns at once (nothing ever leaves the page): 27/27 PASS. | **high** |
| **dirty** | pins the dirty decision, "not the drawing"; `syncAvatars` answers "no pixel can have changed" | Genuinely drives `syncAvatars` through real `posOnMessage`. But it never checks that `syncPeers` does `view.mark()` when `syncAvatars` returns true, so the *only* thing that connects "dirty" to "painted" is untested. | mostly real; one missing edge | Delete `if (syncAvatars(...)) view.mark();` in `syncPeers` (return value dropped): 44/44 PASS. | medium |
| **part** | §3 `samePlace`/`acrossWord` "are the whole of what A draws for B"; §5 receiver side "driven through the shipping `posOnMessage`" | §3/§5 call the pure functions and `posOnMessage` directly; nothing drives `syncPeers`/`syncAvatars` or the sweep. So it proves the *predicate*, not that the avatar is removed. | real but incomplete | Break the part-move sequence fix (`worldLeave(true)` → `posReset()`): PASS. `acrossWord` → always `''`: 3 FAIL, so it does catch its own function. | medium |
| **status-marks** | "the tick is the real one, reached through `worldEnter` and the exported `step`"; still tick writes nothing, changed word writes once | Drives real `worldEnter` + `step`, but blocks (b)/(c) call `tiles.paintStatusFor` / `tiles.paintRowPart` **by hand**, not through the tick. The still-tick counts are real. | mixed: real tick for "still", hand-driven for "change" | `step()` stops calling `paintTick` entirely: all PASS. `paintStatusMarks` stops painting every peer's word: all PASS. | medium |
| **paint-row-part** | "the room is real: `worldEnter`, the shipping tick … the guests seated with real sealed frames" | Real `worldEnter`, real 40-guest stage, real `posOnMessage`, `hook.step()` for ticks. Genuine page test. | **genuinely good** | catches `paintRowParts` disabled → 9 FAIL; `acrossWord`→'' → 8 FAIL. Does *not* catch `paintTick` removal, because `paintRowParts` is also called from `route` (which its setup runs). | low |
| **status** | busy/away from the frame byte, idle from the receiver clock; "frame path through the real `posOnMessage`" | Real `posOnMessage`, real `statusWord`, real `presence.statusLine`. Pure-function-heavy but the field does travel through the parser. | good | `paintStatusMarks` per-peer paint deleted: PASS (drawing not covered, but the file never claimed it) | low |
| **pos-waiting** | held peers get no frame and no sequence spent; held peer's frame refused | Real `posSend` / `posOnMessage`; counts the data-channel and the seq tables. | **genuinely good** | `posSend` → return: 5 FAIL. | low |
| **tick-tail** | still tick writes nothing; a change still shows; measured on the real `route` | Calls `roomworld.route(...)` **directly** with a hand-built peer list and hand-run `requestAnimationFrame` queue. Never runs `step()`/`startLoop`. | real for `route`, but "the tick" is hand-built | `step()` no longer calls `paintTick`: PASS. Empty `startLoop` body: PASS. | medium |
| **pan** | drag → dirty → `draw`, judged by `draw`'s `frames` counter | Real `WorldView` + real pointer handlers + real frame callback; **but** judges painting by `view.frames`, which `draw()` increments. | real path, weak oracle | `draw()` becomes `this.frames++; return;` (counts, paints nothing): 0 FAIL — because the counter is incremented *inside* the function being faked. Delete `draw()` call from `tick`: 24 FAIL (genuine). | medium |
| **click-walk** | real `WorldView`, real handlers, real `Walker`; tap plans a route and the walker takes it | Real `WorldView`/`Walker`/router over a real frame queue (`frame(view, clock)` runs `view.tick`). | **genuinely good** | `draw()` call removed from `tick`: 11 FAIL. | low |
| **path** | real `Walker` out of the client bundle over a real nav grid; "a route planned but not walked is the failure" | Real `Walker.step`, real `findPath`/`Follower`; walks 900 frames and checks the landing point. Walls are real. | **genuinely good** | diagonal `len = 1` (WA behaviour): PASS here but `walk-speed` FAILS, so the pair catches it. | low |
| **walk-speed** | diagonal is the same px/s as straight, measured not asserted | Real `Walker.step` from the bundle, measures displacement. | **genuinely good** | `len = 1` → `not ok 2 … 282.84 px/s, expected 200` (verified in a full tree copy; it has no `*_SRC`, so a copy must be made). | low |
| **1euro** | the 1 € filter: a walk, a stall, a stop, a teleport, replays, rejoin; `posForget` gives bytes back | Real `posAt`/`posOnMessage`/`posSend`/`posForget`; measure-and-assert. | **genuinely good** | `posForget` no longer clears `seqIn` (the leak): 1 FAIL ("a join cycle gives its bytes back"). `posSend` → return: 1 FAIL. | low |
| **move** | run is 2.5× walk; key parsing; `Walker.step` arithmetic | Real `Walker` from the bundle; behavioural asserts. | **genuinely good** | (pins the movement constants directly) | low |
| **world** | `/world/worlds/<room>.wam` loader; no fetch leaves `/world/` | Real `loadWorld` over a recorded fake `fetch`; asserts the **whole fetch list**, so a traversal that still fetches is caught. | **genuinely good** | remove `/world/` fence + `..` check in `worldFileUrl`: 1 FAIL ("does not fetch the file it names"). | low |
| **pos-restore** | place survives reload, per room+part; `landingAt` with the mandatory `free` check | Real `buildNav`, real `landingAt`, real `prefs`; a grid built by `buildNav`. | **genuinely good** | (not mutated this round; source is pure decision + real grid) | low |
| **part / mapstate / mapstate-frame / zone-script / reach / proximity-symmetry / follow / follow-earshot / npc / reapstale / rail-size** | see notes | `mapstate-frame` loads the shipped `static/script-host.js`; `zone-script` runs both real ends over a loopback; `reach` drives `toSealed`/`eventSend`/`stSet` with a captured socket; `proximity-symmetry` sweeps >5000 pairs; `follow`/`follow-earshot` drive the real `Follow`+`Walker`+router; `reapstale` drives a fixture `/proc` and refuses `--kill`. | **genuinely good** | — | low |
| **room-frame** (part move) | performs `worldLeave(true)`+`worldEnter(part)` and draws a guest on the new part | Never reads `posSeqCounts`; never asserts a peer's stream survives the move | real action, no assertion | Revert `worldLeave(true)`→`posReset()`: PASS. | medium |

---

## The three worst, with mutation output

### 1. `room-frame-test.mjs` never runs the page's frame

The header says: *"This file drives the page instead … A frame in the loop is therefore the
page's frame, in the page's order."* But the file only ever calls `syncPeers()` / `step()`
by hand (lines 546, 560-561, 566, 574, 586-590, 608-609, 627, 639, 747, 754, 770). The
`requestAnimationFrame` queue it sets up is only read at line 528 (`frames.length > 0`) and
then cleared at 531 — it is never *drained*. A probe injected into the real file shows the
page's own loop did nothing:

```
PROBE stats.sent 0  stats.recv 0  frames 0  queued frames left 3
```

**Mutation: empty the per-frame body of `startLoop`** (`return` before `sendPos`, so no
frame is sent, no avatar synced, no tick run):

```
$ ROOM_SRC=/tmp/.../src-mut node client/tools/room-frame-test.mjs
PASS and the rail says the same word about the same guest  [[{"id":"222222222222","word":"in office","row":""}]]
PASS and the presence line says so once  ["hearing: in office: beta"]
all checks passed
```

**Mutation: `WorldView.tick` no longer calls `draw()`:**

```
$ ROOM_SRC=/tmp/.../src-mut node client/tools/room-frame-test.mjs
PASS a guest back on this page map is drawn again
...
all checks passed
```

**Mutation: `posSend` returns at once** (the sender is dead — no position ever reaches a
peer):

```
$ ROOM_SRC=/tmp/.../src-mut node client/tools/room-frame-test.mjs
PASS and the presence line says so once  ["hearing: in office: beta"]
all checks passed
```

Why it survives: `drawn()` reads `view.avatars`, which `syncPeers` fills **synchronously**
on the call the test makes by hand. Neither `draw()` nor `posSend` nor `startLoop` is on
that path, so none of them can fail the test.

### 2. `room-frame-test.mjs` — performs the part move the fix guards, but never asserts it

The fix (commit `8f3353e`) changed `worldLeave(true)` from `posReset()` (which clears
`seqIn`/`seqOut`/`remotes`) to `posForgetPlaces()` (which clears only `remotes`). The
regression block in `dirty-test.mjs` pins that change against `worldLeave` itself —
and it genuinely catches a revert:

```
MUTATION: revert worldLeave(true) to posReset()
$ DIRTY_SRC=/tmp/.../src-mut node client/tools/dirty-test.mjs
FAIL and the stream is kept [{"in":0,"out":0,"places":0}]
1 check(s) failed
```

`room-frame-test.mjs` **also performs a real part move** (line 738:
`roomworld.worldLeave(true); await roomworld.worldEnter('office', '', 'conference', false)`),
but it never reads `posSeqCounts`, so reverting the fix does not fail it:

```
MUTATION: revert worldLeave(true) to posReset()
$ ROOM_SRC=/tmp/.../src-mut node client/tools/room-frame-test.mjs
PASS a part is the map under the guest  ["conference"]
PASS a guest on the map the part door named is drawn  [[{"id":"222222222222","x":72,"y":64}]]
all checks passed
```

So the exact operation the coordinator cares about (a page moves to another part and keeps
every peer's stream) is *done* in `room-frame` and *not asserted* there. Run against the
pre-fix tree (`git archive 8f3353e~1 client/src`), `room-frame` still passes:

```
$ ROOM_SRC=/tmp/.../prefix/client/src node client/tools/room-frame-test.mjs
all checks passed
$ ROOM_SRC=/tmp/.../prefix/client/src node client/tools/part-test.mjs
all checks passed
```

Only `dirty` fails on that tree, and it is the one block written with the fix.

Precise mechanism note (measured, not assumed): a peer that walks to another part through
`syncAvatars` is removed by the `if (place(id)) { avatars.delete(id); … }` branch **before**
the sweep loop runs, so `posForget` is *not* called on that path — the probe below shows the
sequence row surviving (and the `remotes` sample leaking, which is a separate small issue):

```
accept base frame: true
rows after frame  {"in":1,"out":0,"places":1}
drawn on base, rows {"in":1,"out":0,"places":1} dirty true has true
after part move, rows {"in":1,"out":0,"places":1} dirty true has false
```

So `posForget`-on-part-move is *not* the live bug today; the live gap is that neither
`room-frame` nor `dirty` asserts the stream survives the move **through `syncPeers`** — they
only assert it through `worldLeave`.

### 3. `status-marks-test.mjs` / `tick-tail-test.mjs` — "the tick" is a hand-built call

`status-marks` header: *"The tick is the real one, reached through `worldEnter` and the
exported `step`."* True for the *still* blocks — but the *change* blocks (b) and (c) call
`tiles.paintStatusFor(...)` and `tiles.paintRowPart(...)` directly, not through `step()`.
So when `step()` stops calling `paintTick`, the still-blocks stay green:

```
MUTATION: step() no longer calls paintTick (no status word, no row part, no part word)
$ MARKS_SRC=/tmp/.../src-mut node client/tools/status-marks-test.mjs
all checks passed
$ TICK_SRC=/tmp/.../src-mut node client/tools/tick-tail-test.mjs
all checks passed
```

A page whose world tick never paints a single status mark or part word passes both "tick"
tests. `paint-row-part` does better on the part word (`paintRowParts` disabled → 9 FAIL) but
still passes `paintTick` removal, because its own setup (`worldEnter`) routes, and `route`
calls `paintRowParts` too. The gap is not "the functions are untested"; it is "the tick
calling them is untested".

---

## Genuinely-good list

These drive the shipped code on the real path and fail when it breaks:

- **`pos-waiting`** — real `posSend`/`posOnMessage`, counts the data channel and seq tables;
  `posSend` → return gives 5 FAIL.
- **`paint-row-part`** — real `worldEnter`, real 40-guest stage, real `hook.step()`; catches
  `paintRowParts` disabled (9 FAIL) and `acrossWord`→'' (8 FAIL).
- **`1euro`** — real filter and receiver; the `seqIn` leak gives 1 FAIL, `posSend`→return
  gives 1 FAIL, 12/12 pass on the tree.
- **`move`** — real `Walker`; 13/13 pass.
- **`world`** — real loader over a recorded fetch; the `/world/` fence removal gives 1 FAIL.
- **`path`**, **`walk-speed`** — real `Walker`/router; `walk-speed` catches the diagonal
  (282.84 vs 200 px/s) — though it has no `*_SRC` and must be copied.
- **`click-walk`**, **`pan`** — real `WorldView` and handlers. `pan`'s oracle is weak
  (`draw`'s own counter) but it catches `draw` **not being called** (24 FAIL), which is the
  thing it names.
- **`pos-restore`**, **`part`** (predicates), **`mapstate`**, **`mapstate-frame`**,
  **`zone-script`**, **`reach`**, **`proximity-symmetry`**, **`follow`**,
  **`follow-earshot`**, **`npc`**, **`reapstale`**, **`rail-size`** — real modules, real
  geometry, real fixture trees; no redesign needed.
- **`status`** — real `posOnMessage` and word derivation; it never claimed drawing.
- **`dirty`** — mostly real; the `syncAvatars` decision is genuinely driven, only the
  `syncPeers`→`view.mark()` link and the part-move-through-`syncPeers` stream assert are
  gaps.

---

## Bottom line

This slice is **not** trustworthy as a set of page-behaviour tests. Four of the highest-
traffic files (`room-frame`, `status-marks`, `tick-tail`, and the change-blocks of `dirty`)
call the bookkeeping functions by hand instead of running the page's animation frame, and
the two that claim the most (`room-frame`, `status-marks`) pass with `draw()` deleted,
`sendPos` dead, the per-frame loop empty, and `paintTick` gone. The genuinely-good files
(`pos-waiting`, `paint-row-part`, `1euro`, `move`, `world`, `path`, `walk-speed`,
`click-walk`) are a real core — but the drawing/presence claims that mattered for the
part-move bug are pinned by table reads and counts, not by a peer appearing on a painted
map or a frame actually leaving the page.
