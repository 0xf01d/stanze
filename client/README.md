# The stanze client

The page loads one script. `../static/index.html` carries a single
`<script src="/app.js">`, and that bundle is built from this directory by
`build.mjs` with esbuild. There is no framework and no runtime dependency: the
source is TypeScript, the output is one IIFE, and nothing here is imported by
the Go server.

The entry point is [src/boot.ts](src/boot.ts). It reads the preferences, wires
the markup and runs the lobby and the call. Every other module exports
functions that the entry, the room layer or another module calls; the state they
share is the one object in [src/state.ts](src/state.ts).

The line counts below are kept true by [tools/overview.mjs](tools/overview.mjs):
`make readme` rewrites them, and `make check` fails when one is stale or when a
module in `src` has no row yet.

## Entry, state and shared helpers

| File | Lines | What it does |
| --- | ---: | --- |
| [src/boot.ts](src/boot.ts) | 1211 | The one entry function: wires the page, restores preferences, drives the lobby and the call. |
| [src/follow.ts](src/follow.ts) | 560 | Following another guest: the target kept, the path re-planned on a budget and the stop when the follower or the target leaves. |
| [src/megaphone.ts](src/megaphone.ts) | 269 | The megaphone: a speaker zone heard by the whole room, one way, with silence and capacity still the map's to say. |
| [src/part.ts](src/part.ts) | 229 | The parts of one room: a map a `part:` door names inside the room the guest is already in, and the page decisions every part makes the same way. |
| [src/roomapi.ts](src/roomapi.ts) | 216 | The page half of `WA.room`: `load` a part and `setTiles` on the map, under the bounds the wire checks. |
| [src/state.ts](src/state.ts) | 262 | The client state, one object per page. |
| [src/config.ts](src/config.ts) | 98 | Constant tables: quality and performance steps, camera looks, mask names, the face mesh rate, the room id alphabet. |
| [src/bounds.ts](src/bounds.ts) | 503 | Every bound of the scripting channel on the page side, declared once: the chat line, the event, the state key, the figure and the zone name, and the rates. |
| [src/prefs.ts](src/prefs.ts) | 198 | What the browser keeps between loads, under a `rooms.` prefix. |
| [src/trust.ts](src/trust.ts) | 122 | Script addresses under Trusted Types: the worker and worklet URLs, and the sink a library's own script load borrows. |
| [src/util.ts](src/util.ts) | 127 | Small helpers that touch nothing but their arguments and storage. |
| [src/buildtag.ts](src/buildtag.ts) | 19 | The build label in the corner, read from `/version.txt`. |
| [src/dom.ts](src/dom.ts) | 142 | The typed element lookup; `Elements` mirrors the markup ids, so an unlisted id is a typo. |
| [src/globals.d.ts](src/globals.d.ts) | 20 | Optional globals the loader sets at run time: the wasm glue, the transcriber, the test hook. |

## Room, signalling and panels

| File | Lines | What it does |
| --- | ---: | --- |
| [src/room.ts](src/room.ts) | 518 | Create, join, wait, leave, and the lobby that drives them. |
| [src/roommode.ts](src/roommode.ts) | 168 | The kind of a room: a world with a map or a call with a grid of tiles. The room decides it once and carries it in its own record, so two guests never read two different answers. |
| [src/signaling.ts](src/signaling.ts) | 268 | The websocket frames, both directions. |
| [src/peers.ts](src/peers.ts) | 401 | The mesh: one `RTCPeerConnection` per peer and what flows on it. |
| [src/wire.ts](src/wire.ts) | 29 | The socket address and the one send path: every frame leaves the page here, so the audit sees all of them. |
| [src/audioctx.ts](src/audioctx.ts) | 15 | The one way this page builds an AudioContext, both the standard and the prefixed constructor. |
| [src/gate.ts](src/gate.ts) | 1214 | The room gate: the passphrase, the member list and the sealed claims. |
| [src/claimchain.ts](src/claimchain.ts) | 501 | The provenance of a role claim: the steps from the seed, and the walk that checks them against the room id. |
| [src/host.ts](src/host.ts) | 391 | The host controls in the call panel: waiting room, let in, member menus. |
| [src/floor.ts](src/floor.ts) | 221 | The raised hands in raise order and the floor the host gives: a queue over ids and stamps that never samples a clock, one holder, and the panel line that names it. |
| [src/lobby.ts](src/lobby.ts) | 122 | The lobby window on a desktop: dragged by its title bar, placed and remembered. |
| [src/menu.ts](src/menu.ts) | 353 | The drop-down menu bar. |
| [src/phone.ts](src/phone.ts) | 37 | The phone frame: the stylesheet folds the app frame away and a tap brings it back. |

## Media

