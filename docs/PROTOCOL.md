# The signaling wire: one vocabulary per language, pinned across them

Status: **design + pins only**. This document describes P2 item 11 of the
consolidated plan; it is the write-up that the change is built from. The two
pinning tests below land with it and pass today. The `const` migration they
describe does **not** land here — it is a separate, mechanical change that
should follow this document and turn the pins into something stricter.

## The problem

The frame vocabulary between the Go server and the TypeScript client is bare
string literals on both sides. A frame is `{"t": "...", ...}`; an error also
carries `"code": "..."`. Nothing in either language names the set, so a rename
on one side compiles cleanly in both and fails at runtime as a dropped frame or
a silent error — in a browser suite that may not cover the path at all.

Examples today:

- Go writes `serverMsg{T: "joined"}` (`signaling.go`), `{"t":"error","code":
  "sealed-only"}`, and switches on `case "offer", "answer", "ice":` (refused),
  `case "enc":`, `case "admit":`, `case "hold":`, `case "ping":`.
- TS sends `send({ t: 'join', … })`, `send({ t: 'enc', … })`,
  `send({ t: 'ice', to })`, and dispatches `switch (msg.t)` over `ice`,
  `joined`, `peer-joined`, `peer-left`, `admit`, `enc`, with `msg.t === 'error'`
  handled before the switch.

Room mode is already pinned across the boundary (`hub.go` ↔
`client/src/room/roommode.ts`, proved by `roommode_test.go` and the client's
`roommode-test.mjs`). The frame vocabulary is the one mirror that is not.

## The two vocabularies (measured at this commit)

The Go source was read for every `serverMsg{T: …}`, every `Code: …`, and every
`case` arm of `routeRoomFrame`/`joinFirst`/`handleIce`. The TS source was read
for every `send({ t: … })`, every `case` of `handle`'s dispatch, and
`ERROR_LINES`.

| Direction | Word | Go site | TS site |
|---|---|---|---|
| client→server | `join` | `joinFirst` (`m.T != "join"`) | `send({ t: 'join' })` |
| client→server | `enc` | `routeRoomFrame` → `handleEnc` | `send({ t: 'enc' })` |
| client→server | `ice` | `handleIce` (`m.T != "ice"`) → `routeRoomFrame` | `send({ t: 'ice', to })` |
| client→server | `admit` | `routeRoomFrame` → `handleAdmit` | `send({ t: 'admit', to })` |
| client→server | `hold` | `routeRoomFrame` → `handleHold` | `send({ t: 'hold', on })` |
| client→server | `ping` | `routeRoomFrame` → answers `pong` | — (none today) |
| client→server | `leave` | `routeRoomFrame` → close | — (close is the leave) |
| client→server | `offer`, `answer`, `state`, `mod` | named no-ops / refusals | — (must not be sent) |
| server→client | `joined` | `handleJoin` | `case 'joined'` |
| server→client | `peer-joined` | `handleJoin` knock (`signaling.go`) | `case 'peer-joined'` |
| server→client | `peer-left` | `forget`/leave broadcast (`signaling.go`) | `case 'peer-left'` |
| server→client | `admit` | `handleAdmit`, held seat | `case 'admit'` |
| server→client | `enc` | `handleEnc` → `encFrame` | `case 'enc'` |
| server→client | `ice` | `mintFor` | `case 'ice'` |
| server→client | `pong` | `routeRoomFrame`, `case "ping"` | — (none today) |
| server→client | `error` | everywhere (`bad-message`, `sealed-only`, `unavailable`, `relay-off`, `relay-exhausted`, and `too-big`/`bad-frame` via `tooBig`) | `msg.t === 'error'`; lines or cases for every code below |

`enc` is the one kind the server does not write with `serverMsg{T: …}`: the relay
forwards it by hand-building `{"t":"enc","from":…,"b":…}` in `encFrame`, because
the payload is opaque. A reader that only scans `T:` misses it, so the written
set has to read both shapes.

Error codes the server can emit — seven, the measured set:

| Code | Go site that emits it |
|---|---|
| `bad-message` | `routeFrame` (a frame the server could not decode) |
| `sealed-only` | `routeRoomFrame` (a pre-sealed `offer`/`answer`/`ice`), `handleIce` (a wildcard ask) |
| `unavailable` | `handleIce` (a target that is not in the room), `handleJoin` (a join it refused), `admit` (an id it cannot seat) |
| `relay-off` | `handleIce` (no relay on this server), `mintFor` (a mint that returned nothing) |
| `relay-exhausted` | `handleIce` (one relay per connection) |
| `too-big` | `handleEnc` → `tooBig(p, "too-big")` |
| `bad-frame` | `handleEnc` → `tooBig(p, "bad-frame")` (an `enc` payload that is not a JSON string) |

