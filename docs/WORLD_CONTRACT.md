# WORLD_CONTRACT

Frozen interface between three parallel efforts (assets, code reading, implementer).
Anything not here is free. Anything here is settled: change it by editing this file
and saying so on IRC, not by shipping a different shape.

Every number below was read from the tree on 2026-11-26, not assumed. Where trix's
review contradicts researchD, trix wins and this file says why.

---

## 0. Hard decisions (non-negotiable, from trix's review)

| Decision | Value | Why |
|---|---|---|
| Position transport | `files` DataChannel, `t:"pos"` frames | `sealedSend` is `app`, a **strict** counter: one missing seq calls `sealedGapReset` and restarts the pair (`handshake.ts:695-708`). The relay drops frames on a slow queue on purpose. Positions are lossy-shaped data; they must not be able to kill audio. |
| Position rate | **follows the walker**: `MOVING_DELAY = 33` ms (30 Hz) while moving, `IDLE_DELAY = 1000` ms while still, and an immediate frame on a stop or a turn. Amended 2026-11-28 (trix): the flat 5 Hz clock read as choppy, 15 Hz still read as choppy live, and a still guest wastes nothing at 1 Hz. | trix 2026-11-28 |
| Interpolation | lerp from the previous sample to the last one over the **measured gap** between them, clamped to 16..150 ms, never extrapolating past the last frame. | trix 2026-11-28 |
| Office peer cap | **6**, refused with the existing `unavailable`, and `config.go` cap knob | researchD §0 |
| Per-frame server relay | **none**. `x,y` never appear in a Go struct, a clear frame, or `state.wireLeaks` | researchA P1, researchD §1 |
| Room budget | **600** frames/s, **1200** burst. Positions never reach it: they are pair-to-pair on the data channel, so this is signalling, chat and media state only | researchD §1; corrected 2026-11-28 |
| Per-connection limiter | `newTokenBucket(120,60)`, unchanged: it gates the socket, and position frames do not cross the socket | corrected 2026-11-28 |
| Map bytes | never over `enc`. Public HTTP GET only. | researchD §3, `encMax` 96 KiB |
| Tile spritesheet | **one PNG per tileset**, never one image per tile | trix §6 |

### The `files` frame envelope (measured, not estimated)

`fileOnChunk` (`files.ts:438`) currently accepts only `{x,q,b}`: a transfer id, a
chunk counter and a sealed blob. Position frames share the channel, so the envelope
grows one optional discriminator and everything else stays as it is:

```jsonc
// position, at most POS_MAX_JSON = 200 bytes of plaintext
{ "t": "pos", "s": "<base64 sealed blob>" }

// file chunk, unchanged and with no "t"
{ "x": "<xferId>", "q": 12, "b": "<base64 sealed blob>" }
```

- `t` absent => file chunk. A receiver that predates this file keeps working.
- `t` present and not `"pos"` => drop. Unknown kinds are ignored, never an error.
- The sealed blob inside is `{k:'pos', ...}` (section 1), sealed with the pair's
  **chat key** and **`fileAAD(peer.id, state.self, 'pos', seq, ...)`** — the transfer
  field carries the literal `'pos'`, `seq` is a per-pair counter that starts at 0 and
  rises by one. That reuses `fileAAD` verbatim, so no new AAD helper is needed.
- **Wire cost, measured** (python, this box): plaintext 107 B, `padPayload` 512,
  AES-GCM + base64 704 B, envelope 750 B. At the walking rate of 30 Hz: **22.5 KB/s
  per pair, 110 KiB/s across five pairs**; at 1 Hz standing it is under 1 KB/s. That
  is the number to put in any further document; the "~700 B" in researchD is the
  sealed blob, the "~1 KB" in trix is the envelope. The cost is paid on the pair's
  own data channel, so it never touches the websocket bucket or the room budget.
- Position frames are **not** counted against the `app` seq counter. They never
  touch `sealedSend`.

---

## 1. Position frame (sealed payload)

```ts
type PosFrame = {
  k: 'pos';
  x: number;   // map pixels, integer, 0..map.widthPx
  y: number;   // map pixels, integer, 0..map.heightPx
  d: 0|1|2|3;  // facing: 0=down, 1=left, 2=right, 3=up  (see the note below)
  a: number;   // sheet index the SENDER picked, 0..63, clamped by the receiver
  mv: 0|1;     // moving this tick
  z: string[]; // ids of zones the SENDER believes it is inside, <= 8, each <= 32 chars
  f: number;   // status bitfield, see FLAGS. This build sends it; a receiver draws it and nothing else
  ts: number;  // Date.now() of the sender
  n: number;   // sender's position seq, starts at 0 at pair establishment, rises by 1
};
```

**The direction enum is `0=down, 1=left, 2=right, 3=up` and it is the wire
contract.** `docs/WA_PORT_NOTES.md` records WA's own order as `UP RIGHT DOWN LEFT`.
That is WorkAdventure's internal enum, **not ours**. Do not adopt it: every peer
that sends in one order and draws in another has its avatars facing backwards,
and nothing errors. The shipping code agrees with this table
(`world.ts:30 DIR = ['down','left','right','up']`,
`positions.ts:45 DIR_X=[0,-1,1,0], DIR_Y=[1,0,0,-1]`). The sprite sheet's N/E/S/W
row order is a *separate* mapping, through `SHEET_ROW` in section 3.

**Bounds the receiver enforces before using a frame** (a hostile page can send anything):

- `k === 'pos'`, `Number.isSafeInteger(x) && Number.isSafeInteger(y)`, and
  `0 <= x <= 65535`, `0 <= y <= 65535`. Outside => drop.
- `d`, `mv` coerced to the nearest legal value, not dropped.
- `a` clamped to `0..63` and then to the receiver's own sheet list: a page that
  names a sheet this tree does not ship gets the nearest one, never a hole. The
  character is the sender's choice (rolled on join, overridable from the menu)
  and travels here so every window draws the same guest; the receiver's hash of
  the peer id is only the fallback before the first frame lands.
- `z` filtered to `string[]` of <= 32 chars, max 8 entries. Never trusted as geometry:
  every receiver re-tests zones itself (researchD §1).
- `n` is advisory ordering only. A frame with `n <= lastN` is dropped (stale reordering
  on an ordered channel cannot happen, so a repeat is a bug or a replay).
- `ts` is advisory; the receiver uses **its own** clock for the lerp window.

**Flags** (do not renumber; bits are stable):

```
0x01 dnd            0x02 back-soon        0x04 silent(local mic gated)
0x08 in-meeting     0x10 hand            0x20 megaphone-on-air
0x40 locked-bubble  0x80 blocked(local, never sent)
```

