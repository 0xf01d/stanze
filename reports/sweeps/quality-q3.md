# The world — code-quality review, `a3141a5`

Slice: `client/src/room/roomworld.ts` (2043), `client/src/room/world.ts` (1443),
`client/src/room/map.ts` (1504), `client/src/worky/part.ts` (413),
`client/src/room/follow.ts` (560).

Read-only. No file was modified. `npm --prefix client run check` passes; the
runner checks below were executed against the tree as it stands.

| # | Where | Change | Measured win | Risk | Pinned by |
|---|---|---|---|---|---|
| 1 | `roomworld.ts:1354` / `1392` | Drop `paintRowParts(peers)` from `paintStatusMarks`; keep the one in `route` | −1 call site, −N `rowOf`/`acrossWord` per tick (N peers) | low | `paint-row-part-test.mjs`, `status-marks-test.mjs` |
| 2 | `roomworld.ts:1188` | Replace `worldStats.zones` with `watch.ids()` read at the hook | −2 `Array.join` per tick, −1 field | low | (none — field has no reader) |
| 3 | `roomworld.ts:1424` | Delete `worldStats.recv` (no reader) | −1 field, −1 store per frame | low | (`pos-waiting-test.mjs` cites it in a comment only) |
| 4 | `roomworld.ts:911,954` | Delete `worldStats.doors` (no reader) | −1 field, −1 store per door | low | (none) |
| 5 | `roomworld.ts:912,956,977` | Delete `worldStats.lastDoor` (no reader) | −1 field, −1 store per door | low | (none) |
| 6 | `roomworld.ts:841` | Delete `worldStats.lastSentAt` (no reader) | −1 field, −1 store per frame | low | (none) |
| 7 | `roomworld.ts:1198` + `1224` | `zoneLoad` returns zones *and* counts; `guestOf` takes the zone list instead of re-testing | −(N+1) zone hit-tests per tick | medium | `megaphone-test.mjs`, `audience-test.mjs` |
| 8 | `roomworld.ts:331` | Hoist `cellAt(nav, at.x, at.y)` out of `asideFrom`'s closures | −2 `cellAt` per comparison, ~−2·(6·8) per landing | low | `pos-restore-test.mjs`, `room-api-test.mjs` |
| 9 | `part.ts:301` | `landingAt`'s doc block is stranded above `asideFrom`; move it down | −18 misplaced lines | low | `pos-restore-test.mjs` |
| 10 | `roomworld.ts:385` | Doc says `loadRoom`; function is `worldEnter` | −1 wrong name | trivial | — |
| 11 | `roomworld.ts:768` | Delete the `worldToggle` tombstone | −4 lines, no referent | trivial | — |
| 12 | `roomworld.ts:94` | Group `view`/`walker`/`proximity`/`zones`/`watch`/`sheets`/`host` into one `let world` | −6 module-level lets | medium | `world-test.mjs` |
| 13 | `roomworld.ts:155` | Group the seven `lastPos*` + `lastOwn*` into one `let clock` | −9 module-level lets | medium | `dirty-test.mjs`, `world-e2e.js` |

Module-level `let` count: **29** (all in `roomworld.ts`; the other four files have
none). Candidates 12 and 13 would take it to 14.

---

## Detail

### 1. `paintRowParts` runs twice per tick — real, and the cleaner win

```
step()                                   roomworld.ts:1310
  judgePairs(...)                        :1324
    route(peers, next, reason)           :1237
      paintRowParts(peers)               :1392   <-- first
  paintTick(v, peers)                    :1336
    paintStatusMarks(peers)              :1300
      paintRowParts(peers)               :1354   <-- second, same array
```

`peers` is `[...state.peers.values()]` built once at `:1319` and handed to both.
`paintRowParts` is idempotent (`paintRowPart` compares before writing, per
`tiles.ts:58`), so the second loop writes nothing — it only does the work of
finding out. The comment at `:1405` already says so: *"it is the same comparison,
so the two callers can not disagree or double-write."* The `route` call site is the
one that must stay, because `route` also runs from `worldEnter`'s no-map path
(`:407`, `:623`) where there is no tick at all. So the change is to drop the line
at `:1354`, not the one at `:1392`.

Win: one peer loop per tick instead of two, i.e. N fewer `rowOf.get` +
`acrossWord` + `remotePart` per tick. At 40 guests that is 40 fewer string
builds five times a second.

Risk low. `status-marks-test.mjs` drives `paintStatusMarks` in isolation, so it
would need its row assertion re-pointed; `paint-row-part-test.mjs` covers the
`route` path, which is the one kept.

