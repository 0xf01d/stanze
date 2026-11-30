# stanze: the code-flow map

A reference to where things live and what happens on the hot paths. Every claim
below is backed by a file and line read at the commit that carries this tree;
where the documentation and the code disagree, the code is what is written and
the drift is noted in one line.

---

## 1. What the thing is

stanze is a self-hosted group call that runs in a browser. One Go binary serves
the page, the signalling WebSocket, an embedded TURN/STUN relay and — for the
optional transcription — model files from disk. The client is TypeScript
bundled into one `app.js`, and the key agreement is a Go module compiled to
WebAssembly (`static/pq.wasm`) and called through `wasm_exec.js`
(`cmd/pqwasm/main.go:20-48`).

Three separate channels carry a call:

- **The WebSocket** (`/ws`) carries only JSON frames: a join, opaque `enc`
  blobs, a relay request, the waiting-room commands, a keepalive, and the
  server's replies. It never carries a description, a candidate, a name, chat
  or media (`peer.go:117-160`).
- **One `RTCPeerConnection` per pair** carries media (DTLS/SRTP, full mesh) and
  one ordered data channel per pair that carries file bytes and position
  frames (`peers.ts:130-160`).
- **The page's map** is public content over HTTP under `/world/`; it carries no
  guest and no position (`map.ts:701-707`).

The security shape explains almost all of the architecture, so it is stated
first.

### The room is a name in the fragment

A room id is a string matching `^[a-z0-9._-]{1,64}$` on the client
(`config.ts:6`) and the server accepts the same shape after lowering and
trimming (`hub.go:49-66`, `hub.go:325`). The page keeps it in the URL fragment
and only ever there: `setHash` writes `#r=<room>` or `#call/<room>`
(`menu.ts:343-354`), and the page's own header says a room id in a path would
land in an access log (`menu.ts:307`). The `join` frame is the first and only
time the id is sent, over the socket (`signaling.ts:102`,
`signaling.go:918`). Nothing under `main.go`'s router has a route that could
list or reveal a room (`main.go:185-213`), and a request path other than `/`
is a 404 with no SPA fallback (`main.go:309-320`).

A room id minted by this build is *rooted*: a 100-bit identity fingerprint in
five base32 groups, a dash, then the name (`client/src/state/util.ts:9-27`,
`gate.ts:118-126`). The fingerprint roots the signed role claim (§7.5 below).

### The passphrase never leaves the page

The passphrase the lobby takes is turned into a SPAKE2 scalar in the page
(`gate.ts:1121-1131`) or in a worker (`roomkey.ts:1-40`), and the scalar is
kept in `state.w` (`room.ts:240-247`). The join frame carries the room and,
when the page is making the room, the kind — and nothing else
(`signaling.ts:102`, `peer.go:118-140`). Each pair then proves the scalar with
SPAKE2 frames that travel sealed on that pair (§7.3). A wrong passphrase costs
one failed handshake, not a server error (`handshake.ts:241-266`,
`README.md:236-240`).

The README's signalling table still lists `join` as carrying a `mode` field and
says a `pass` field "from an old client is ignored" (`README.md:361-364`); the
code's `clientMsg` has no `pass` field at all (`peer.go:118-148`), so an old
value is dropped by JSON decoding before any check. That is a documentation
lag, not a behaviour.

### Sealed pairwise channels over a blind relay

Every pair runs a hybrid X25519 + ML-KEM-768 agreement to derive four keys —
media send, media receive, chat send, chat receive — plus a short code
(`internal/pq/pq.go:1-40`, `docs/E2E.md:33-49`). The per-pair identity is an
Ed25519 key that never rides in the broadcast bundle; it crosses under an
X25519 "curtain" derived from the two per-call halves (`curtain.ts:1-40`,
`handshake.ts:36-101`). Media frames are sealed in a worker through
`RTCRtpScriptTransform`, with a 29-byte overhead per frame
(`static/e2e-transform.js:11-24`). Everything the relay forwards is an opaque
base64 blob limited to 96 KiB (`peer.go:117-148`, `signaling.go:20-26`).

The server therefore sees: which IP opens which socket, when a socket joins
and leaves, how many are in a room, the room id on the `join` frame, the room's
kind, an opaque peer id (12 hex, minted server-side at `hub.go:162-169`), the
frame sizes, and the metadata of a TURN allocation. It does not see names,
chat, files, position, media, or a codec list — see §4 for the table.

---

## 2. The repo at a glance

| Path | Owns | Entry point |
| --- | --- | --- |
| `main.go` | HTTP surface, asset archive, CSP, startup/shutdown | `main()` at `main.go:71` |
| `hub.go` | Room registry, admission record, idle sweep | `newHub` `hub.go:274` |
| `signaling.go` | The WebSocket, frame routing, relay budget | `handleWS` `signaling.go:205` |
| `peer.go` | One socket: queues, limits, wire structs | `newPeer` `peer.go:37` |
| `ice.go` | Embedded TURN/STUN, credential minting | `startTURN` `ice.go:87` |
| `config.go` | Flags and their environment variables | `loadConfig` `config.go:98` |
| `vosk.go`, `omni.go` | Optional transcription model routes | `voskHandler` `vosk.go:125`, `omniHandler` `omni.go:229` |
| `internal/pq` | Hybrid handshake, sealing, identity, SPAKE2 calls | `pq.go` |
| `internal/spake2` | SPAKE2 over P-256 | `spake2.go` |
| `cmd/pqwasm` | The wasm JSON API (`gen`, `initiate`, `seal`, `spake*`) | `main()` `cmd/pqwasm/main.go:20` |
| `cmd/pack` | Tars `static/` into `packed/static.tgz` | `main()` `cmd/pack/main.go:47` |
| `cmd/selftest` | End-to-end Go suite against a live server | `main()` `cmd/selftest/main.go:1257` |
| `cmd/credgen`, `icecheck`, `pqprobe`, `relaydiag`, `goskipcount` | Operator/developer probes | each `cmd/*/main.go` |
| `static/` | What gets served: `index.html`, `app.js`, wasm, workers, `world/` | `index.html:479` loads `/app.js` |
| `client/src/` | The TypeScript page | `base/boot.ts` |
| `client/tools/` | Node test suite (97 `*-test.mjs` scripts) | `client/tools/run-tests.mjs` |
| `tools/` | Browser (Playwright) suites (28 `*-e2e.js`), helper scripts | `tools/*-e2e.js` |
| `docs/` | Protocol, world contract, e2e design, nav/UI inventories | `docs/` |
| `deploy/` | Deployment manifest | `deploy/` |
| `build.sh`, `Makefile` | The one build sequence | `build.sh:1-211` |

`packed/` holds a README committed to git (`packed/README`); `packed/static.tgz`
is generated and ignored (`main.go:28-57`, `.gitignore:23`, `build.sh:1-20`). In
this working tree it is present because the build ran; a fresh clone has only
the README.

### The build chain

`build.sh` has four artifact stages and one binary stage (`build.sh:184-205`):

| Stage | Produces | How |
| --- | --- | --- |
| `client` | `static/app.js` | `node client/build.mjs` → esbuild, one IIFE from `src/base/boot.ts` (`build.mjs:14-24`) |
| `wasm` | `static/pq.wasm` | `GOOS=js GOARCH=wasm go build ./cmd/pqwasm` (`build.sh:102-106`) |
| `fe` | `static/fe.wasm`, `static/fe.q8`, `static/fe.tier` | wasi-sdk clang builds the packing filter; `tools/fe-check.mjs` and `tools/fe-gain.mjs` prove it before packing (`build.sh:108-152`) |
| `pack` | `packed/static.tgz` | `go run ./cmd/pack` tars `static/` with sorted names and no timestamps (`build.sh:154-169`, `cmd/pack/main.go:47-70`) |
| `binaries` | `bin/stanze`, `bin/selftest` | `go build` with `-X main.commitID` (`build.sh:171-182`) |

`static/` becomes the archive: `cmd/pack` walks the directory, writes one gzip
member per file, and skips `fe.tier` (`cmd/pack/main.go:38-45`). At start the
server embeds `packed/` with `//go:embed packed` (`main.go:50-51`), refuses to
run without the archive unless `-static-dir` is set (`main.go:86-89`), unpacks
the tar into a `map[string][]byte` (`main.go:470-503`), and serves from an
`asset` table that carries an ETag and a lazily built gzip copy
(`main.go:215-306`).

