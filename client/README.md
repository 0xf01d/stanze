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
| [src/base/boot.ts](src/base/boot.ts) | 1231 | The one entry function: wires the page, restores preferences, drives the lobby and the call. |
| [src/room/follow.ts](src/room/follow.ts) | 560 | Following another guest: the target kept, the path re-planned on a budget and the stop when the follower or the target leaves. |
| [src/worky/megaphone.ts](src/worky/megaphone.ts) | 269 | The megaphone: a speaker zone heard by the whole room, one way, with silence and capacity still the map's to say. |
| [src/worky/part.ts](src/worky/part.ts) | 413 | The parts of one room: a map a `part:` door names inside the room the guest is already in, and the page decisions every part makes the same way. |
| [src/worky/roomapi.ts](src/worky/roomapi.ts) | 218 | The page half of `WA.room`: `load` a part and `setTiles` on the map, under the bounds the wire checks. |
| [src/worky/zones.ts](src/worky/zones.ts) | 273 | Zones and areas: a named rectangle, which of them holds a point, whether one is full, and the exit or start a map may put on it. |
| [src/state/state.ts](src/state/state.ts) | 154 | The client state, one object per page. |
| [src/state/config.ts](src/state/config.ts) | 98 | Constant tables: quality and performance steps, camera looks, mask names, the face mesh rate, the room id alphabet. |
| [src/state/bounds.ts](src/state/bounds.ts) | 530 | Every bound of the scripting channel on the page side, declared once: the chat line, the event, the state key, the figure and the zone name, and the rates. |
| [src/state/prefs.ts](src/state/prefs.ts) | 198 | What the browser keeps between loads, under a `rooms.` prefix. |
| [src/state/trust.ts](src/state/trust.ts) | 122 | Script addresses under Trusted Types: the worker and worklet URLs, and the sink a library's own script load borrows. |
| [src/state/util.ts](src/state/util.ts) | 127 | Small helpers that touch nothing but their arguments and storage. |
| [src/state/buildtag.ts](src/state/buildtag.ts) | 19 | The build label in the corner, read from `/version.txt`. |
| [src/base/wire.ts](src/base/wire.ts) | 101 | The one place the modules are joined: it fills every slot in hooks.ts from the module that owns the real function, and boot calls it once. |
| [src/state/metrics.ts](src/state/metrics.ts) | 51 | The numbers of a call: one Counter class and one flat `counters` object for what was sent, refused or failed, so twenty counters are one import and not twenty couplings in the page state. |
| [src/state/hooks.ts](src/state/hooks.ts) | 118 | The seams between modules: one slot object per module that needs to call upwards, filled once by wire.ts, so no module imports one above it. |
| [src/state/dom.ts](src/state/dom.ts) | 142 | The typed element lookup; `Elements` mirrors the markup ids, so an unlisted id is a typo. |
| [src/globals.d.ts](src/globals.d.ts) | 20 | Optional globals the loader sets at run time: the wasm glue, the transcriber, the test hook. |

## Room, signalling and panels

| File | Lines | What it does |
| --- | ---: | --- |
| [src/room/room.ts](src/room/room.ts) | 552 | Create, join, wait, leave, and the lobby that drives them. |
| [src/room/roommode.ts](src/room/roommode.ts) | 168 | The kind of a room: a world with a map or a call with a grid of tiles. The room decides it once and carries it in its own record, so two guests never read two different answers. |
| [src/p2p/signaling.ts](src/p2p/signaling.ts) | 338 | The websocket frames, both directions. |
| [src/p2p/peers.ts](src/p2p/peers.ts) | 402 | The mesh: one `RTCPeerConnection` per peer and what flows on it. |
| [src/p2p/gate.ts](src/p2p/gate.ts) | 1285 | The room gate: the passphrase, the member list and the sealed claims. |
| [src/p2p/claimchain.ts](src/p2p/claimchain.ts) | 501 | The provenance of a role claim: the steps from the seed, and the walk that checks them against the room id. |
| [src/room/host.ts](src/room/host.ts) | 415 | The host controls in the call panel: waiting room, let in, member menus. |
| [src/ui/flags.ts](src/ui/flags.ts) | 171 | The flags of a call and the toolbar that shows them: microphone, camera, hand and screen state, the sealed frame that carries them to every pair, and the buttons drawn from them. |
| [src/ui/floor.ts](src/ui/floor.ts) | 236 | The raised hands in raise order and the floor the host gives: a queue over ids and stamps that never samples a clock, one holder, and the panel line that names it. |
| [src/ui/lobby.ts](src/ui/lobby.ts) | 122 | The lobby window on a desktop: dragged by its title bar, placed and remembered. |
| [src/ui/menu.ts](src/ui/menu.ts) | 369 | The drop-down menu bar. |
| [src/ui/phone.ts](src/ui/phone.ts) | 37 | The phone frame: the stylesheet folds the app frame away and a tap brings it back. |