| File | Lines | What it does |
| --- | ---: | --- |
| [src/media.ts](src/media.ts) | 188 | Camera and screen requests, the performance step, the sender bitrate and frame ceilings. |
| [src/backdrop.ts](src/backdrop.ts) | 392 | The background of the outgoing picture: the person kept, the room behind them blurred or painted out. One more draw step in the drawn camera, not a second pipeline. |
| [src/audio.ts](src/audio.ts) | 719 | The talking light, the remote audio graph and the noise suppression worklet. |
| [src/screen.ts](src/screen.ts) | 223 | Screen share: points the screen sender at the display track, never the camera sender. |
| [src/volume.ts](src/volume.ts) | 179 | Per peer volume, remembered by identity when one is pinned. |
| [src/sfx.ts](src/sfx.ts) | 252 | The page's own sound effects, decoded once and cached. |
| [src/clock.ts](src/clock.ts) | 49 | The call clock. |
| [src/water.ts](src/water.ts) | 126 | The hydration meter over the map: the millilitres a call costs, and the drink that starts it again. |
| [src/badge.ts](src/badge.ts) | 39 | The relay badge, read from the transport stats. |

## The sealed channel

| File | Lines | What it does |
| --- | ---: | --- |
| [src/handshake.ts](src/handshake.ts) | 1357 | The post-quantum handshake of a pair. |
| [src/curtain.ts](src/curtain.ts) | 146 | The pair's curtain: the X25519 secret the long-term identity crosses under before any handshake key exists (issue #226). |
| [src/seal.ts](src/seal.ts) | 229 | The sealed frame: the pad ladder, the relay bound, the per-pair write and the broadcast that pays for the padding once. |
| [src/sealed.ts](src/sealed.ts) | 268 | The sealed channel of a pair: the associated data, the pair caches, the batch crossing and the sealed signaling. |
| [src/pair.ts](src/pair.ts) | 169 | Who a pair is and what may be sent to it: the reachable/announceable/eligible rules, the names a peer is drawn with, and the verification code as emoji. |
| [src/pqbridge.ts](src/pqbridge.ts) | 66 | The bridge to the wasm half: the build query, the module handle, the base64 the JSON protocol speaks and the call that turns a fault into null. |
| [src/roomkey.ts](src/roomkey.ts) | 177 | The room key derived in a worker: one run at a time, and the newest word wins. |
| [src/frame.ts](src/frame.ts) | 51 | The frame transform worker and its key install. |
| [src/identity.ts](src/identity.ts) | 809 | The pinned identity of a peer and its fingerprint rows. |
| [src/banlist.ts](src/banlist.ts) | 115 | The rules of a ban: what a record is, when it lapses, and which ones a full list lets go. |
| [src/bans.ts](src/bans.ts) | 122 | The bans this browser holds, keyed by the fingerprint a peer proved, read before a pair is given keys. |
| [src/wasm.ts](src/wasm.ts) | 253 | Loading the post-quantum module, and its self test. |
| [src/audit.ts](src/audit.ts) | 26 | The wire audit: no passphrase, name, chat line or file name leaves in the clear. |
| [src/lab.ts](src/lab.ts) | 153 | The in-page proof of the cipher, driven by the browser test. |

## Stage, transcript and effects