---

## 3. The page's lifecycle, end to end

The bundle has one entry file. `boot.ts` defines `window.e2eApp` at module
load (`boot.ts:135`) — the test hook, described in §9 — then runs `init()` at
the bottom (`boot.ts:1186-1202`). `init` does exactly this, in order
(`boot.ts:1186-1200`):

1. `wirePage()` fills every seam slot in `hooks.ts` from `wire.ts:36-60`.
2. `restorePrefs()` reads stored choices and the room link (`boot.ts:501-578`).
3. `wireJoinCard()` attaches the join form and the chat/file handlers
   (`boot.ts:583-675`).
4. `wireSwitches`, `wirePanels`, `wireStage`, `wireCallBar` attach the rest of
   the DOM, then `refreshDevices()`.

Everything after this is event-driven.

### 3.1 Join: form submit → `enterRoom`

The submit handler (`boot.ts:589-628`) is the first step a user triggers:

- `ensurePlayback()` runs before any `await`, because Chrome ties an audio
  context to the click (`boot.ts:594`).
- `paintLinkMode()` reads the fragment; a link that names a kind locks the
  lobby's pick (`boot.ts:483-499`).
- The room is `normalizeRoom(field) || suggestRoom() || newRoomID()`
  (`boot.ts:605-607`). An empty field means "make a room"; a typed name means
  "make it" unless this browser has been in it (`room.ts:95-99`).
- `roomModeFor(named, pick, been)` decides whether a kind is sent
  (`room.ts:106-109`). Only a join that *makes* a room carries one.
- `enterRoom(room, pass, '', mode)` (`boot.ts:622`).
- Only an empty field makes this page the room's root (`boot.ts:628`,
  `adoptThisRoot` at `boot.ts:437-455`).

### 3.2 `enterRoom`: the waits

`enterRoom` (`room.ts:179-343`) is a sequence of awaited steps, each of which
is a condition the next depends on:

1. **Guard.** `own.entering || state.ws` returns immediately; a second submit
   cannot start a second join (`room.ts:183`).
2. **State reset.** `roomModeReset()`, `requestRoomMode(mode)`,
   `noteRoomMaking(room, mode)` (`room.ts:188-194`); fields of `state` are
   written from the form (`room.ts:195-215`).
3. **The wasm module.** `await ensureReady()` (`room.ts:225`). A failure keeps
   the page in the lobby with a sentence and no fallback to an unsealed room
   (`room.ts:226-235`).
4. **The room key.** `await deriveRoomW(pass, room)` into `state.w`, falling
   back to the synchronous `roomW` (`room.ts:240-247`). `deriveRoomW` is
   `roomkey.ts`'s `RoomKey.derive` (`handshake.ts:1343-1349`), which runs
   Argon2id in a worker with newest-wins semantics (`roomkey.ts:22-40`).
5. **The gate value.** `state.gate = { v: pass, n: 0 }` (`room.ts:249`).
6. **The root.** If the room id carries no fingerprint, `roomRoot(room)` looks
   for a locally recorded one (`room.ts:256-267`).
7. **Bans and budget.** `await banLoad()` and `await passBudgetLoad(room)`
   (`room.ts:269-273`): a banned key meets the list at the first knock, and a
   reload resumes its passphrase-attempt budget instead of restarting it.
8. **The identity.** `startSealedWorker()` (`frame.ts:11`), then
   `pqModule().gen()` gives the per-call X25519 and ML-KEM halves into
   `state.identity`; a fresh 16-byte session id goes to `state.sid`
   (`room.ts:274-278`).
9. **Sealing capability.** `sealingAvailable()` false means no media is sent
   at all (`room.ts:280-284`, `sealed.ts:275-284`).
10. **The stage.** The lobby hides, the stage shows, the chat log restores,
    the fragment is written, the clock starts (`room.ts:288-299`).
11. **Devices.** `prepareLocal()` then `await requestLocal()` (`room.ts:301`,
    `room.ts:305-312`). A failed device request is not a failed join.
12. **The socket.** `up.signaling.connectWS()` (`room.ts:317`) — `connectWS`
    at `signaling.ts:67`.
13. **The world.** `worldEnter(room, worldStart, '', true)` runs *beside* the
    mesh and is not awaited for the join (`room.ts:326`).

### 3.3 Socket open → `join`

`connectWS` closes any old socket, opens `wsURL()` (`menu.ts:356-359`), and
sends the join on open (`signaling.ts:102`):

```
send({ t: 'join', room: state.room, mode: roomJoinMode() })
```

`roomJoinMode()` (`room.ts:170-172`) is the mode the page is making, or the
empty string for a room that exists. The server's `routeFrame`
(`signaling.go:410-431`) sees no room on the peer and calls `joinFirst`
(`signaling.go:434-449`), which refuses any non-`join` frame with
`unavailable` and closes the socket. `handleJoin` (`signaling.go:918-967`)
calls `hub.joinMode` (`hub.go:324-402`); a refusal is one `unavailable` for
every cause — malformed id, full room, room cap, address share
(`signaling.go:920-925`).

### 3.4 `joined` → the room's own answers

The server queues `joined` with `self`, `mode`, and this page's `admit` seat
(`signaling.go:940`). Then, for every existing peer, it sends a held seat if
the page is held, *before* the `peer-joined` knock (`signaling.go:950-961`).
The client's `handle` switch (`signaling.ts:136-283`) does:

- **`joined`** (`signaling.ts:166-246`): writes `state.self`, calls
  `adoptRoomMode(msg.mode)` (the only writer of the room kind,
  `roommode.ts:118-122`), resets the admission record, applies the seat
  (`applySeat` at `gate.ts:728-774`), marks the room as one this browser has
  been in, and starts the identity/claim machinery. It then calls
  `curtainReady()`; a browser without X25519 leaves with a sentence instead of
  joining a split room (`signaling.ts:232-240`).
- **`peer-joined`** (`signaling.ts:248-260`): `ensurePeer(id)`, then
  `sealedSendPub(peer)` — the per-call bundle, one per pair.
- **`peer-left`** (`signaling.ts:262-269`): `dropPeer`, drop the admin entry,
  `resealOnLeave`.
- **`admit`** (`signaling.ts:271-278`): `applySeat`; the server is the only
  writer of the admission record.
- **`enc`** (`signaling.ts:280-283`): `sealedHandleOpaque(from, b)`.

There is deliberately no roster branch: the `joined` frame carries no peer
list (`signaling.ts:205-221`). Discovery is one broadcast key bundle and one
answer per pair.

### 3.5 The sealed handshake, step by step

The pair state machine lives in `handshake.ts`. In the order the frames occur:

```
pub     broadcast bundle {x, m, sid}            sealedSendPub        handshake.ts:109-126
idv     identity sealed under the curtain       sealedSendIdentity   handshake.ts:131-158
hello   epk, ct, sid, signature                 sealedInitiate       handshake.ts:561-578
ok      confirmation tag + signature            sealedSendOk         handshake.ts:551-559
spake   SPAKE2 start                            sealedStartPass      handshake.ts:826-844
spakeok SPAKE2 confirmation                     sealedOnPassFrame    handshake.ts:861-896
```

`sid` is the session id of the call; a frame from another session is dropped
rather than treated as an attack (`handshake.ts:612-620`).

When the `pub` bundle arrives (`sealedOnPub`, `handshake.ts:352-381`), the page
answers with its own bundle if it has not for that call, then sends its
identity under the curtain. A bundle that carries an `id` is a page from the
pre-#226 shape and is refused (`handshake.ts:368-374`). `sealedOnIdentity`
opens the curtain frame, checks `sid`, stores `peer.pub.id`, and calls
`sealedMaybeInitiate` (`handshake.ts:160-187`).