### 2–6. `worldStats`: five of ten fields are write-only

Every writer, from `grep -n 'worldStats\.'`:

| field | writers | readers |
|---|---|---|
| `loaded` | `:474` | `tools/e2e/{browser-kit,door,map,pos-rate,presence-box,tabeffects,world}-e2e.js` |
| `sent` | `:840` | `tools/e2e/world-e2e.js:741` |
| `frames` | `:475` (reset) | `view.frames` shadows it in `stats()` (`:1686`) — the field itself is dead |
| `near` | `:1230` | `hook.near()` reads `near` (`:1994`), not the field |
| `npcs` | `:476, :745, :1641` | `tools/e2e/map-e2e.js:855` |
| `recv` | `:1424` | **none** |
| `zones` | `:1188` | **none** |
| `doors` | `:911, :954` | **none** |
| `lastDoor` | `:912, :956, :977` | **none** |
| `lastSentAt` | `:841` | **none** |

`stats()` (`:1684`) spreads the whole bag, so the five dead fields are copied into
every hook result and asserted by nothing. `client/tools/pos-waiting-test.mjs:223`
mentions `worldStats.recv` in prose only.

Two of these are not merely dead, they cost per tick:

- `zones` (`:1188`): `if (worldStats.zones.join(',') !== zoneIds.join(','))` builds
  two strings every tick — 5 Hz, forever — to decide whether to assign the array
  that `watch.ids()` already returns. `watch.ids()` is already ordered by the set's
  insertion order and is stable when nothing changed. Deleting the field removes
  two allocations per tick.
- `frames` (`:475`): reset on load, never incremented (grep shows only the
  assignment). `stats()` overwrites it with `view.frames` anyway.

`doors`/`lastDoor`/`lastSentAt`/`recv` are cheap stores, but they are four fields
of a ten-field bag that a reader would reasonably believe are asserted somewhere.
The honest options are to delete them or to name them as counters at their call
site (`let doorsOpened = 0`), which is what the brief asks. Deleting is smaller.

### 7. `zoneLoad` and `guestOf` test the same point twice

```
judgePairs                            :1215
  zoneLoad(w, points)                 :1223
    zones.at(w.x, w.y)                :1198   <-- self test #1
    for each of N points: zones.at   :1200   <-- N tests
  guestOf(w.x, w.y, load)             :1224
    zones.at(x, y)                    :877    <-- self test #2, same point
  for each of N points: guestOf       :1225
    zones.at(x, y)                    :877    <-- N tests, same points again
```

So the tick does `2 + 2N` `ZoneGrid.at` calls where `1 + N` suffices. `ZoneGrid.at`
is memoised on the map cell (`zones.ts:222`), so the *repeated* call for the same
point is a cache hit — but it is still a `Math.floor` pair, a multiply-add, and a
comparison per guest per tick, and the memo is a single slot, so the self point is
evicted by the first remote and re-tested on the next tick.

The change: have `zoneLoad` return `{ load, zonesAt: Map<id, Zone[]> }` — it is
already walking every point, so recording the hit list costs one `Map.set` — and
let `guestOf` take `Zone[]` instead of `(x, y)`. Signature change is local to these
two functions.

Win: `1 + N` instead of `2 + 2N` hit tests per tick; `zoneLoad` stays inside its
complexity-6 / 9-line pin (`complexity-test.mjs:82`).

Risk medium: `Guest.some` consumers read `zones` and `full`; the shapes are
unchanged, only the plumbing. `megaphone-test.mjs` and `audience-test.mjs` drive
the real `judgePairs` through `step`, so they pin it.

### 8. `asideFrom` recomputes the same cell three ways

`part.ts:331-355`. The `near` closure computes `cellAt(nav, at.x, at.y)` on every
call — once per `taken` entry, plus once per ring candidate — and the ring loop
recomputes `cellAt(nav, one.x, one.y)` for every candidate against every taken
point. `cellAt` is `Math.floor(x/tileW)` twice; hoisting the target's cell to a
local is a two-line change:

```
const base = cellAt(nav, at.x, at.y);          // already computed at :336
```

and using `base.cx`/`base.cy` in `near`. The inner `taken.some` at `:345-350` also
recomputes `cellAt(nav, one.x, one.y)` for each candidate point; computing the
taken cells once into an array of `{cx, cy}` removes that.

Win: at a 6-ring search with 8 steps and 40 guests the current code calls
`cellAt` roughly 2·(6·8)·(40+1) ≈ 3 900 times per landing; the hoist takes it to
≈ 2·40 + 6·8. Landings are rare (join, door), so this is a tidiness win more than a
hot-path one — worth saying plainly: **not a perf fix, a legibility fix**.

