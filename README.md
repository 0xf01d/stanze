# stanze

Self-hosted group calls that run in the browser. One Go binary serves the client
and the signaling endpoint and carries an embedded TURN relay. Audio and video
travel directly between the browsers in a full mesh, sealed end to end, so the
server never sees, mixes, records or stores them.

No database, no external services and no request to a third party at runtime:
the client font, the emoji set, the sounds and the models all ship inside the
binary.

## Screenshots

The join card, a two person call with both identities pinned, the stats panel
and the effects menu. Fake camera and fake microphone, two browsers on the live
page, so nothing of a real room is in the pictures.

![the join card](media/lobby.png)

![a two person call](media/call.png)

| stats panel | effects menu |
| --- | --- |
| ![the stats panel](media/stats.png) | ![the effects menu](media/effects.png) |

## Features

- **One binary.** The browser client is embedded in the executable. A release
  build is self contained apart from the TLS terminator in front of it.
- **Ephemeral rooms.** A room id is 16 random bytes from `crypto/rand` (26
  characters of base32), held in memory only. The first join creates the room,
  the last leave deletes it. No id ever reaches a URL path, a query string or
  the disk.
- **Nothing to enumerate.** There is no route that lists, counts or names a
  room, at any log level. A malformed room id and a full room return the same
  error.
- **Sealed by default.** Names, chat, files and every media frame are encrypted
  in the browser. The server forwards opaque `enc` blobs and has no clear path
  to fall back to.
- **Pinned identities.** Each browser holds one Ed25519 identity across reloads,
  and a per-origin pin list: the public keys it has seen before, each pinned to
  the room it was pinned in and given a local label. A pin is one key in one
  room, so a key trusted in one room is a stranger in the next, and a label names
  a guest in each room separately. The first sight of a key is always
  unverified until someone pins it by hand. A key that comes back revoked, or a
  label in this room asked to hold a second key, closes the pair until someone
  confirms a device reset; a revocation is as local to its room as the pin it
  replaced, it is kept whether or not the old key's pin is, and it outlives a
  rename of the new device. "Forget" takes one key out of the room by hand; a
  reset in one room leaves the pin of the old key in the other rooms.
  What a pin cannot tell apart is a room name from the room: the key a pin is
  scoped by is the name, which is public, reusable and chosen by the relay, a
  link or a door, and not the passphrase. Two rooms that share a name share
  their pins, and a name re-used with another passphrase is not a new room to
  this store. That is a known residual, not a fix: a pin is "this key in a room
  called studio", and the passphrase proof is what decides whom the page is
  willing to talk to, not which pin list it reads. What is kept on disk is
  the 32-byte seed, sealed under an AES-GCM key the browser will not export; it
  is never a live key handle (one of those stalls a second tab) and never the
  seed in the clear. The page signs with a non-extractable WebCrypto handle that
  a load derives from the seed and then drops the seed, so the key on disk
  cannot be used without the wrapping key, and the key in use cannot be exported.
  A browser with no WebCrypto Ed25519 signs in the sealed module instead, with
  the same seed, which it keeps for as long as the page lives: that is the
  signing secret, so it is never emptied while the page can still sign.
  A pin recognises a key, not a device: it is local, it proves nothing to the
  others, and it does not outlive the browser's storage. If a browser refuses
  that storage — private mode, an eviction, a profile that keeps nothing — the
  next load gets a new key and says so plainly, rather than reporting a changed
  device.
- **The identity crosses sealed, with one browser excepted.** The first frame of
  a pair is a key bundle, and it cannot be sealed: it is what two pages exchange
  before a key exists. It carries the per-call X25519 and ML-KEM halves and a
  session id. The identity reaches its one peer sealed under a curtain — X25519
  between those same per-call halves, a secret the relay holds neither scalar
  for — and the hello and the ok carry a signature rather than a key. Before
  issue #226 the long-term key rode in the bundle, in base64, to the whole room.
  One browser is still in that shape: where WebCrypto has no X25519 the page
  cannot derive a curtain, so it puts the long-term Ed25519 key back in the
  bundle, in the clear to the relay and the room, and it pairs with another such
  page only. A pair split across the two shapes does not start at all — no
  refusal, no message — and that deadlock is a known open decision, not a
  working fallback.