**Who sets a bit, and what a bit may do** (settled 2026-11-28):

- A guest sets **its own** bits, in the frame it sends, and a receiver reads them
  to **draw**. Nothing else follows: no route, no pair, no right, no conversation
  set. `judge` (`proximity.ts:41`) stays decided by place alone, so a page that
  lies in this byte gains a word beside its name and never a listener.
- This build sets two: **`0x01` busy** and **`0x02` away**, from the `you` menu
  (`client/src/presence.ts` `setStatus`, `SET_STATUS`). The pick is kept in the
  browser (`rooms.status`) and restored at the join. `0x04` onward are named here
  and set by nobody: they are WorkAdventure's vocabulary and this tree has no
  writer for them yet.
- The byte is clamped to `0xff` on both ends and **no bit is read as anything but
  its own name**. `0x04` is *not* an availability word, and a receiver that reads
  it as one would draw a muted microphone as a status.

**Idle is not a bit and not a field.** A guest that has not *changed place* for
`IDLE_AFTER` (120 s, `positions.ts`) reads as idle, and that is measured by each
receiver on **its own clock** against the last frame in which the sender's `x`/`y`
differs from the frame before. It costs no wire byte — the once-a-second
heartbeat already carries the evidence — and it cannot be forged or disagreed on
by two pages, which a bit could. The status byte is full and frozen anyway: there
is no free bit to spend on it.

### The `side` frame (whisper: a private side conversation)

A whisper is **not** a map feature and has **no map or zone field**. Nothing in
this contract, in `map.json` or in a `.wam` can turn one on, so a map that never
uses it behaves exactly as before and there is no authoring shape to get wrong.
The gap row it came from (`WA_GAP.md` §2.3) is a non-gap: WorkAdventure has no
whisper, so no ported map can break on it.

It is a second use of the **pair channel that already exists**, not a second
transport:

```
{ k: 'side', o: 'open'|'say'|'leave', w: '<owner peer id>', m?: string[], x?: string, ts?: number }
```

- Sealed with the pair's chat key and `chatAAD`, inside the same `app` envelope
  and the same strict counter as every other sealed frame. The relay sees one
  more opaque blob per member per line and learns nothing: not the text, not the
  membership, not that a whisper is open at all.
- `w` names the owner of the conversation. Every frame carries it, and a
  receiver acts only on the conversation it is in, so a member that was removed
  cannot keep talking into a panel that no longer exists.
- `m` is the membership, sent by the owner in one `open` frame per member. Both
  ends apply the same bounds (`proximity.ts` `sideClean`, `sideSet`): legal
  12-hex peer id, no self, no repeat, at most **`SIDE_MAX` = 4**, sorted so two
  pages told in a different order hold the same list.
- An `open` is applied only when the pair that carried it **is** the `w` it
  names, and only while no other conversation is open on the page: the owner is
  the only guest that speaks for its own membership, so a member cannot send an
  `open` that widens a conversation it does not own, and a second owner cannot
  seize a page that is already in one. `say` and `leave` are checked against the
  membership and the owner the page already holds, as before.
- `x` is text, capped at 500 characters on both ends, and goes **only to the
  members** — `toSealed` is never called for a side frame.

**What a whisper may not do.** It never routes audio or video, never changes a
guest's conversation set and never touches `judge`. `judge` (`proximity.ts:41`)
is decided by place alone so a page that lies in a frame cannot make itself
heard; a whisper is decided by consent, which is a different question asked of a
different set of people. A whisper is therefore text only.

A whisper **does** reach a guest out of earshot. Every guest in the room has a
proved pair with every other guest, whatever `judge` says about the two of them,
so a direct message does not depend on being beside somebody — that is what
makes it a direct message, and it is why a whisper can not be used to make
anybody *heard*. What it can not do is reach a guest that is not in the room:
a guest held in the waiting room has no keys and gets nothing.

**Lifecycle.** One whisper per page at a time (the panel is one box). The owner
leaving or closing ends it for everybody; any other member leaving is the list
minus that name, and it is over when one member is left. A call ending clears it
with the room log (`chat.ts` `chatOnClear`).

**Degrading cleanly.** The panel (`#side-panel`) is `hidden` and the CSS gives it
no height until a conversation is on, so a room that never opens one is laid out
and painted exactly as before. A page from an older build receives `k: 'side'`
and drops it at the `default` arm of `sealedDispatchApp`, which is already the
behaviour for any kind it does not know.

### The `evt` frame (a map script's event broadcast)

`WA.event` is a broadcast, not a variable: a map script emits a name and a JSON
payload, every **other** guest running the same map hears it, and nothing is
stored. A guest that joins later has missed every earlier event, which is what a
map that counts or latches on one expects. It is a third use of the pair channel
that already exists.

```
{ k: 'evt', n: '<event name>', d: '<JSON text>' }
```

- Sealed with the pair's chat key and `chatAAD`, inside the same `app` envelope
  and the same strict counter as every other sealed frame.
- `n` is matched against `/^[a-z0-9._-]{1,32}$/i` and is **never** trimmed,
  lowercased or transliterated: a name is either the one a handler registered
  under or it is dropped. Cleaning a name up would make two spellings of it meet
  half way, which is a delivery nobody asked for.
- `d` is the payload as **JSON text**, not as an object. A receiver then holds a
  string it can bound by length, and never walks a nested shape the sender chose.
  The cap is **1024 characters** of serialised form, enforced in the frame
  (`static/script-host.js`), in the page that forwards it (`events.ts`
  `eventWire`) and again in the page that receives it. `undefined` serialises as
  `null`; a function, a cycle and a BigInt do not serialise at all and are
  dropped in the sending frame.
- One page forwards at most **20** events a second and then drops the rest,
  without telling the script. A loop in a map script must not turn a pair's
  sealed channel into a queue.

**Where it goes.** To **every proven pair** of the page, in and out of earshot:
this is the one sealed kind that is not decided by the conversation. A guest held
outside the room has no keys and gets nothing. That is WorkAdventure's own rule —
its event bus is the room, not the proximity bubble — and it is why a map can use
an event as a room-wide counter while the talk stays local.

**What an event may not do.** It never carries a place, never touches `positions`,
`near`, `judge` or `route`, and is never rebroadcast: a page that receives one
delivers it to its own script frame and stops. So a guest that lies in a sealed
frame can move its own avatar with a position frame at worst, and still cannot
make an event mean anything this page trusts.

**Ties to the map.** A page with no script frame has nothing to deliver to: an
incoming `evt` is dropped after one bound check, and a room whose map names no
`script` produces no `evt` at all, because the emit arm exists only inside a
frame. The handler cap is a page matter, not a wire one: one frame registers at
most **32** distinct event names.