## Media

| File | Lines | What it does |
| --- | ---: | --- |
| [src/audio/media.ts](src/audio/media.ts) | 193 | Camera and screen requests, the performance step, the sender bitrate and frame ceilings. |
| [src/video/backdrop.ts](src/video/backdrop.ts) | 405 | The background of the outgoing picture: the person kept, the room behind them blurred or painted out. One more draw step in the drawn camera, not a second pipeline. |
| [src/audio/audio.ts](src/audio/audio.ts) | 581 | The talking light, the remote audio graph and the noise suppression worklet. |
| [src/audio/screen.ts](src/audio/screen.ts) | 222 | Screen share: points the screen sender at the display track, never the camera sender. |
| [src/state/volume.ts](src/state/volume.ts) | 180 | Per peer volume, remembered by identity when one is pinned. |
| [src/state/sfx.ts](src/state/sfx.ts) | 254 | The page's own sound effects, decoded once and cached. |
| [src/audio/clock.ts](src/audio/clock.ts) | 65 | The call clock. |
| [src/audio/water.ts](src/audio/water.ts) | 166 | The hydration meter over the map: the millilitres a call costs, and the drink that starts it again. |
| [src/ui/badge.ts](src/ui/badge.ts) | 39 | The relay badge, read from the transport stats. |

## The sealed channel

| File | Lines | What it does |
| --- | ---: | --- |
| [src/p2p/handshake.ts](src/p2p/handshake.ts) | 1364 | The post-quantum handshake of a pair. |
| [src/p2p/curtain.ts](src/p2p/curtain.ts) | 190 | The pair's curtain: the X25519 secret the long-term identity crosses under before any handshake key exists (issue #226). |
| [src/p2p/curtain.ts](src/p2p/curtain.ts) | 190 | The pair's curtain: the X25519 secret the long-term identity crosses under before any handshake key exists (issue #226). |
| [src/state/sealed.ts](src/state/sealed.ts) | 668 | Opaque payloads, the base64 and AAD helpers, and the sealed channel of a pair. |
| [src/p2p/roomkey.ts](src/p2p/roomkey.ts) | 175 | The room key derived in a worker: one run at a time, and the newest word wins. |
| [src/p2p/frame.ts](src/p2p/frame.ts) | 52 | The frame transform worker and its key install. |
| [src/state/identity.ts](src/state/identity.ts) | 1018 | The pinned identity of a peer and its fingerprint rows. |
| [src/state/pinlist.ts](src/state/pinlist.ts) | 163 | The rules of a pin: one key in one room, when a key is the alarm, and which pins a full list lets go. |
| [src/state/scoped.ts](src/state/scoped.ts) | 17 | The one store key of a record in one room, shared by a ban and a pin. |
| [src/p2p/banlist.ts](src/p2p/banlist.ts) | 115 | The rules of a ban: what a record is, when it lapses, and which ones a full list lets go. |
| [src/p2p/bans.ts](src/p2p/bans.ts) | 122 | The bans this browser holds, keyed by the fingerprint a peer proved, read before a pair is given keys. |
| [src/p2p/wasm.ts](src/p2p/wasm.ts) | 251 | Loading the post-quantum module, and its self test. |
| [src/p2p/audit.ts](src/p2p/audit.ts) | 27 | The wire audit: no passphrase, name, chat line or file name leaves in the clear. |
| [src/lab.ts](src/lab.ts) | 152 | The in-page proof of the cipher, driven by the browser test. |

## Stage, transcript and effects