- **Optional waiting room.** The room's first joiner holds the door, and the
  server is what enforces it: it keeps the record of who is held and who is in,
  and an admit frame from any other page is dropped whole. Every later joiner can
  be held outside until that page lets it in, and the page holding the door can
  open the room to everybody at once. The right moves to the oldest guest still
  inside if its holder leaves, so a room is never shut with nobody able to open
  it. The switch reaches the room as a seat like every other decision: shutting
  it announces the seat the door hangs on, and a guest that knocks at the shut
  door is announced held before the room is told it knocked, so no page has to
  guess the door from a switch that never heard it move.
- **A passphrase that can change.** The value the lobby holds becomes a gate the
  members carry, so an admin can set or change it during the call. The change is
  one sealed commit per pair with a counter; a pair that is already open keeps
  its keys, and a guest with only the old value is refused at the proof.
- **Roles a late joiner can check.** The role list travels as a sealed `claim`
  frame, and the frame carries its provenance: the steps from the room's seed to
  the current one, each signed, cut into slices that stay well inside the
  relay's per-frame bound. A step is more than a roster and a signature — it
  names, for every admin in it, the fingerprint of the key that admin signs the
  next step with, and that list is inside the signed text. The seed endorses
  exactly the identity the room id names, so a page that holds nothing walks the
  signatures from the anchor its own room id carries to the step on top and
  needs no trust in whoever relayed it. A page that arrived after an admin other
  than the room's creator changed the roster therefore reaches the same role
  list as the rest of the room, and an admin-gated frame means the same thing
  there. A tampered link, a dropped link, a wrong anchor and a step that does not
  advance by one are all refused, and a page that can not walk a chain to its
  anchor adopts nothing and keeps what it holds. The cost is the run itself: a
  claim at six links and a wide roster leaves the page as a 10,964 byte sealed
  blob, 11.2% of the 96 KiB a frame may be; six links at a three-admin roster is
  2,772 bytes (2.8%), and a bare step is 724 bytes. A room whose id carries no
  root — a typed name, or a link from a build before roles were rooted — has no
  anchor for anybody but the browser that created it, so role enforcement there
  is only on that page. That is a known limit and it needs a record on the server
  to close, not a client change.
- **A list of who is here now, and no record of it.** The page that holds the
  door, or the room's role, sees a panel naming the guests inside at this moment:
  the pairs it already holds, less the ones the admission record is holding
  outside, plus itself. It is drawn from that state on every paint and stored
  nowhere — no arrival time, no count history, nothing that survives the room —
  and no frame and no server change carries it, so the relay still hands out no
  peer list. There is deliberately no durable attendance log: that is a record of
  who was where and when, which is the one thing this design does not keep.
- **Optional transcription.** Vosk (per-language models) or a single
  multilingual Omnilingual ASR model, both running in the guest's tab. Off
  unless the server is given the model directory.
- **Several screens at once.** The mesh carries one share per guest in each
  direction, so two guests can share at the same time and neither replaces the
  other. The cost is bounded on the sender: one share gets the chosen screen
  step, and a room with two or more holds every screen sender to 1280x720, which
  is 1.5 Mbit/s. The count is the sealed `screen` flag of each pair plus the
  page's own share, so no count and no index travels and two sharers reach the
  same ceiling with no order between them. The capture is untouched: a 1080p
  display stays 1080p and is only encoded smaller.

## Architecture

```
browser A ──────── DTLS/SRTP media (sealed, mesh) ──────── browser B
    │                                                        │
    │  WebSocket: SDP, ICE, opaque enc blobs                 │
    └─────────────────► stanze (Go) ◄────────────────────────┘
                     signaling + TURN/STUN
```