`sealedMaybeInitiate` (`handshake.ts:189-198`) starts the handshake only on the
lower peer id. `sealedInitiate` (`handshake.ts:561-578`) runs `pq.initiate`,
signs the transcript with the long-term key, stores the held keys, and sends
`hello` and its own `ok` back to back. `sealedRespond`
(`handshake.ts:580-610`) answers a `hello` only when the ids say it is the
responder, and holds keys the same way. The `ok` is checked by `sealedOnProof`
(`handshake.ts:612-682`): the module verifies the signature and the
confirmation tag together (`sealedProve` at `handshake.ts:503-512`), then the
pin state, the kicked set and the ban list are read. Only after all of that are
the keys installed in the worker (`sealedInstallKeys` at `handshake.ts:474-501`).

States a pair moves through, in the field names that carry them:

| Field | Set by | Meaning |
| --- | --- | --- |
| `peer.pub` | `sealedOnPub` | a bundle is known, no keys yet |
| `peer.keys` | `sealedHoldKeys` | agreement done, keys held out of the worker |
| `peer.confirmed` | `sealedOnProof` | the peer proved its signature |
| `peer.keysInstalled` | `sealedInstallKeys` | the worker accepted the keys |
| `peer.pass` / `pass.done` | `sealedStartPass` / `sealedPassDone` | the passphrase exchange is running/finished |
| `peer.ready` | `sealedSetE2E` | the string painted on the tile |
| `peer.proven` | `sealedProved` | the identity proved, before the passphrase |

The passphrase exchange (`handshake.ts:810-915`) is gated by a per-pair budget
of 3 tries and a per-page budget of 24, stored across reloads
(`handshake.ts:692-779`). When both `spake` and `spakeok` have agreed,
`sealedPassDone` (`handshake.ts:907-950`) announces the name and the flags,
asks for the gate and the claim, and — the first moment an id is worth naming —
asks the server for the relay credential (`askRelay` at `handshake.ts:415-423`).

### 3.6 Media

Media is built only after the proof. `preparePeer` (`devices.ts:548-575`)
returns early and sets `prepareHeld` if the pair has no completed passphrase;
`sealedPassDone` calls it once the pair is usable. Each transceiver gets two
`RTCRtpScriptTransform`s, one send and one receive (`devices.ts:563-573`);
without a transform no track is attached at all (`devices.ts:570-573`).
`attach` (`devices.ts:516-546`) is the one place a track reaches a sender, and
it asks the routing rule (§6.5) before it attaches.

Negotiation is sealed too: `onnegotiationneeded` sends the offer as
`sealedSendSdp` (`peers.ts:150-160`, `sealed.ts:660-663`), candidates go as
`sealedSendCand` (`peers.ts:162-166`), and perfect negotiation handles
collisions (`peers.ts:291-355`). Candidates that arrive before a description
are queued up to 100 (`peers.ts:355-375`).

### 3.7 The world and the door

The world is loaded beside the mesh (`room.ts:318`). `worldEnter`
(`roomworld.ts:380-625`) waits for the room's kind (`roomModeSettled` at
`roommode.ts:129-138`), then loads the map (`loadWorld` at `map.ts:1343`),
builds the view, and starts the loop (`roomworld.ts:758-776`). A door inside a
room is a map change and nothing more: `door` (`roomworld.ts:898-930`) →
`movePart` (`roomworld.ts:962-991`) → `worldLeave(true)` plus a fresh
`worldEnter(..., part, false)`. §6 is the detailed path.

### 3.8 Leave

`leave(message)` (`room.ts:346`) sets `state.leaving`, cancels reconnect,
closes the socket with `onclose` detached, and tears the room down. On the
server the close runs `socketClosed` (`signaling.go:307-324`): the slot is
released, the peer leaves the hub, the relay account settles, and a
`peer-left` goes to whoever is left. A room whose last peer leaves is dropped
immediately (`hub.go:505-528`).

### The room state machine (`roommode.ts`)

`roommode.ts` is deliberately small and touches no DOM
(`roommode.ts:1-20`). Its states are the pair `(mode, wanted)` plus the
`settled` flag:

```
start:        mode=world, wanted=null, settled=false
request(v):   wanted = legal(v) ? v : null; mode = wanted ?? world
adopt(v):     mode = legal(v) ? v : world; wanted = null; settled = true
reset():      mode=world, wanted=null, settled=false
settled():    resolves now if settled, else on adopt or after 8000 ms
```

`ROOM_MODE_WAIT` is 8 s (`roommode.ts:70`): a socket that never answers must
not hold the map forever. `roomModeSettled` is what `worldEnter` awaits, so a
call room never flashes a map (`roomworld.ts:381-386`).

---

## 4. The wire protocol

One JSON object per WebSocket text frame. Client to server:

| Kind | Fields | Sent by | Handled at | Server does |
| --- | --- | --- | --- | --- |
| `join` | `room`, `mode?` | `connectWS` (`signaling.ts:102`) | `joinFirst` → `handleJoin` (`signaling.go:434`, `:918`) | validates, creates/seats the room, replies `joined` + knocks |
| `enc` | `to?`, `b` | `sealedSendOpaque` (`sealed.ts:286-288`), `sealedSendPub` broadcast (`handshake.ts:124`) | `routeRoomFrame` → `handleEnc` (`signaling.go:464`, `:571`) | checks `b` is a JSON string ≤ 96 KiB, charges the room budget, forwards verbatim |
| `ice` | `to` | `askRelay` (`handshake.ts:415-423`) | `handleIce` (`signaling.go:521-547`) | mints one TURN credential per connection for a named live pair |
| `admit` | `to` | `askAdmit` (`gate.ts:810-815`) | `routeRoomFrame` → `handleAdmit` (`signaling.go:473`, `:685`) | the hub decides, fans one `admit` frame per moved seat |
| `hold` | `action:"hold"`, `on` | `askHold` (`gate.ts:821-825`) | `routeRoomFrame` → `handleHold` (`signaling.go:479`, `:718`) | the hub moves the switch, fans the moved seats |
| `ping` | – | (none today) | `routeRoomFrame` (`signaling.go:488-490`) | replies `pong` |
| `leave` | – | (client closes the socket) | `routeRoomFrame` (`signaling.go:486`) | closes |
| `state`, `mod`, `offer`, `answer` | – | old clients only | `routeRoomFrame` (`signaling.go:453-472`) | `state`/`mod` dropped silently; `offer`/`answer`/clear `ice` refused `sealed-only` |

Server to client:

| Kind | Fields | Written by | Client handles |
| --- | --- | --- | --- |
| `joined` | `self`, `mode`, `admit` (no `ice`, no roster) | `handleJoin` (`signaling.go:940`) | `signaling.ts:166-246` |
| `peer-joined` | `peer.id` | `handleJoin` (`signaling.go:965-966`) | `signaling.ts:248-260` |
| `peer-left` | `from` | `socketClosed` (`signaling.go:319`) | `signaling.ts:262-269` |
| `enc` | `from`, `b` | `encFrame` (`signaling.go:893-901`) | `signaling.ts:280-283` |
| `ice` | `ice[]` | `mintFor` (`signaling.go:548-569`) | `signaling.ts:154-163` |
| `admit` | `admit{right,of,in}`, `from` | `fanOut` (`signaling.go:746-766`), join (`signaling.go:950-956`) | `signaling.ts:271-278` |
| `pong` | – | `routeRoomFrame` (`signaling.go:489`) | no branch |
| `error` | `code` | many | `signaling.ts:139-153` |

Error codes the server emits: `bad-message` (`signaling.go:418`),
`sealed-only` (`:456`, `:534`), `unavailable` (`:438`, `:919`, `:543`),
`relay-off` (`:527`, `:555`), `relay-exhausted` (`:529`), `too-big`
(`:579`), `bad-frame` (`:583`). The client has a line for every one that can
arrive at a joined page and treats `unavailable` and `sealed-only` as fatal
(`signaling.ts:29-40`, `:139-153`). `docs/PROTOCOL.md` says the `const`
migration described there did not land; that is still true: there is no
`protocol.go` and no `base/protocol.ts`, and the vocabulary is bare string
literals on both sides (`signaling.go:451-495`, `signaling.ts:136-283`). The
pins that read both live: `protocol_wire_test.go` and
`client/tools/protocol-wire-test.mjs`.

`enc` is the one server-to-client kind not written through `serverMsg`: the
relay hand-builds `{"t":"enc","from":…,"b":…}` without re-encoding the blob
(`signaling.go:893-901`).

