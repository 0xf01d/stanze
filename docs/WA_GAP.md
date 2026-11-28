# WorkAdventure vs stanze: what stands, what is missing

`docs/WA_PARITY.md` counts 46 in-map behaviours (movement, zones, talk, rooms,
the person) and is the ledger for those. It does not answer the other question:
*if somebody ran a real WorkAdventure world on this tree, what would break?*
This file answers that one. Same status words.

Read against `github.com/workadventure/workadventure` `master` and
`docs.workadventu.re` on 2026-11-28, and against this tree at `025b26b`.

Three questions decide every row: **does a map authored for WA load**, **does a
guest get the same thing to do**, **does an admin get the same controls**. A row
that is `missing` is a feature, not a bug; nothing here is broken.

---

## 1. What already stands

Verified by reading the code, not by trusting the ledger.

| WA capability | stanze | where |
|---|---|---|
| Tiled JSON map, tilesets, collision, layers, opacity, overhead | done | `world.ts` loader, `isOverhead` |
| `.wam` world file naming the map | done | `world.ts` `loadWam`, `tools/wam-e2e.js` |
| Zones: `zone`/`area`, rect + polygon, `maxUsers`, `silent`, `start` | done | `zones.ts`, `world.ts` `wa` bag |
| Doors via `exitUrl` | done | `roomworld.ts` `roomOfExit` |
| Proximity talk, bubble radius, meeting/silent areas | done | `proximity.ts` `judge` |
| Position wire 5 Hz, interpolate 200 ms, extrapolate 100 ms | done | `positions.ts` |
| Four facings, walk cycle, idle frame, body box, tile collision | done | `world.ts` |
| Camera on/off, freeze frame, screen share | done | `media.ts`, `screen.ts` |
| Noise reduction | done, and better than WA's | `audio.ts` GTCRN wasm, local |
| Local transcription | **ahead of WA** | `asr.ts`, vosk + omnilingual |
| Room passphrase | done | `gate.ts` sealed SPAKE2 |
| Waiting room, member list, roles, mute, kick | done | `host.ts` |
| Chat log, file offers over a data channel | done | `chat.ts`, `files.ts` |
| Custom name, avatar sheet choice | done | `host.ts`, `world.ts` `AVATAR` |
| End-to-end sealed media frames | **ahead of WA** | `sealed.ts`, `static/e2e-transform.js` |

The tree is not a WA clone with holes. On privacy and voice quality it is
ahead; on the map-authoring surface it is behind.

---

## 2. The gap, by what a WA author would notice first

### 2.1 Map authoring: the scripting API

| WA capability | status | note |
|---|---|---|
| `script` property on the map, a JS file run in the page | **missing** | the single biggest gap. WA maps carry behaviour in a script: NPCs, FTUE popups, custom UI, item pickups. A WA map with a script loads here and is silently inert |
| `WA.chat.sendChatMessage`, `WA.chat.onChatMessage` | done | `static/script-host.js` publishes both on the bridge; a line the script says is drawn in the room log as `map script`, and a sealed line from **another guest** is handed to every registered handler, cut to 500 with the name to 32. A script never hears its own page, so answering every line can not echo. The option bag is accepted and ignored: this tree has one log and no bubble scope (`docs/WORLD_CONTRACT.md` §2) |
| `WA.player.*` (position, moveTo, setProperty, tags) | **missing** | |
| `WA.room.*` (load, setTiles, onEnterZone/onLeaveZone) | partial | `onEnterZone`/`onLeaveZone` are done: `zones.ts` `ZoneWatch` already computes the boundary, `roomworld.ts` `zonesToScript` hands it to the script host and `static/script-host.js` calls the handlers registered under a zone's id or name. Ids are matched against `zones.ts` `ZONE_ID`, names are cut to 64, at most 8 handlers per side (`docs/WORLD_CONTRACT.md` §2). `load` and `setTiles` are still missing: `load` is a room move and belongs with the door path, `setTiles` needs the loader's paint addressable per cell |
| `WA.state` variables, shared and per-player | done | `mapstate.ts`, `static/script-host.js` `WA.state` and `WA.player.state`; `st`/`stq` frames in `WORLD_CONTRACT` §1. A shared value lives in every page and a joiner is seeded over the sealed pair channel, one frame per key, last write wins by a per-key counter with a tie to the lower peer id. A value is one scalar, not JSON |
| `WA.ui.*` (popup, modal, menu commands, registerMenuCommand) | **missing** | |
| `WA.nav.*`, `WA.controls.*` (disable controls, camera lock) | **missing** | |
| `WA.event` broadcast between guests | done | `events.ts`, `static/script-host.js` `WA.event`; `evt` frame in `WORLD_CONTRACT` §1 |
| iframe areas: a URL opened on a zone | **missing** | see 2.4 |
| NPCs driven by a script | done, read-only | `WA.room.addNpc(id, name, x, y)` names a figure at a place; the page draws it (avatar id `npc:<id>`), clamped to the map, capped at 8, name cleaned like a chat line, and never on a square a guest holds (`npcs.ts`, `WORLD_CONTRACT` §2). A figure is fixed: there is no `moveNpc` and no walk path yet |
| Inline map editor (place objects, define areas, live) | **missing** | WA authors without Tiled have no path here |