The server is a signaling relay and a relay of last resort: when two peers
cannot connect directly, the embedded TURN server forwards encrypted packets
without the keys. SDP and ICE are relayed verbatim inside one room and never
stored. Mesh topology means upload bandwidth grows with the number of peers,
which is why the default cap is eight.

## Requirements

- Go 1.24 or newer. That is the whole list for building: the client artifacts
  are in the tree, so `go build .` needs nothing else.
- Node 22.13 or newer, only to *change* the client, and `npm --prefix client
  install` once for that.
- A modern browser with `RTCRtpScriptTransform` for a sealed room (Chromium,
  Firefox and Safari current at the time of writing).
- A TLS terminator for anything but `http://localhost`, because
  `getUserMedia` requires a secure context.

## Build

```sh
./build.sh          # the artifacts from source, then bin/stanze and bin/selftest
make                # the same thing
```

That is the whole build, and it needs Node with an install, a wasi-sdk clang
for the filter and Go. From there the binaries are in `bin/`.

The client is generated, not committed: `static/app.js`, `static/pq.wasm`,
`static/pq.wasm.sha256`, `static/fe.wasm`, `static/fe.q8`, `static/fe.tier`,
and `packed/static.tgz`, which is packed from `static/`. All seven are in
`.gitignore`. The reason is that
git cannot merge a binary — a committed artifact takes one side of a merge
whole, and a branch that changes `static/` without regenerating it leaves the
committed copy stale the moment it lands. Out of git, neither can happen.

The cost is that `go build .` alone is not a complete build any more. It still
compiles on a fresh clone, and the binary it makes says one line:

```
stanze: no client artifacts: run ./build.sh artifacts, then build again
```

`./build.sh artifacts` is the one command that makes all seven, in dependency
order (esbuild, then the Go wasm, then the filter, then the pack). It needs
Node (and `npm --prefix client install` once) and a wasi-sdk clang, which
`tools/fewasm/wasi-sdk.sh` fetches from the pin in `tools/fewasm/wasi-sdk.env`.

Running the client from disk skips all of this: `-static-dir static` serves the
files in the tree and needs no archive at all.

`tools/artifacts-check.sh` (also `make artifacts-check`) is what is left of the
old drift check: it fails if an artifact is tracked, if one is not ignored, or
if the embed placeholder is gone. An artifact that is not in git cannot be
stale, so there are no bytes left to compare — the byte-level proof is the
build itself, which the fresh-clone CI job runs from a real clone on every push.

The client source is TypeScript under `client/src`, one module per area; the
file-by-file map is in [client/README.md](client/README.md).
`client/build.mjs` bundles it into `static/app.js` with esbuild. The bundle is
the file the page loads, so a client change is one build and no server change.

The client has nine dev dependencies, one set per job: the bundler, the
checker, the linter with its two rule plugins, and the formatter. Every version
in `client/package.json` is exact, so an install is one version of each package;
`make deps` prints the ones behind the registry and the update is a new exact
version plus `npm --prefix client install`.

The client is packed and embedded as one gzip compressed tar, with sorted names
and no timestamps, so two builds of one commit produce the same archive.

## Run

Loopback, no relay:

```sh
./bin/stanze -listen 127.0.0.1:8095
```

Production shape: relay on a public address, TLS and WebSocket upgrade handled
by the proxy in front.

```sh
TURN_SECRET=$(head -c 32 /dev/urandom | base64) \
TURN_PUBLIC_IP=203.0.113.10 \
./bin/stanze -listen 127.0.0.1:8095 -turn-port 3478
```

Open the page, type a name, press enter. An empty room field creates a new room
and its id lands in the URL fragment (`#r=...`); a pasted id joins that room. A
passphrase typed in the same form is never sent: the page turns it into a SPAKE2
scalar and the guests prove it to each other inside the sealed channel, so a
wrong passphrase costs one failed handshake and the server never sees it.