### What the server can and cannot see

| Traffic | Reaches the relay? | Server sees |
| --- | --- | --- |
| Room id | `join` only | yes, the plaintext id |
| Room kind | `join` / `joined` | yes, `world` or `call` |
| Peer id | all frames | yes, 12 hex minted at `hub.go:162` |
| Name, chat, flags, file offer | inside `enc` | only the sealed blob and its length |
| SDP, ICE candidates | inside `enc` | nothing (no codec, fingerprint or address) |
| Position frames | pair data channel | nothing at all, not even length (`README.md:330-340`, `positions.ts:1-10`) |
| Media | pair DTLS/SRTP (TURN only as fallback) | ciphertext, timing and approximate size |
| Relay credential | `ice` | the tag and the target peer id |
| Admission decisions | `admit` / `hold` | plaintext, by design (`hub.go:606-628`) |

A frame's padded size is observable: sealed application frames are rounded to
128, 512, 2048 or 8192 bytes or a multiple of 8192 (`sealed.ts:498-515`), so
the relay sees two size classes, short and long, and not the kind within a
class (`README.md:316-329`).

---

## 5. The client module map

The page has a strict layering: a module below asks a slot in `hooks.ts`
(`hooks.ts:1-20`), and `wire.ts` is the only file that fills those slots
(`wire.ts:1-16`). That is why the import graph points one way. Grouped by
layer:

### state — the page's own facts

| Module | Owns | Others use |
| --- | --- | --- |
| `state/state.ts` | The single `state` object: socket, room, peers, media, seals, counters | everything; see §10 |
| `state/config.ts` | Constant tables: `ROOM_RE`, `PEER_ID`, `B32`, quality/perf steps, looks, masks | `util.ts`, `map.ts`, `menu.ts`, `handshake.ts` |
| `state/hooks.ts` | The `up` seam object | every module that calls upwards |
| `state/sealed.ts` | Base64, opaque encode/decode, AAD builders, the sealed write/broadcast, `reachable`/`proved`/`eligible` | `handshake.ts`, `positions.ts`, `gate.ts`, `files.ts` |
| `state/positions.ts` | Position frames, the 1€ filter, the remote table | `roomworld.ts`, `presence.ts`, `files.ts` |
| `state/identity.ts` | The Ed25519 identity, pins, fingerprints | `handshake.ts`, `boot.ts`, `host.ts` |
| `state/pinlist.ts`, `p2p/banlist.ts`, `p2p/bans.ts` | The pin and ban rules and storage | `identity.ts`, `handshake.ts` |
| `state/prefs.ts` | Everything kept between loads, under `rooms.` | `boot.ts`, `keys.ts`, `status.ts` |
| `state/metrics.ts` | The flat `counters` object | `sealed.ts`, `files.ts`, `handshake.ts` |
| `state/status.ts` | The availability word and its clock | `roomworld.ts`, `presence.ts` |
| `state/chatstore.ts` | This browser's bounded copy of a room log | `chat.ts` |
| `state/volume.ts`, `state/sfx.ts`, `state/bounds.ts`, `state/trust.ts`, `state/dom.ts`, `state/util.ts` | Per-peer volume; sound cues; scripting bounds; trusted script URLs; typed element lookup; small helpers | spread |

### p2p — the socket and the mesh

| Module | Owns | Others use |
| --- | --- | --- |
| `p2p/signaling.ts` | The WebSocket, the frame dispatch, reconnect | `room.ts` (`connectWS`), `wire.ts` |
| `p2p/peers.ts` | `RTCPeerConnection` per peer, the data channel, negotiation | `handshake.ts`, `devices.ts`, `files.ts` |
| `p2p/handshake.ts` | The pair state machine, the passphrase exchange, relay ask | `signaling.ts`, `room.ts`, `peer.ts` callers |
| `p2p/gate.ts` | The room gate: passphrase scalar, seat record, claim, kick/mute | `handshake.ts` (most `sealedOn*`), `boot.ts` |
| `p2p/curtain.ts` | X25519 identity channel | `handshake.ts` |
| `p2p/roomkey.ts` | Argon2id off-thread | `handshake.ts` `deriveRoomW` |
| `p2p/frame.ts` | The media frame worker | `room.ts` `startSealedWorker` |
| `p2p/claimchain.ts` | The signed role chain and the walk | `gate.ts` |
| `p2p/wasm.ts` | Loading `pq.wasm` and its self test | `room.ts`, `boot.ts` |
| `p2p/audit.ts` | The wire audit: canaries must not appear | `menu.ts` `send`, `signaling.ts` |

### room — joining, the map, the call flow

| Module | Owns | Others use |
| --- | --- | --- |
| `room/room.ts` | Join, leave, the lobby's decisions | `boot.ts`, `signaling.ts` |
| `room/roommode.ts` | The room kind and its wait | `signaling.ts`, `roomworld.ts` |
| `room/roomworld.ts` | The world tick, doors, avatars, presence wiring | `boot.ts`, `files.ts`, `peers.ts` |
| `room/world.ts` | The `WorldView` canvas and the walker | `roomworld.ts` |
| `room/map.ts`, `room/mapdraw.ts` | Tiled/`.wam` loading and painting | `world.ts`, `roomworld.ts` |
| `room/presence.ts` | Media routing and the presence line | `roomworld.ts`, `peers.ts`, `devices.ts` |
| `room/files.ts` | File offers and the data channel | `peers.ts`, `room.ts`, `positions.ts` |
| `room/host.ts` | Host controls: waiting room, admit, member menus | `signaling.ts`, `tiles.ts` |
| `room/follow.ts` | Following a guest | `roomworld.ts` |

### video, audio, ui, worky

| Module | Owns |
| --- | --- |
| `video/tiles.ts` | The stage: one tile per peer, rows, spotlight |
| `video/look.ts`, `video/backdrop.ts`, `video/fawkes.ts` | The drawn camera, background, mask |
| `audio/devices.ts` | Device pickers, `preparePeer`, `attach`, the tracks |
| `audio/audio.ts` | The remote audio graph, the talking light, noise suppression |
| `audio/screen.ts`, `audio/media.ts` | Screen share; camera/screen requests and ceilings |
| `audio/asr.ts`, `audio/water.ts`, `audio/clock.ts`, `audio/keys.ts` | Transcription; hydration meter; call clock; walk keys |
| `ui/chat.ts`, `ui/flags.ts`, `ui/floor.ts`, `ui/menu.ts`, `ui/stats.ts`, `ui/whisper.ts`, `ui/host.ts` (room) | The log; toolbar flags; the hand queue; the menu; stats; the whisper; host panel |
| `worky/*` | The map-script contract: zones, path, proximity, megaphone, parts, the `WA.*` APIs, the sandboxed host |
| `base/boot.ts`, `base/wire.ts` | The entry and the one place modules are joined |

### The seam

A module that needs a higher layer calls `up.<name>.<slot>()`; it never
imports upwards. `wire.ts:36-100` fills these slots once. `roomworld.ts` is a
good example: it calls `up.host.admitPeer`, `up.peers.*`, `up.signaling.*`
without importing any of them.

---

## 6. The world / map path

This is the hardest path in the codebase. It has five stages: load, geometry,
view, tick, draw.

### 6.1 Load: `.tmj` / `.wam` → `World`

`worldEnter` (`roomworld.ts:380`) calls `loadWorld(room, signal, part)`
(`map.ts:1343`). The loader checks `ROOM_RE` and a part name before any fetch
(`map.ts:1344-1347`), then `pickMap` chooses exactly one file
(`map.ts:915-938`), in this order:

1. a door's `part` → `/world/maps/<part>.tmj` (`part.ts:73-76`);
2. the room's own world `/world/worlds/<room>.wam` and the map it names
   (`map.ts:873-903`);
3. `mapPath(room)`: a shipped map for the named fixtures, else
   `/world/maps/<room>.json` (`map.ts:701-707`);
4. the default office (`map.ts:930-933`).

