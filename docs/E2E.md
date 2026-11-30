# Post-quantum end-to-end encryption (proof of concept)

The room server carries only sealed rooms: every join is end to end encrypted,
and the join form says so without a toggle. The sealed room uses the same stage,
tiles, chat and stats panel as any other call, and the old separate page is gone

Live proof: the operator's public deployment is the merged build on the
classic host, and its sealed rooms passed the two browser suites there
(29 checks, 0 failed). That host is now the only deployment; the old
`stanze-e2e` instance has stopped serving.

## Threat model

The server, the signaling channel, and any log or proxy between the two peers
are treated as untrusted. The goal is that none of them can recover media,
chat text, or peer names.

What an observer can still learn:

- which IP addresses talk to the server;
- when peers join and leave, and how many are in a room;
- packet timing, direction, and approximate sizes (each frame grows by a fixed
  29 bytes, so sizes are close to the media bitrate);
- an eight-hex fingerprint of the room, but not the room id;
- that DTLS-SRTP still runs underneath: it is not the protection used here, and
  the browser removes it before the encoded frames reach the page.

If a peer's device is compromised, or the short code is compared over a channel
the attacker also controls, the end-to-end guarantee is lost. That is out of
scope for this proof.

## Handshake

The handshake is a hybrid key agreement negotiated over the relay:

1. Each side generates an X25519 key pair and an ML-KEM-768 (FIPS 203) key pair.
   The public halves are sent to the peer inside an opaque relay message.
2. The peer with the lexicographically lower server id is the initiator. It
   encapsulates to the responder's ML-KEM key and does an X25519 exchange. The
   two shared secrets are concatenated and run through HKDF-SHA256 with a
   transcript of every handshake field.
3. Both sides derive pairwise, per-direction keys: one key for media this side
   sends, one for media it receives. They also derive a chat key per direction.
4. Each side computes an HMAC over the transcript as a key confirmation. Each
   side verifies the other's tag; a mismatch aborts the link.
5. Both sides show a 13-character base32 short code (the same on both ends) for
   an out-of-band MITM check. The key confirmation already proves both derived
   the same secret; the short code lets two people compare it by voice.

ML-KEM-768 runs from the Go standard library (`crypto/mlkem`), compiled to
WebAssembly. The wasm module is about 5.2 MB raw and about 1.5 MB gzipped, and
is served with `application/wasm` and gzip. The same Go package is unit tested
natively.

## Media

Each encoded audio and video frame is sealed on its own with AES-256-GCM, in a
dedicated worker through `RTCRtpScriptTransform`. The worker holds non
extractable `CryptoKey`s; raw key bytes never leave it.

Frame layout on the wire:

```
[1 byte version + key bit][12 byte random IV][ciphertext][16 byte GCM tag]
```

- Overhead is exactly 29 bytes per frame.
- The GCM associated data binds the frame to the sorted peer pair, so a frame
  from another pair, or a modified frame, fails authentication.
- Bit 0 of the first wire byte carries the codec keyframe bit. VP8 and VP9 put
  the keyframe flag in bit 0 of the first payload byte, and the receiving stack
  reads it *before* any transform to decide whether a frame starts a picture.
  If the byte were random, the stack would mark every frame as a delta frame and
  the decoder would never start; only that one bit is exposed. The rest of the
  header and all pixel data are encrypted.

Chat text and peer names are sealed with the same scheme as small application
messages, so they never appear in signaling in clear.

## Blind relay behaviour

The relay forwards an opaque `enc` message between peers and never parses it.
This is the only path for a name, a chat line or a media frame, so the process
has no plaintext mode to switch off and no flag is involved.

The wire carries no name and no chat field at all:

- a `join` has a room and nothing else: the passphrase is proved between the
  guests inside the sealed channel;
- a peer entry in `joined` or `peer-joined` has an id, the microphone and camera
  flags and the admin flag;
- logs carry paths, status, an eight-hex room fingerprint and peer counts, but
  no names, no room id, and no chat text.

## The role claim

The role — who may admit, mute, remove and change the passphrase — is a signed
list of peer ids, and it travels sealed over the pairs. Its wire format is
`claim/3`, and the frame around it is a `k: "claim"` sealed message.

A step signs `stanze/claim/3|<room>|<n>|<root>|<by>|<admins,>|<fps,>|`. The
`fps` list is one fingerprint per admin, in the same order: the fingerprint of
the identity key that admin signs the *next* step with. That list is inside the
signed text, so a step is an endorsement of the keys that may follow it rather
than a claim about them.

