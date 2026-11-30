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

A guest standing in a speaker zone is **heard across the room it stands in**, at
any distance inside one room — and that is all it does:

```
hear(this page, that guest) :=  that guest is on a speaker zone
                                and neither of the two places is in a silent zone
                                and the two places are within SPEAKER_REACH
                                    (or this page stands in an audience zone)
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
3. **And the podium is one room wide** (§7.4, issue #188). The two places must be
   within `megaphone.ts` `SPEAKER_REACH` (1600 px, wider than the diagonal of
   every map this tree ships), or the listener must stand in an `audience` zone,
   which is the author's word for a floor that listens. The bound is the pair's
   and reads the same from both ends: a stage out of earshot is out of earshot in
   both directions. A place is a number a peer writes, so a reach computed from
   one is a reach a peer can buy; one room is the most it buys.
4. **Capacity holds on the podium.** A speaker zone with `capacity` is an area
   like any other: a guest over its cap is not on the podium (`full` is the same
   area the shared-area test already reads), so a stage for N is a stage for N
   and not a way around the cap.

### Where the rule lives

One function, two readers, and both halves of a pair:

- `client/src/megaphone.ts` — `podiumReach(mine, them)` is the whole rule: it
  answers `hears` ("does this page hear that guest") and `heard` ("is this page
  heard by that one") in one call, from `onPodium`, `silentPlace` and `inKind`.
  `hearsSpeaker` and `speaksTo` are its two named halves, each a read of one
  field of that call. Its only import is the zone kind.
- `client/src/proximity.ts` — `judge` asks silence **first, on both places**
  (`silentPlace`, so an author's `silent` area is read wherever either guest
  stands), then `hearsSpeaker`; an `on` answer is reported as `why: 'speaker'`.
  Everything after that is one reading of the pair, symmetric in its two
  arguments. `Proximity.build` asks `speaksTo` for
  the pairs `judge` did not route, which is the stage's outward half and what
  `voiceIds` → `setVoiceReach` → the sender gate in `devices.ts` `attach` reads.
  `judge` is the only decider of who hears whom for every path in this tree, and
  both readers read the same `podiumReach`, so this is a fifth **input** to the
  routing rule and not a fifth copy of it. The two podium answers are not
  symmetric and are not meant to be: the reach is one way.

Nothing downstream changed. `isRouted` (`presence.ts`) is still the one answer
every site reads; `attach` (`devices.ts`) is still the one place a track reaches
a sender, so the earshot gate covers a megaphone with no new code; the presence
line names the pair because it names every routed pair.

### Not on the wire, and not a right a page can claim

- **No frame carries the right.** Not the position byte, not a sealed state word,
  not a script message. In particular the status byte's `0x20 megaphone-on-air`
  bit (named in #127 §2) is still set by nobody and **read by nobody**: a page
  that sets it gains a word beside its name and no listener. The right is the
  map's and the place's — but the place is a number the sender writes
  (`positions.ts` `posOnMessage` bounds `x`/`y` to 65535 and compares them to
  nothing), so "the only way to be heard by the room is to walk into the
  rectangle" was **false** until §7.4 bounded the reach. What the rule can
  promise, and now does: a page that claims a place buys the room its claim is in
  and no more.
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
| `client/src/megaphone.ts` | `podiumReach`, `hearsSpeaker`, `speaksTo`, `onPodium`, `silentPlace`, `inKind`; the bound is `SPEAKER_REACH` + `inStageEarshot` (§7.4) |
| `client/src/proximity.ts` | `judge` asks silence on both places, then `hearsSpeaker`; `why: 'speaker'`; `build` asks `speaksTo` for the stage's half |
| `client/src/presence.ts` | unchanged answer; the comment says routing ≠ gain |
| `client/tools/megaphone-test.mjs` | the kind, the reach, the leaving, one direction, silence, capacity, the gain |
| `client/tools/podium-claim-test.mjs` | the bound: a sealed frame claiming a stage is one room wide and no more (§7.4) |

## §7.2 A part: a door inside one room

Extends #127 §7 (zones and map geometry) and §10 (loader API and map selection).
It adds **one exitUrl spelling**, **one field of the position frame**, and **one
rule about the character**; nothing else about a zone, a room or a frame changes.

### Two kinds of door

A door is a zone with an `exitUrl`, and the spelling of the value says which kind
it is:

- **`part:<map>#<start>`** is a map of the **room the guest is already in**: the
  call, its socket, its pairs, its chat and its media stay, and only the map under
  the guest changes (all of this section).
