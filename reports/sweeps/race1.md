# Race hunt: the sealed handshake and pairing

Commit `a3141a5`. Slice: `client/src/p2p/handshake.ts`, `client/src/p2p/gate.ts`,
`client/src/p2p/roomkey.ts`, `client/src/state/sealed.ts` (plus `curtain.ts`,
`peers.ts`, `frame.ts`, `signaling.ts`, `room.ts` read for the actors).

Every finding below names its second actor. Probes are in `/tmp/opencode/race1/`
and run against the real sources through a copy of `client/tools/pair-harness.mjs`
(`/tmp/opencode/race1/harness.mjs`, esbuild bundle of `client/src`).

## Summary

| file:line | hazard | actors | severity | proven? |
|---|---|---|---|---|
| `handshake.ts:136` + `:268` | a restarted pair never re-sends its curtain `idv`, so `peer.pub.id` stays empty and neither side can re-initiate: the pair cannot handshake again, ever | `sealedRestart` vs. the following `sealedOnPub`→`sealedSendIdentity` | high | yes — `probeA.mjs` |
| `gate.ts:332`→`:350` + `:256` | `issueClaim` clears its `state.auth.n` guard, then awaits `makeClaim`'s sign, then `adoptClaim` writes `state.auth` with no re-check: two concurrent claims both adopt at the same counter and the role list forks | two `peer-left`/`sealedOnKick` frames in one turn, or two `handover` frames | high | yes — `probeB.mjs` |
| `handshake.ts:533`→`:539` | `sealedSigned` awaits `idKey.sign` then installs `peer.keys`/`transcript` from the *old* `out`, with only a `peers.has` check and no generation check; a `pub` with a new sid during the sign restarts the pair and the stale keys land on it | `sealedSigned`'s await vs. `sealedOnPub`→`sealedRestart` | high | yes — `probeC.mjs` |
| `handshake.ts:1004` | the `hello` guard is `!peer.keys && !peer.keyPromise`, but `sealedSigned` installs keys only *after* its await, so two copies of one `hello` both get answered: `pq.respond` twice, two `ok` frames, the last key set kept | two socket frames vs. `sealedSigned`'s await | medium | yes — `probeD.mjs` |
| `gate.ts:1306`/`:1313` vs `room.ts:261` | `adoptGate`'s "newest wins" compares `own.wGen`, but `enterRoom` writes `state.w` without bumping it and `leave()` never cancels `roomKeys`: a derivation started in room A resolves after a join of room B and installs A's SPAKE scalar into B | the Argon2 worker vs. `leave()`+`enterRoom()` | high | yes — `probeE.mjs` |
| `handshake.ts:685`→`:687` | `sealedFlushApp` snapshots the held queue and loops; a gap inside the loop restarts the pair and empties `peer.appPending`, yet the loop keeps pushing the remaining *old-generation* frames into the new pair's queue | the flush loop vs. `sealedGapReset` reached from inside it | medium | yes — `probeF.mjs` |

---

## 1. A restart leaves the pair unable to re-send `idv`, so it can never handshake again

`client/src/p2p/handshake.ts:136` (`if (peer.sentId) return; peer.sentId = true;`) and
`client/src/p2p/handshake.ts:268` (`sealedRestart`, which resets `pub`, `transcript`,
`keyPromise`, `sentConfirm`, `pass`, … but **not** `sentId`, `initiating`, `sentPub`,
`sentBundle`, or `curtain`).

Steps:

1. The pair completes the first rendezvous. `sealedOnPub` → `sealedSendIdentity` sets
   `peer.sentId = true` and sends one `idv`; the peer's `idv` arrives and sets
   `peer.pub.id`.
2. `sealedRestart(peer, true)` runs — from `sealedGapReset` (`:233`), from
   `restartAfterBadFrame` (`signaling.ts:94`), from `identity.ts:929` (device reset),
   or from `sealedOnPub` when a rebundle names a new sid (`:353`). It nulls
   `peer.pub` and re-sends the bundle.
3. The peer answers with its bundle. `sealedOnPub` calls `sealedSendIdentity` again,
   which returns at `:136` because `sentId` is still `true`. No `idv` goes out.