### The room log's local copy (not a wire frame)

This is the one thing in this document that is **not** a frame and **not** the
sealed channel, so it is written down before anyone reads it as one.

The room log stays sealed end to end and the relay still keeps **no history**: a
line goes to the pairs of the room and to nowhere else, and a guest that joins
later has missed everything said before it. What a page does keep is its **own**
copy of the log it drew, so a reload lands in the room it left.

- **Not encrypted at rest, and not the sealed channel.** It is a local note in
  `localStorage` under the page's `rooms.` prefix. Any script on this origin, and
  anyone who opens the browser profile, reads it. Nothing in it is a secret the
  sealed channel holds: no key, no fingerprint, no SDP, no peer id. A row is
  `{ n: <display name>, x: <text>, ts: <ms> }` and nothing else.
- **One key per room.** `chatStoreKey(room)` is `chat.<room id>`, and the id has
  to match `ROOM_RE`, so a value off the fragment can not name an entry of its
  own choosing. A log is read only under the key of the room being joined, and
  the document carries the room id it was written for; a document for another
  room is refused, so room A's log never appears in room B.
- **Bounded on the way out and again on the way in.** At most `CHAT_STORE_MAX`
  (**200**, equal to `CHAT_MAX`), a name of 32 and a text of 500, and a document
  larger than the largest one this build writes is refused before it is parsed.
  Everything read back out of the store is attacker-controlled — `localStorage`
  is writable by any script on the origin — so a field that is not a string is
  dropped, not coerced, and a line that does not fit is dropped, not repaired.
  A restored line goes through the same `chatRow` a live line does: `textContent`
  and an anchor, never `innerHTML`.
- **Bounded per browser.** At most `CHAT_ROOMS_MAX` (**8**) rooms' logs are kept;
  over the cap the least recently written room goes, on the write that would go
  over and never on a read.
- **A `clear` really clears.** `clearChat` drops the room's key as well as the
  box, so the log a guest emptied does not come back on the next load. `leave`
  calls it, so an explicit leave takes this room's copy with it and a door takes
  the copy of the room it left. A **reload** does not call `leave` — the browser
  tears the page down — which is exactly why the copy is still there when the
  guest rejoins the same room. That is the one difference: reload keeps, leave
  clears.
- **The rules are a module of their own.** `client/src/chatstore.ts` holds them
  and touches no browser API, so `client/tools/chatstore-test.mjs` pins them
  without a browser: the key per room, the caps, the type checks and the refusal
  of a foreign or torn document.

### The `st` frame and the `stq` question (a map script's WA.state variables)

`WA.state` is **not** a broadcast, and this is the first feature in the tree that
needs state between guests. `WA.event` (above) stores nothing, so a guest that
joins later has missed every earlier event; a variable has a **current value**
that a joiner must be able to read. There is no server in this tree, so the value
lives in every page that holds it, and a joiner is seeded by the pairs it has
already proved over the sealed channel. It is a fourth use of the pair channel
that already exists, and the blind relay still learns nothing.

The two halves of the WA API are two different problems and are carried
differently on purpose:

- **`WA.player.state`** is this page's own. Nothing is agreed with anybody, so
  there is no wire at all: the page holds the table, the frame reads and writes
  it through the host, and it survives a reload of the map because the page
  outlives the frame. The frame still tells the page (`pv`) so the table can be
  handed back after a reload; `pv` never becomes a sealed frame.
- **`WA.state`** is shared. It is the `st` frame.

```
{ k: 'st', n: '<key>', v: <string|number|boolean>, c: <counter> }
{ k: 'stq' }                          // ask one proved pair for its table
```

- Sealed with the pair's chat key and `chatAAD`, inside the same `app` envelope
  and the same strict counter as every other sealed frame.
- `n` is matched against `/^[A-Za-z0-9_.-]{1,32}$/` and is **never** trimmed,
  case-folded or transliterated. Same reasoning as an event name: cleaning a key
  up would make two spellings meet half way, which is a gate nobody asked for.
- `v` is **one scalar**: a finite number with `|v| <= 1e9`, a boolean, or a
  string of at most **256 characters**. It is **not** JSON and it is never an
  object graph of the sender's choosing. WA accepts JSON here; this tree does
  not, because a receiver would then have to walk a shape the sender picked, and
  the value crosses to a guest. A map that stores an object reads `undefined`
  back. `null`, `undefined`, `NaN`, an infinity, an array, a function and an
  over-long string are all refused at every hop.
- `c` is the per-key counter, a `Number.isSafeInteger` in `0..1e9`. It is
  **checked as a number**, not coerced: `Number('3')` is a frame the sender built
  carelessly and is refused rather than ordered against a real write.
- A page holds at most **64** keys (`KEYS_MAX`). A 65th key is refused, and an
  existing key still takes writes when the table is full, so a busy map degrades
  into a full table and not into a stopped one.
- One page sends at most **10** shared writes a second and reads at most **200**
  `st` frames a second. The read cap is the looser one because an answer is one
  frame per key and a joiner may be handed a full table; the write is the one a
  map-script loop can drive, so it is the tight one. A refused write and a
  refused frame are both silent and both counted in `mapStateStats.refused`.

**The tie-break, stated plainly.** The order on one key is the pair
`(c, author peer id)`: a higher counter always wins, and at an equal counter the
**lower peer id** wins. That is exactly the rule `sealedOnWait` and
`sealedOnGate` already use, which is why it is the one used here. A frame with
the same counter **and** the same author as the value a page already holds is a
repeat and changes nothing, so a duplicate cannot wake a script twice. The
sender's own clock is never read: a timestamp is spoofable and would let any
guest win every race by lying.

**What that rule does and does not promise.**

- It promises that no page moves a key **backwards**: a counter never falls, so
  a late `st` frame is dropped and a value does not flicker.
- It promises that two pages which have seen the **same frames** hold the
  **same value**, because `(c, id)` is a total order both ends compute the same
  way. It does not depend on arrival order, so two guests whose frames cross on
  the wire still agree.
- It does **not** promise convergence of a simultaneous write. This is a
  last-writer-wins register per key, not a CRDT: two guests who write one key at
  the same moment from counters that never saw each other can end on different
  values, and the page that heard the other frame last keeps the loser. A mesh
  with no server cannot close that; the partition is the mesh itself, and the
  honest statement is that a shared variable is eventually consistent per pair.
- The cost, stated: a **hostile guest can pin a key** by sending a very large
  counter, and nothing here can out-vote it until the room is left, because there
  is no authority to appeal to. What bounds the damage is that the value is one
  scalar and the key count is capped, so a pin corrupts a variable and never the
  page. A map that needs an authority for a value needs a room the tree cannot
  give it today, and the row says so.