- **the WorkAdventure spelling of a map** — `conference.tmj#from-office`, the same
  map as a full address, or a `#r=<room>` page link — names a **room**: the guest
  leaves this call and joins that one, landing on the start area the fragment
  names (`room.ts` `leaveFor`, handed to the door through `setWorldLeave`). The
  room is the map's stem, which is the name the old `roomOfExit` read, and this is
  what every ported map expects.

A **script** may only reach a part: `WA.room.load` and `WA.nav.goToRoom` are
`roomworld.ts` `walkToPart`, which refuses the room kind with one `proxNote` line
and moves nobody, because the socket, the pairs and the guest's media are the
room's and only a person's step through a door (or the guest's own link) changes
them.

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

- `part:` is this tree's word. The one WorkAdventure spelling that names a map —
  `conference.tmj#from-office`, and the same map as a full address — is read as the
  part its map names: the guest stays in the call and only the map under its feet
  changes. A link that names a page (`/#r=conference`) or a world (`/_/global/...`)
  has no map in it and is no door this page walks. **A door never changes the room.**
- `<map>` is a plain slug, `^[a-z0-9][a-z0-9_-]{0,63}$`, resolved to
  `/world/maps/<map>.tmj` and nowhere else. No scheme, no query, no fragment, no
  `..`, no backslash, no folder: a name with any of those is **no part**, and the
  door is one note and no move. It is deliberately stricter than `ROOM_RE`, because
  a part is a file this tree serves and not a room a guest may name.
- `<start zone>` is optional and is the id of a start zone of the target map, the
  same alphabet `ZONE_ID` uses. A fragment that is not one is **no part**: landing
  on the map's own spawn instead would be the page guessing where an author meant
  to put a guest.

`doorTarget` (`client/src/worky/part.ts`) is the whole classifier and it is driven
headless by `client/tools/part-test.mjs`. `door` calls it before anything moves, and
its answer has one kind, `part`, because a door has one move.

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

- `samePlace` (`client/src/worky/part.ts`) is the whole rule, and a false answer removes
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

A script asks this page to walk to another map of the room it is in. There is one
router and it is the door's: `worky/part.ts` `doorTarget` is the classification a
map's own `exitUrl` already goes through, and the move is `roomworld.ts` `movePart`.
A script can not choose a URL, and the frame never resolves one. A script can also
not make the page leave the room: a `part:` name is the only kind it may reach, and
a WorkAdventure map link (which is a room) or a name that is not a map of this room
is a refusal.

- The frame posts `{ k: 'rdl', room }`. The room field is bounded by
  `bounds.ts` `roomAsk`: a string, 1..`ROOM_LOAD_MAX` (256) characters, no control
  character — refused, never repaired.
- The page's `roomapi.ts` `loadRoom` hands the text to the door unchanged. The
  door reads it the way it reads a map's `exitUrl` (`doorTarget`): a `part:` text
  names a part of the room the guest is already in and the fragment is its start
  area, and a WorkAdventure map link names a room, which a script may not reach —
  the page refuses it with one line and no move. A page link, a world link and a
  scheme that is not a path resolve to nothing, and `javascript:` names no map at
  all.
- What the guest walks to is a bare part name, never a URL, and **never another
  room**: `WA.room.load` and `WA.nav.goToRoom` are the door's `movePart` for the
  part kind, and the room kind is refused before it, so the socket, the pairs, the
  role claim and the chat are the room's before and after.
- A refused load is one line from the page's note printer (`proxNote` in
  `roomworld.ts`) and no move.
- Rate: `ROOM_LOADS_PER_SEC` (1) a second, because the move reloads the map.

### `WA.room.setTiles(tiles, layer?)`

A small, honest subset of WorkAdventure's call: repaint up to
`ROOM_TILES_MAX` (32) whole cells of **one** layer, all or nothing.

- The frame posts `{ k: 'rtl', layer, cells }`. Both WA spellings are read:
  `[[x, y, tile], ...]` and `[{ x, y, tile }, ...]`.
- A cell is a **cell**, not a pixel: `x` and `y` are the map's tile coordinates,
  whole and non-negative.
- `tile` is a gid inside `ROOM_GID_MAX` (`0x1fffffff`); the top three bits are
  Tiled's flip flags and a value past the mask is refused rather than masked into
  a different tile. A gid the map's own tileset holds no picture for is not drawn
  and not counted: the map decides what it can draw.