Two are easy to miss: `too-big` and `bad-frame` are handed to `tooBig(p, "…")`,
which writes the code it is given, so they are literals at a call site and not in
a `Code: "…"` field — a reader that scans only `Code:` finds five, not seven.

The client has an `ERROR_LINES` line for every one that can arrive at a joined
page — `too-big`, `relay-off`, `relay-exhausted`, `bad-message` and `bad-frame`
— and special cases for `unavailable` and `sealed-only`, which are fatal (the
page leaves and says why). So the set is complete on both sides, and the pins
hold it: a code added on either side without the other is a named failure in
both `TestErrorCodesAreHandled` and the client tool's "every error code the
server emits is handled by the client" check.

## The change this design targets

The suggestion in the refactor report is the right size — no codegen, no shared
module, no JSON schema. Two small `const` blocks and a test that reads both:

### Go (`protocol.go`, new file, package `main`)

```go
// Client → server frame kinds the server reads.
const (
    frameJoin  = "join"
    frameEnc   = "enc"
    frameIce   = "ice"
    frameAdmit = "admit"
    frameHold  = "hold"
    framePing  = "ping"
    frameLeave = "leave"
)

// Refused (named no-op) kinds a page from before the sealed handshake still
// sends. They are kept so the refusal is explicit and tested.
const (
    frameOffer  = "offer"
    frameAnswer = "answer"
    frameState  = "state"
    frameMod    = "mod"
)

// Server → client frame kinds the server writes. `enc` reuses frameEnc: it is
// forwarded, not decoded, and written by encFrame as {"t":"enc",…}.
const (
    frameJoined     = "joined"
    framePeerJoined = "peer-joined"
    framePeerLeft   = "peer-left"
    framePong       = "pong"
    frameError      = "error"
)

// Error codes: the value after a `"code"` on an error frame. bad-frame and
// too-big are the tooBig(p, …) call sites; the rest are Code: "…" fields.
const (
    codeBadMessage     = "bad-message"
    codeBadFrame       = "bad-frame"
    codeTooBig         = "too-big"
    codeSealedOnly     = "sealed-only"
    codeUnavailable    = "unavailable"
    codeRelayOff       = "relay-off"
    codeRelayExhausted = "relay-exhausted"
)
```

The switch in `routeRoomFrame` and the `m.T != "…"` in `joinFirst`/`handleIce`
use these names; every `T: "…"`/`Code: "…"` is replaced by one. This is a pure
rename: no behaviour changes, and the complexity gate is unaffected because no
branch is added or removed. The block has seven codes, not six: `too-big` is
part of the same `tooBig(p, …)` pair as `bad-frame`, and leaving it out is the
mistake this document made before the pins measured it.

### TypeScript (`client/src/base/protocol.ts`, new module)

```ts
// The frame vocabulary of the signaling socket. Every word here is proved
// against the Go server's own const block by `protocol_wire_test.go` and the
// client tool `tools/protocol-wire-test.mjs`; a rename on one side fails those
// tests and not a room.
export const SEND = { join: 'join', enc: 'enc', ice: 'ice', admit: 'admit',
                      hold: 'hold' } as const;
export const RECV = { joined: 'joined', 'peer-joined': 'peer-joined',
                      'peer-left': 'peer-left', admit: 'admit', enc: 'enc',
                      ice: 'ice', error: 'error' } as const;
export const CODE = { 'bad-message': …, 'bad-frame': …, 'too-big': …,
                      'sealed-only': …, unavailable: …, 'relay-off': …,
                      'relay-exhausted': … } as const;
```

Then the `send({ t: … })` sites in `signaling.ts`, `gate.ts`, `handshake.ts`,
`sealed.ts` and the `switch (msg.t)` in `signaling.ts` use `SEND.*`/`RECV.*`,
and `ERROR_LINES` is keyed by `CODE.*`. The module group already has `base/`
for cross-cutting tables (`config.ts`, `constants`), so this is a new module in
an existing group, subject to the layering, exports and dead-code gates like any
other.