A `.wam` is recognised by `mapUrl` + `areas` and has its areas turned into
zones (`map.ts:729-760`). The map is then read into a `World`
(`map.ts:66-124`): layers are walked (`walkLayers`), zones are loaded from the
map, a sidecar and the `.wam` (`loadZones` at `map.ts:970`), tilesets and the
atlas are loaded, every layer is pre-painted into a canvas per scroll factor
(`loadWorld` at `map.ts:1371-1416`), and the two grids are built:
`blocked` (collision) and `nav` (`navGrid` at `map.ts:1262-1305`). The
returned object exposes `collision`, `zoneAt`, `startPoint`, `map`, `cols`,
`rows`, `repaint` and `script`.

The `.wam` and map fetches never leave `/world/` (`map.ts:633-688`,
`map.ts:866-875`); a bad name is a room with no world, not a fetch of another
host.

### 6.2 Geometry: `map.ts` → `World` fields

`map.ts` is a loader, not a drawer (`map.ts:1-10`). It owns:

- **Tiles and layers.** `TILE = 32` (`map.ts:31`); each layer lands in a paint
  canvas with scroll factors (`map.ts:58-64`, `map.ts:1385-1400`).
- **Collision.** `bodyBlocked` tests a 20×16 foot box (`map.ts:31-40`,
  `map.ts:1475`), so a wall stops a foot and not a head.
- **Zones.** `zones.ts` turns rectangles into `Zone`s; a zone with an
  `exitUrl` is a door, a `kind` may be `meeting`, `silent`, `desk`, `speaker`,
  `audience` (`map.ts:493-520`, `zones.ts`).
- **Nav.** `navGrid` marks each cell free/blocked and its cost kind
  (`map.ts:1262-1305`), and `path.ts` plans on it.

`world.ts` does not own geometry; it re-exports the loader's surface and owns
the character sheets, the walker, the view and the drawing (`world.ts:1-12`,
`world.ts:36-68`).

### 6.3 View: `world.ts` → `WorldView`

`worldEnter` builds `new WorldView(canvas, world)` (`world.ts:583`). The view
owns a `Map<string, Avatar>`, the camera (`camX`, `camY`, pan), the zoom, the
key handling and a single `requestAnimationFrame` loop (`world.ts:583-700`).
It draws the pre-painted layers, then avatars sorted by their foot line
(`world.ts:1134-1288`). A hidden tab draws no frame at all
(`world.ts:580-582`).

The local guest is an avatar with `local: true` and a `walker` field
(`roomworld.ts:446-458`); remotes are avatars added by `syncAvatars`
(`roomworld.ts:1428`).

### 6.4 The loop: `startLoop` → `sendPos` → `syncPeers` → `step`

`startLoop` (`roomworld.ts:758-776`) runs one callback per animation frame:

```
run():
  sendPos(performance.now())     // position cadence, roomworld.ts:783
  playerToScript()               // script's view of own guest
  syncPeers()                    // draw remote avatars, roomworld.ts:1400
  if now - lastJudgeAt >= JUDGE_DELAY: step()   // 5 Hz, roomworld.ts:1247
  requestAnimationFrame(run)
```

**`sendPos`** (`roomworld.ts:783-815`) asks `shouldSend` for a frame: an edge
always sends; walking sends every 30 ms, standing still every 1000 ms
(`positions.ts:38-39`, `positions.ts:400-402`). The frame is built by
`posFrame` (`positions.ts:358-375`), which clamps `x`/`y` to 65535, the sheet
to 63, the status to a byte, and includes the part only when it is not the
base map (`roomworld.ts:820-823`).

**`posSend`** (`positions.ts:429-480`) sends one frame per reachable pair over
that pair's data channel: it asks `reachable`, opens a seal per pair, and
sends `{"t":"pos","s":blob}`. Each frame carries its own counter in the
plaintext and the AAD (`positions.ts:445-449`). A batch goes through
`sealBatch` in one crossing.

**`syncPeers`** (`roomworld.ts:1400-1407`) calls `herePoints()` — the remote
places of *this map*, with guests on other parts removed (`roomworld.ts:1381-1398`)
— then `syncAvatars` (`roomworld.ts:1428-1533`), which adds, moves, renames and
removes avatars and answers whether anything changed, so `view.mark()` is a
real dirty bit.

**`step`** (`roomworld.ts:1247-1276`) is the 5 Hz judgement. In order:
`syncOwn`, `tickHold`, `tickFollow`, `tickZones` (doors, page zones, script
zones), `judgePairs`, `stageOf`, `proxNote`, `tellTalks`, `paintNear`,
`syncNpcs`, `paintTick`. `judgePairs` (`roomworld.ts:1158-1183`) builds the
guest list from exact places, calls `Proximity.build`, and `route` turns media
routing on and off.

### 6.5 From a remote frame to pixels

The chain for a guest at another machine:

```
remote posSend
  → data channel {"t":"pos","s":blob}
  → files.ts:804  fileOnFrame → posOnMessage(peer, frame)
  → positions.ts:514 posOnMessage
      reachable? → open with the next/last/zero counter → bounds → replay?
      → posRemember: remotes.set(id, {x,y,part,...})
  → worldOnPos(peer)                       roomworld.ts:1355
  → next animation frame: syncPeers → herePoints → syncAvatars
  → view.avatars.get(id) updated → view.mark()
  → WorldView.draw() paints the sprite at the interpolated place
```

`posOnMessage` (`positions.ts:514-535`) is defensive at every field: the place
is bounded to `POS_MAX_POINT`, an unknown facing or sheet becomes zero
(`positions.ts:577-599`), and a counter that is not news is a replay
(`positions.ts:568-570`). The drawing place comes from `posAt`
(`positions.ts:277`), which steps the 1€ filter (`positions.ts:54-108`).

The part comparison is the rule that keeps a guest out of a wall: a frame that
names another map is remembered but not drawn here (`part.ts:219-225`,
`roomworld.ts:1368-1371`, `roomworld.ts:1381-1398`). The row for that guest
says `in <part>` instead (`part.ts:230-234`, `roomworld.ts:1344-1349`).

### 6.6 Parts versus rooms

There are two kind of doors:

- **A part door** names another map of the same room. `doorTarget`
  (`part.ts:106-137`) accepts `part:<map>#<start>` and the WorkAdventure
  spelling `conference.tmj#from-office`. It returns `kind: 'part'` for both,
  and nothing else. The move is `movePart` (`roomworld.ts:962-991`): the map is
  torn down with `worldLeave(true)` (keeping `WA.state`) and rebuilt with
  `worldEnter(..., part, false)`. The socket, the pairs, the claim, the chat
  and the tracks are untouched.
- **A room door** names a room, not a map. The code path is the page's normal
  `leave` + `enterRoom`, and it exists only in the lobby/link flow, not in
  `doorTarget` (which returns `kind: 'none'` for a link that names no map,
  `part.ts:128-132`). The `door-e2e.js` suite and the README describe a door
  that carries a guest to another room; in this tree, `part.ts:94-97` says
  there is exactly one kind of destination and it is a part, and
  `PART_PREFIX`/`MAP_IN_LINK` are the only two spellings parsed. That is a
  genuine doc/code drift: `Makefile:136-138` labels `door` as "a door carries a
  guest to another room", while `part.ts:87-97` is explicit that a door never
  changes the room. The branch `audit/world-door-map` exists and carries a
  `joinedPass` change for a room door (`git show 635e919`), but it is not in
  `main`; on `main` the only move is a part move.

### 6.7 Presence and the conversation

Presence is not a wire feature: it is computed on each page from the places it
has (`presence.ts:1-11`). `judgePairs` (`roomworld.ts:1158`) calls
`Proximity.build` (`proximity.ts`), which answers the ids in the conversation.
`route` (`roomworld.ts:1311-1336`) turns that into `setRouted` calls and a
stage layout. `setRouted` (`presence.ts:121-148`) is the only place a remote
stream reaches an output and the only place `attach` is told to send a track.

`tellTalks` (`roomworld.ts:1213-1224`) sends each pair the ids this page hears,
cut to sixteen, so the presence line can show who talks to whom. A held guest's
frames are dropped before the judge sees them (`positions.ts:514-535` asks
`reachable`), which is why a guest behind the waiting room cannot map the room.

---

## 7. The sealed machinery

### 7.1 The room key `w`