Cost note: a script host is not one feature. It is an isolated frame, a message
bus, and a permission model. Roughly the size of `handshake.ts`. It is also the
one row that would unlock most of the others (popups, UI, NPCs, state, events
all live behind it).

### 2.2 Movement, as a guest feels it

| WA capability | status | note |
|---|---|---|
| Run with a modifier key, 2.5x | done | `world.ts` `RUN_SPEED = WALK_SPEED * 2.5`, held `Shift`; the walk clock follows so the feet do not slide (`node client/tools/move-test.mjs`) |
| Click or tap to walk there, along a path | **missing** | no click-to-move, no A* |
| Path following: 8 directions, no corner cutting, tile costs | **missing** | blocks click-to-walk and follow |
| Follow another guest | **missing** | |
| Diagonal movement not normalised | partial | `world.ts` normalises: a diagonal is as fast as a straight line, WA's is faster. **Settled as a decision, not a port**: `WORLD_CONTRACT.md` §3, pinned by `client/tools/walk-speed-test.mjs` |
| Drag the map to look around | **missing** | camera is fixed to the avatar |
| Rebindable keys | done | `world.ts` `moveKeys`/`setMoveKeys`, stored under `rooms.walk`; four rows in the you menu, the arrows and `Shift` always kept |
| Idle / away status shown on the avatar | done | `busy`/`away` are a choice in the status byte of the `pos` frame (`you` menu, `presence.ts` `setStatus`); `idle` is measured by each receiver on its own clock after 120 s with no change of place, and costs no bit. Drawn as a chip or a dot on the tile, its row and the presence line |

### 2.3 Conversation at scale

| WA capability | status | note |
|---|---|---|
| Megaphone: one guest speaks to the whole room | **missing** | a deliberate decision so far (`zones.ts` header says so). The pricing page sells it as a capability, and a speaker zone is how WA runs talks |
| Podium + audience: speaker seen and heard, audience listen-only | **missing** | row 33. Follows from megaphone |
| Raise hand, ordered queue, host gives the floor | partial | a hand bit exists; no queue order, no floor grant (`host.ts` `hand-e2e.js`) |
| Whisper / private side conversation | shipped, not a WA gap | WA has no whisper, so no ported map can break on it: this row is **out of scope for parity** and is not counted as a missing feature. stanze ships one anyway, as a side conversation over the sealed pair channel (`chat.ts` `sideOpen`, `tools/whisper-e2e.js`); it is text only and never routes audio, because `judge` in `proximity.ts` stays the only decider of who is heard |
| Multi-party video beyond a small room | not ported | WA's own mesh is similar; both lean on a group size. `maxPeers` 8 |
| Live streaming (RTMP out) | refused, out of scope | Business tier only in WA. Decided against on purpose (issue 27): RTMP out sends every guest's media to a third party that can record it, which contradicts the pair rule every other media path here is built on. Not a missing feature, and not deferred - a map that wants to record asks each guest to do it on their own machine |