`client/src/state/positions.ts` has a per-peer `t: 'pos'` that travels **inside**
an `enc` payload over the data channel, not on the signaling socket. It is a
different channel and is deliberately out of scope for this vocabulary; the
design names it so a future reader does not fold it in by mistake.

The error codes are a table, but a table is not a handler: `bad-frame` means
the **sender's** opaque payload is not a JSON string (the receiver's counter
never took the frame, so that pair is out of step for its channel), not a fault
of the page that receives the line. The client's line for it is in
`ERROR_LINES` and is delivered, like every other code, by the `msg.t ===
'error'` branch of `handle`; like every line there it names the failure and
does not close the socket.

### Cross-language pin (the test that makes it true)

One Go test, `protocol_wire_test.go`, reads `protocol.go` (the constants) and
the TS source (`config.ts` has no vocabulary; the pure table is
`base/protocol.ts` after the migration). Before the migration the TS side is
read from its live sites (`send({ t: 'x' })` and the `case 'x':` arms), which
is what the two pins this document lands already do:

1. **`TestWireVocabularyMatches`** — the Go `frame*` consts equal the TS
   `SEND`/`RECV` sets (after the migration), and today equal the set extracted
   from the live TS sites.
2. **`TestErrorCodesAreHandled`** — every Go `code*` const has a key in the
   client's `ERROR_LINES` (or a named special case), and every `ERROR_LINES`
   key is an emitted code. It is the half that catches a rename on either side;
   a code the server emits with no client handling is a named failure, and a
   client line with no emitter is too. `bad-frame` was the first of those — it
   is handled now, by the `ERROR_LINES` line that same change added — so there
   is no recorded-drift entry left to keep or delete.

Peer-id shape (duplication report #3) is the sibling pin and is independent of
this one; it is small enough to land on its own (`newPeerID()` mints twelve
lowercase hex; `client/src/state/config.ts` `PEER_ID` is
`/^[0-9a-f]{12}$/`), and the plan keeps it separate. It is checked by the
**client tool only** (`client/tools/protocol-wire-test.mjs`, "the client PEER_ID
is the hex the server mints"): it reads both the Go `newPeerID` byte count and
the client regex. `protocol_wire_test.go` does not check it, so a peer-id
change is caught by the client suite and not by `go test`.

## What lands now, and what is a follow-up

This change lands the two **pinning tests** in
`client/tools/protocol-wire-test.mjs` (the client half) and
`protocol_wire_test.go` (the Go half), which read the *current* sources — no
consts, no `protocol.ts` — and assert the measured sets above. They are pure
readers of the wire, so they turn every future rename on either side into a
named failure.

The pins are readers, but the gap they found is fixed here rather than recorded:
the server already emits `bad-frame` when an `enc` payload is not a JSON string,
and the client had no line for it, so that failure was silence over a channel
whose counter the receiver never advanced. `signaling.ts` gains one `bad-frame`
entry in `ERROR_LINES` so the `error` branch says what happened; that entry is
the whole of the production change this landing makes, and it adds a string, not
a wire word, so it cannot move the vocabulary the pins measure.

Where the two are run: the Go half is wired into `go test ./...` and runs in
CI's `gochecks` job (the `vet and test` and `race` steps). The client half is a
member of `scripts["test:list"]` and runs under `npm --prefix client test`
(`client/tools/run-tests.mjs`), which the `quality` job runs as its `client
tests` step. So both halves run in CI, and each runs where its language's tests
run.

The `const` migration, the `protocol.ts` table and the switch to reading the
tables instead of the live sites are the follow-up. When that lands the pins
tighten from "the live sites agree" to "the declared tables agree", which is the
end state the plan wants; until then the pins already catch the runtime-only
failure mode the report names.

## Over-abstraction guardrails

- **No codegen and no shared file.** A JSON-schema-to-both-languages step would
  couple the build of two toolchains for ~16 words and is rejected; the plan's
  "Not doing" list says the same.
- **Pin, do not import.** Two languages cannot import one another's constants;
  the only shared artefact is the test that reads both, which is what
  `room_bounds_test.go` and the other `*_bounds_test.go` files already do.
- **The refused kinds stay named.** `offer`, `answer`, `state`, `mod` are
  values the server must refuse for a page that predates the sealed handshake;
  they belong in the vocabulary (as a "refused" set) so a reader sees them, not
  as constants nobody enforced.
