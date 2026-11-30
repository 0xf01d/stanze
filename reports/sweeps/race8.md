# Race hunt 8 — client socket/peer lifecycle and its Go counterpart

Commit `a3141a5`. READ-ONLY: no source in `/root/stanze` was touched (the two
dirty files were already modified before this run). All probes live under
`/tmp/opencode/race8/`; the Go replica is `/tmp/opencode/race8/tree` (a full
copy; `go test ./...` there is green, so every failure below is mine).

Slice read in full: `client/src/p2p/signaling.ts` (338), `client/src/p2p/peers.ts`
(402), `client/src/room/files.ts` (1263), `signaling.go` (1049), `hub.go` (875),
`peer.go` (391); plus the parts of `handshake.ts`, `sealed.ts`, `roomworld.ts`,
`room.ts`, `positions.ts` these paths call into.

## Summary

| # | Where | Actors | Severity | Proven |
|---|-------|--------|----------|--------|
| A | `signaling.go:906-914` (`budgetKey`) vs `hub.go:474/479/527/528` | a peer's read goroutine (`spend`/`delivered`/`nothingReached`) vs `hub.sweepIdle` / `hub.leave` | **high** (race detector is a CI gate) | yes, `-race` |
| B | `signaling.ts:151` (`ws.onmessage`) vs `signaling.ts:113-124`, `room.ts:397-406` | the replaced socket vs the live page | **high** (stale `joined` rewrites `state.self`) | yes, node |
| C | `handshake.ts:268` (`sealedRestart`) leaving `peers.ts:291-295` `peer.desc`/`peer.pending` | a restart vs a description/candidate already queued | **medium** (stale offer on the new pc) | yes, node |
| E | `signaling.ts:312` (`peer-left`) then `:330` (`enc`) → `handshake.ts` `ensurePeer` | the closer's `peer-left` vs the leaver's last `enc` | **medium** (permanent ghost peer) | yes, node |
| D | `files.ts:1039-1054` (`fileDropPeer`) | a drop/restart vs a channel already bound | **low** (dangling handler, no state) | yes, node |

Rejected after probing: a `filePump` restart race (G) and a `forget`/`spend`
bucket leak — both explained at the end.

---

## A. `budgetKey` reads `p.room`/`p.leaveRoom` with no lock — confirmed data race

**file:line** `signaling.go:906-914`

```go
func budgetKey(p *Peer) string {
    if p.leaveRoom != "" {          // 907  unlocked read
        return "room:" + p.leaveRoom
    }
    if p.room != nil {              // 910  unlocked read
        return "room:" + p.room.id
    }
    return "peer:" + p.id
}
```

`Peer.room` and `Peer.leaveRoom` are declared at `peer.go:13,19` with the comment
"hub.leave clears room"; every writer holds `h.mu` (`hub.go:401,405` in
`joinMode`, `474,479` in `sweepIdle`, `527,528,531,532` in `leave`). Every reader
in `budgetKey` is on the **peer's own read goroutine** via `spend`
(`signaling.go:703`), `delivered` (`:737`), `nothingReached` (`:748`) and
`forget` (`:930`).

**Interleaving** (the sweeper is the real one — `runSweeper` fires
`sweepIdle` on a 30 s ticker, `hub.go:495-508`; `roomIdleTimeout` is 5 min, but
the same writes happen in `leave` at `hub.go:527-528`, which is the *closing*
path and runs on a different goroutine from the read loop):

1. peer `p` is in room `R`; the sweeper decides `R` is idle.
2. sweeper (holds `h.mu`): `p.room = nil` (`hub.go:474`).
3. peer's read goroutine is inside `handleEnc` → `spend(p, len)` →
   `budgetKey(p)`: reads `p.room` — concurrently with step 2. **`WARNING: DATA RACE`.**
4. sweeper: `p.leaveRoom = room.id` (`hub.go:479`).
5. read goroutine: reads `p.leaveRoom` at `signaling.go:907` — second race.