### 2.4 Chat, files, presence

| WA capability | status | note |
|---|---|---|
| Direct messages / private conversation | **shipped** | the room log itself is a room log only (`addChatLine`, `chatEmpty`, `clearChat`), but a private conversation is the whisper of §2.3: a sealed `side` frame on the pair channel, one conversation per page, bounded by `SIDE_MAX`, text only and never routed as audio. `docs/WORLD_CONTRACT.md` §1 is the shape, `client/tools/whisper-test.mjs` is the test |
| Images, videos, arbitrary files inline in chat | partial | `files.ts` sends bytes over a data channel; no inline preview, no paste-image |
| Chat persistence across a reload | done, locally | `chat.ts` `addChatLine`/`chatRestore`/`clearChat` keep this browser's own copy of one room's log under `rooms.chat.<room>`, bounded on both ends and cleared when the call ends (`chatstore.ts`). Unencrypted at rest and never the sealed channel: the relay still keeps no history (`docs/WORLD_CONTRACT.md` §1) |
| Availability status (busy, away) on the avatar | done | same bits as 2.2: `0x01` busy, `0x02` away, in the frame that already travels. The pick is kept across a reload; no route or right follows from the byte, so a lying page gains a word and never a listener |
| Mute on tab hidden | done | `boot.ts` `visibilitychange` calls `devices.ts` `setAway`, which disables the microphone while the tab is hidden and restores it only if the tab hid it (a mute the guest chose is not undone by coming back); `state.muteOnHidden` is the switch. The reason shows on the button, so `off` is not read as a fault |
| Virtual background: blur or replace | **missing** | `look.ts` is a drawn face mesh and masks, not a background segmenter |

### 2.5 The person

| WA capability | status | note |
|---|---|---|
| Several people sharing their screen at once | partial | one `screen` transceiver per peer; a second share replaces the first |
| Screen annotations (desktop app) | **missing** | WA 1.35 desktop app only |
| Camera background images | **missing** | same as 2.4 |
| Desktop app | not ported | out of scope: this is a page |

### 2.6 Admin, safety, operations

| WA capability | status | note |
|---|---|---|
| Bans that outlive the room | **missing** | `host.ts` kicks; no ban list, no persistence |
| Tags, roles, rights from an identity provider | partial | `trust.ts` and `host.ts` roles; no tag/rights model, no IdP |
| SSO-protected access | **missing** | passphrase only. WA has SSO; an identity provider already runs on the operator's infrastructure |
| Visitors list with consent and a privacy policy per world | **missing** | nothing records a visitor |
| Analytics (who came, when, how long) | **missing** | nothing is counted, on purpose so far |
| Signed webhooks, Zapier / n8n triggers | refused, out of scope | Decided against on purpose (issue 42): a signed webhook means the server holds a credential a third party is told to call, and a stable URL that proves the room is live. That is an outbound identity this design does not have. A map that wants to call out does it from `WA.event` in a guest's own browser, where the credential is the guest's and this server never sees it |
| Team/Outlook/Google Calendar integration | not ported | out of scope for a self-hosted tree |

### 2.7 The map, the last few percent