`w` is the SPAKE2 scalar of the passphrase. It is derived once per join
(`room.ts:240-247`), kept in `state.w`, and never sent. It is used only by the
passphrase exchange of each pair (`handshake.ts:826-844`), and `leave` sets it
back to the empty string beside the per-call wipe (`room.ts:375-376`,
`wipeIdentity` at `handshake.ts:441-451`).

An admin can change the gate mid-call: `setGate` (`handshake.ts:1359-1364`) bumps a
counter and sends `{k:'gate', v, n}` sealed to every pair. A pair already open
keeps its keys; a guest that joins later with the old word fails the proof
(`handshake.ts:1280-1300`, `handshake.ts:1302-1329`).

### 7.2 The pair keys

`pq.initiate`/`respond` return four keys plus a short code and a confirmation
tag (`internal/pq/pq.go`, `handshake.ts:453-473`). They are held in `peer.keys`
until the identity proves, and only then installed in the worker
(`handshake.ts:453-501`). The four are:

- `sendMedia`, `recvMedia` — for `RTCRtpScriptTransform`;
- `sendChat`, `recvChat` — for every sealed application frame.

### 7.3 What is sealed

Everything that could name a person or a room fact travels inside `enc`:

| Content | Frame kind | Sealed with |
| --- | --- | --- |
| Name | `name` | chat key, `chatAAD` (`sealed.ts:239-248`) |
| Chat | `chat` | chat key |
| Flags (mic, cam, hand, screen) | `state` | chat key |
| SDP / candidates | `sdp` / `cand` | chat key |
| File offer and chunks | `file` / data channel | chat key, `fileAAD` (`sealed.ts:256-266`) |
| Position | `pos` on the data channel | chat key, file AAD (`positions.ts:445-449`) |
| Role claim | `claim` | chat key, chunked |
| Gate change | `gate` | chat key |
| Kick / mute | `kick` / `mute` | chat key |
| Waiting-room notices | `held`, `admit`, `in`, `wait` | chat key |
| Name of a map script | `evt`/`st` | chat key |
| Whisper | `side` | chat key |

The AAD is the binding: `pq-e2e v2 chat | <sorted pair> | id <low> <high> | <seq>`
(`sealed.ts:238-249`), and the file variant adds the sender, transfer id and
chunk (`sealed.ts:256-266`). A frame sealed for one pair, one identity or one
sequence cannot be opened by another.

The nonce is per frame: AES-GCM in the worker draws a fresh 12-byte IV per
frame (`static/e2e-transform.js:164-166`); application frames use the module's
seal, which carries its own nonce inside the blob. The application counter is
part of the plaintext *and* the AAD (`sealed.ts:434-461`), so a duplicate is
detectable before decryption (`handshake.ts:1027-1050`).

### 7.4 `reachable`, `announceable`, `proved`, `eligible`

These four predicates are one word apart and matter
(`sealed.ts:168-193`):

| Predicate | Definition | Used for |
| --- | --- | --- |
| `announceable` | `keys` | handshake, name, SDP, candidates, seat and door frames — everything a held guest must still hear |
| `reachable` | `keys && !waiting` | room content: chat, files, positions, talk lists |
| `proved` | `keys && pass.done` | the sealed frame the receiver acts on directly |
| `eligible` | `proved && !waiting` | room-control frames: the claim, a hand-over |

The waiting room gates room content at the dispatcher: `WAITING_OK` is the
named exception list (`handshake.ts:1124-1136`), and `sealedDispatchApp`
drops every other kind for a `peer.waiting` pair (`handshake.ts:1139-1150`).
The position channel does not pass that dispatcher, so `positions.ts` asks
`reachable` itself on both send and receive (`positions.ts:429-433`,
`positions.ts:514-535`).

### 7.5 The role claim

The role is a signed list that travels sealed and is anchored in the room id.
`claimchain.ts` walks from the seed (`n=0`) to the top step, checking each
signature against the key the step below endorsed
(`docs/E2E.md:106-146`, `gate.ts:118-126`, `claimchain.ts`). A page that holds
nothing walks the chain from its own room id's fingerprint. A room whose id
carries no root has no anchor for anybody but its creator (`README.md:126-131`).

---

## 8. The server

### 8.1 `main.go`: routing and middleware

`main()` parses config (`main.go:72`), refuses to start without the archive
when no `-static-dir` is given (`main.go:86-89`), starts the hub and the
sweeper (`main.go:110-114`), starts TURN if wanted (`main.go:122-128`), builds
the handler (`main.go:130`), and runs an `http.Server` with a 10 s header
timeout, 120 s idle and 16 KiB of headers (`main.go:136-143`). Shutdown closes
the sweeper, then every live socket, then the HTTP server (`main.go:170-176`).

`buildHandler` (`main.go:185-213`) wires exactly:

- `mux.HandleFunc("/ws", srv.handleWS)`;
- `"/"` → `pageHandler`, which 404s anything but `/` and sends `no-store`
  (`main.go:309-328`);
- every file in `assetNames()` (`main.go:597-634`);
- every folder in `folderNames()` (`main.go:592-595`) plus `openmoji`;
- `/version.txt`, `/vosk/`, `/omni/`.

Everything else is a 404 from `http.ServeMux`'s default. `securityHeaders`
(`main.go:774-850`) adds the CSP, COOP/COEP, `frame-ancestors 'none'`,
`X-Robots-Tag`, and drops `X-Frame-Options` only for `script-host.html`. The
CSP is built once (`main.go:701-757`) and mirrored as a meta tag in
`index.html:12`; `csp_test.go` pins the two together.

### 8.2 `signaling.go`: the socket

`handleWS` (`signaling.go:205-240`):

1. reads the client address (`clientAddr` at `:187`, which honors
   `X-Forwarded-For` only behind `-behind-proxy`);
2. takes a per-address join token and a socket slot (`acceptSocket` at `:242`);
   every refusal is the same 429;
3. upgrades, sets the read limit to `MaxMsgBytes` (`:270`);
4. starts the per-peer write loop (`:211`);
5. installs ping/pong handlers, each of which pushes the read deadline forward
   and touches the room (`:359-387`);
6. loops `readFrame` → `routeFrame` (`:230-238`).

`routeFrame` (`:410-431`) rate-limits per peer (`peer.go:196-220`, 120 burst /
60 per second), touches the room, decodes JSON, and dispatches: no room →
`joinFirst`; else `handleIce`, then `routeRoomFrame`.

`routeRoomFrame` (`:451-495`) is a `switch` on `m.T`. Most arms are named
no-ops for old clients; `enc`, `admit`, `hold` do work.

### 8.3 `hub.go`: rooms, admission, caps

`Hub` holds `rooms`, a bounded `kinds` cache (4096, LRU-ish by insertion order,
`hub.go:117-146`), a per-address `made` count, and the caps
(`hub.go:241-289`). `joinMode` (`:324-402`) validates the id and mode, takes the
lock, refuses a new room past `roomLimit()` (80% of `maxRooms`, `hub.go:18`,
`hub.go:290-294`), refuses an address past `roomShare = 4` (`hub.go:25`,
`:347`), refuses a full room, mints a peer id, seats the peer, and records the
kind.

The admission record is `room.seats` in join order (`hub.go:189-238`). The
first peer takes `admitRight` (`seatLocked` at `:664-674`); the right moves to
the oldest admitted peer if the holder leaves (`admitRightLocked` at
`:641-663`). `admit` (`:777-831`) and `hold` (`:833-866`) are the two
mutations, both under the hub lock, both returning a `seatRecord` the caller
fans out.

The sweeper drops a room with no traffic for `roomIdleTimeout = 5 min`
(`hub.go:35`) every 30 s (`hub.go:39`, `:451-503`); a swept peer's socket is
closed, which runs the normal leave path.

### 8.4 `peer.go`

`Peer` owns the id, the room pointer, a 64-slot send queue (`peer.go:37-50`),
a `tokenBucket(120, 60)` (`peer.go:41-50`), a write mutex and an `iceMinted`
flag. `enqueue` never blocks; a full queue drops the frame, and the slow
receiver is closed by its read deadline instead of the sender
(`peer.go:54-65`). `writeNow` is the direct write used for terminal errors
(`peer.go:76-82`).

### 8.5 `ice.go`: TURN