The same pair occurs without the sweeper: `socketClosed` (`signaling.go:396`)
calls `hub.leave(p)` from the closing goroutine while the read goroutine can
still be draining one last `routeFrame` (the read loop and the close are
different goroutines; `done` is only *checked* before routing, `signaling.go:479-483`).

**Proof** — `/tmp/opencode/race8/tree` + a throwaway test (kept out of the tree):

```go
// reader goroutine           // writer goroutine
srv.spend(p, 64)              srv.hub.leave(p)
srv.nothingReached(p)         srv.hub.join("r8", p)
```

`go test -race` output (verbatim head):

```
WARNING: DATA RACE
Write at 0x00c0001322b8 by goroutine 11:
  stanze.(*Hub).leave()  hub.go:527
Previous read at 0x00c0001322b8 by goroutine 10:
  stanze.budgetKey()     signaling.go:907
  stanze.(*server).spend() signaling.go:703
```

and the production-shaped variant (sweeper instead of leave):

```
Write  hub.go:474  (*Hub).sweepIdle
Read   signaling.go:910 budgetKey <- nothingReached signaling.go:748
Write  hub.go:479  (*Hub).sweepIdle
Read   signaling.go:907 budgetKey <- spend signaling.go:703
```

**What breaks**: undefined behaviour per the memory model (a torn interface/pointer
read could in principle crash a Go binary), and it is a hard CI failure. CI runs
`CGO_ENABLED=1 GOFLAGS=-race go test -json ./...` (`.github/workflows/build.yml:382`)
and fails the job on a non-zero status (`:386`). No existing test drives
`spend`/`leave`/`sweepIdle` from two goroutines, which is the *only* reason the
gate is green today — the race is latent in production and will surface as soon
as any test (or a future `-race` soak) runs the real socket loop against the
sweeper. `go test ./...` under `-race` on the untouched tree is green
(52.9 s, `ok stanze`), confirming the gap.

**Not** an account leak (checked): if `budgetKey` answers `"peer:<id>"` mid-leave,
`forget` still deletes that key unconditionally at `signaling.go:937`, so no
bucket is orphaned. Severity is the UB + the `-race` gate, not a logic bug.

**Fix shape**: read both fields under `h.mu` (e.g. `h.budgetKeyOf(p)` that locks),
or snapshot them into locals once at the top of `routeFrame` and pass them down.
Keep the sweep's snapshot idea (`hub.go:461-483` already documents exactly this
hazard for the peer map; `budgetKey` was missed).

---

## B. a replaced socket still delivers frames — a stale `joined` rewrites `state.self`

**file:line** `signaling.ts:151` (`ws.onmessage = …`) vs `signaling.ts:113-124`
(`connectWS`) and `room.ts:397-406` (`leave`).

`connectWS` replaces the socket and detaches **only** `old.onclose`
(`signaling.ts:118`); `leave` likewise detaches only `ws.onclose`
(`room.ts:400`). Neither clears `ws.onmessage`. The browser is allowed to deliver
a message already queued on a socket that is being closed, and the handler at
`:151` has no `state.ws === ws` guard — unlike `onclose`, which does
(`signaling.ts:163`).

**Interleaving** (two overlapping connections — the reconnect case the brief
names: "a reconnect creating a second socket while the first is closing"):

1. socket 1 is open; a `joined` with `self = A` is queued on it.
2. the network blips; `onclose` runs, `scheduleReconnect` arms, and the retry
   opens socket 2 → `state.ws = ws2` (`signaling.ts:133`).
3. socket 2's `joined` arrives with `self = B`; `state.self = B`, and every
   pair's AAD is keyed on `state.self` (`sealed.ts:122-124` `pairLabel`,
   `:239` `chatAAD`).