| File | Lines | What it does |
| --- | ---: | --- |
| [src/video/tiles.ts](src/video/tiles.ts) | 632 | The stage: one tile per peer, the row list, the corner layout, the spotlight and the volume slider. |
| [src/room/world.ts](src/room/world.ts) | 1443 | The world: the Tiled map with its tilesets and avatars, the collision grid, the spawn, the walking avatar and the camera. |
| [src/room/map.ts](src/room/map.ts) | 1504 | The map: a Tiled file read into its tilesets, layers, collision grid, zones, a spawn and a script URL. A loader over JSON, not a drawer. |
| [src/room/mapdraw.ts](src/room/mapdraw.ts) | 317 | The drawing half of the map loader: the canvases a map is painted onto, the gid lookup, the stack every painted cell keeps and the clock that repairs an animated one. |
| [src/worky/path.ts](src/worky/path.ts) | 408 | Routes across a map's cells: an eight direction A* that never cuts a corner, the prices of a door and a crowded room, and the follower that hands a walker one waypoint at a time. |
| [src/audio/keys.ts](src/audio/keys.ts) | 243 | The keys of the walk: the stored binding and the four directions it names, the arrows that are never rebound, the walk and run speeds, the typing rule and the touch pad. |
| [src/worky/proximity.ts](src/worky/proximity.ts) | 315 | The talk rule of a pair: a meeting area, a shared area inside its bubble, a silent area, or the conversation bubble. |
| [src/state/positions.ts](src/state/positions.ts) | 673 | Position frames that follow the walker (30 Hz moving, 1 Hz still) over the sealed files channel, and the 1 euro filter that draws them. |
| [src/worky/scripthost.ts](src/worky/scripthost.ts) | 1236 | The frame a map's script runs in: sandboxed to scripts alone on an opaque origin, one `/world/` script of this origin, and the one checked channel it speaks to the room through. |
| [src/worky/playerapi.ts](src/worky/playerapi.ts) | 186 | The `WA.player` half of the script bridge: where a guest stands, a goal a script may set that the walker still has to earn, and the per-player table the script reads. |
| [src/worky/events.ts](src/worky/events.ts) | 120 | A map script's `WA.event` broadcast: a name and a bounded JSON payload on every proved pair, never a position and never a route. |
| [src/worky/npcs.ts](src/worky/npcs.ts) | 112 | The figures a map script asks for with `WA.room.addNpc`: clamped to the map, capped, named like a chat line, and never on a square a guest holds. |
| [src/worky/mapstate.ts](src/worky/mapstate.ts) | 291 | The `WA.state` tables a map script writes: one shared register per key over the sealed pair channel, one per-player table that never leaves this page. |
| [src/worky/playerapi.ts](src/worky/playerapi.ts) | 186 | `WA.player` on the page's side: the place the walker reads, a `moveTo` that is a goal walked through the map's collision and never a write, the rate it is held to, and the tags the sealed claim grants. |
| [src/worky/navapi.ts](src/worky/navapi.ts) | 351 | `WA.nav` and `WA.controls` on the page's side: a link offered and opened only on a guest's click, a room id matched and never repaired, and a capped, self-restoring hold on the walk keys. |
| [src/worky/uiapi.ts](src/worky/uiapi.ts) | 363 | `WA.ui` on the page's side: a message box and a menu row the page builds itself, every string bounded in `bounds.ts`, a click that leaves as a message and never runs map code here. |
| [src/state/chatstore.ts](src/state/chatstore.ts) | 164 | This browser's own copy of a room log: per room, bounded, sanitised on the way back in, and cleared when the guest leaves on purpose. |
| [src/room/roomworld.ts](src/room/roomworld.ts) | 2043 | Joining the world of a room, the position tick, the near pairs, the talks frame and the switch between the map and the call grid. |
| [src/room/presence.ts](src/room/presence.ts) | 620 | The talk gate of every pair and the presence line: whom this page hears, whom each guest says it talks to, and whose camera is on. |
| [src/ui/sidepanel.ts](src/ui/sidepanel.ts) | 337 | The page a zone offers: the scheme allowlist it must pass, the panel that opens beside the map on entering a zone and closes on leaving, and the frame it never grants without that pass. |
| [src/state/status.ts](src/state/status.ts) | 211 | The availability word a guest says about itself and the idle guess it never has to set: online, busy, away, the four wire words, and the one clock a still, silent page reads `away` off. |
| [src/ui/chat.ts](src/ui/chat.ts) | 359 | The room log and its links: the lines the page draws, the sanitiser they pass, and the local copy this browser keeps. |
| [src/ui/whisper.ts](src/ui/whisper.ts) | 330 | A private side conversation between a few named guests: one sealed `side` frame on the pair channel the room already opened, text only, never routed as audio, and an `open` is applied only from the pair that is the owner it names. |
| [src/ui/stats.ts](src/ui/stats.ts) | 1057 | The stats panel: media metrics per guest and the wire and crypto counters. |
| [src/audio/asr.ts](src/audio/asr.ts) | 1367 | Local transcription, one language and many. |
| [src/video/fawkes.ts](src/video/fawkes.ts) | 1164 | The Guy Fawkes mask: a shell fitted to the face, lit and painted. |
| [src/video/look.ts](src/video/look.ts) | 2778 | The drawn camera: the face mesh, the masks and the custom effect. |
| [src/audio/devices.ts](src/audio/devices.ts) | 1029 | The device pickers of the join card and the toolbar. |
| [src/room/files.ts](src/room/files.ts) | 1263 | File offers and the data channel that carries the bytes. |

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
| [tools/pin-scope-test.mjs](tools/pin-scope-test.mjs) | Pins a pin to one room: a key pinned in one room is `new` in the next, one label with another key is `changed`, a reload keeps the pin, a revocation survives a rename and a forget, the label-keyed store of the build before it is migrated not trusted and read back at each load, and the pins are capped as the bans are. |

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