A room is one kind or the other, and the kind is the room's: **world** draws a
walkable map with proximity audio, **call** draws a grid of tiles and pairs every
guest with every other. The lobby's `kind` field is read only by the join that
*makes* a room, which is the only place it can be chosen; every later join is
told the room's kind on the `joined` frame, so two people in one room always see
the same app and a reconnect cannot change it. There is no per-visitor switch
left, and no stored preference: a room made before this feature is a world, which
is what it already behaved as.

## Configuration

Every flag has an environment variable of the same name; flags win.

| Flag | Env | Default | Meaning |
| --- | --- | --- | --- |
| `-listen` | `LISTEN` | `:8095` | HTTP listen address, plain HTTP/1.1 |
| `-stun` | `STUN_URLS` | empty | extra STUN URLs for the browsers |
| `-turn` | `TURN` | `on` | run the embedded TURN and STUN server |
| `-turn-public-ip` | `TURN_PUBLIC_IP` | outbound address | address advertised for relay candidates |
| `-turn-port` | `TURN_PORT` | `3478` | UDP port of the embedded relay |
| `-turn-tcp-port` | `TURN_TCP_PORT` | `0` | optional TCP listener for the relay |
| `-turn-secret` | `TURN_SECRET` | random per start | shared secret for ephemeral credentials |
| `-turn-ttl` | `TURN_TTL` | `1h` | lifetime of issued relay credentials |
| `-turn-realm` | `TURN_REALM` | `stanze` | TURN realm |
| `-turn-url` | `TURN_URLS` | empty | extra advertised TURN URL |
| `-turn-min-port` / `-turn-max-port` | `TURN_MIN_PORT` / `TURN_MAX_PORT` | `49200` / `49300` | relay port range to open |
| `-max-peers` | `MAX_PEERS` | `8` | peers per room (2..32) |
| `-max-rooms` | `MAX_ROOMS` | `200` | rooms alive at the same time; the live sockets together are capped at `MAX_ROOMS × MAX_PEERS` |
| `-max-msg-bytes` | `MAX_MSG_BYTES` | `262144` | largest accepted WebSocket message |
| `-behind-proxy` | `BEHIND_PROXY` | off | a TLS proxy fronts this server; requires `-allowed-origin` |
| `-trusted-proxy-cidr` | `TRUSTED_PROXY_CIDR` | empty | CIDRs whose `X-Forwarded-For` is believed for the per-IP limits |
| `-allowed-origin` | `ALLOWED_ORIGIN` | same host | the deployment's own WebSocket `Origin`, e.g. `https://stanze.example`; requires `-behind-proxy` |
| `-static-dir` | `STATIC_DIR` | empty | serve the client from disk while developing |
| `-vosk-dir` | `VOSK_DIR` | empty | Vosk files and `model-<lang>.tar.gz` models |
| `-omni-dir` | `OMNI_DIR` | empty | sherpa-onnx bundle and the multilingual model |
| `-debug` | `DEBUG` | off | verbose logs, room ids still hashed |

## Deployment

The server speaks plain HTTP/1.1 and expects a TLS terminator:

```nginx
server {
    listen 443 ssl http2;
    server_name stanze.example.com;

    location / {
        proxy_pass http://127.0.0.1:8095;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 1h;
    }
}
```

Run it with `-behind-proxy -allowed-origin https://stanze.example.com` only when
the proxy is the sole way in, and name the proxy's own address with
`-trusted-proxy-cidr`:

```
./stanze -behind-proxy -allowed-origin https://stanze.example.com \
         -trusted-proxy-cidr 127.0.0.1/32, ::1/128
```

`X-Forwarded-For` is read from the rightmost entry, and only on a connection
whose peer is inside `-trusted-proxy-cidr`; from anywhere else the header is
whatever the client typed and is ignored, so one guest cannot hand itself a
fresh rate limit. The two flags refuse to start apart, and an `Origin` that is
not one `scheme://host[:port]` or a mask that is not a CIDR is refused at start,
so a typo is a sentence and not a socket that refuses every page.