| File | Lines | What it does |
| --- | ---: | --- |
| [src/tiles.ts](src/tiles.ts) | 636 | The stage: one tile per peer, the row list, the corner layout, the spotlight and the volume slider. |
| [src/world.ts](src/world.ts) | 1432 | The world: the Tiled map with its tilesets and avatars, the collision grid, the spawn, the walking avatar and the camera. |
| [src/map.ts](src/map.ts) | 1497 | The map: a Tiled file read into its tilesets, layers, collision grid, zones, a spawn and a script URL. A loader over JSON, not a drawer. |
| [src/mapdraw.ts](src/mapdraw.ts) | 317 | The drawing half of the map loader: the canvases a map is painted onto, the gid lookup, the stack every painted cell keeps and the clock that repairs an animated one. |
| [src/path.ts](src/path.ts) | 407 | Routes across a map's cells: an eight direction A* that never cuts a corner, the prices of a door and a crowded room, and the follower that hands a walker one waypoint at a time. |
| [src/keys.ts](src/keys.ts) | 243 | The keys of the walk: the stored binding and the four directions it names, the arrows that are never rebound, the walk and run speeds, the typing rule and the touch pad. |
| [src/zones.ts](src/zones.ts) | 273 | The named rectangles of a map (meeting or silent), the cell cached hit test and the enter and leave of a walk. |
| [src/proximity.ts](src/proximity.ts) | 315 | The talk rule of a pair: a meeting area, a shared area inside its bubble, a silent area, or the conversation bubble. |
| [src/positions.ts](src/positions.ts) | 606 | Position frames that follow the walker (30 Hz moving, 1 Hz still) over the sealed files channel, and the 1 euro filter that draws them. |
| [src/scripthost.ts](src/scripthost.ts) | 1222 | The frame a map's script runs in: sandboxed to scripts alone on an opaque origin, and the one checked channel it speaks to the room through. |
| [src/playerapi.ts](src/playerapi.ts) | 186 | The `WA.player` half of the script bridge: where a guest stands, a goal a script may set that the walker still has to earn, and the per-player table the script reads. |
| [src/events.ts](src/events.ts) | 120 | A map script's `WA.event` broadcast: a name and a bounded JSON payload on every proved pair, never a position and never a route. |
| [src/npcs.ts](src/npcs.ts) | 112 | The figures a map script asks for with `WA.room.addNpc`: clamped to the map, capped, named like a chat line, and never on a square a guest holds. |
| [src/mapstate.ts](src/mapstate.ts) | 297 | The `WA.state` tables a map script writes: one shared register per key over the sealed pair channel, one per-player table that never leaves this page. |
| [src/playerapi.ts](src/playerapi.ts) | 186 | `WA.player` on the page's side: the place the walker reads, a `moveTo` that is a goal walked through the map's collision and never a write, the rate it is held to, and the tags the sealed claim grants. |
| [src/navapi.ts](src/navapi.ts) | 345 | `WA.nav` and `WA.controls` on the page's side: a link offered and opened only on a guest's click, a room id matched and never repaired, and a capped, self-restoring hold on the walk keys. |
| [src/uiapi.ts](src/uiapi.ts) | 363 | `WA.ui` on the page's side: a message box and a menu row the page builds itself, every string bounded in `bounds.ts`, a click that leaves as a message and never runs map code here. |
| [src/chatstore.ts](src/chatstore.ts) | 164 | This browser's own copy of a room log: per room, bounded, sanitised on the way back in, and cleared when the guest leaves on purpose. |
| [src/roomworld.ts](src/roomworld.ts) | 2002 | Joining the world of a room, the position tick, the near pairs, the talks frame and the switch between the map and the call grid. |
| [src/presence.ts](src/presence.ts) | 536 | The talk gate of every pair and the presence line: whom this page hears, whom each guest says it talks to, and whose camera is on. |
| [src/sidepanel.ts](src/sidepanel.ts) | 347 | The page a zone offers: the scheme allowlist it must pass, the panel that opens beside the map on entering a zone and closes on leaving, and the frame it never grants without that pass. |
| [src/status.ts](src/status.ts) | 206 | The availability word a guest says about itself and the idle guess it never has to set: online, busy, away, the four wire words, and the one clock a still, silent page reads `away` off. |
| [src/chat.ts](src/chat.ts) | 340 | The room log and its links: the lines the page draws, the sanitiser they pass, and the local copy this browser keeps. |
| [src/whisper.ts](src/whisper.ts) | 329 | A private side conversation between a few named guests: one sealed `side` frame on the pair channel the room already opened, text only, never routed as audio, and an `open` is applied only from the pair that is the owner it names. |
| [src/stats.ts](src/stats.ts) | 1062 | The stats panel: media metrics per guest and the wire and crypto counters. |
| [src/asr.ts](src/asr.ts) | 1368 | Local transcription, one language and many. |
| [src/fawkes.ts](src/fawkes.ts) | 1164 | The Guy Fawkes mask: a shell fitted to the face, lit and painted. |
| [src/look.ts](src/look.ts) | 2644 | The drawn camera: the face mesh, the masks and the custom effect. |
| [src/devices.ts](src/devices.ts) | 990 | The device pickers of the join card and the toolbar. |
| [src/files.ts](src/files.ts) | 1253 | File offers and the data channel that carries the bytes. |

## The rest of the directory

| File | What it does |
| --- | --- |
| [build.mjs](build.mjs) | Bundles `src/boot.ts` into `../static/app.js` with esbuild; `--watch` rebuilds on change. |
| [tsconfig.json](tsconfig.json) | The checker settings: ES2022, bundler resolution, no emit. |
| [eslint.config.mjs](eslint.config.mjs) | The lint rules: the recommended sets, and the security and HTML sink plugins. |
| [package.json](package.json) | The dev dependencies, all pinned to exact versions, and the build, check, lint, format and outdated scripts. |
| [.npmrc](.npmrc) | `save-exact`, so the next installed version is written as a pin. |
| [tools/overview.mjs](tools/overview.mjs) | Rewrites the counts in this file and names a module that has no row yet. |
| [tools/fingerprint.mjs](tools/fingerprint.mjs) | The 100-bit identity fingerprint the claim tests mint for a key they made: one derivation, on the page's own `B32` from `config.ts`. |
| [tools/walk-speed-test.mjs](tools/walk-speed-test.mjs) | Pins the walk: a diagonal is the same px/s as a straight line, and says so when it stops being true. |
| [tools/reach-test.mjs](tools/reach-test.mjs) | Pins the two pair rules, `reachable` and `announceable`: a broadcast never reaches a held guest, the sink still does, and no module spells either rule by hand. |
| [tools/derive-room-test.mjs](tools/derive-room-test.mjs) | Pins the room key derivation: the call returns to the page at once while a worker derives, the worker answer equals the synchronous `roomW`, and a superseded derivation never installs its scalar. |

## Checks

```sh
npm --prefix client install   # once
make client                   # bundle only
make typecheck                # tsc over src
make lint                     # eslint over the tree
make format                   # prettier
make readme                   # refresh the line counts above
make deps                     # dev dependencies behind the registry
```

`make check` runs the type check, the lint, `readme-check` and the one-browser
smoke test. `readme-check` fails on a stale count and on a module in `src` that
has no row here, so a new file cannot slip in unnamed.