- `layer` is matched against `ROOM_LAYER` (`/^[A-Za-z0-9 _-]{1,32}$/`) and never
  repaired. An omitted layer means the map's own floor, which is the canvas of
  scroll factor 1; a name the map does not have answers 0 and draws nothing.
- The page refuses the **whole** request when any cell is at or past the map's
  own width or height, so a repaint can not write outside the map, and a bad entry
  can not leave a map half painted. Nothing is clamped: a clamped cell is a cell
  the author did not name.
- What is painted is the map's own canvas, through the loader's own blit
  (`map.ts` `blit`, reached as `World.repaint`): a cell a script replaces is
  copied by the same code that copied the map, at the map's tile size, and
  nothing is cleared first — the layers of one scroll factor share one canvas, so
  a clear would punch the floor out from under the tile being replaced. A cell
  that the map's animation clock owns is still animated: the next frame of that
  clip paints over the script's tile, which is the one thing a repaint does not
  win.
- The memory a script can cost is one array of `ROOM_TILES_MAX` cells per call, at
  most `ROOM_TILES_PER_SEC` (8) calls a second. There is no unbounded allocation:
  the list is refused before it is copied, and the host keeps at most
  `ROOM_TILES_KEPT` (20) records of what was asked.
- A repaint never moves a guest, never changes collision (the collision grid is
  built once, at load, and a repaint does not rebuild it), and never crosses a
  pair: it is a canvas draw on the map in front of the guest who asked.
- The rate windows and the counters are the map's: `roomworld.ts` calls
  `roomReset()` on the enter and on the leave, beside `navReset` and `uiReset`, so
  a script of one map can not spend the next map's allowance.

### What the contract does not carry

- No second router: `WA.room.load` is the door, or nothing.
- No arbitrary URL, and no fetch on a script's behalf.
- No cell outside the map, no layer the map did not name, no partial repaint.
- No access to the sealed pair channel, to position frames, or to the audio
  routing. The two members above are all that `roomSink` offers, and a test
  (`client/tools/room-api-test.mjs`) asserts that shape.

### How the two members reach the page (and how that is checked)

The wiring is one spread in `roomworld.ts`, at the one `startScript(world.script,
…)` sink: `...roomSink(enter, rig, proxNote)` beside `...navSink(...)` and
`...uiSink()`. `enter` is `doorTarget` plus `movePart` (`roomworld.ts`
`walkToPart`); `rig` is read at the moment of the call off the
view in front, so a map that has been left answers null and paints nothing.

That spread is the thing that can silently go missing — it did once, and the
shipped bundle held no `roomSink` at all while a comment and this section said the
members worked. `client/tools/room-api-test.mjs` therefore drives the path a
browser runs and not a sink built by the test: it loads a shipped fixture map
(`roomfixture.tmj`, whose script calls both members) through `worldEnter`, reads
the room the door handed to a recorded room flow, and measures the `drawImage`
calls that landed on the map's own floor canvas. It also bundles `boot.ts` and
fails if `roomSink`/`loadRoom`/`roomStats` are not in the shipped script.

---

## §7.3 A podium: the stage the audience listens to, one way

Extends #127 §7 (`Zone`, the authoring words, the hit test) and #127 §2 (the
status byte) by finishing what §7.1 started: §7.1 made a speaker zone a place the
room **hears**; this section makes the stage a place the room listens to **and
sees**, without giving the room back to the speaker.

No new authoring word. A podium is the `speaker` zone of §7.1 and nothing else:
the map is the only thing that can put a guest on a stage, and a page still cannot
claim one by sending a frame. What changes is what the route to a stage means.

### The direction of a pair

§7.1 left one thing open on purpose: `setRouted` opened both streams of a pair at
once, so a guest listening to a podium also offered its camera on that pair. That
is now a field of the route, and it is the whole of this change on the media path:

```
RouteDir := "both" | "hear"
```

- `both` is an ordinary pair: two neighbours in each other's conversation,
  exchanging a picture and a voice as they always did. It is the **default**, so
  every caller that knows only "in the conversation or not" behaves exactly as
  before, and a room with no speaker zone routes as it did.
- `hear` is the **audience's** half of a podium pair: this page plays and draws
  that pair and offers nothing back on it. Not a picture, not a screen. Audio is
  still carried — that is the point of the pair — and its loudness is unchanged.

The direction is set from one place and read from one place:

- `client/src/presence.ts` — `setRouted(peerId, on, dir = 'both')` stores it,
  `hearsOnly(peerId)` is the question the senders ask. `isRouted` is untouched: it
  still answers *whether*, and nothing about loudness or direction.