Risk low. `pos-restore-test.mjs:252-266` covers `landingAt`; `room-api-test.mjs`
drives `spawnFor` through the real `worldEnter`.

### 9. `part.ts:301-330`: two doc blocks, one function

`landingAt`'s comment runs `:301-318` and `asideFrom`'s begins at `:319` with no
declaration between them; `asideFrom` is declared at `:331`, `landingAt` at `:404`.
The `landingAt` block therefore documents `asideFrom`, and `landingAt` itself has
no comment. This is mechanical drift from a split, exactly the "history rather
than the rule" shape the brief asks for.

The change is to move `:301-318` down to sit above `landingAt` at `:404`. −18
lines of misplacement, no text deleted.

### 10–11. Stale names in comments

- `:385` — `// loadRoom loads the map of the room this page is in` sits directly
  above `export async function worldEnter` at `:399`. `loadRoom` exists only in
  `worky/roomapi.ts:103` and is a different function. Rename in the comment.
- `:768-771` — a four-line paragraph explaining that `worldToggle` is gone.
  `grep -rn worldToggle client/src client/tools` finds only this comment. Delete
  it; the rule it describes is already stated in `isWorld`'s comment at `:213`.

Both verified with `grep`; neither names a line number, and no comment in the five
files names a numeric line (`grep -nE '//.*line [0-9]+'` is empty), so the
line-number check the brief asks for comes back clean.

### 12–13. Module-level `let`s: 29, and 15 of them are two objects

`grep -n '^let '` gives 29, all in `roomworld.ts` (lines 96–236). Classified:

**Page-lifetime state that should be one object** — the world's own nodes, built
by `worldEnter` and torn down one by one in `worldLeave`, which is the tell: every
teardown is a `= null` line and a reader cannot see the set without reading both
functions.

| let | line | reset in `worldLeave` |
|---|---|---|
| `view` | 96 | `:651` |
| `walker` | 97 | `:652` |
| `proximity` | 98 | `:653` |
| `zones` | 99 | `:658` |
| `watch` | 100 | `:659` |
| `sheets` | 101 | `:728` |
| `host` | 113 | `:667` |

Seven `= null`/`= []` lines that always move together. One `let world: World | null`
holding `{view, walker, proximity, zones, watch, sheets, host}` makes the teardown
one assignment and makes the many `if (!view || !walker)` guards
(`:789`, `:1311`, `:1598`) one check on the same object.

**Per-tick clocks and edges** — another block that resets together, in `worldLeave`
`:694` and `:720-721` and in `worldEnter` `:599-604`:

| let | line |
|---|---|
| `lastPosAt` | 158 |
| `lastJudgeAt` | 160 |
| `lastHoldLeft` | 164 |
| `lastPosX` / `Y` / `Dir` / `Moving` | 165–168 |
| `lastPosFlags` | 171 |
| `lastOwnX` / `lastOwnY` | 176–177 |

Eleven lets, reset in two places that must agree. One `let clock = {...}` with a
`reset()` removes the class of bug where a new field is added to one reset and not
the other — and `worldEnter:599-604` already lists six of them by hand.