**Where it goes.** To **every proved pair**, in and out of earshot, on the same
rule as `evt`: a variable is room state, not a conversation, so the talk stays
local and the variable is the room's. A guest held outside the room has no keys
and gets nothing, and a held guest's `st` frame is dropped.

**Lifecycle.** A pair that proves the room is asked for its table (`stq`), so a
late joiner learns what the room holds from the pages it can already talk to and
not only from the first one that answers. The answer is one `st` per key to the
asking pair alone. When a map's script says it is ready, the frame is seeded with
everything the page holds, shared and per-player, which is also what makes a map
reloaded under a running room come back with its variables instead of reading as
a fresh guest. Leaving the room **clears both tables** (`stReset`): a second
room's script is a different map and must not inherit the first one's values.

**Degrading cleanly.** A map that never touches `WA.state` writes nothing, holds
no table and answers no `stq`, so the office map behaves exactly as before. A
page from an older build receives `k: 'st'` or `k: 'stq'` and drops it at the
`default` arm of `sealedDispatchApp`, which is already the behaviour for any kind
it does not know. A page whose map names no script binds no target: `stIn` drops
the frame before it parses it, and `stq` is answered with nothing.

**What it may not do.** A variable never carries a place, never touches
`positions`, `near`, `judge` or `route`, and is never rebroadcast: a page that
adopts a value delivers it to its own script frame and stops. A guest that lies
in a sealed frame can therefore move its own avatar with a position frame at
worst, and still cannot make a variable mean anything this page trusts beyond the
one value it names.

---

## 2. Zone object schema (Tiled object layer -> runtime)

A zone is a Tiled object **or** a polygon. The loader converts both to the same
runtime shape at load time; nothing downstream sees a polygon.

```ts
type Zone = {
  id: string;                       // runtime id, [a-z0-9-]{1,32}
  kind: 'meeting'|'silent'|'lockable'|'podium'|'audience'|'exit'|'start';
  name: string;                     // display name, <= 64 chars
  capacity: number;                 // 0 = unlimited
  radius?: number;                  // per-zone bubble radius, 0/absent = default 96
  rects: Array<{x:number;y:number;w:number;h:number}>; // map pixels, axis-aligned
  exit?: { room: string; start: string }; // required when kind === 'exit'
  stage?: string;                   // podium/audience only, links the pair
};
```

**Authoring names -> runtime names.** The shipped `map.json` objects use the
property bag `{kind, label, color, proximity, maxUsers}`, and `zones.ts` reads
`{id, kind, name, capacity}`. The adapter is fixed:

| Tiled object | property | runtime field |
|---|---|---|
| `name` | (object name) | `id` |
| — | `kind` | `kind` |
| — | `label` | `name` |
| — | `maxUsers` | `capacity` |
| — | `proximity` | `radius` |
| — | `color` | ignored by runtime, drawn by the client |

`label`, not `properties.name`, is the display name: `objects[].name` is already
taken by the id.

- `id` must be **globally unique inside one map**. Two zones with the same id is a
  load error (`zones.ts:106` throws, correctly).
- Both sources are legal and end at `loadWorld()`: an object layer with
  `class: "zone"`, or a sidecar `static/world/maps/<room>.zones.json` with
  `{ "zones": [...] }`. If both exist the sidecar wins (the shipped tree has none).
- Polygon support: a Tiled polygon object is rasterised into axis-aligned rects.
- **An ellipse is rasterised at load too, not kept as a second geometry.** A Tiled
  object with `ellipse: true` and `width`/`height` samples its rim into 64 points
  and hands them to the same rasteriser a polygon goes through, so `Zone.rects`,
  `ZoneGrid`, `ZoneWatch` and the position frame keep their shape and nothing
  downstream learns an ellipse. The bounding box is what it used to be, and it is
  wrong at every corner: a silent ellipse muted a guest standing outside it.
- The rows of an ellipse come back **middle first**. A hit test does not care about
  the order, but `startPoint` lands on the centre of `rects[0]`, and the widest row
  is the only one whose centre is the centre of the ellipse, so an ellipse marked
  `start` puts a guest in its middle and not on its top rim.
- An ellipse in a `.wam` is still its rectangle: `wamZones` reads `areaRect` and a
  `.wam` area carries no shape field, so the editor's own save format has nothing
  to read. This is a decision, and the row says so; the `.tmj` is where an ellipse
  travels.
- Hit test: `point in rect` over `rects`, re-tested only when the tile cell
  changes (`zones.ts` `ZoneGrid`), not every frame.
- `start` zones are the spawn targets for `#start=<zone id>`; a spawn point is the
  **centre** of the first rect, and a start zone **must be at least 4 tiles wide
  and 2 tall** so two joiners do not land on the same pixel.
- **The shipped map has no `start` and no `exit` zone** (section 6). Until it
  does, `startPoint()` uses its centre-of-map fallback and the door test cannot
  run.

### Behind and above: the `floorLayer` split

Depth is `tiles 0..999`, overlay `1_000_000`, UI `1_200_000`, mask `1e7`. The
overlay row is the band a guest is drawn in: the loader cuts the layers that go
over a guest into one band per map row, and a guest is drawn between the band of
the row it stands in and the band below it.

Which layers those are is the map's answer, and there are two spellings of it:

1. **A `floorLayer` object layer splits the map** (`docs/WA_PORT_NOTES.md` §7,
   `DEPTH_OVERLAY_INDEX`). Every tile layer before it, in map order, is behind the
   guests; every tile layer after it is over them, whatever its name says. A group
   is flattened in place, so its layers keep the row the map drew them in. The
   first `floorLayer` of a map is the split; a second one is just an object layer.
2. **A map with no `floorLayer` keeps the name rule**: a tile layer or a group
   whose name says `above` or `overhead`, or a tile layer whose property `above` is
   `true`, is drawn over the guests. A map that says neither draws every guest on
   top, exactly as before.

The two never mix: a map that names a `floorLayer` is read by the split alone, so
a layer called `above` *before* the split is behind the guests. The collision grid
is independent of the paint split: a `walls` layer after the `floorLayer` is
painted over the guests *and* stops a body, which is what WorkAdventure does for a
tall wall.

### Animated tiles

A Tiled tileset states the animation of a tile as `tiles[].animation`, a list of
`{tileid, duration}`; the tile id is relative to that sheet's own `firstgid`. The
loader reads it into one table per sheet (`animTable`), and the map cell whose gid
names an animated tile is repainted on that cycle by `World.anim`.

- The delay is the sheet's own. It is clamped to **at least 16 ms**, and a missing
  or non-positive duration is the **100 ms** fallback, which is WorkAdventure's own
  rule (`docs/WA_PORT_NOTES.md` §7).