`iceServersFor` (`ice.go:27-54`) builds the list: the configured STUN URLs and,
if TURN is on, one `turn:` URL per transport with a fresh TURN REST credential
(`turn.GenerateLongTermTURNRESTCredentials`, HMAC with the shared secret,
`:38-42`). `startTURN` (`:87-160`) binds one UDP port that serves both STUN and
TURN (`stunMux` at `:285-300`), an optional TCP listener, a port-range relay
generator, `LongTermTURNRESTAuthHandler`, a per-credential allocation quota
(`relayGrants`, `:180-278`; the ceiling is `maxPeers-1`), and an event handler
that keeps the count honest. The relay never terminates media; it forwards UDP
packets it cannot read.

### 8.6 The static, vosk and omni handlers

- **Static.** `assetTable` (`main.go:215-225`) wraps each file; `warmGzip`
  compresses in the background (`main.go:227-238`); `writeAsset`
  (`main.go:276-306`) serves the plain or gzipped copy with an ETag and a 304
  path.
- **Vosk.** `voskHandler` (`vosk.go:125-196`) serves `/vosk/vosk.js` and
  `/vosk/model-<lang>.tar.gz`, listing the models as JSON at `/vosk/models`
  (`vosk.go:47-79`). Without `-vosk-dir` every route is 404.
- **Omni.** `omniHandler` (`omni.go:229-297`) serves the sherpa-onnx bundle and
  one multilingual model, with a stamp so a model change busts the cache
  (`omni.go:104-147`). Without `-omni-dir` every route is 404.

### 8.7 `cmd/selftest`

`cmd/selftest` (`cmd/selftest/main.go:1-10`) is a Go client of the running
server: it checks the HTTP routes, the room errors, the relay, oversized
messages, and connects two real `pion/webrtc` peers both directly and through
the embedded TURN (`README.md:400-420`). It prints `PASS`/`FAIL` per check and
a final count.

### 8.8 What is in memory and what a restart does

Everything about a room is in memory: the rooms map, the seats, the admission
right, the kind cache, the per-address room count, the relay budgets and the
sockets (`hub.go:241-289`, `signaling.go:63-121`). There is no database and no
file. A restart therefore empties every room and every seat; a browser
reconnects on its own and joins the room as a new peer id with a fresh identity
session (`signaling.ts:51-64`, `signaling.ts:166-246`). The only things that
survive are in the browser: the long-term identity, the pins, the bans, the
passphrase-attempt budget and the last room/name (`state/prefs.ts`,
`state/identity.ts`). A room id is reusable, but a restart makes it a new room
on the server while the client's pins for that name remain
(`README.md:52-68`).

---

## 9. The two test suites

They are different tools for different questions.

### 9.1 `client/tools/*-test.mjs` — node, real modules

There are 97 `*-test.mjs` scripts in `client/tools/`. Each is run as its own
child process by `client/tools/run-tests.mjs` (`run-tests.mjs:1-45`), which
reads `scripts["test:list"]` from `client/package.json`, splits it on `&&`,
runs every part, does not stop at the first failure, prints the tail of a
failed part, and kills a hung part after `RUN_TESTS_TIMEOUT` seconds (default
300) (`run-tests.mjs:83-175`). `npm --prefix client test` runs it; a filter
narrows it (`npm --prefix client test -- walk`).

A script reaches internals in one of two ways:

- **Bundle a module with esbuild** and import the result. This is how
  `world-test.mjs` loads `map.ts` (`world-test.mjs:132-140`), how
  `dirty-test.mjs` bundles `roomworld.ts` and calls `syncAvatars` from it (`dirty-test.mjs:167-206`), and how
  `pair-harness.mjs` loads the whole handshake pair (`pair-harness.mjs:1-30`).
- **Stub the DOM and the browser APIs** enough for the module's module-level
  reads, then call the real function. `pair-harness.mjs` builds a fake node,
  a fake peer connection and a fake sealed module (`pair-harness.mjs:1-120`).

The `*_SRC` / `PAIR_SRC` trick: a test that bundles the sources from
`client/src` can point at another tree with an environment variable, so the
same test can be run against the code *before* a change and shown to fail on
it. The variables in the tree are `PAIR_SRC` (`pair-harness.mjs:23-27`),
`ROOM_SRC` (`room-frame-test.mjs:50-54`), `DIRTY_SRC`, `JOIN_SEAT_SRC`,
`MARKS_SRC`, `MESH_SRC`, `PAINT_SRC`, `ROLE_SRC`, `ROOMMODE_PATH_SRC`,
`ROOM_API_SRC`, `ROOM_KIND_SRC`, `TICK_SRC`, `VISITORS_SRC`. The pattern is
always the same: `const srcDir = process.env.X_SRC ? path.resolve(...) : path.join(clientDir,'src')`.

### 9.2 `tools/*-e2e.js` — real browsers, Playwright

There are 28 `*-e2e.js` scripts plus `smoke.js` and `shots.js` in `tools/`.
They need a running server and a `playwright-core` directory in `PW`
(`tools/join-e2e.js:1-20`). Each launches Chromium, drives the real page
(`tools/join-e2e.js:12`, `:152`), and prints one `PASS`/`FAIL` line per check
and one `RESULT:` line at the end (`tools/browser-e2e.js:774-775`,
`tools/smoke.js:255-259`). The console filter that makes the optional
transcription 404s non-fatal is `tools/expected-404.js:20-54`.

A browser test reaches internals through `window.e2eApp`, defined at
`boot.ts:135`. It exposes read-only getters (`state`, `peers()`, `identity()`,
`world()`, `status()`, `effects()`, `wire()`, `counters()`, `storageAudit`)
and a few deliberate actions (`setStatus`, `setIdle`, `setMask`, `sideOpen`,
`world.set`). `worldHook()` (`roomworld.ts:1613-1960`) is the world half of
that: `stats`, `pos`, `drawn`, `map`, `here`, `away`, `doors`, `points`,
`near`, `reason`, `presence`, `figures`, `script`, and the test-only `door`
and `set`. Nothing in `e2eApp` changes what the page decides.

### 9.3 Which suite proves what

- The node suite proves the rules that are functions of their arguments:
  routing predicates, AAD, claim walking, padding, cadence, the map loader,
  the peer state machine. It is fast and runs in CI's `quality` job
  (`README.md:455-470`).
- The browser suite proves the integration: a real join, real `RTCPeerConnection`,
  real media, the page's DOM. It needs a server, a browser and a TURN address;
  it is the `make smoke`/`sealed`/`world` family (`Makefile:99-149`).

Neither suite drives the sealed *media* cipher in a way that would catch a
wrong nonce; the in-page lab (`lab.ts`, `e2eApp.lab`) and
`tools/pq-browser-e2e.js` are the frame-level proof (`docs/E2E.md:163-180`).

### 9.4 Where the two overlap

`go test ./...` runs the Go suites: handler tests, the hub/admission tests
(`admit_room_test.go`, `admit_hold_test.go`), the wire pin
(`protocol_wire_test.go`), the harden tests (`harden_test.go`) and the bounds
pins. They are a third suite and are run separately in CI
(`.github/workflows/build.yml`). `cmd/selftest` is a fourth: a black-box Go
client against a live binary.

---

## 10. Known sharp edges

### The `state.ts` bag

`state` is one object with 74 top-level fields (`state.ts:21-104`). It is the page's
mutable globals: the socket, the peers, the media tracks, the sealed material,
the UI choices, the counters. Its comment says "one object per page"
(`state.ts:2`), and fields have moved out over time — `state.ts:74-75` notes that the call clock lives in `clock.ts`, not here. The consequence a reader will
trip on: ownership is by convention, not by type. Two modules can write the
same field, and nothing fails until a test notices. `hooks.ts` is the
compensating mechanism for *calls*; there is no equivalent for *fields*.

### `boot.ts` wiring

`boot.ts` is 1215 lines and imports from almost every module
(`boot.ts:5-130`). `init()` calls six `wire*` functions and `water.wire()` and nothing else
(`boot.ts:1186-1201`), and those functions attach every listener on the page.
A change to a listener is a change in `boot.ts`, not in the module that owns
the feature. The `e2eApp` object is defined above `init` and before any
module has run (`boot.ts:135`), so a test can read the hook even on a page that
fails to join — which is deliberate.

