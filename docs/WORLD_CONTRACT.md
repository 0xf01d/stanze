# The world contract

The shapes that cross a boundary in this tree, written down once so that the two
ends of each one can be read against the same sentence. A section is owned by the
change that froze the shape it names; a section is appended, never rewritten in
place by an unrelated change.

Sections are kept separate and titled for that reason: two changes landing in the
same wave each add their own, and a merge that touches one must not have to argue
about the other.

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