**Genuinely per-page, keep as-is**: `follow` (already a `const` instance, 107),
`followNote` (110, a paint cache — could be local to `paintFollow`'s module but it
is compared across calls, so it genuinely lives), `roomPlace` (`const`, 129),
`placeOf` (`const`, 181), `generation` (182, the stale-load token), `near`/`nearSet`
(184–185, the tick's answer, read by `hook.near()` and by `syncPeers`), `partOn`/
`baseOn`/`partFrom` (123/124/135, the part state — a candidate for a small `place`
object with `roomPlace`), `doorOn`/`doorCool` (151–152, door edge state),
`leaveRoom` (140, injected), `raf` (114, loop handle), `navWired` (236, one-shot
bind flag — this one is a genuine local-in-disguise; see below).

**Caches that can be local**:
- `navWired` (`:236`) is a one-shot guard for a listener attached inside
  `paintNav`. It cannot be local because the node outlives the call, but it can
  move beside `paintNav`'s other state or be replaced by
  `button.dataset.wired`. Cosmetic.
- `worldStats` is already a `const` object (`:188`), and `hereView` (`:1439`) is a
  module-level `const` Map that is only ever read by `herePoints()` and `step()`.
  `hereView` is a real cache and must stay, but it is the one module-level
  `const` that would read better as a field of the `world` object in candidate 12,
  since it is emptied by the same teardown.

Risk medium for 12 and 13: 15 lets touched, mechanical but wide. `world-test.mjs`,
`dirty-test.mjs` and `world-e2e.js` are the pinning set; `room-api-test.mjs` and
`room-frame-test.mjs` also drive `worldEnter`/`worldLeave` directly.

### Functions over ~40 lines

Measured by brace-matching (`/tmp/opencode/q3/span.mjs`), so the span is the
declaration to its closing brace, comments included.

| function | span | lines | one responsibility to extract |
|---|---|---|---|
| `roomworld.ts` `worldHook` | 1678–2031 | 354 | It is 20 test accessors in one object literal. Extract the four that share a subject: `mapView()` (map, grid, debug, doors), `peopleView()` (here, away, awayPart, near, points, presence), `scriptView()` (script, figures, nav), leaving the rest. Pure regrouping, no logic change. |
| `roomworld.ts` `worldEnter` | 399–633 | 235 | The `startScript` wiring block (`:514-589`, 76 lines) is one responsibility — "hand the script its sinks" — and is the only part that is not load/paint/bookkeep. Extract `bindScript(world)` and the ordering comment travels with it. |
| `roomworld.ts` `worldLeave` | 647–751 | 105 | Splits cleanly at `:694`: everything above is "drop the map"; everything below is "drop the clocks, the places and the part". Extract `forgetClocks()` and `forgetPlace(keep)`. |
| `map.ts` `loadWorld` | 1346–1445 | 100 | Already split once (`#209`); the remaining body is the contract, and `complexity-test.mjs` pins it at 74 body lines. **Leave it.** |
| `roomworld.ts` `syncNpcs` | 1597–1643 | 47 | Only just over. The sweep at `:1635-1640` (`[...avatars.keys()]` then filter by `NPC_KEY`) could be `sweepNpcs(avatars, keep)`; it allocates a full key array per tick to find at most a handful of figures. |
| `map.ts` `wamZones` | 732–777 | 46 | The property-bag → zone-shape mapping repeats `zoneFromObject`'s job for `.wam` areas. Not a merge candidate (different input shape) but the `kind` ladder at `:746-750` duplicates `zoneKindOf`'s at `:445-457`; two spellings of "silent/jitsiRoom/personal means what". |
| `world.ts` `draw` | 1134–1289 | 156 | The overhead-band `flush` block (`:1237-1280`) is one responsibility: draw the above layers between the sorted guests. Extract `drawAbove(list, above)`. |
| `world.ts` `drawAvatar` | 1291–1374 | 84 | The two marks at the end (`:1360-1373`, camera + availability) are a separate concern from the sprite and label. Extract `drawMarks(one, wide, top)`. |

`syncNpcs`'s `[...avatars.keys()]` is the one of these with a measurable cost:
it allocates an array of every avatar (peers + npcs) per tick purely to filter by
prefix, when a single `for (const id of avatars.keys())` with the same prefix test
does not allocate — `Map` iteration permits deletion (the comment at `:1573-1575`
in `syncAvatars` says exactly this and does it the right way there). **One-line
change, one array allocation per tick removed, and it makes the two sweeps agree.**

### Comments over 10 lines that explain history rather than the rule

`/tmp/opencode/q3/comments.mjs` found 38 blocks ≥10 lines across the five files.
The ones where the text is a changelog rather than a rule:

| where | lines | what to cut |
|---|---|---|
| `world.ts:1274-1284` | 11 | "It used to be followed by a `flush(height)` … 699 of 762 `drawImage` calls … (#171)". The rule is one sentence: *the loop ends at the last band the map has*. The 699/762 measurement belongs in `bands-test.mjs`, where it already is. |
| `world.ts:1259-1267` | 9 (part of a 21-line block) | "It used to be sorted twice … (#173)". Rule: *`cover` is monotone in `y`, so one sort suffices*. |
| `follow.ts:40-56` | 17 | Six lines justify 300 ms against a 60 Hz hypothesis that never shipped. Rule: *above the 5 Hz tick so no two plans land on consecutive ticks; 60 px of trail at walk speed*. |
| `roomworld.ts:635-646` | 12 | `worldLeave`'s block spends 8 lines on why `WA.state` survives a part move — that rule is stated in `part.ts`'s header and in `stSeed`'s own comment. Keep the `keep` sentence. |
| `roomworld.ts:1010-1018` | 9 | `movePart`'s "the sentence a reader should be able to check is that the room flow — `leave` and `enterRoom` — is not on this path at all" is a claim about the call graph, not a rule; one line ("a part move never calls the room flow") carries it. |
| `part.ts:238-248` | 11 | `shouldRollAvatar`: the "a browser whose storage is blocked (a private window)" clause is the *why*, and the rule is `join && !picked`. |
| `part.ts:119-132` | 14 | `doorTarget` repeats the header's two-kind explanation almost verbatim. The header wins; this can be 3 lines. |

Comments naming a function that **does not exist** (each checked with `grep`):

- `part.ts:128` — *"the name `roomOfExit` used to read"* and `part.ts:152` — *"That
  is `roomOfExit`'s rule"*. `roomOfExit` is declared nowhere in `client/src`
  (`git log -S'function roomOfExit'` → `8c04c5b`, the commit that introduced
  `doorTarget`). The second is defensible as "the old name", the first is the same
  claim twice; both can go, and the rule they point at is `roomOf` immediately
  below.
- `map.ts:44` — *"the margin WorkAdventure fits a path's end point with
  (`fitBodyWithinTile`)"*. No such symbol in `client/src`. Stale reference to a
  WorkAdventure-internal name.
- `map.ts:659` — *"`WA.room.load`"* and `map.ts:1297` — *"`WA.room.setTiles`"* are
  WorkAdventure API names, not this tree's, and both are real (the sinks exist in
  `worky/roomapi.ts`); not stale, just not local symbols.