4. socket 1's queued `joined` is delivered on the detached handler:
   `state.self = A` (`signaling.ts:217`) — an id the server no longer associates
   with this connection. Pairs re-key against `A`; seals stop opening; the page
   believes it is a peer that has left.

**Proof** — `/tmp/opencode/race8/ws-probe.mjs` and `client-probe.mjs`, through the
real `connectWS`/`handle` against a fake `WebSocket`:

```
PASS  the old socket left an onmessage handler attached  ["function"]
PASS  a frame from the replaced socket still mutates state.peers  [["aaaa…","bbbb…"]]
PASS  B: the session id moves to the fresh socket  ["BBBBnewnewne"]
PASS  B: a queued frame from the replaced socket drags state.self back
      [{"oldSelf":"AAAAoldoldol","newSelf":"BBBBnewnewne","now":"AAAAoldoldol"}]
```

**What breaks**: a live session bound to a dead peer id — silently dead sealed
links for every pair (the AAD no longer matches), and `state.self` naming a
ghost. Medium-to-high, but it needs a queued `joined`/`peer-*` to land after the
switch, so mark **high** for consequence, **medium** for likelihood.

**Fix shape**: in `ws.onmessage` first line `if (state.ws !== ws) return;`, and
set `old.onmessage = null` alongside `old.onclose = null` in both `connectWS` and
`leave`.

---

## C. `sealedRestart` does not clear `peer.desc` / `peer.pending` — a queued description lands on the new pc

**file:line** `handshake.ts:268-323` (`sealedRestart`) vs `peers.ts:291-295`
(`onDescription` chain) and `peers.ts:357-376` (`onCandidate` queue).

`onDescription` serialises descriptions on `peer.desc`
(`peer.desc = (peer.desc||Promise.resolve()).then(run, run)`, `peers.ts:293`).
`onCandidate` buffers into `peer.pending` until a remote description exists
(`peers.ts:359-363`). `sealedRestart` clears `pc`, `tx`, `keys`, `gen`,
`ctlPending`, `appPending`… but **not** `peer.desc` and **not** `peer.pending`.
`applyDescription` re-reads `peer.pc` at call time (`peers.ts:298`), so a `run`
that was queued for the old connection executes against whatever `peer.pc` is
*now* — the connection the restart/handshake built.

**Interleaving** (a `sealedRestart` from a sequence gap, a bad-frame, an identity
reset, or a fresh `pub` with a new `sid` — `handshake.ts:353`):

1. offer 1 is being applied; `setRemoteDescription` is slow (large SDP), so
   `applyDescription` is suspended at `peers.ts:316`.
2. offer 2 (or an answer) arrives and is queued on `peer.desc`.
3. `sealedRestart(peer, …)` runs: `pc.close()`, `peer.pc = null`,
   `peer.keys = null`, `fileDropPeer`.
4. the handshake re-pairs and a fresh `connectPeer` sets `peer.pc = pc2`.
5. offer 1's promise settles; the queued run from step 2 executes
   `applyDescription(peer, 'offer', sdp2)` and `peer.pc` is now `pc2` →
   `pc2.setRemoteDescription(offer2-sdp-of-the-OLD-pair)`. `flushPending` then
   feeds the pre-restart candidates into `pc2.addIceCandidate`.

**Proof** — `/tmp/opencode/race8/client-probe-c.mjs`:

```
PASS  C1: restart nulled peer.pc for the old connection            [null]
PASS  C2: restart did NOT clear peer.desc (stale chain survives)
PASS  C4: the queued SECOND OFFER was applied to the NEW peer connection
      [[{"type":"offer","sdp":"v=0 old-offer-2"}]]
PASS  C5: the pre-restart candidate was flushed into the NEW connection
      [[["new",{"candidate":"old-cand"}]]]
```

(A queued *answer* is caught by the `signalingState !== 'have-local-offer'`
guard at `peers.ts:307`; the **offer** path has no such guard, which is why this
is offer-specific.)