4. `peer.pub.id` is never set, so `sealedMaybeInitiate` returns at `:190`; the far
   side has the same hole. The pair sits keyed-and-silent for the rest of the call,
   and `sealedRestart`'s own tail comment ("the bundle it gets back starts the
   exchange") is not true.

Reachable: a single lost sealed frame (the gap path), one `bad-frame` from the relay,
or the user clicking "this device was reset" — all ordinary, all in a real page.

What goes wrong: the pair is permanently dead after any restart, and the only message
is "the link starts again".

Proof — `node /tmp/opencode/race1/probeA.mjs`:

```
after the first bundle, frames to peer : 2   (kinds: pub,idv)
before restart: sentId = true  initiating = undefined
after sealedRestart, frames to peer  : 3     (kinds: pub,idv,pub)
after the answering bundle           : 3     (kinds: pub,idv,pub)
  peer.pub.id after everything       : ""
RESULT: NO idv after the restart -> the pair cannot re-handshake
```

(An `initiating`-side variant, `probeA2.mjs`, did **not** reproduce because my fixture
never delivered the peer's `idv`; that half is UNPROVEN. The `sentId` half is the same
root cause and is enough.)

## 2. `issueClaim` forks the role list: the guard is read before an await, `adoptClaim` re-checks nothing

`client/src/p2p/gate.ts:332` (`const claim = await makeClaim(n, unique);`) against the
guards at `:321`–`:331`, and `client/src/p2p/gate.ts:256` (`adoptClaim` writes
`state.auth` unconditionally).

Steps:

1. Two admin leaves arrive in one turn (`peer-left` → `resealOnLeave`), or two
   `handover` frames. `resealOnLeave` (`:618`) checks `state.auth.admins` and
   `rest[0] === state.self`; both calls pass because `adoptClaim` for the first has
   not run yet.
2. Both enter `issueClaim(state.auth.n + 1, …)`. Both read `state.auth.n === 0` and
   pass the `n === state.auth.n + 1` guard.
3. Both `await makeClaim` → `await botSign` → `await state.idKey.sign(...)` (a
   WebCrypto round trip in the page, an `idsign` in the wasm fallback).
4. Both sign a step at `n = 1`, each with a *different* admin list.
5. Both `adoptClaim`. The last one wins, and the role list the room converges on is
   whichever sign finished last — not a decision anyone made.

Reachable: two admins closing their tabs within one signature, or two members asking
for the role at once.

What goes wrong, and why it is worse than "last write wins": `claimNext` (`:348`) is
computed against `held`, which the *other* call already rewrote, so the losing step is
adopted with a chain that no longer starts at the seed. `claimFor` then answers `[]`
for it (`claimchain.ts:359`), so this page can never hand a cold joiner the chain it
holds: it can no longer onboard anybody, and its own step 1 is unannounceable.

Proof — `node /tmp/opencode/race1/probeB.mjs`:

```
auth before : {"n":0,"admins":["111111111111","222222222222","333333333333"], ...}
steps signed: 2
auth after  : {"n":1,"admins":["111111111111","222222222222"], ...}
admins after: 111111111111,222222222222
chain held  : 1
RESULT: two steps at n=1 were signed and adopted -> the role list forked
the adopted chain does not start at the seed: claimFor() will refuse to announce it
```

Note the lost admin: `333333333333` was in the list the room agreed on and simply
disappears because the other signature landed second.

## 3. `sealedSigned` installs stale keys after its await

`client/src/p2p/handshake.ts:533` (`const sig = await state.idKey.sign(out.transcript);`)
and `:539` (`sealedHoldKeys(peer, out)`).

Steps:

1. `sealedInitiate` (or `sealedRespond`) computes `out` — the keys and transcript for
   this handshake — and enters `sealedSigned`.
2. It awaits `state.idKey.sign(...)`. In the page that is a WebCrypto promise; in the
   wasm fallback an `idsign` call. Both yield to the event loop.
3. During that window a `pub` frame for the same peer carrying a *different* sid
   arrives (`sealedOnPub`, `:353`) and calls `sealedRestart(peer, false)`. That bumps
   `peer.gen`, wipes the keys, nulls `pub`, `transcript`, `keyPromise`.