- `client/src/devices.ts` — `attach` is the one place a track reaches a sender, so
  the one test there
  (`kind !== 'audio' && (!isRouted(id) || hearsOnly(id))`) holds a picture off a
  listening pair on **every** path: a camera that comes on later, a publish, an
  admission. A mute would not do; the track is never attached, so nothing is
  encoded, sealed or relayed for the speaker on the audience's own pair.

The direction is the judge's, not the page's. `proximity.ts` `judge` reports
`why: 'speaker'` for a mega-phone pair (§7.1), and `roomworld.ts` `route` reads
that one word: `why === 'speaker' ? 'hear' : 'both'`. There is no second copy of
the rule and no frame carries the direction, so a page cannot make itself two-way
with a speaker, nor make a neighbour one-way.

### The gain stays the listener's

Routing is **whether** a stream is exchanged; loudness is **the listener's**, and
a podium does not reach it. A `hear` pair carries the slider that listener set
(`peer.vol`, read by `remoteGain` in `client/src/volume.ts`) exactly as any routed
pair does, and:

- the listener's own **0** is silence on a routed stage pair;
- the listener's own **deaf** toggle is silence on it, and the pair stays routed,
  so undeafen needs no walk and no re-judgement;
- the speaker's place on the map never raises, lowers, caps or unmutes anything.

`volume.ts` deliberately does **not** read `hearsOnly`: a gain chosen by somebody
else's place on the map is the one thing §7.1's "routing is not gain" sentence
exists to forbid.

### Silence wins, still

§7.1's order is unchanged and is read first on both sides of every pair: a
listener in a `silent` zone hears no podium, and a guest in a `silent` zone is no
podium however the rectangles overlap. The deaf toggle adds a second silence that
needs no place at all. Neither is the speaker's to argue with.

### Capacity, still

A stage for N is a stage for N: a guest over the `capacity` of its speaker zone is
`full` for that zone, so `onPodium` is false for it, it is not heard across the
room, and it is not marked on the stage.

### The audience area: the floor listens, and does not speak

A talk has two rectangles, and this is the second one. It is **one more kind** of
zone and **two sentences**, and neither of them grants a reach:

```
kind: "audience"
```

- It is a value of `Zone.kind` beside `meeting`, `silent`, `desk` and `speaker`
  (`client/src/zones.ts` `ZONE_KINDS`, `AUDIENCE_KIND`, `audienceZone`). It is an
  **author word and only that**, exactly as §7.1's `speaker` is: `zoneFromObject`
  keeps a word the table carries and drops every other one, and a Tiled object
  layer, a sidecar entry and a `.wam` area all go through it. Nothing on the wire
  carries it, and no script call sets it.
- **Both parsers already carry it.** `map.ts` `zoneObjects` and `wamZones` copy
  the author's `kind` into the zone body and hand it to `zoneFromObject`, which is
  the one place a kind survives. So the parsing half of this section is one entry
  in a table, and `map.ts` does not name the word — which is why this change
  touches no parser.

The two sentences:

1. **The reach is the stage's, not the floor's.** A guest standing in an audience
   area hears a podium in the same room at any distance, and §7.4 made that
   sentence load-bearing: the audience area is the one exemption from
   `SPEAKER_REACH`, so a room bigger than one bound hears its stage at the back
   by drawing the floor. The audience kind still adds **no reach of its own**: it
   does not connect two listeners, it does not connect a listener to a neighbour,
   and a guest far from the floor is still far from it. What it does is say where
   the room's guests stand, and it is the author's word and not a page's.
2. **A place that listens is not a place that speaks.** An audience area drawn
   over a speaker rectangle makes the guest in it **no podium** — `onPodium`
   reads `inAudience` beside `silentPlace`, in the same first line — so the room
   does not hear it across the map, its pair is not opened as a `hear` pair, and
   it is not marked on the stage. The author said this place listens; a stage and
   a floor in the same pixels is a stage that listens, not a stage that talks.

**Silence still wins and is still read first**, on both sides and against both
halves: a guest in a `silent` zone that also holds an audience area hears no
podium, is no podium, and its microphone is off twice over. The audience kind
narrows who may speak; it never widens who may listen, and it never argues with
an author's "no talk here".

### The floor's microphone: a place, not a preference

`devices.ts` `disableMic` is the guest's own mute, and a mute the guest chose is
**remembered** (`store('mic', 0)`), because the next call should open the way the
last one was left. An audience area must not use that path: a guest who crossed a
map's talk once would join every later call muted, and would have no way to know
why. So the place has a second path:

- `devices.ts` `setMicPlace(inArea)` — called from `roomworld.ts` `step`, from the
  **same hit test** the walk just made, so it is judged from the place and not
  from a flag a page could hold. It **stores nothing**.
- Entering: it remembers whether the microphone was live and holds it off
  (`disableMic(false)`), puts the reason on the microphone button's `title` and in
  the stage notice, and `enableMic` refuses a press inside the area with that
  same sentence instead of turning the track on for one tick.
- Leaving: it gives the microphone back **only if it was on before the guest
  walked in**, and only if a live device is still there. A guest that entered
  muted leaves muted; a guest that muted by hand while inside has made a choice
  the place does not overrule.
- `micPlaceBlocked()` is the question a caller asks; a room left
  (`roomworld.ts` `worldLeave`) drops the hold, so a hold can not be carried into
  the next call.

The **track**, not the gain: `devices.ts` `attach` refuses `kind === 'audio'`
while the place holds it, on the one path every track takes to a sender, so
nothing is encoded, sealed or relayed for a guest in the audience and no receiver
has audio to drop. The **pictures are untouched** — a camera and a screen still
cross an ordinary pair, because a talk is not a blindfold. The microphone is
also unaffected in the other direction: an audience area says nothing about what
the guest hears.

### The stage is seen

A speaker on a stage is **named and marked**, and the answer is derived — never a
bit a page sets. No field travels; the marks come from the same `onPodium` the
routing rule reads:

- `client/src/roomworld.ts` `step` hands the ids `onPodium` answered true for to
  `presence.ts` `setPodium`, on the tick that already judged every pair. A guest
  that steps off loses the mark on the next tick, not on a timer.
- `client/src/presence.ts` — `setPodium`, `paintPodium`, `podiumIds`,
  `isPodium`, and `podiumLine(names)` (`"podium: ana, bia +2"`, cut at
  `PODIUM_MAX_NAMES`, empty for no stage).
- The raised-hands panel carries one `.hq-podium` line above its queue, and its
  rows carry `.hq-podium-row`. The panel is shown while a stage is named even with
  no hand up, the way §5's floor shows it.
- A tile and its rail row carry `.podium`, and `static/style.css` draws the word.
  The line of the presence list marks the same pair `podium`, so a guest reading
  "hearing:" sees which names are a stage and which are neighbours.

### What this does not claim

- **No new wire field.** Nothing in this section changes a position frame, a
  sealed state word or a script message. The status byte's `0x20 megaphone-on-air`
  bit is still written by nobody and read by nobody.
- **A direction is not a whisper.** §7.1's note stands: `judge` decides by place,
  and a whisper is still text on the sealed pair channel. `hear` narrows *how*
  one pair carries media; it grants no new reach.
- **No picture from the audience.** The speaker sees the listeners as it always
  did — through the ordinary proximity rule, for the guests it is actually beside.
  A listening pair offers nothing, so a stage is not a video wall of the room.

### The pieces, for a reader who wants them

| Where | What |
|---|---|
| `client/src/presence.ts` | `RouteDir`, `setRouted(…, dir)`, `hearsOnly`, `setPodium`, `paintPodium`, `podiumLine`, `isPodium` |
| `client/src/volume.ts` | `remoteGain` unchanged; the comment says why the direction never reaches it |
| `client/src/devices.ts` | `attach` holds video and screen off a `hear` pair, and the voice off while `micPlaceHeld` |
| `client/src/roomworld.ts` | `route` reads `why === 'speaker'`; `step` feeds `setPodium` from `onPodium`, and `setMicPlace` from the same hit test |
| `static/style.css` | `.hq-podium`, `.hq-podium-row`, `.tile.podium`, `.plist-row.podium` |
| `client/tools/podium-test.mjs` | direction, gain, silence, capacity, the panel, and the shapes |
| `client/tools/audience-test.mjs` | the audience kind, the reach from the floor, silence, the microphone hold and its release, and the shapes |

---

## §7.4 The podium is a place, and the place is a number the sender writes

Extends #127 §7 (the hit test) and §7.1/§7.3 (the speaker and audience kinds) by
putting a **bound** on the one reach in this tree that had none. It adds **one
constant**, **one predicate** and **one sentence to the rule**; no authoring word,
no wire field and no new route.