**What breaks**: a new pair's first negotiation is clobbered by the previous
pair's SDP — the pair lands at `have-remote-offer` with an SDP for keys that no
longer exist, so `preparePeer`/`setLocalDescription` build an answer over dead
transceivers; media never comes up, or `applyDescription`'s catch (`peers.ts:332`)
reports "the offer … failed; the link has no media". Repeats for a pair that
keeps gapping. **Medium**.

**Fix shape**: in `sealedRestart`, `peer.desc = null; peer.pending = [];` (and
the same in `dropPeer` via `fileDropPeer`/the peer object going away). Better,
stamp each queued run with `peer.gen` and bail in `applyDescription` if
`peer.gen !== gen` (the module already threads `gen` for exactly this reason,
`handshake.ts:271`).

---

## E. `peer-left` then a leftover `enc` re-creates a keyless ghost peer

**file:line** `signaling.ts:312-319` (`peer-left` → `dropPeer`) then
`signaling.ts:330-331` (`enc` → `sealedHandleOpaque`) → `handshake.ts`
`sealedHandleOpaque` (`if (!peer) … peer = ensurePeer(from)`).

`dropPeer` removes the id from `state.peers` (`peers.ts:394`). The next `enc`
that still names that id (a frame the leaver put on the wire before its own
`peer-left` was broadcast) goes to `sealedHandleOpaque`, which **re-creates** the
peer with `ensurePeer(from)` because "with no roster a member is known only by
the frame it sent".