4. The signature resolves. The only checks are `state.peers.has(peer.id)` and
   `state.leaving` — the peer is still there — so `sealedHoldKeys(peer, out)` installs
   the **old** generation's keys and transcript, and `sealedSendOk` sends an `ok`
   signed for a transcript the restarted pair no longer holds.

Reachable: a peer who reloads and re-knocks while its previous hello/ok is still being
signed — exactly the reconnect path the sid check at `:353` exists for.

What goes wrong: the restarted pair is left holding keys and a transcript from the old
rendezvous. Every later frame fails the AAD/transcript check, the passphrase proof runs
against the wrong keys, and the pair lands in `sealedRefuse` — or worse, a
`confirmation tag` mismatch which `sealedOnProof` (`:623`) deliberately does *not*
refuse, so the pair sits at `confirmFailures++` with no restart. The `gen` counter that
`sealedRestart` bumps and `sealedInstallKeys` reads (`:479`) is never consulted on this
path.

Proof — `node /tmp/opencode/race1/probeC.mjs` (sign held open across a restart):

```
initiate() ran   : 1   (keys/transcript built for sid-p1)
during the await : sealedOnPub(sid-p2) -> sealedRestart, pub = null
after the await  : peer.keys present, peer.transcript = "transcript-for-sid-1"
                   peer.pub = null  <- keys for a bundle that no longer exists
RESULT: stale keys installed after the restart
```

## 4. One `hello` answered twice

`client/src/p2p/handshake.ts:1004`
(`else if (String(state.self) >= String(from) && !peer.keys && !peer.keyPromise)`),
against `sealedSigned` installing keys only after its await (`:539`).

Steps:

1. A `hello` arrives. The guard sees `!peer.keys && !peer.keyPromise` (true) and calls
   `sealedRespond`, which computes `out` and enters `sealedSigned` → `await sign`.
   `peer.keys` is still null and `peer.keyPromise` still unset during that await.
2. A second copy of the same `hello` arrives in that window — a relay reconnect that
   replays the last frame, or a peer that retried. The guard passes again.
3. Both calls run `pq.respond`, both `sealedHoldKeys`, both `sealedSendOk`. Two `ok`
   frames go out; the second key set and transcript overwrite the first.
4. The initiator receives two `ok`s. The first is proved against its own transcript
   and sets `peer.confirmed = true`; the second is dropped by `peer.confirmed`
   (`:613`) — so if the *first* `ok` was built from the superseded keys, the pair is
   confirmed against keys this side no longer holds.

Reachable: `send()` writes through `state.ws`; the socket layer's own retry and the
`bad-frame`/reconnect paths make a duplicated control frame ordinary. No attacker
needed.

Proof — `node /tmp/opencode/race1/probeD.mjs`:

```
pq.respond called   : 2 (1 = guarded, 2 = both answered)
pending sign requests: 2
frames sent          : ok,ok
peer.transcript      : transcript-2  sas: sas-2
RESULT: the hello was answered twice -> two `ok` frames, two key sets, one transcript kept
```

Compare `sealedSendIdentity` (`:136`), which does guard with a flag set *before* its
await — the same shape is missing here.

## 5. A room-key derivation crosses rooms: room A's SPAKE scalar installed in room B

`client/src/p2p/handshake.ts:1306` (`const gen = ++own.wGen;`) and `:1313`
(`if (state.leaving || own.wGen !== gen) return;`), against
`client/src/room/room.ts:261` (`state.w = typeof derived === 'string' ? derived : '';`
in `enterRoom`, which never touches `own.wGen`) and `room.ts:388` (`leave`, which never
cancels `roomKeys`).

Steps:

1. In room A an admin changes the gate (`setGate` → `adoptGate`). `own.wGen` goes to
   *n+1*, `state.w = ''`, and `deriveRoomW` starts an Argon2id run in a worker. On a
   phone that is seconds; `DERIVE_MS` allows 30 s.
2. The user leaves A and joins B before it finishes. `leave` sets `state.leaving = true`
   and tears down; `enterRoom` (`room.ts:225`) sets `state.leaving = false` and
   (`:261`) writes `state.w` with B's own scalar. **Neither bumps `own.wGen`.**
   `state.leaving` was false at the moment of the check below.