Firewall: TCP `8095` from the proxy only, plus UDP `3478` and the relay range
`49200-49300` when TURN is enabled (and the TCP relay port if set). One UDP port
answers both STUN and TURN. Default access logs are already safe: no room id
appears in a path or a query.

## Security model

- **Sealed rooms.** The key exchange runs in the browser in a WebAssembly module
  (`internal/pq`, built to `static/pq.wasm`): X25519 plus ML-KEM-768 per call,
  mixed with HKDF, held in memory, wiped when the peer leaves. Media frames go
  through `RTCRtpScriptTransform` in a worker. A browser that cannot install the
  transform joins without microphone and camera instead of sending clear frames.
- **Names are content.** A peer has no name on the wire; the name arrives as a
  sealed payload after the pair keys exist, and can change at any time.
- **Negotiation is sealed.** The offer, the answer and every candidate travel
  as sealed payloads too, so the server never carries a codec list, a DTLS
  fingerprint or an address. It relays the blob and refuses a clear description
  with `sealed-only`, which only a page from before this change can send.
- **Fixed sizes.** Every sealed payload is padded to 128, 512, 2048 or 8192 bytes,
  or a whole multiple of 8192, before it is sealed, so the frame size does not
  name what was sent. 128 is the floor because a short frame — a hand raise, a
  name, a one-word chat — is the commonest on the wire and the one a 512 floor
  made three times too big. The floor has a price and it is a known one: on 512
  the relay saw a single size for every application frame, and on 128 it sees two
  classes — short (a hand raise, a name, a file accept, a chat line up to 71
  characters, a host candidate, a four-id talks frame) and long (a server-reflexive
  candidate, a long chat, a sixteen-id talks frame, a state frame, a long
  recogniser line). A relay can therefore tell a hand raise from a paragraph. That
  is accepted as the cost of the three-times cut on the traffic a room actually
  sends, and it is a property of the relay's view alone: no other observer gains
  anything, and the position channel is not part of this trade, because position
  frames ride each pair's own data channel and never reach the relay at all.
  Within a class no kind can be named.
- **Short code.** Both sides show the same 13-character code and six emoji per
  tile, for comparison over the call, next to a fingerprint badge that reads
  `verified N of M`.
- **Files.** A file offer travels as a sealed payload; the bytes go over one
  sealed data channel per pair. Nothing is written until the receiver clicks
  save.
- **Logs.** Info level holds listen addresses and counts. A join writes no room
  id, no room fingerprint and no head count: the debug line says that a socket
  joined and nothing about which room or how large it is.

Changing the post-quantum module requires rebuilding the Wasm file with
`./build.sh wasm`, which runs:

```sh
GOOS=js GOARCH=wasm go build -trimpath -buildvcs=false -ldflags "-s -w" -o static/pq.wasm ./cmd/pqwasm
go run -trimpath -buildvcs=false ./cmd/record static/pq.wasm
```

`static/pq.wasm` is a generated build artifact, like `static/app.js`, and it is
gitignored: a change to `cmd/pqwasm` reaches a binary the next time
`./build.sh artifacts` runs, and it is never committed. There is nothing to
forget, because there is no copy in the tree to leave behind.

The record `static/pq.wasm.sha256` is written by that same step, and `pack` and
the `-static-dir` loader refuse a module the record does not name, so a module
left by an older build or edited in place is a failed build and not a page.
Rebuild the module with `./build.sh wasm`, which rewrites both, and run
`./build.sh artifacts` before packing: the check catches a module and its record
out of step, it is not a running process proving its own in-memory state.

## Signaling protocol

One JSON object per WebSocket text frame. Client to server:

| Message | Fields |
| --- | --- |
| `join` | `room`, `mode` (`world` or `call`, read only when this join makes the room; anything else is refused with `unavailable`. The passphrase is never on the wire; a `pass` field from an old client is ignored) |
| `ice` | `to` (the peer the relay credential is for; a live member of the same room, not this page. `ice` is answered once per connection with the `ice` frame below, and a frame naming nobody is refused `sealed-only`) |
| `enc` | `to` (empty or `*` for the room), `b` (sealed description, candidate, name, chat, file or toggle state) |
| `state` | – (an old client's clear toggles; accepted and dropped, never echoed) |
| `admit` | `to` (the guest to let in; a frame from any page but the room's first joiner is dropped whole) |
| `hold` | `action` (`hold`), `on` (the waiting room switch; only the page that holds the door may move it) |
| `mod` | – (an old client's clear role, mute and kick; accepted and dropped, never echoed: those travel sealed) |
| `leave`, `ping` | – |

Server to client:

| Message | Fields |
| --- | --- |
| `joined` | `self`, `mode` (the room's kind), `admit` (this page's own seat and who holds the door), `ice[]` — **no roster**: discovery is one broadcast key bundle and every answer is proved, so the relay never hands out a peer list. The bundle carries no identity: it is a knock, and the key it does not carry is traded sealed between the two pages (issue #226) |
| `peer-joined`, `peer-left` | `peer`, `from` |
| `ice` | `ice[]`: the credential for the pair the request named. One per connection, in the TURN REST form |
| `admit` | `admit`: `right` (the page that may admit), `of` (one guest), `in` (whether that guest may speak). One frame per seat and never a list, so the record reaches the guests without a roster |
| `admit` | `admit`: `right` (the page that may admit), `of` (one guest), `in` (whether that guest may speak). One frame per seat and never a list, so the record reaches the guests without a roster. A switch that moves the door announces a seat too: the seat the door hangs on when it shuts, and every seat it lets in when it opens. A guest that knocks at a shut door is announced in `in: false` before `peer-joined`, so the record speaks before the knock |
| `enc` | `from`, `b` (forwarded verbatim) |
| `error`, `pong` | `code` / – |

The guest receives one item in `ice[]` per connection: a fresh, time-limited
TURN credential in the TURN REST form (`timestamp:tag` username, HMAC-SHA1 with
the shared secret). Nothing else is handed out.

The credential is a portable UDP relay, so it is not minted for a socket that
merely joined. It is minted for a pair the page names — `{"t":"ice","to":<peer>}`
where that id is another live member of the same room — once per connection,
after the page has proved that pair. The handshake is sealed and this server
forwards it without decoding it, so "the pair proved itself" is not something it
can check; the name is. A frame with no target, `""` or `*`, names no pair and is
refused `sealed-only`, which is also the answer an old page gets. A second ask is
refused `relay-exhausted`.

## Testing

`cmd/selftest` is an end-to-end suite against a running server with real
`pion/webrtc` peers, so it proves the relay and the media path, not just JSON.

```sh
./bin/stanze -listen 127.0.0.1:8095 -turn-public-ip 127.0.0.1 -turn-secret test &
./bin/selftest -addr http://127.0.0.1:8095
```

It covers: the embedded client is served, every plausible room-listing path is
a 404, a room id never appears in a response, a malformed id and a full room
produce byte-identical errors, an old `pass` field is ignored, a clear
description is refused and
never relayed while the same description inside `enc` arrives intact,
`peer-left` arrives, a freed id is a new room, the room cap holds, cross-room
relaying is dropped, an unnamed or wildcard relay ask is refused, oversized
messages close the connection, and two peers connect directly and through the
embedded relay with the issued credentials.

Browser suites in `tools/e2e/` (each needs a server and a `playwright-core`).
`make e2e-all` runs them all through `tools/e2e/run-all.js`, which does not stop
at the first failure and prints one PASS/FAIL line and duration per suite; a
subset is `node tools/e2e/run-all.js whisper world`, and `make whisper` runs the
one. Every suite also has its own target of the same name:

| Script | What it proves |
| --- | --- |
| `smoke.js` | a fresh page joins, chats, toggles devices; fails on the first uncaught error |
| `browser-e2e.js` | two users, one room: tiles, media frames, mute, volume, stats, reconnect |
| `tabmute-e2e.js` | two users, one room: the microphone while the tab is hidden, and the return |
| `pq-browser-e2e.js` | sealed handshake, matching codes, sealed chat, replay refused |
| `pq-mesh-e2e.js` | third guest, unsigned peer, unpinned key, stripped identity are refused |
| `pq-file-e2e.js` | file offers, chunked transfer, cancel, refuse, SHA-256 match |
| `join-race-e2e.js` | a lost handshake step is retried instead of never completing |
| `water-e2e.js` | the meter over the map counts from the join, the drink resets it, and it stays in the map box at 360 px |
| `follow-e2e.js` | a tap on a guest follows them, a second tap lets go, and a guest on another part is not followed |
| `megaphone-e2e.js` | a guest on a map's speaker zone is heard by the room; the seats hear it at any distance; a silent area wins |
| `floor-e2e.js` | the host gives a raised hand the floor, every page reads the holder, and the hand coming down frees it |
| `callroom-e2e.js` | `#call/<room>` is a grid with no map, and a guest who joins mid-call appears |

```sh
PW=/tmp/pw/node_modules/playwright-core ROOMSBASE=http://127.0.0.1:8095 \
  node tools/e2e/browser-e2e.js
```

The client suite is `npm --prefix client test`, which runs every script in
`package.json` `scripts["test:list"]` through `client/tools/run-tests.mjs` (and
is the `client tests` step of CI's `quality` job). Each script is its own child
process, the run does not stop at the first failure, and every failure is
printed with the tail of its own output before one summary line, so one pass
names every broken script. A script that hangs is killed with its children after
`RUN_TESTS_TIMEOUT` seconds (300 by default) and named as a timeout. A filter
narrows the run to the scripts whose name matches: `npm --prefix client test --
walk`. `npm --prefix client run test:list` is the old `&&` chain and stops at the
first failure; `npm test` is the suite.

`make` targets: `build`, `client`, `selftest`, `run`, `test` (selftest against
`ADDR`), `typecheck` (the TypeScript client), `lint`, `format`, `deps` (client
dependencies behind the registry), `vuln` (known advisories against a Go
dependency the tree calls), one target per browser suite (`smoke`, `tabmute`,
`sealed`, `world`, `follow`, ...), `e2e-all` (every suite, none hidden behind a
red), and `check` (typecheck, lint, artifact invariants, then smoke).
`tools/e2e/wsjoin.py` is a dependency-free WebSocket client for a one-shot join.
With gcc present, `go test -race ./...` also runs.

`tools/reapstale.mjs` is the operations sweep for issue #144: a worktree per
agent gets its own TypeScript language server, and one whose directory is
deleted keeps running at 130 to 500 MB. It walks `/proc`, reports every
server whose cwd no longer exists with its pid, resident size and path, and
`--kill` sends SIGTERM, waits, then SIGKILL. A server whose cwd still exists
is never a candidate, so the one this session is using cannot be caught by
accident.

```sh
node tools/reapstale.mjs          # report only
node tools/reapstale.mjs --kill   # reap what the report named
```

## Repository layout

```
main.go, hub.go, peer.go    HTTP surface, room registry, peer sockets
signaling.go                message handling and per-IP limits
ice.go                      embedded TURN/STUN and credential issuing
config.go                   flags and their environment variables
internal/pq                 post-quantum handshake, built to static/pq.wasm
internal/artifact           the pq.wasm digest record: read by pack and -static-dir
cmd/record                  writes that record; ./build.sh wasm runs it
cmd/selftest                end-to-end suite against a live server
cmd/pack                    client packer (embedded archive)
static/                     browser client: app.js, workers, styles
tools/                      browser suites and helper scripts
deploy/                     deployment manifest
```

## Limits

- Mesh topology, no SFU: upload cost grows with the number of peers.
- No server-side recording, mixing, moderation or history.
- No TLS in the binary; terminate it in the proxy.
- Transcription is a client feature and needs the model files on disk.