- `map.ts:703` — *"a room that names a world gets that world first
  (`pickRoomWorld`)"*. `pickRoomWorld` is declared nowhere; the function is
  `roomMap`/`worldPick` (`:895`, `:876`).
- `roomworld.ts:256` — *"uiHost is the one object `uiapi.ts` draws through"*, but
  the function below is `paintUi` and the object is built by `uiBindHost` call in
  `bindUi` (`:282`). `uiHost` names nothing.
- `roomworld.ts:385` — `loadRoom`, covered above.
- `roomworld.ts:1437-1438` — *"`syncPeers` draws its avatars from it and the world
  tick slices it later in the same frame"* — accurate, and the one place the
  `hereView` contract is written down. Keep.

Everything else that looks like a reference (`reachOf`, `paintNear`, `statusOf`,
`parkGap`, `stopGap`, `Pair.reach`, `rowOf`) resolves to a real symbol at this
commit; those were checked one by one and are not stale.

### Not worth doing (measured, then dropped)

- **Merging `samePlace` / `acrossWord` / `awayPart`.** They look like one test in
  three shapes, and the first two are, but `awayPart` (`:1431`) and `acrossWord`
  (`part.ts:294`) *disagree*: `awayPart` returns
  `theirs || baseOn` (raw, unvalidated), `acrossWord` returns
  `theirs || partName(place.here)`. For a frame naming a part the tree does not
  serve, `posPartOf` already turns it into `null` (`part.ts:258`), and both
  functions return the empty word for `null` — so on the current wire they cannot
  diverge. Merging them would be safe *today* but would erase the one place the
  "null means say nothing" rule is written twice. **Leave the duplication; it is
  two callers of one predicate plus one word-builder, which is the right shape.**
- **`syncNpcs` reusing `zoneLoad`'s walk.** It looks like the same points are
  walked twice per tick, but `syncNpcs` needs `npcCell(x, y)` (a cell key) and
  `zoneLoad` needs `zones.at(x, y)` (a zone list). Different questions, and
  merging them would make `syncNpcs` depend on the pair rule's argument order.
  Dropped.
- **`talksFrame` (`:2036`) as a separate function.** It is a two-line object
  literal called once, but it is the frame *shape* and the sealed-send contract
  reads better with it named. Leave.
- **`worldStats.frames`.** Dead, but removing it changes the `stats()` shape that
  `map-e2e.js` destructures by name — `frames` there resolves to `view.frames`
  from the spread order, so deletion is safe, but it is a field a test file reads
  by key. Fold into candidate 1's cleanup pass rather than a separate change.

### Test pins, as run

```
npm --prefix client run check            PASS (tsc, no output)
node client/tools/complexity-test.mjs    PASS
node client/tools/part-test.mjs          all checks passed
node client/tools/follow-test.mjs        all checks passed
node client/tools/dirty-test.mjs         all checks passed
```

`complexity-test.mjs` pins `step` (6/19), `judgePairs` (4/20), `zoneLoad` (6/9),
`tickZones` (5/9), `proxLine` (6/14), `syncOwn` (8/12) and `paintTick` (2/11) in
`roomworld.ts`. Candidate 7 must keep `zoneLoad` at ≤9 body lines, which is why
the change returns a pair rather than growing the loop; candidates 1 and 3–6 all
shrink pinned functions and are free under the pins.