3. A's derivation lands. `:1313` reads `state.leaving === false` and
   `own.wGen === gen` (still true), and writes A's scalar over B's:
   `state.w = 'A-scalar'`. `sealedDrainPassW()` then starts passphrase proofs for
   room B's pairs using A's word.

Reachable: change the passphrase, then walk out through a door / rejoin — the
"newest wins" comment at `:1299` says this is meant to be safe across exactly this.

What goes wrong: every pair in room B proves the wrong SPAKE2 word. B's members
refuse this page (`sealedRefusePass`), and if this page is the whole room it goes back
to the lobby with "the room refused the passphrase" — for a passphrase that was
correct. The page's own gate box already shows B's word while `state.w` holds A's.

Proof — `node /tmp/opencode/race1/probeE.mjs` (a controllable worker stands in for
Argon2):

```
room A: worker started : true   state.w = ""
room B: joined, state.w: "B-scalar-from-enterRoom"
after the stale answer : state.w = "A-scalar-from-the-old-room"
gate still names room A word: "the word of room A"
RESULT: room A scalar installed into room B -> every proof in B uses the wrong word
```

The fix shape is a room-scoped guard (`passBudgetLoad`/`enterRoom` bumping `wGen`, or
`leave` cancelling `roomKeys`) — the counter exists but is not the one being compared.

## 6. `sealedFlushApp` pushes old-generation frames into the restarted pair

`client/src/p2p/handshake.ts:685`–`:687`:

```js
const held = peer.appPending || [];
peer.appPending = [];
for (const msg of held) sealedHandleOpaque(peer.id, encOpaque(msg));
```

Steps:

1. Frames arrive while `peer.keys` exists but `keysInstalled` is false (the window
   between `sealedHoldKeys` and the worker's `keys-ok`). `sealedOnAppFrame` (`:1032`)
   holds them in `peer.appPending`.
2. The keys land; the `.then` at `:667` calls `sealedFlushApp`. It snapshots `held`
   and clears the field.
3. The replay hits a sequence gap (`q` skipped). `sealedOnAppFrame` → `sealedGapReset`
   → `sealedRestart`, which sets `peer.appPending = []` and wipes the keys mid-loop.
4. The loop does not know: it keeps iterating and, since `peer.keys` is now null
   again, each remaining frame goes to `sealedHoldAppFrame` and is pushed into the
   **restarted** pair's `appPending` — frames numbered for the old generation.

Reachable: one dropped frame in the first burst after a handshake, which is the exact
condition the gap reset exists for.

What goes wrong: the new pair starts its replay with frames from the old key epoch.
The first of them cannot open, and the pair is back in the same restart loop —
`gapResets` climbs to `GAP_RESETS_MAX` and the pair is refused with "keeps losing
sealed frames". The restart that was meant to repair the link guarantees the refusal.

Proof — `node /tmp/opencode/race1/probeF.mjs`:

```
held before the keys : 1,2,4,5,6
after the flush
  seqIn : 0   gapResets: 1
  keys  : wiped by the restart
  appPending : 5,6
RESULT: old-generation frames were pushed into the restarted pair queue
```

## Not reported (checked, no finding)

- `roomkey.ts` `finish`/`stopRun`/`settle` ordering: `settle` is idempotent and the
  `run === live` check holds; `startTimer` is cleared in `fire` and never armed twice.
  No second actor changes `this.run` between `fire`'s read and write (all synchronous).
- `sealedOnIdentity` (`:160`): the `idv` path is guarded by the identity check and
  does not write `peer.pub.id` before validating `sid`; the `sentId` bug is finding 1.
- `sealedGapReset` / `sealedRefuse` idempotence on an already-closed pair: `peer.pc`
  is null-checked, and `state.peers.has` gates the writes.
- `applySeat`/`sealedOnWait`/`sealedOnGate` ordering is a plain highest-counter rule
  with a synchronous read-compare-write; no await between.
- `passBudgetLoad` (`:723`) resets `own.passTries` then awaits: an exchange started in
  the new room while the old record loads could be counted against zero. It is
  bounded by the join order (`await passBudgetLoad` precedes `connectWS`) so I could
  not name a second actor that reaches it — UNPROVEN, not reported as a finding.