**Interleaving** (Go side makes this order reachable: `socketClosed` broadcasts
`peer-left` at `signaling.go:401` from the closing goroutine, while the leaver's
last `enc` was enqueued into the *receiving* peer's 64-slot channel by the
leaver's own read goroutine — two senders, one channel, no ordering between them):

1. peer `Z` sends an `enc` to us; it is enqueued on our `send` channel.
2. `Z`'s connection closes; `socketClosed` → `broadcastTo(room, peer-left)` is
   enqueued on our channel from the closing goroutine.
3. our writer drains the queue in some order; suppose `peer-left` first, `enc`
   second.
4. `handle({t:'peer-left'})` → `dropPeer(Z)`; `state.peers` loses `Z`, the tile
   leaves the stage, `positions` forgets `Z`.
5. `handle({t:'enc',from:Z,…})` → `sealedHandleOpaque(Z, …)` → `ensurePeer(Z)`
   builds a fresh tile/flags with **no pc, no keys, no handshake**, and puts it
   back in `state.peers`.

No later frame names `Z` (it really has left), so nothing ever drops the ghost.
It sits in `updateCount`, in `syncAvatars` (no position frame → never drawn, but
the peer object is iterated on every tick), in the pin/verified counts, and in
`dropPeers` only at the next reconnect.

**Proof** — `/tmp/opencode/race8/client-probe-e.mjs`:

```
PASS  E0: peer-left dropped the pair
PASS  E1: a leftover enc re-created the peer that just left  [["555555555555"]]
PASS  E2: the ghost has no connection                     [null]
PASS  E3: the ghost has no keys                            [null]
PASS  E4: the ghost survives (no later frame names it)
```

**What breaks**: a permanent phantom guest in the room count/roster (say a room
of N shows N+1 until the next socket churn), and one wasted `ensurePeer`
tile/`layoutStage` per departed guest that raced its last frame. Availability/
correctness of the count, not confidentiality. **Medium**.

**Fix shape**: remember recently-left ids for one generation, and have
`sealedHandleOpaque` refuse to `ensurePeer` an id that just got a `peer-left`
(clear the tombstone on `peer-joined`). Or have the server order `peer-left`
strictly after the leaver's own frames by broadcasting it from the same queue
(the leaver's `enc` already left from its read goroutine; the clean fix is to
send `peer-left` *from that goroutine* after the read loop ends, or to tag both
with the sender's monotonic id).

---

## D (low). `fileDropPeer` leaves `dc.onmessage` attached

**file:line** `files.ts:1039-1054`.

```js
export function fileDropPeer(peer) {
  const dc = peer.dc;
  peer.dc = null;
  if (dc) {
    dc.onopen = null;
    dc.onclose = null;
    dc.onerror = null;     // onmessage is NOT cleared
  }
  …
}
```

A channel that was already bound keeps `dc.onmessage = (e) => fileOnFrame(peer, …)`
(`files.ts:998`) after the peer is dropped (`peers.ts:386`) or restarted
(`sealedRestart` → `files.ts:307`). A frame already in the SCTP queue is then
delivered into `fileOnFrame(peer, …)` on a peer that is no longer in
`state.peers`.

**Proof** — `/tmp/opencode/race8/client-probe-d2.mjs`:

```
PASS  D2: dc.onmessage SURVIVED fileDropPeer            ["function"]
PASS  D3: a frame on the dropped channel reached fileOnFrame
PASS  D5: after sealedRestart the old channel still has onmessage
PASS  D6: the restarted pair still eats frames on its dead channel
```

**Why low**: every consumer is gated on the keys the drop just wiped —
`posOnMessage` → `reachable(peer)` (`positions.ts:561`) is false with
`peer.keys === null`, and `fileOnChunk` returns on `!peer.keys`
(`files.ts:813`). So the probe's D4 (does positions keep a sample?) is **false**:
no state is corrupted today. It is a dangling handler and a latent trap for any
future arm of `fileOnFrame` that does not re-check keys. **Low**.

**Fix shape**: add `dc.onmessage = null;` in `fileDropPeer` (and keep the
`peer.dc !== dc` guard in the close handler, which already exists at
`files.ts:1000`).

---

## Rejected (probed, not a finding)

- **`filePump` across a restart (G)** — `files.ts:865-922` awaits
  `fileWaitOpen`/`slice`/`fileSpace` and still holds `st.peer`. A
  `sealedRestart` under it wipes `peer.keys`, and the pump does read
  `peer.keys.sendChat` (which is now `null`) — but `fileDropPeer` calls
  `fileStop(st)` → `st.dead = true` first, so the next loop guard
  (`files.ts:871`) returns before the seal. Probe `client-probe-g2.mjs` shows the
  throw is caught by `filePump().catch(() => fileCancelPeer(...))` and the status
  ends `gone`, not wedged. Not a hazard.
- **`forget` vs `spend` bucket leak (F)** — both take `budgetMu`
  (`signaling.go:703,745,924`), and `forget` deletes `"peer:"+p.id`
  unconditionally (`:937`), so even a `budgetKey` that answers `"peer:<id>"` mid-
  leave leaves nothing orphaned. `go test -race` on a `forget`/`spend` two-
  goroutine probe is clean (`ok stanze`). No leak.
- **`state.peers` mutated while `worldDrop`/`syncAvatars` iterates it** — every
  loop over `state.peers` in this slice is a synchronous `for…of` with no
  `await` inside (checked mechanically; `peers.ts:383 worldDrop` is a Map delete
  during no iteration; `syncAvatars` is called from `startLoop` after `syncPeers`
  snapshots). `dropPeers` snapshots keys first (`signaling.ts:45`). No hazard.

## How to run the proofs

```
cd /tmp/opencode/race8/tree     # full copy of a3141a5
# paste race8_*_test.go back in and:
CGO_ENABLED=1 GOFLAGS=-race go test -race -run TestRace8 -count=1 .
# client probes (need /root/stanze/client/node_modules, read-only):
node /tmp/opencode/race8/ws-probe.mjs
node /tmp/opencode/race8/client-probe.mjs      # B
node /tmp/opencode/race8/client-probe-c.mjs    # C
node /tmp/opencode/race8/client-probe-e.mjs    # E
node /tmp/opencode/race8/client-probe-d2.mjs   # D
```