### `baseOn` / `partOn`

`partOn` is the map this page stands on, by the stem of its file; `baseOn` is
the map the call joined on (`roomworld.ts:112-121`). A page on its base map
sends *no* part field (`roomworld.ts:820-823`), and a receiver treats a frame
with no part as the base map (`part.ts:219-225`). The two have to stay in
step: `worldLeave` clears both (`roomworld.ts:711-715`), and a door sets
`partFrom` so the way back is shut until the guest steps out
(`roomworld.ts:981-988`). If `baseOn` is not set by the first mount, every
later part comparison is wrong, which is why `worldEnter` writes it on the join
or the first mount (`roomworld.ts:411-412`).

### The two door kinds

The comment blocks disagree with the code in the same file. `part.ts:94-97`
says there is one kind of destination, a part, and that a door never changes
the room. `roomworld.ts:885-896` says the same. But `Makefile:136-138` and
`tools/door-e2e.js` describe a door that carries a guest to another room, and
`docs/WORLD_CONTRACT.md:147-180` still speaks of "the word in the value" as
deciding whether it moves the guest "inside the room or out of it". On `main`
the parser only builds `kind: 'part'`; a room-naming door is `kind: 'none'`
and a note (`part.ts:128-132`, `part.ts:106-137`). The branch
`audit/world-door-map` contains a `joinedPass` fix for a room door
(`git show 635e919`), which is how the drift arose: the door e2e and the
Makefile target describe a behaviour the merged parser no longer has.

### `joinedPass`

`joinedPass` is a variable that exists only on `audit/world-door-map`, not on
`main`. On that branch, `enterRoom` keeps the passphrase it was handed
(`git show 635e919`, `room.ts` diff) so that a second join from a door opens
the next room with the same passphrase instead of the empty one. On `main`
there is no such variable; `room.ts` has `worldStart` for the start area only
(`room.ts:51-53`). A reader who finds `joinedPass` in a branch's commit is
reading a branch, not the merged flow.

### The presence cache that was reverted

`presence.ts:496-502` records that a signature cache over the presence line
was tried and removed: the fold runs the same walk it would skip, so it saved
"between nothing and one part in seven" at steady state and cost twice the walk
at forty guests on a rename. `tick-tail-test.mjs` now counts the reads a still
tick makes so a cache cannot return without a number. The lesson for a reader:
`paintPresence` (`presence.ts:557`) walks the line and compares each node on
every tick, and that is deliberate, not an oversight.

### `-behind-proxy`

`clientAddr` (`signaling.go:187-203`) reads the *rightmost* `X-Forwarded-For`
entry behind the flag and the socket address otherwise. Without the flag, a
client that sends its own `X-Forwarded-For` is not believed; with the flag, a
deployment that is not actually behind a single proxy lets any client choose
its rate-limit key. `README.md:280-282` says exactly this, and the code matches:
the flag is read once in `handleWS` and passed to every limit (`:187`, `:206`).

### `bad-frame` handling

`handleEnc` (`signaling.go:571-619`) refuses a payload that is not a JSON
string with `bad-frame` (`:583`). The client's line for it says the frame was
"not delivered; that link starts again" (`signaling.ts:36-38`), which is the
truth: the sender's counter was spent, the receiver's never advanced, and the
pair is out of step. The code does not restart the pair on `bad-frame`; it
prints the line (`signaling.ts:139-153`) and leaves the counters as they are.
The next frame from that pair is then a gap and restarts the pair
(`handshake.ts:1027-1050`). That is two steps for one event and is worth
knowing when reading a bug report about "a link that starts again".

### The `enc` size bound has two spellings

`encMax` is `96<<10 + 2` in the server (`signaling.go:20-26`); `ENC_MAX` is
the same number in the client (`sealed.ts:561`). Both must move together,
and there is no shared constant: a comment in each points at the other. A
change to one without the other produces a frame the relay refuses after the
page has spent a sequence number on it, which is exactly the case `sealedFits`
(`sealed.ts:597-604`) exists to prevent.

### The room kind cache is not the room

`Hub.kinds` remembers what kind a room *was* after the room itself is gone
(`hub.go:117-146`), bounded at 4096. A room re-created after an idle sweep
takes its kind from that cache, not from the join, if the join sends no mode
(`hub.go:148-160`). The cache is old-entries-out, not a lease, so a very
popular server can forget a kind and resurrect a call as a world
(`hub.go:123-147`). The code calls this out; it is a fact about the design, not
a bug to be discovered.

### `joined` and the seat ordering

The server sends a held guest's `admit` seat *before* the `peer-joined` knock
(`signaling.go:950-956`), and the client derives `peer.waiting` from that seat
(`gate.ts:728-774`). A page that joins an open room pays nothing for this. A
page that joins a shut room gets the seat first for a reason: the knock creates
the pair, and a pair created off the switch alone would read `held` while the
record says `inside`. Reordering these two lines breaks the waiting room
quietly.

---

## What this document left out, and why

- **`video/look.ts` (2661 lines) and `video/fawkes.ts` (1164)** — the drawn
  camera and the mask. They are a self-contained render pipeline; their hot
  path is a canvas and a face mesh, not the room. Read them when changing an
  effect.
- **`audio/asr.ts` (1367)** — the two transcription engines and their model
  loading. The route side is in §8.6; the engine is a browser library with
  its own worker and is not part of the room's wire.
- **`ui/stats.ts` (1057)** — the stats panel. It reads the peer connection's
  `getStats` and the counters; it owns no rule.
- **`worky/scripthost.ts` (1234)** — the sandboxed map-script frame. The
  contract (bounds, the `WA.*` surface, the message channel) is in
  `docs/WORLD_CONTRACT.md`; the file is one bridge and three APIs.
- **`audio/devices.ts` (996)** — the device picker and the track lifecycle.
  §3.6 and §6.7 name the two functions (`preparePeer`, `attach`) that matter
  to the room; the rest is UI and `getUserMedia`.
- **`cmd/pqprobe`, `cmd/relaydiag`, `cmd/icecheck`** — operator tools. They
  prove a deployment, not the code path.
- **`internal/spake2`** — the SPAKE2 implementation. The call surface is
  `spakew`/`spakestart`/`spakefinish`/`spakeverify` (`cmd/pqwasm/main.go:40-46`);
  the group arithmetic is not on any room's hot path once per exchange.
- **The exact claim format** — `docs/E2E.md:106-146` is the shape; §7.5 is
  where it is read and walked. The chunk slicing and the `fps` endorsement
  list are in `claimchain.ts` and `gate.ts:302-380`.

## Documentation drift found while reading

1. `README.md:263` says `-turn-ttl` defaults to `1h`; `config.go:115` sets
   `10*time.Minute`. The code is 10 minutes.
2. `README.md:361-364` lists a `join` `pass` field that the server ignores;
   `peer.go:118-148` has no such field, so it is dropped by JSON decoding.
3. `docs/PROTOCOL.md:1-6` describes a `const` migration that "does not land
   here"; it still has not: there is no `protocol.go` and no
   `client/src/base/protocol.ts`. The live pins are the two tests named in
   that document.
4. `docs/WORLD_CONTRACT.md:147-180` and `Makefile:136-138` describe a door
   that moves a guest "inside the room or out of it"; `part.ts:94-97` says
   there is exactly one destination, a part, and a door never changes the
   room.
5. `docs/NAV_CONTROLS.md:27-31` cites `client/src/boot.ts:946`,
   `client/src/media.ts:106` and `client/src/screen.ts:33`; the files are now
   `client/src/base/boot.ts`, `client/src/audio/media.ts` and
   `client/src/audio/screen.ts`.
6. `docs/WORLD_CONTRACT.md:23` and `:76` cite `client/src/zones.ts` and
   `client/src/megaphone.ts`; both live under `client/src/worky/`.
7. `README.md:375` gives `joined` an `ice[]` field; `handleJoin` writes
   `self`, `mode` and `admit` and no `ice` (`signaling.go:940`), and the
   relay is minted only on a named pair (`signaling.go:521-569`).
8. `docs/E2E.md:51` says the wasm module is "about 5.2 MB raw"; the built
   `static/pq.wasm` in this tree is 6,264,576 bytes (~6.0 MB).