- The paint is **not** redrawn from scratch: an animated cell keeps the stack of
  every paint that made it, in map order, and a frame change clears that one cell
  and replays the stack with the new frame. The floor under a torch comes back, and
  a second animated layer over the same cell keeps its place.
- The loader has already drawn frame 0, so a map whose tilesets animate nothing
  holds `anim: null` and the view does not ask. A map that does animate costs one
  `tick` per drawn frame and one `drawImage` per changed cell.
- A cell of an overhead layer animates on the band canvas, so a plant or a torch
  above a guest moves with the floor instead of freezing against it.
- `World.anim.cells` is the count of animating cells, which is the observable the
  browser suite reads.

### Parallax layers

A Tiled layer may carry `parallaxx` and `parallaxy`, WorkAdventure's
`setScrollFactor` (`docs/WA_PORT_NOTES.md` §7). The factor is per axis, 1 is the
map's own speed and 0 is a backdrop that never moves.

- The loader paints one canvas per **distinct** `(parallaxx, parallaxy)` pair, in
  the order the first layer of that factor appears in the map, and it keeps map
  order inside one factor. A map that names no factor asks for exactly one canvas
  and pays one canvas, which is what it always did.
- `World.tiles` is that list: `{canvas, sx, sy}[]`. **This is the type change**; a
  reader that wants the map reads the element with `sx === 1 && sy === 1`, and
  every reader in the tree does.