Issue #188. `positions.ts` `posOnMessage` opens a sealed frame, bounds `x`/`y` to
`POS_MAX_POINT` (65535) and stores it. Nothing compares the place to the walker,
the collision grid or the map, so a receiver's copy of a peer's place is that
peer's word about itself. §7.1 built the megaphone on that place, so one sealed
frame naming a pixel inside a speaker rectangle was heard across the whole room,
from wherever the page actually stood, with no distance and no shared area. §7.1
said "the only way to be heard by the room is to walk into a rectangle the author
drew"; the rectangle was right and the walking was not.

### The sentence

```
within(this page, that guest) :=  the two places are no more than SPEAKER_REACH
                                  apart, or this page is in an audience zone
```

- `client/src/megaphone.ts` `SPEAKER_REACH` is **1600 px**: fifty tiles of this
  tree's 32 px map, which is wider than the diagonal of every map in
  `static/world/maps` (the widest is 40x14 tiles, 1356 px corner to corner), so no
  honest room in this tree is cut in half by it.
- `inStageEarshot(mine, them)` is the whole of the bound: two places, one
  distance. It reads nothing else, so it is a function of the same two places the
  rest of the rule is a function of.
- `podiumReach` reads it **once** and applies it to both halves, because it is one
  distance between two places: a stage out of earshot is out of earshot from both
  ends. The listener's `hears` is
  `onPodium(them) && (inStageEarshot || inAudience(mine))`; the stage's `heard` is
  `onPodium(mine) && (inStageEarshot || inAudience(them))`.
- The exempt half is the **audience** kind and it is the author's answer to a
  bigger room: a floor that listens is a rectangle in a map file (§7.3), so a
  room that needs its stage heard at the back draws one. A page's claim of a seat
  never gets anybody heard by the room; it only gets the claimant heard by the
  stage, which is a reach the stage already gave away.

### What the bound does and does not do

- **It bounds a lie, and it does not detect one.** A modified client that claims
  a stage in the front of the room is still heard by the front of the room. The
  sentence a reader may rely on is: *a podium is a place an honest page walks to,
  and a modified client is heard from the front of the room it claims.* The bound
  turns "the whole map" into "one room", which is the same reach the conversation
  bubble already gives away.
- **A lie from the wrong end is bounded too.** A page that claims to stand next to
  a far stage hears that stage, and the claim costs it the same one room. Neither
  end can be widened by the other's word, and neither end can reach across one.
- **Nothing else changed.** Silence is still read first on both sides and still
  beats the podium; capacity still holds; a route is still `hear` for a
  `speaker` pair and `both` for everything else; loudness is still the listener's.
  A map with no speaker zone routes exactly as it did.

### Weighed and not taken

- **A movement budget on the frames** (`positions.ts`: a hop no walk could make is
  a dropped frame, beside the `POS_MAX_POINT` bound). Rejected. A first frame has
  no predecessor and a rejoining pair is measured against nothing, so the frame
  that carries a lie is exactly the frame a budget cannot judge; and a guest whose
  tab was asleep while this page stayed awake really does hop, so the budget
  refuses honest guests to catch dishonest ones it cannot catch on their first
  frame anyway.
- **Requiring a shared area as well as the speaker zone.** Rejected as a rule and
  not merely as a fix: a stage is drawn for a room, the floor need not be an area
  at all, and the speaker rectangle itself is often the only thing two places
  share. It would silently turn off talks on maps that never drew a `meeting` or
  `audience` rectangle.
- **Arming the megaphone only for guests the record seated.** Rejected: the record
  is the waiting room, which answers a different question (who may be in the room
  at all), does not exist in a room with no gate, and would still let a seated
  guest be heard from anywhere.

### Where it lives, and what pins it

| Where | What |
|---|---|
| `client/src/megaphone.ts` | `SPEAKER_REACH`, `inStageEarshot`, and the one line of `podiumReach` that reads them |
| `client/src/proximity.ts` | unchanged: the bound is inside `hearsSpeaker`, so `judge` and `build` inherit it |
| `client/src/roomworld.ts` | unchanged: `route` still reads `why === 'speaker'` |
| `client/tools/podium-claim-test.mjs` | a real sealed frame and a real zone load driven into the real `Proximity`, the far claim refused, the front of the room heard, both ends bounded by one number, the seats exempt, the direction untouched, and a frame that jumped the map still a legal frame |
| `client/tools/megaphone-test.mjs` | the bound is a positive integer above the bubble, one pixel past it is out, and the far corner is `far` from both ends |
| `client/tools/megaphone-callsite-test.mjs` | the grid, re-measured over a room: a `plain-near` place is a talk and every far place is not |

---

## §9.1 The present visitor list: who is in the room now, and nothing more

