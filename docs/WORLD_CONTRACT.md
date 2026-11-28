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
