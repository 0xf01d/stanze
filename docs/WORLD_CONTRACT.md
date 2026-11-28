# WORLD_CONTRACT

The contract itself is not in this folder any more: it is **issue #127**, "The
world contract: the frozen shapes, in one place" (`§7` there is zones and map
geometry). This file is not a restoration of the old document — it holds only the
sections a change has to write down in the place its brief names, one section per
change, and each says which rule of #127 it extends.

---

## §7.1 The speaker zone: the megaphone, one way

Extends #127 §7 (`Zone`, the authoring words, the hit test). It adds **one kind**
and **one rule**; nothing else about a zone changes.

### The word

```
kind: "speaker"
```

- It is a value of `Zone.kind`, alongside `meeting`, `silent` and `desk`
  (`client/src/zones.ts` `ZONE_KINDS`, `SPEAKER_KIND`).
- It is an **author** word and only that. `zoneFromObject` keeps a kind that is
  in the table and drops every other word to `''` (a plain area), so
  `megaphone`, `podium`, `onAir`, `SPEAKER` and any other spelling a map might
  reach for is a plain area with no rule behind it. There is no sidecar field, no
  `.wam` property and no script call that sets the kind: a `.wam` area and a
  sidecar entry go through the same `zoneFromObject` as a Tiled object, so all
  three carry `"kind": "speaker"` in exactly the same place and nowhere else.
- A map that does not use it loads and routes exactly as before. The rule is a
  test that answers `false` for every place with no speaker zone in it, so the
  whole of the feature is absent from a map that named none.

### The rule

A guest standing in a speaker zone is **heard by every other guest in the room**,
at any distance — and that is all it does:

```
hear(this page, that guest) :=  that guest is on a speaker zone
                                and neither of the two places is in a silent zone
```

Read, in order:

1. **Silence first, on both sides.** If either place is in a zone of kind
   `silent`, the answer is `false`. An author's silent zone wins over a podium
   however the two rectangles overlap, on either side: a listener in a silent
   zone hears no megaphone, and a guest in a silent zone is no megaphone even
   with a speaker rectangle drawn over it. Silence is the explicit "no talk
   here" and it is the stronger statement.
2. **Then the podium, on the guest being heard only.** The reach is **one way**:
   the room hears the speaker; the speaker is not subscribed to the room by
   standing on a stage. Two guests who are both off the podium are still judged
   by proximity among themselves, so a room with a talk in it is not an open
   bridge where every pair hears every pair.
3. **Capacity holds on the podium.** A speaker zone with `capacity` is an area
   like any other: a guest over its cap is not on the podium (`full` is the same
   area the shared-area test already reads), so a stage for N is a stage for N
   and not a way around the cap.

### Where the rule lives

One function, one call site:

- `client/src/megaphone.ts` — `hearsSpeaker(mine, them)`, with `onPodium`,
  `silentPlace` and `inKind`. Its only import is the zone kind.
- `client/src/proximity.ts` — `judge` asks it **first**, and an `on` answer is
  reported as `why: 'speaker'`. `judge` is the only decider of who hears whom for
  every path in this tree, so this is a fifth **input** to the routing rule and
  not a fifth copy of it.

Nothing downstream changed. `isRouted` (`presence.ts`) is still the one answer
every site reads; `attach` (`devices.ts`) is still the one place a track reaches
a sender, so the earshot gate covers a megaphone with no new code; the presence
line names the pair because it names every routed pair.

### Not on the wire, and not a right a page can claim