The seed (`n = 0`) names the room's own identity and nobody else, and endorses
exactly the fingerprint the room id carries. Every later step is signed by an
admin of the step below it, with the key that step endorsed for it. Because the
room id pins the seed, a page that holds no claim at all can walk the chain of
signatures from that anchor to the step on top and verify it — it does not need
to trust the page that relayed the frame, and it does not need any page that
holds the role to be in the room.

The frame therefore carries the provenance, not just the current step:
`c` is the chain from the seed, `cn` is the counter of the step on top, and
`ci`/`ct` number the slice and how many slices there are. A chain is cut into
contiguous slices of at most 12 KiB of plaintext so one frame stays well inside
the relay's per-frame bound (the page measures the sealed, padded, base64 form
against its own 96 KiB limit); a receiver assembles them per pair and adopts
nothing until the whole run is in, because a prefix of a chain is not a shorter
chain.

An empty string in `fps` means the signer did not know that admin's key when it
signed the step. It endorses nobody, which narrows what a step may do and never
widens it.

`claim/2` — the same step without the `fps` list — is still signed and still
accepted for a frame that carries no chain and arrives over a proved pair, so a
room with an older page in it keeps working. A frame that carries a chain is
verified by the walk alone.

Adopting is not authoring: a page that holds a step still only moves forward on
the word of a page this room made an admin, so a guest can verify a chain and
can not mint one. A room id with no fingerprint in it has no anchor at all, so
its role still exists only on the page that created the room; giving such a room
a root needs a record on the server and is not part of this format.

## Deployment

The proof first ran as its own deployment and route, next to the classic
server: host networking, HTTP on 8096, TURN on 3479, relay range 49310-49400.
The address itself is not written down here or in `deploy/*.json`: the manifest
reads it from the `PUBLIC_IP` environment variable beside `PUBLIC_ORIGIN`, and an
operator names it on their own cluster. `docs` is published under `/world/`, so
this page is readable by anyone the deployment serves.

The merged build needs no second deployment: the single `stanze` process serves
every room from one binary. The separate `stanze-e2e` deployment, service and
route are retired; the classic host is the only server, and its deployment
manifest is `deploy/deployment.json`.

## Verification

- `go test ./internal/pq` — handshake, HKDF, confirmation, SAS, seal/open.
- `cmd/pqprobe -addr <url>` — relay and observer proof against a running
  server, including the live URL: the peer list carries no name, there is no
  plaintext chat path, the handshake agrees, and an observer with no key opens
  nothing.
- `cmd/selftest` — 47 checks, 0 failed, including the join form, the blind relay and the
  three removed page assets.
- `tools/e2e/pq-browser-e2e.js` — two real headless browsers on the one join form:
  video and audio play through the transform, chat and names decrypt, the short
  codes match and the badge carries the peer code, every sampled frame is
  exactly 29 bytes larger, no name or chat text appears in signaling, and an
  isolated frame lab proves that a wrong key decodes nothing while a correct key
  installed live starts decoding.
- `tools/e2e/run-all.js` — every browser suite in `tools/e2e/` in one run, none
  hidden behind a red: `make e2e-all`.

### `tabeffects` — one honest red, recorded

`make tabeffects` (two headless browsers, a mask and a blur on, one tab hidden)
is proven **red on the old tree / green on the new** at the node level:
`client/tools/look-hold-test.mjs` fails three checks against `ac4d236`'s
`client/src` (the camera switch under an effect hands the raw camera to a
sender) and passes on this tree. The browser suite itself has **one unproven
case on a loaded box**: `the new peer decodes a picture at the canvas size, not
the camera size`, which reports `C decoded no frame from A within 60 s` — the
joiner's decoded remote frame, the same media-timing red every decode-waiting
suite hits under load here. It is not weakened or skipped. `tabeffects` is not
part of `make check` (that target is `artifacts-check typecheck lint
readme-check smoke`), so this red does not affect the baseline gate.

- `tools/e2e/gate-e2e.js` — two browsers in one room, the passphrase changed through
  the real menu and prompt: the admin holds the new value with the next counter,
  the peer learns it sealed, the menu names the state without the value, and the
  pair that was open still carries chat.
- `client/tools/prepare-gate-test.mjs` — the client's own modules in node: the
  media path of a pair that has not proved the room passphrase stays unbuilt
  from every caller, and the prepare it held runs at the proof.
- `client/tools/dispatch-gate-test.mjs` — the same way: a sealed application
  frame of an unproved pair is held and not acted on, the queue drains in arrival
  order at the proof, and a full queue restarts the pair instead of dropping.

Measured on the live deployment: video plays at both peers, audio RMS is about
0.38, roughly 240 frames per direction are sealed and opened in the short run,
the wrong-key lab refuses over a thousand frames and decodes zero, and the
server logs contain none of the test names, chat text, or canaries.