Extends #127 §2.6 (the admission record) by naming what a host may **see** of it.
Issue #40 asked for WorkAdventure's visitor list with consent and a privacy policy
per world; #145 decided the shape: "the *present* visitor list only — who is in
the room now, which the client already knows and can show to a host. Nothing
written down, nothing survives the room." **#41 (analytics) is refused in the same
paragraph**, and it stays refused (see *Weighed and not taken*).

This section adds **no authoring word, no wire field, no server change and no
stored value**. The list is a projection of state the page already holds, which is
what makes the promise checkable at all: there is nothing to keep because nothing
was ever captured.

### The sentence

```
present(this page) :=  every pair this page holds whose seat is inside,
                       plus this page itself while its own seat is inside
```

A guest the record holds outside is a **knock**, not a visitor and not a row. A
page the room holds is not inside, so it describes nobody — not even itself, which
is the one case where the answer and the room disagree on purpose.

### Where the membership comes from

| Fact | Owner | Why it is the answer |
|---|---|---|
| which guests this page has | `state.peers` (`client/src/peers.ts` `ensurePeer`) | a pair exists for every guest the socket announced |
| whether that guest is inside | `peer.waiting`, written from the server's frame in `client/src/gate.ts` `applySeat` | the record is the admission; a sealed `in` frame is news, never a permission |
| whether this page is inside | `state.waiting`, the same record for its own seat | one writer, one meaning |
| whether this page is a host | `client/src/gate.ts` `holdsDoor()` (the server named it the door) or `client/src/util.ts` `isAdmin(state.self)` (the room's role) | both are answers the page was given; neither is a local guess |

So the panel is **`client/src/host.ts`** `visitorsHere()` (the list) and
`paintVisitors()` (the drawing), repainted from `updateCount()` and `markAdmins()`.
The box is in `static/index.html` (`#visitors`, `#visitors-list`, hidden) at the
head of the side column, styled by `.visitors` in `static/style.css`, and it is
hidden for every page that is not a host.

### What this deliberately does not add

- **No room property and no map word.** A map that names nothing gets the panel;
  a map ported from WorkAdventure that used to carry a visitors list gets the same
  panel and no error. There is nothing to author, so nothing can be authored
  wrong, and the "a map that does not use it behaves exactly as before" half of
  #40's acceptance is true by construction rather than by a fallback.
- **No wire frame and no server change.** `hub.go` `seatRecord` refuses to hand a
  peer list to a guest and says why ("a frame naming every seat at once would be
  the roster this relay is built never to hand out"). This panel does not need one:
  it lists the pairs the page already has, and a guest this page cannot reach is a
  guest it cannot name. The server stays blind.
- **No store.** Nothing here reads or writes `prefs.ts` or `indexedDB`. There is
  no arrival time, no count history, no "seen at" and no list that outlives the
  room, so a reload starts from nothing and a room that ends leaves nothing.
- **No consent flow.** The list shows to a host the guests the host is already
  admitting, seeing and hearing; it is not a new disclosure to the room and it
  reaches nobody outside it. A consent prompt in front of *that* would be ceremony
  over a fact the waiting room already states in plain words.

### Weighed and not taken

- **A durable attendance log (#41).** Refused, for the reason #145 gives: analytics
  is by definition a record of who was where and when, and there is no version of
  it that is not. It would also be the one thing this relay's design exists to
  avoid holding.
- **The roster as a server frame.** Rejected: it is strictly more than the client
  needs (each page can only reach its own pairs) and it hands every guest the room
  list, which is the property `seatRecord` protects.
- **A timestamp or an arrival order in the rows.** Rejected: both are a clock kept
  about a person, and the panel has no use for either. The order is the pair order
  the page holds, this page last.
- **Showing it to every guest.** Rejected as a second copy of a list every guest
  already has beside the stage; the host is who lacks the answer, because the host
  is who is deciding who comes in.

### Where it lives, and what pins it

| Where | What |
|---|---|
| `client/src/host.ts` | `Visitor`, `visitorsHere()`, `paintVisitors()`, and the one call from `updateCount()`/`markAdmins()` |
| `client/src/dom.ts` | `visitors` and `visitors-list` in `Elements`, so a missing id is a typo and not a null |
| `static/index.html` | `#visitors` / `#visitors-list`, hidden, at the head of the side column |
| `static/style.css` | `.visitors`, `.visitors[hidden]`, `.visitors-row` |
| `client/tools/visitors-test.mjs` | a host page with three guests: the list names exactly those three and this page, a guest that leaves drops off, a held guest is not present, a held page names nobody, an ordinary guest sees nothing — and a hundred repaints over the same room write no `localStorage` key and open no `indexedDB` |

---

## §5 A room's world: the file the room name points at

Extends #127 §10 (loader API and map selection) and retires #96's
"the office is the default and the only world". It adds **one file location**,
**one resolution helper** and **one rule about a name**, and it changes nothing
about the wire, the server or a room record.

**The choice.** #98 lays out three shapes for where a room's map name comes from:
a field on the room record, a world file the room name points at, and a suffix
on the room id. This is the **second**. A room record field would be the first
*content* the relay holds, and the blind-relay property (§6.1) would have to be
argued for it; a room-id suffix would put the map inside a string that also keys
the room cap and the join window, and every reader of that string would have to
keep seeing one name. The world file costs neither: it is static content over
HTTP, the same way a map is, and `loadWam` already followed a `.wam` to its map.

```
/world/worlds/<room>.wam
```

A room is a world when that file is there. Nothing else has to be true: no
record is created, no frame is sent, and a server that has never heard of worlds
serves the file because it already serves `/world/`.

### The one resolution path

`worldPath(room)` (`client/src/map.ts`) is the only place a room becomes a world
file, and every reader goes through it. The room id crosses `ROOM_RE` first, so a
name with a folder in it, a `..`, a scheme or a space names **no file at all** and
the function answers the empty string. That is the whole traversal story on the
room side: a room id cannot name a path that leaves the folder, because the only
function that builds the path refuses to build one.

The selection order is `pickMap`'s, most specific first:

1. the part a door named, when the guest is walking inside one room (§7.2);
2. the room's own world file, and the map its `mapUrl` names;
3. the map `mapPath` names, for the rooms this tree ships a map for;
4. the default office.

**A room with no `.wam` is the normal case and not a failure.** Steps 1–2 have
nothing to read, the read is optional, and the room walks the office exactly as
it did before this section existed: silently, without a console error, and
without a second request. A 404 on `/world/worlds/<room>.wam` is the answer "this
room names no world", and it is the answer for almost every room.

The world file is one extra request per join, and only where a map is resolved
without a door: a `part:` door and a room that falls back make no probe at all.

### A map name is untrusted input

`mapUrl` inside a `.wam` is written by an author, so it crosses the same resolver
a map's `script` property does (`worldFileUrl`, one function, both callers):

- resolved **beside the `.wam` file** the way WorkAdventure resolves it, or from
  the `/world/` root when it is absolute;
- the result must land under `/world/` and **nowhere else**;
- no scheme, no query, no fragment, no backslash, no `..` segment, at most 512
  characters;
- and the suffix must be the caller's kind: a world names a `.tmj` or `.json`
  map, a map names a `.mjs`/`.js` script. A `.wam` that named another `.wam`
  would be a world chain, which is a loop waiting for an author to close it.

A name that fails is **a room with no world** — the call grid and the note — and
never a fetch of another host. It is also not a silent landing on the office: a
room whose file is there and wrong is a room somebody tried to author, and the
guest is told rather than shown a map the author did not write. A `.wam` that is
absent, by contrast, is no world at all and falls through to the office with no
line anywhere.

### What this does not do

Doors between worlds are #98's third piece and are not here: `door` is one move
now, and it changes the **map** under a guest and never the room. Authoring —
where an author puts a `.wam` — is #98's fifth piece,
and this section does not answer it; it only says where the client looks.

### Where it lives, and what pins it

| Where | What |
|---|---|
| `client/src/map.ts` | `WORLD_DIR`, `worldPath` (room → its world file, `ROOM_RE` first), `worldMapUrl` (the `.wam`'s `mapUrl`, a map and only a map), `worldFileUrl` (the one resolver, shared with `scriptUrl`), `roomWorldDoc`, `worldPick`, `roomMap`, `pickMap` |
| `client/src/world.ts` | re-exports the loader surface unchanged; every existing import still reads the same path |
| `client/src/roomworld.ts` | unchanged: `worldEnter` still calls `loadWorld(room, …, part)` and reads `world.map` for the part identity |
| `client/tools/world-test.mjs` | a room with a world resolves to it; a room without falls back with no console line; a `..`, another host and a non-map suffix are each refused whole and fetch nothing; and no fetch of any of them leaves `/world/` |
| `client/tools/loader-parity-test.mjs` | every shipped room still loads the same world as the pre-split loader, byte for byte; the one new optional probe is excluded by name, so any other new request is still a difference |