- **No frame carries it.** Not the position byte, not a sealed state word, not a
  script message. In particular the status byte's `0x20 megaphone-on-air` bit
  (named in #127 §2) is still set by nobody and **read by nobody**: a page that
  sets it gains a word beside its name and no listener. The right is the map's
  and the place's, which is the reason it cannot be forged — the only way to be
  heard by the room is to walk into a rectangle the author drew.
- A guest that leaves the zone stops being a megaphone **on the next judgement**:
  the world tick re-judges every pair from the places alone (`roomworld.ts`
  `step` → `judge`), so the tick that reports the leave is the tick that stops
  the stream. There is no timer and no farewell frame.
- A held guest is unaffected: `gate.ts` still decides who is in the room, and a
  megaphone is a pair inside the room like any other.

### Volume and mute stay the listener's

Routing is **whether** a stream is exchanged; loudness is **the listener's**:
`state.deaf` and the slider that listener set, read by `remoteGain` and written
by `applyGain` (`client/src/volume.ts`). A megaphone pair is heard at the
listener's slider position and never at a fixed 100 — the gain of a routed pair
is that pair's `peer.vol`, whatever put the pair in the conversation. Pinned by
`client/tools/megaphone-test.mjs`, which drives the real `Proximity`, `presence`
and `volume` modules.

### What this does not claim

A **route is a property of a pair and not of a direction**: `setRouted` opens a
pair for both its streams at once, so a listener that routes a podium also offers
its own camera on that pair, the way it does on any pair it hears. Splitting "may
receive" from "may send" per pair is a second mark read by `attach`, and no such
mark is invented here. What the megaphone adds is who is in the conversation, not
what a pair may carry once it is.

### The pieces, for a reader who wants them

| Where | What |
|---|---|
| `client/src/zones.ts` | `SPEAKER_KIND`, the word in `ZONE_KINDS`, `speakerZone()` |
| `client/src/megaphone.ts` | `hearsSpeaker`, `onPodium`, `silentPlace`, `inKind` |
| `client/src/proximity.ts` | `judge` asks it first; `why: 'speaker'` |
| `client/src/presence.ts` | unchanged answer; the comment says routing ≠ gain |
| `client/tools/megaphone-test.mjs` | the kind, the reach, the leaving, one direction, silence, capacity, the gain |

## §7.2 A part: a door inside one room

Extends #127 §7 (zones and map geometry) and §10 (loader API and map selection).
It adds **one exitUrl spelling**, **one field of the position frame**, and **one
rule about the character**; nothing else about a zone, a room or a frame changes.

A **part** is a map file of the room the guest is already in. `office.tmj` and
`conference.tmj` are two parts of one room and there is nothing to write in either
file: a door is still a zone with an `exitUrl`, and the word in the value is what
says whether it moves the guest inside the room or out of it.

**The choice, and why.** Of the three shapes #159 lays out — a map file the door
names, a rectangle of one big map with a camera scroll, a map file while the room
id stays fixed — this is the **third**, and it is the only one that costs no new
format. `worldEnter`/`worldLeave` already build and destroy a map with its zones,
its script frame and its figures, `mapPath` is already the table of names, and the
loader already takes a path. A scroll of one map would make one `.tmj` hold a whole
building and make every zone test pay for it, and it would still need the scroll
itself — a camera rule, a bounds rule and a "which part is this guest in" test that
no map format has a place for. What the third shape must pin down is the one thing
it changes: **the room id stays the room's**, and the map is no longer the same
string. That is a rule, not a shape, and it is written below.

### The spelling

```
exitUrl: "part:<map>#<start zone>"
```

- `part:` is the word. Nothing else is read as a part, so the three spellings #127
  §7 and `roomOfExit` already parse — `conference.tmj#from-office`, `/#r=conference`,
  a full same-host address — keep meaning **leave this room**, and a map ported
  from WorkAdventure keeps behaving exactly as it did.
- `<map>` is a plain slug, `^[a-z0-9][a-z0-9_-]{0,63}$`, resolved to
  `/world/maps/<map>.tmj` and nowhere else. No scheme, no query, no fragment, no
  `..`, no backslash, no folder: a name with any of those is **no part**, and the
  door is one note and no move. It is deliberately stricter than `ROOM_RE`, because
  a part is a file this tree serves and not a room a guest may name.
- `<start zone>` is optional and is the id of a start zone of the target map, the
  same alphabet `ZONE_ID` uses. A fragment that is not one is **no part**: landing
  on the map's own spawn instead would be the page guessing where an author meant
  to put a guest.

`doorTarget` (`client/src/part.ts`) is the whole classifier and it is driven headless
by `client/tools/part-test.mjs`. `door` calls it before anything moves, and the room
reader it hands it is `roomOfExit`, so a part and a room are told apart by the pair
of functions the page already had.

### What a move is

```
worldLeave(keep=true) → worldEnter(room, start, part, join=false)
```

- **The room id does not change.** `state.room`, the socket, the sealed pairs,
  `state.auth` and `state.admins`, the chat feed and the `chatstore` bucket are the
  room's and are untouched. `leave` / `leaveFor` / `enterRoom` — the room flow — are
  **not on this path at all**, so no pair is rebuilt, no identity is wiped, no worker
  is terminated and no track is stopped or renegotiated.
- **The map does change**, with its zones, its script frame, its figures, its tile
  caches and any `WA.ui` box or row it put up. That is what `worldLeave`/`worldEnter`
  already do, and a move keeps all of it.
- **`WA.state` survives.** `worldLeave` calls `stReset()`, and that one line is
  wrong for a door: a guest who walked forty tiles is the same guest in the same
  room. `worldLeave(keep)` takes the flag and the move passes it; `stReset` stays
  where it is for the case it was written for. A variable is kept because the table
  is the **room's** and not the map's — a part is a map of the same room, every peer
  that holds a value in that table is still paired, and the new map's script is
  seeded from the table this page already has (`stSeed`, #127 §5). One map's
  variables can not leak into another room's, because a room that is genuinely left
  still clears both tables.
- **Every remote place is forgotten** (`posReset`) and **one frame goes out at
  once**, because a place is a pixel of one map and a guest that stands still sends
  once a second (`IDLE_DELAY`). A move does not accept a second of an empty map: it
  sends the frame the tick would have sent, at the moment the new map is up.
- **A part that is not there is a note and the guest stays put.** One `HEAD` on the
  path `partMapPath` built is asked before the map under the guest is torn down.
- **Re-entering the part already stood on moves nobody**, and the way back through
  the door the guest just came out of is shut while it still stands in it. That is
  what stops a landing area inside another door from bouncing a guest between two
  maps, and `DOOR_COOL_MS` is unchanged beside it.

### The part a page stands on

**A part's name is the stem of its map file.** `office.tmj` is `office` whoever
asked for it — the room that is named office, or a `part:` door of any other room.
That is the one rule that lets two pages answer "are we on the same map" without
agreeing on any room-wide naming scheme.

`World.map` (new, #127 §10) is the file that was actually loaded; `World.room`
stays the room id. `partStemOf(World.map)` is the part, so a room that fell back to
the default office knows it is standing on `office` and not on the map it asked for.

### The position frame: `p`

Extends #127 §2. One optional field, and it is the only one this change adds:

```ts
{ k: 'pos', x, y, d, a, f, p?: string, n }
```

- `p` is the map the sender stands on, by that stem. It is **absent** for a page on
  the map its room joined on, which is every page that has never walked through a
  door — so a room whose map has no parts sends the frame it always sent, and an
  older build that reads this frame sees nothing new.
- The receiver bounds it the way it bounds every other field (`partName`, cut to
  `PART_MAX` = 64) and keeps **`null`** for a field that is present and is not a
  part name. A frame with no `p` is the base map, not "no map": a build without
  parts can only be on the map its room opened.
- It is **not** geometry and nothing is routed by it. `judge` (#127 §2) still
  decides who hears whom, and a page that lies in `p` gains nothing: it is read by
  the drawing and the rail, and by nothing else.

### What a guest on part A draws for a guest on part B

**Nothing, and the rail row says which part it is in.**

The two pages are still paired and still in the same conversation — the move is
inside one room and there is no rule that a door ends a conversation — but a place
is a pixel of one map. A guest at (900, 700) on the office is not at (900, 700) on
the conference room: the maps are different sizes and the same number is a wall, a
table or outside the map entirely. There is no clamp that is honest, because the
edge nearest the door the guest took is a place on *this* page's map that the guest
is not standing on, and a door on one map has no counterpart the other map can find.

So:

- `samePlace` (`client/src/part.ts`) is the whole rule, and a false answer removes
  the avatar from the drawn list and forgets its samples. A stale place is not
  clamped and not kept — it is gone, so **an avatar can not be painted inside a
  wall**.
- The peer stays in the room: its tile, its row, its audio and its pair are the
  rail's and are untouched. `acrossWord` puts `in <part>` on its row and nothing
  else, so the one thing this page can say about that guest is a word and not a
  position. The row is hidden while the guest is on this page's own map, so a room
  with one map shows nothing new.
- `route`/`judge` are judged on the places of **this** part only (`herePoints`).
  The distance between a place on one map and a place on another is not a distance
  between two people, so it is never used to route audio: a move can not put a
  listener and a speaker together that the map never put together.

### The character: rolled once, on the join

Extends nothing in #127; it records a bug (#161) in the shape this change settles.
`rollAvatar()` picks a sheet at random **and stores it**, and `worldEnter` used to
call it on every mount. A part move mounts a map, so a door re-rolled the guest.

- The sheet is rolled **on the join of a call, and only when this browser has never
  stored one** (`shouldRollAvatar(picked, join)`, and `prefs.has('avatar')` is the
  presence read, because a stored `0` is a real choice).
- `avatarIndex()` stays the single source of truth: it is what `posSend` reads on
  every frame and what `sheetFor` draws, and this change writes nothing else.
- A door — inside a room or between rooms — never rolls, and a guest who picks a
  sheet after joining keeps it through any number of doors.

---

## §2.7 `WA.room`: load, setTiles, and the zone hook

The `WA.room` half of the map-scripting bridge. A map's script runs in a
sandboxed frame of its own opaque origin (`client/src/scripthost.ts`) and reaches
the page through one checked `postMessage` channel. Nothing a script sends on
that channel reaches the sealed pair channel, writes a position frame, or routes
audio: a repaint is a draw on this page's own map canvas and a load is the door
this page already had.

### `WA.room.onEnterZone(key, fn)` / `WA.room.onLeaveZone(key, fn)`

The delivery half was already true before this section and is unchanged. The zone
test is `ZoneWatch` in `client/src/zones.ts`; the world tick
(`client/src/roomworld.ts` `step`) feeds the boundaries it reports to
`zonesToScript`, which posts one `zone` message per boundary through the host's
`zone(side, id, name)`, and the frame calls the handlers registered for that id.

- `side` is the wire word `enter` or `leave` and nothing else.
- `id` matches `ZONE_ID` (`/^[a-z0-9-]{1,32}$/`), the loader's own alphabet,
  declared in both `zones.ts` and `static/script-host.js` and held to one value by
  `zone_script_test.go`.
- `name` is the zone's display name, cut to `ZONE_NAME_MAX` (64).
- A handler answers to the zone's **id** or its **display name**, exactly as the
  map spells it. WorkAdventure names zones by display name; accepting the id too
  is the one place this tree is looser, and it never trims or lowercases, so two
  spellings never meet half way.
- At most `ZONE_HANDLERS` (8) registrations per side.

### `WA.room.load(roomId)`

A script asks this page to walk to another room. There is one router and it is the
door's: `roomworld.ts` `roomOfExit` is the normalisation a map's own `exitUrl`
already goes through, and `config.ts` `ROOM_RE` (`/^[a-z0-9._-]{1,64}$/`) is the
allowlist. A script can not choose a URL, and the frame never resolves one.

- The frame posts `{ k: 'rdl', room }`. The room field is bounded by
  `bounds.ts` `roomAsk`: a string, 1..`ROOM_LOAD_MAX` (256) characters, no control
  character — refused, never repaired.
- The page's `roomapi.ts` `loadRoom` hands the text to the door unchanged. The
  door reads it the way it reads an `exitUrl`: a fragment `r=<id>` wins,
  otherwise the last path segment with a `.tmj`/`.json`/`.png` suffix removed. An
  address of another host and a scheme that is not a path resolve to nothing.
- What reaches the room flow is always a bare id matching `ROOM_RE`, never a URL.
  `file:///etc/passwd` therefore names the room `passwd` on this host, exactly as
  it would as an `exitUrl`; `javascript:` and an address of another host name no
  room at all. Neither is a navigation to a URL a script wrote.
- A refused load is one line from the page's note printer (`proxNote` in
  `roomworld.ts`) and no navigation.
- Rate: `ROOM_LOADS_PER_SEC` (1) a second, because the move leaves the map.

### `WA.room.setTiles(tiles, layer?)`

A small, honest subset of WorkAdventure's call: repaint up to
`ROOM_TILES_MAX` (32) whole cells of **one** layer, all or nothing.

- The frame posts `{ k: 'rtl', layer, cells }`. Both WA spellings are read:
  `[[x, y, tile], ...]` and `[{ x, y, tile }, ...]`.
- A cell is a **cell**, not a pixel: `x` and `y` are the map's tile coordinates,
  whole and non-negative.
- `tile` is a gid inside `ROOM_GID_MAX` (`0x1fffffff`); the top three bits are
  Tiled's flip flags and a value past the mask is refused rather than masked into
  a different tile.
- `layer` is matched against `ROOM_LAYER` (`/^[A-Za-z0-9 _-]{1,32}$/`) and never
  repaired. An omitted layer means the map's own floor.
- The page refuses the **whole** request when any cell is at or past the map's
  own width or height, so a repaint can not write outside the map, and a bad entry
  can not leave a map half painted. Nothing is clamped: a clamped cell is a cell
  the author did not name.
- The memory a script can cost is one array of `ROOM_TILES_MAX` cells per call, at
  most `ROOM_TILES_PER_SEC` (8) calls a second. There is no unbounded allocation:
  the list is refused before it is copied, and the host keeps at most
  `ROOM_TILES_KEPT` (20) records of what was asked.
- A repaint never moves a guest, never changes collision as this tree stands
  today, and never crosses a pair: it is a canvas draw on the map in front of the
  guest who asked.

### What the contract does not carry

- No second router: `WA.room.load` is the door, or nothing.
- No arbitrary URL, and no fetch on a script's behalf.
- No cell outside the map, no layer the map did not name, no partial repaint.
- No access to the sealed pair channel, to position frames, or to the audio
  routing. The two members above are all that `roomSink` offers, and a test
  (`client/tools/room-api-test.mjs`) asserts that shape.