| WA capability | status | note |
|---|---|---|
| Animated tiles | done | `world.ts` `animTable` reads `tiles[].animation`, `loadWorld` keeps the paint stack of every animated cell and `World.anim` repairs it on the room's clock; the delay is clamped to >= 16 ms with a 100 ms fallback (`tools/map-e2e.js`) |
| `floorLayer` split of behind/above | done | `world.ts` `walkLayers` counts the split, `loadWorld` draws every tile layer after it over the guests; a map with none keeps the name rule (`tools/map-e2e.js`) |
| Parallax layers | done | `world.ts` `scrollOf` reads `parallaxx/y`, `World.tiles` is one canvas per factor and the view copies each at `cam * factor`; the edge rule is in WORLD_CONTRACT §2 |
| Ellipse areas as a real ellipse | done | `world.ts` `ellipseRects` samples the rim into the same rows of rects a polygon becomes, so the hit test is the ellipse; a `.wam` area is still its rectangle (no shape field) |
| Jitsi room on an area | **missing** | `world.ts` recognises `jitsiRoom` and falls back to a plain meeting area. stanze *is* the call, so the only missing part is the external-link case |
| Web page in a side panel on an area | **missing** | `openWebsite` is not read |

---

## 3. What is a decision, not a gap

These are `not ported` on purpose, and the reason is in the tree:

| WA behaviour | why not |
|---|---|
| protobuf over the game socket, server knows positions | the server never learns a position (`WORLD_CONTRACT.md` §0); this is the reason the tree exists |
| Phaser, easystarjs, the WA rendering stack | canvas 2D, a small search of our own |
| server-side groups as the only source of talk | the mesh judges each pair locally, same rule on every page |
| viewport culling | a handful of guests per room |
| Teams / Outlook / Google Calendar | hosted-service integrations |
| Desktop app, screen annotations | out of scope for a page |

---

## 4. If the goal is "a WA world runs here unchanged"

Ordered by what unblocks the most, and by risk:

1. **Script host** (`script` property, isolated frame, message bus, `WA.*`
   subset: `chat`, `player`, `room`, `state`, `ui`, `event`). Unblocks NPCs,
   FTUE, custom UI, pickups, and most of 2.1 in one move. Largest single item.
2. **Click-to-walk + A\*** and **run key**. The two things every guest tries in
   the first ten seconds. `positions.ts` and `world.ts` already carry the
   constants; `PORT_NOTES` §3-4 has the numbers.
3. **Megaphone + podium/audience**, and the hand queue with an order. Needed to
   run a talk, which is half of what WA is sold for.
4. **Bans + a visitors/analytics table.** The first two operational things an
   admin asks for. Both are small and both need persistence the tree does not
   have yet.
5. **iframe / `openWebsite` areas.** Small once the script frame exists.
6. **DMs and chat persistence.** `chat.ts` is a log; the shape for a second
   channel is not there.
7. **Parallax, animated tiles, `floorLayer`, ellipse.** Map polish. Small each,
   visible only on maps that use them.
8. **Virtual backgrounds, multi-share, mute-on-hidden.** Comfort features.
9. **SSO.** An identity provider already exists on the operator's infrastructure; the passphrase gate is the thing to
   put behind it.
10. **Integrations** (Teams, calendar, webhooks). Only meaningful with an admin
    surface, which the tree does not have. Webhooks and RTMP out are refused
    rather than deferred (issues 42, 27): both need the server to hold an
    outbound identity, which is the one thing this design spends everywhere else
    avoiding.

Item 1 is the decision point. Everything in 2.1 and half of 2.3 through 2.6 is
"a script could do this"; without a script host each one has to be built into
the page, one at a time.

---

## 5. The count

Second file, second ledger, same words as `WA_PARITY.md`.

| status | rows |
|---|---|
| done | 12 |
| done, and ahead of WA | 3 (noise reduction, local transcription, sealed media) |
| partial | 10 |
| missing | 35 |
| not ported | 3 |

63 rows in the tables above, plus the six decisions in §3 that carry no status.
`WA_PARITY.md` (46 rows, in-map): done 13, partial 11, missing 18, n/a 1, not
ported 1. The two files do not overlap: this one starts where a map ends.

Missing, by area: scripting 11, movement 6, chat/presence 4, conversation at
scale 4, admin and safety 5, map polish 3, the person 2. The scripting block
alone is a third of the gap, and it is the one that would close the most of the
rest.