- A canvas is the size of the whole map, and the view copies the window of each
  one at `camX * sx`, `camY * sy`, clamped to that canvas's own bounds. A factor
  below 1 shows less of its paint than the camera holds, which is the edge rule:
  **the layer stops at its own far edge and the page background (#1d1d20) shows
  past it**. Nothing repeats and nothing is stretched. WorkAdventure's own
  behaviour is the same and the alternative (a repeat) makes a tiled sky read as
  a moiré at this zoom.
- An overhead layer carries the factor of the **widest** of its layers
  (`Above.sx`, `Above.sy`): the band canvas is one canvas by design, so a factor
  on one above layer moves the whole overhead paint with it instead of letting it
  drift against the floor beneath.
- A factor that is not a finite number in `0..4` is read as 1: a typo in a map
  must not make a layer vanish off the edge of the window with no error.

### A map's script: the `script` property and the WA bridge

A WorkAdventure map carries its behaviour in a `script` map property: the path of
a JS module, resolved against the map's own folder the way its tilesets are. The
loader refuses anything that is not one — a scheme, a query, a fragment, a
backslash, a path that leaves `/world/`, a segment of `..`, and any file that is
not `.mjs` or `.js` — and a refused or missing script is an inert map, never a
failed join. WorkAdventure's own maps name their TypeScript source (`src/main.ts`)
because the editor compiles it upstream; this tree serves plain JS and has no
compiler in the loop, so a `.ts` path is a map with no script rather than a 404
on every join. `World.script` is the resolved path, an empty string for a map
that named none or named one this tree will not run.

The script runs in an iframe sandboxed to `allow-scripts` alone, so its origin is
opaque: it can not read this page's DOM, storage, room id or sealed pair, and it
speaks to the room only through one `postMessage` channel whose every message the
page checks. The bridge is two real files under `/` — `script-host.html`, the
document, and `script-host.js`, the module that publishes `WA` and loads the
script named in the query — because the page's policy refuses a srcdoc and a
`blob:` frame.

**What the frame gets** (`static/script-host.js`). A member that is not here is a
`TypeError` in the frame's own console and never in the page's.

```ts
WA.chat.sendChatMessage(text: string, options?: unknown): void
WA.chat.onChatMessage(fn: (text: string, event: { name: string }) => void): void
WA.room.addNpc(id: string, name: string, x: number, y: number): void
WA.state.loadVariable(key): string|number|boolean|undefined
WA.state.saveVariable(key, value): void
WA.state.loadVariables(keys: string[]): Record<string, string|number|boolean>
WA.state.saveVariables(bag: Record<string, unknown>): void
WA.state.onVariableChange(fn: (value, previous, meta: { key: string }) => void): void
WA.player.state.*                     // the same five, on this page's own table
WA.room.onEnterZone(key: string, fn: (zone: { id: string; name: string }) => void): void
WA.room.onLeaveZone(key: string, fn: (zone: { id: string; name: string }) => void): void
```

The two `WA.state` halves are the variables section below in §1; both are bounded
in the frame, again in `client/src/scripthost.ts`, and for the shared half a third
time in `client/src/mapstate.ts`.

**Messages the frame sends** — every one is checked and bounded by the host
(`client/src/scripthost.ts`) before the page acts on it, and a kind the host does
not name is dropped:

| `k` | fields | what the page does |
|---|---|---|
| `ready` | none | the script ran its whole body; held chat lines are handed over |
| `failed` | none | the script did not load or threw; the map keeps walking |
| `say` | `text` | draws one line in the room log as `map script`, never as a guest; `text` is sliced to 500 and the last 50 are kept |
| `npc` | `id`, `name`, `x`, `y` | asks the map for one figure; see "Figures a script asks for" below |
| `sv` | `name`, `value` | one shared `WA.state` write; key matched, value bounded to a scalar, then `mapstate.ts` `stSet` sends one sealed `st` per proved pair |
| `pv` | `name`, `value` | one `WA.player.state` write; the same bounds, kept in this page's own table and **never** sent to a pair |

**Messages the page sends** — the room's chat, and a variable:

| `k` | fields | where it comes from |
|---|---|---|
| `chat` | `name`, `text` | `chatHeard` in `client/src/chat.ts`, the one function a sealed `chat` frame from **another guest** goes through |
| `state` | `n`, `v` | `mapstate.ts` `stIn` on an adopted shared value, and `stSeed` for what the page already held |
| `pstate` | `d: {n,v}[]` | `stSeed` once per frame start: the per-player table, ≤ 64 entries, restored across a reload |
| `event` | `name`, `data` | `events.ts` `eventIn`, one `evt` frame from a proven pair, already re-bounded |
| `zone` | `side`, `id`, `name` | `roomworld.ts` `zonesToScript`, called from the world tick with what `ZoneWatch.update` just reported |

- `name` is cut to **32** characters and `text` to **500** before the message is
  built, and a line that is not a string, or is empty after the cut, is dropped:
  the sizes the room log uses are the sizes the frame gets, so a script can not
  be fed a string the log would not draw.
- **A script hears other guests and never itself.** The feed is written only
  where a line from another guest lands, so the page's own typing, the map's own
  `say` lines, the `debug` notes and the whisper log are all outside it. A script
  that answers every line it hears therefore can not answer itself, and the echo
  that would hang a room is not reachable.
- A line that arrives before the frame says `ready` is held, oldest first, up to
  **20**; past that the oldest goes. A frame that never answers keeps the tail of
  the conversation and nothing else, so a broken script can not grow the page's
  memory.
- The option bag of `onChatMessage` is accepted and ignored, and every line
  arrives regardless of scope. This tree has one log to say a line in; a scope it
  does not implement is not a reason for a map's script to throw.
- The hookup is `chatOnHeard` in `client/src/chat.ts`, set by `worldEnter` only
  for a map that has a script and cleared on `worldLeave`. A map with no script
  sets no sink, so a room that never uses this costs one null check per heard
  line and behaves exactly as before.

#### Figures a script asks for: `WA.room.addNpc`

`WA.room.addNpc(id, name, x, y)` asks for a **figure** on the map: a named
character at a place, driven by the script and by nothing else. The script asks
and the map decides. Nothing a script sends is trusted with a place or a name.

The request is recorded by the host (`client/src/scripthost.ts`) and turned into
a drawn avatar by `client/src/npcs.ts`, and the bounds are applied in both places
because both read a script's data:

- **Count.** At most **8** figures (`NPC_MAX`, in both files). A request under an
  id the page already holds is the same figure *moved or renamed*, not a ninth:
  a script that steers one on a timer does not spend the cap on one name.
- **Id.** Lowercased, everything outside `[a-z0-9-]` collapsed to one dash, the
  dashes at either end dropped, cut to **24**. An id that comes out empty is
  dropped, and so is a second figure that slugs to an id already held.
- **Place.** `x` and `y` must be finite numbers or the figure is dropped — a
  script that writes `NaN` named no place, and a guess would put a figure
  somewhere the author never asked for. A real place is **rounded and clamped to
  the map's pixel size**, so no script can draw a figure off the edge or in the
  void past it. Two figures on one square are one figure: the first wins.
- **Guests win every square.** A figure that lands on the cell (`npcCell`, the
  rounded place) of the own guest or of any remote is **not drawn**. A script can
  not stand a figure inside a person, and this is decided on each world tick
  against the same exact places the proximity rule is judged on, so a guest that
  walks onto a figure's square takes it and the figure comes back when they leave.
- **Name.** Script-supplied text, cleaned the way a chat line is: control
  characters out, trimmed, cut to **24**, and the id when nothing readable is
  left. A name that is not a string is ignored, never coerced.
- **Key.** Every figure is drawn under an avatar id of `npc:` + its id. Guest ids
  are twelve hex characters and the own avatar is `self`, so the two namespaces
  cannot meet: no guest's frame overwrites a figure, a figure never takes a
  guest's name tag, and **a figure is never in the conversation** — it is not a
  peer, has no sealed pair, and the proximity rule never sees it.
- **Lifetime.** A figure is a fixed place and does not walk (`dir` 0, never
  `moving`). It is drawn from the map's own script on every page in the room, so
  two guests see the same figures. It lives as long as the map: `worldLeave`
  closes the host, and the next map's `worldEnter` starts from an empty list.
  A map with no script sets no host and draws no figures, at a cost of one empty
  list per tick.

The shape the view draws is `Avatar`, unchanged: `{ id: 'npc:<slug>', name, x, y,
dir: 0, moving: false, sheet }`. That is why `client/src/world.ts` needed no
change to its paint: a figure **is** an avatar with a fixed place. The test
observable is `world.hook().figures()` — the drawn list after the bounds — and
`world.stats().npcs`, its count.

One known visual consequence, and it is `world.ts`'s to fix, not this section's:
the avatar paint draws every avatar that is not `local` and not in `view.near`
in greyscale (`drawAvatar`, "a guest this page is not in a conversation with is
drawn grey"). A figure is never in `view.near` — it has no audio and is not a
peer — so it is drawn grey, exactly as a remote guest out of earshot is. The one
line that finishes this is in `drawAvatar`:
`const heard = one.local || one.id.startsWith('npc:') || this.near.has(one.id)`.
It is left out here because that function is another change's region; a figure
that is grey is drawn, placed, named and bounded, which is the behaviour this
section settles.

**Zone boundaries** (`WA.room.onEnterZone` / `onLeaveZone`). The geometry is
already settled: `zones.ts` `ZoneGrid.at` / `ZoneWatch.update` compute what a
place is inside and report a boundary once per change, and `roomworld.ts` `step`
is the one tick that runs them for this page's own walk. The script hook is a
delivery of that answer, not a second zone test, so a script can never decide
what a zone is or where a guest stands.

- A handler is registered by **key**, and the key is the zone's **id or its
  display name**, exactly as the map spells it: WorkAdventure names zones by
  their `name`, and a map that writes the id in its script works here too. A key
  is never trimmed, lowered or transliterated — two spellings do not meet half
  way — and a key that is empty after control characters are stripped is not
  registered. A handler is called with `{ id, name }`, which is WA's zone object
  with the parts this frame has no way to know left out.
- At most **8** handlers per side per frame. A map that registers more in a loop
  gets no more registrations rather than growing the frame.
- The page sends one `zone` message per boundary, **leave before enter**, with
  `side` one of `enter` / `leave`. The id is matched against the **same
  alphabet** `zones.ts` uses (`/^[a-z0-9-]{1,32}$/`, exported as `ZONE_ID`) and
  the name is cut to **64** with control characters stripped; a field that fails
  either is dropped at the page and again in the frame. A script cannot name a
  zone the map does not have, because the page never reads an id out of the
  script — it only matches one the tick already computed.
- A boundary that arrives before the frame says `ready` waits in the **same
  queue** as a chat line, under the same cap of 20, and goes out when it does. A
  guest whose first tick is already inside a zone therefore hears the `enter`
  once the map's script has registered its handlers.
- The hookup is `zonesToScript` in `client/src/roomworld.ts`, called from `step`
  right after `door`. A map with no script has the inert host, whose `zone`
  answers false, so a room that never uses this pays one call per boundary
  reported and behaves exactly as before.
- The observable is `host.zones()`, the last 20 boundaries in order, surfaced by
  the browser hook as `world.script().zones`. `client/tools/zone-script-test.mjs`
  drives the real host and the real bridge through one loopback and pins the
  shape end to end; the draw is unverified without a browser.

`WA.room.load` (a map change) and `WA.room.setTiles` (a tile write the view
repaints) are **not** implemented: the first is a room move, which is the door
path and would have to be decided as one, and the second needs the loader's
paint to be addressable per cell after load, which it is not. Both are recorded
as missing in `docs/WA_GAP.md` rather than half done here.

---

## 3. Sprite geometry

**This block has been wrong three times** because the sheet was regenerated under
it. It is now pinned to `static/world/char_player.png` as it exists on disk at
review time, and the rule is: **the bytes win over any report.**

```ts
const TILE = 32;                  // map.json tilewidth
const CHAR_W = 32, CHAR_H = 32;   // one avatar cell; char_player.png is 128x128
const SHEET_COLS = 4, SHEET_ROWS = 4;
// Row order top to bottom, as the sheet and static/world/README.md both say:
//   row 0 = N (back), row 1 = E (side), row 2 = S (front), row 3 = W (side)
// Runtime direction is 0=down,1=left,2=right,3=up, so:
const SHEET_ROW = [ 2, 3, 1, 0 ]; // d -> sheet row: down->S, left->W, right->E, up->N
// Columns left to right are walk 0, walk 1, walk 2, idle.
const IDLE_FRAME = 3;
const WALK_ORDER = [0, 1, 2, 1];  // ping-pong, not 0,1,2
const CHAR_FPS = 10;
const CHAR_ORIGIN_X = 16;         // cell centre
const CHAR_ORIGIN_Y = 32;         // cell bottom: draw at (x-16, y-32)
const WALK_SPEED = 160;           // px/s
const AVATAR_SORT_OFFSET = 16;    // depth = y + AVATAR_SORT_OFFSET
```

- **`WALK_SPEED` is a shared constant, not a rendering preference.** The client
  that draws the walk and the client that lerps the walk must use the same value.
  `positions.ts` derives its per-tick guess from it (`WALK_MS = WALK_SPEED * 0.2`,
  i.e. 32 px per 200 ms tick at 160). `WA_PORT_NOTES.md` records WA's own
  `WALK_PX_S = 240`; adopting it on one side only makes every remote avatar slide
  48 px per tick while the true position advances 32, so the avatar runs ahead of
  where its owner says it is and snaps back on each frame. Pick one number, put it
  here, and import it on both sides.

- **A diagonal is the same speed as a straight line. This is a decision, not a
  missing port** (issue 19). `Walker.step` divides both axes by
  `Math.hypot(dx, dy)`, so a second of `d`+`s` covers `WALK_SPEED` px of path,
  `WALK_SPEED / sqrt(2)` on each axis. WorkAdventure does not normalise: it sets
  one velocity on each axis and lets them add
  (`docs/WA_PORT_NOTES.md` §4), so a WA diagonal is `sqrt(2)` — 41% — faster
  than a WA straight line. `WA_GAP.md` §2.2 therefore lists this row as
  `partial`, and it is the only row in that table that must stay `partial`: WA's
  behaviour is a bug by feel, not a feature by contract. What it costs a ported
  map is the time to cross a room on the diagonal, and no map authored for WA
  reads the difference in a way a guest can name.
  Pinned by `client/tools/walk-speed-test.mjs`, which drives the real
  `Walker.step` out of the built client and fails on the ratio: with the
  normalisation dropped it reads **282.84 px/s on the diagonal against 200
  straight**, which is the `sqrt(2)` this paragraph refuses. Matching WA later
  is one deliberate edit here plus that constant in the test, never a drive-by.
  `WALK_SPEED` itself is still the number under the bullet above and is not
  settled by this one.
- **The run is a multiplier on that one number, not a second speed.** `RUN_SPEED
  = WALK_SPEED * 2.5` (the WA ratio, `WA_PORT_NOTES.md` §0 row 4) and the
  modifier is `Shift`. The walker advances the sheet clock by the same factor it
  advances the ground, so a run does not slide its feet, and it cuts a long step
  into pieces of at most half a tile, so a fast frame can not jump a one tile
  wall. The speed input is the keyboard and never the wire: no position frame
  says whether a guest runs. **The receiver keeps no pixel-per-tick constant** —
  the 1 euro filter of `positions.ts` raises its cutoff with the measured speed,
  so a running guest is followed more closely and is not mis-interpolated. If a
  frame rate or a "px per tick" guess is ever added to a receiver, it must use
  `RUN_SPEED`, not `WALK_SPEED`, or a running guest will be drawn behind where
  its owner says it is.

- **The movement keys are a display preference, never the wire.** The binding is
  one stored string under `rooms.walk`, `up,left,down,right` in lowercase (the
  arrows always walk whatever it says, and `Shift` always runs). It is read by
  the walker of the page that holds it; a receiver's clock, a peer's avatar and
  every frame are untouched, so two guests with two bindings agree on every
  position. `parseMoveKeys` stands each field on its own, so a torn or
  hand-edited value keeps what it can and falls back to the default letter, and
  a key bound twice moves one direction only rather than two at once.

- A cell is **32x32**, exactly one tile; the avatar is one tile tall. This is the
  opposite of what the current `world.ts` hardcodes (`CHAR_W=32, CHAR_H=48,
  CHAR_ORIGIN_Y=40`), which is the 32x48 shape from researchD and does not exist
  in the shipped sheet.
- **Idle is its own 4th column**, not the centre of the walk row. Drawing idle as
  frame 1 gives a frozen mid-stride, which reads as a bug.
- Row order is N, E, S, W (top to bottom): the implementer must go through
  `SHEET_ROW`; up and down swapped looks like broken controls.
- **`/world/atlas.characters.json` wins if it exists.** A descriptor with
  `image, cellW, cellH, cols, rows[{idle, walk[]}]` overrides every constant in
  this block. The block is the fallback for a tree with no descriptor. Since the
  sheet can be regenerated, a descriptor is the only stable interface: the assets
  agent is asked to ship one (see section 6).


- Depth constants: tiles `0..999`, overlay `1_000_000`, UI `1_200_000`, mask `1e7`.
- A character sheet is a single PNG. `atlas.characters.json` (written by the asset
  agent) says for each sheet: `image`, `cellW`, `cellH`, and the row layout
  `rows: ["down","left","right","up"]`, each with its column indices for idle and
  walk. The loader reads that JSON; it never guesses offsets from pixel counts.
- Tilesets: `atlas.tilesets.json` gives `firstgid -> { image, tileW, tileH, columns,
  margin, spacing }`, straight Tiled semantics. One PNG per tileset.

---

## 4. Loader API (the only entry points)

`client/src/world.ts` is the door. Everything else (`zones.ts`, `proximity.ts`,
`positions.ts`, `avatar.ts`) is internal and may be reshaped freely as long as this
signature and the returned types hold.

```ts
// world.ts
export type World = {
  room: string;
  widthPx: number; heightPx: number;   // tiles * TILE
  tiles: HTMLCanvasElement;            // pre-blitted, drawn once at load
  collision(x: number, y: number): boolean; // map pixels -> blocked
  zones: Zone[];
  zoneAt(x: number, y: number): Zone[]; // every zone containing the point
  startPoint(zoneId: string | null): { x: number; y: number }; // spawn ladder
  images: Map<string, HTMLImageElement>; // tilesets + character sheets
};

export async function loadWorld(room: string, signal?: AbortSignal): Promise<World>;
```

- `loadWorld` fetches, in this order and with one AbortSignal:
  `/world/maps/${room}.json`, `/world/maps/${room}.zones.json` (404 => `zones: []`),
  then each tileset image and each character sheet named by `atlas.tilesets.json`
  and `atlas.characters.json` at `/world/atlas.*.json`.
- `room` is validated against `ROOM_RE` (`client/src/config.ts:6`) **before** the
  fetch. A room id that does not match throws, it does not get fetched.
- A missing map is a hard error that `room.ts` turns into the existing
  "room unavailable" path; a missing tileset is a hard error too (a map that draws
  nothing is worse than one that refuses).
- `collision` is built once from the `collides: true` tile property into a flat
  `Uint8Array(width*height)`. No per-frame tile queries.
- `startPoint` ladder (concept from researchC §9, re-expressed, 10 random draws per
  candidate): `#start=<zone>` zone if it exists -> first `start` zone -> centre of map
  -> tile (1,1). Random draws only within the chosen zone, and a draw that lands on
  `collision` is retried, bounded at 10.

---

## 5. Paths and filenames (frozen)

**These paths were also rewritten once**: the first draft invented
`maps/<room>.json` + `atlas.tilesets.json` + `atlas.characters.json`. The assets
agent shipped a flatter, simpler layout, and it is the simpler one that wins.
`/world/` today holds exactly:

```
static/world/atlas.png          one tileset sheet, 32px tiles, 8 cols, 1px gutter
static/world/atlas.json         named frames: {image, tile, gutter, frames:{name:{x,y,w,h}}}
static/world/map.json           Tiled JSON for the default office (24x16 tiles)
static/world/char_player.png    the avatar sheet, 3x4 of 40x40 (section 3)
static/world/PROVENANCE.md      origin + licence of every file (assets)
static/world/README.md          atlas geometry + layer/zone schema (assets)
static/world/wa-raw/            the untouched upstream pull, see the licence note
```

**Map selection.** The contract is one room = one map file. The assets shipped a
single `map.json`, so the loader resolves the room to a map with this rule and
nothing more:

```ts
// world.ts
const mapPath = (room: string) => (room === '' ? '/world/map.json' : `/world/maps/${room}.json`);
```

so `map.json` is the default office and any other room needs
`/world/maps/<room>.json` authored. A missing room map is a hard error, never a
fallback to the default: two rooms silently sharing one map is a privacy leak of
position, not a convenience.

The loader also reads a map saved as `.tmj`, and a room exported from the
WorkAdventure editor as a `.wam` world. A `.wam` carries no tiles: it names a
`mapUrl`, resolved beside the `.wam` file, and the `.tmj` it names is loaded
exactly like any other map. Its `areas[]` become zones **in addition to** the
object layers, and an area carrying a `start` property is the spawn for a map
that has none. A `.wam` that leads to no map is skipped like a missing file.
The next candidate after `<room>.json` is the `.tmj` an author saved, then a
`.wam`, then the default office. The fixture `maps/wamtest.wam` +
`maps/wamtest.tmj` proves the last one (`make wam`, room `wamtest`).

**Served under `/world/`** via the existing `folderNames()` mechanism
(`main.go:486`) plus one recursive loader, because `cmd/pack` walks all of
`static/` and the browser only sees names `folderNames()` lists. `/world/` is
files-only: `loadFolder` globs, it never `ReadDir`.

**Licence note on `wa-raw/`.** It holds upstream WorkAdventure source
(`play/src/front/...`) and the CC-BY-SA / GPL-3 tilesets. `cmd/pack` walks every
file under `static/`, so this ships in the binary unless it is excluded. It must
be either (a) untracked and git-ignored, or (b) kept with `LICENSE.txt` +
`cc-by-sa-3.0.txt` + `gpl-3.0.txt` beside it. Neither is true today: it is
currently a headless source dump inside the served tree.

---

## 6. Two interface drifts the agents must reconcile

These are **live mismatches in the tree at review time**, written here so they
are not silently resolved by whoever commits last:

1. **Zone property names.** The assets' `map.json` zones carry
   `label`, `maxUsers`, `proximity`. The runtime (`zones.ts`) reads `id`, `kind`,
   `name`, `capacity`. `label`->`name` and `maxUsers`->`capacity` must be mapped
   in `zoneObjects` (`world.ts`), or the meeting room shows as unnamed and
   unlimited. `proximity` (192) has no field in the contract type; it is the
   per-zone bubble radius and should become optional `radius?: number`.
2. **Zone vocabulary.** The map has `meeting` and `silent` only. There is **no
   `start` zone and no `exit` zone**, but tests 8 (door) and the spawn ladder need
   both. Either the assets add them to `map.json`, or acceptance test 8 cannot be
   run at all. This is the single biggest gap between "a map draws" and "a map is
   playable".


---

## 7. What each agent owns

- **assets**: `static/world/**`, `PROVENANCE.md`, `README.md`. Must write boxes that
  match §3 exactly, and must ship exactly the two `atlas.*.json` files §4 fetches.
- **reading**: `docs/WA_PORT_NOTES.md`. Must not contradict §0/§1/§3; where
  researchD was wrong (sealed transport, bytes, limiter) this file supersedes it.
- **implementer**: `client/src/world.ts`, `zones.ts`, `proximity.ts`, `positions.ts`,
  the `files.ts` `t:"pos"` branch, the Go cap/budget knob, tests.

Nobody edits another's files. Mismatches are reported, not patched across the line.

---

## 8. Three things most likely to break

1. **The `files` channel already has an owner.** `fileDropPeer` nulls `peer.dc` and
   `fileBindChannel` overwrites `peer.dc`. A `pos` sender that caches `peer.dc` will
   hold a dead channel after one renegotiation and go silent with no error. The
   sender must look up `peer.dc` at send time and skip a closed one.
2. **`peer.dcResolve` is file-only.** Its wait path ends in `fileWaitOpen`, which
   resolves `null` after 15 s. Position must not block on it: send when `dc` is
   open, drop the tick otherwise.
3. **CSP is `default-src 'none'; img-src 'self' data: blob:`.** A tileset fetched
   from a CDN or drawn from an `ArrayBuffer` without a `blob:` URL is blocked with no
   visible error except a console warning. Everything must be same-origin under
   `/world/`.
