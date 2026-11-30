# Sealed protocol modules — code-quality review

Commit `a3141a5`. Read-only; nothing modified. Scratch: `/tmp/opencode/q2/`.

**File set correction:** `client/src/p2p/sealed.ts` does not exist. The sealed module is
`client/src/state/sealed.ts`. Measured (eslint `max-lines`, `skipBlankLines+skipComments`):

| file | raw | code | pin |
|---|---|---|---|
| `client/src/p2p/gate.ts` | 1285 | 705 | 835 (`lines` only) |
| `client/src/p2p/handshake.ts` | 1364 | 829 | 833 (`lines` only) |
| `client/src/state/sealed.ts` | 668 | 369 | none (target 700) |

Gates at this commit: `exports-test` PASS (18 seams), `complexity-test` PASS, eslint clean on
all three. Tests run green: `seal-burst`, `dispatch-gate`, `seat-flag`, `wait-record`,
`claim-chain`.

## Table

| # | file:line | finding | change | win | risk | pinned by |
|---|---|---|---|---|---|---|
| 1 | `handshake.ts:143` | unreachable duplicate guard: L139 returns, L143 repeats the same condition verbatim | delete L143 | −1 line, 1 dead guard | none (provably unreachable) | none; `pass-clock`/`identity-bundle` unaffected |
| 2 | `gate.ts:927-934` + `957-964` | kick removal tail duplicated (2 copies): `kickedFps.add`→`dropPeer`→`admins.delete`→`resealOnLeave`→`markAdmins`→`paintWaiting` | lift `dropRemoved(id)` | −6 lines, 2→1 copies | low; ordering preserved | `dispatch-gate` (removal lands while sender waits) |
| 3 | `handshake.ts:204-207,229-232,246-249` (+ inline `308-309`) | `peer.pc.close(); peer.pc=null` block, 4 copies | lift `dropPc(peer)` | −6 lines, 4→1 copies | low | `badframe`/`restart-track` |
| 4 | `gate.ts:1119-1285` (136 code, 167 raw) | the paint tail: DOM writes over protocol reads; ~8 upward imports kept alive only by it | move to `p2p/sealedpaint.ts`; gate keeps `sealedOnState`'s decision half | gate 705→**569**, pin 835→**600**; drops `tiles`/`devices`/`flags`/`chat`/`sfx`/`phone` edges | medium: moves `sealedOnState` (test-driven by name) | `idle-status` drives real `sealedOnState`; `restart-track` pins `dataset.sas` |
| 5 | `gate.ts:1133-1142` | `sendSealedChat` reads `#chat-text`, clears it, then seals — DOM + protocol in one body | split: `chatTextOut()` reads/clears, `sealedChat(text)` seals | −6 lines net; removes `$`/`chatSay`/`canary` from the protocol half | low | `join-seat` calls `gate.sendSealedChat()` |
| 6 | `gate.ts:165-168,172-182` | `keyVerify` is `botVerify`'s body; `botVerify` and `keyVerify` differ only in the arg guard (2 copies of the `idverify`+`b64e+sealUtf8` call) | `keyVerify` → `botVerify(pub,msg,sig)` | −8 lines, 2→1 copies | low: `keyVerify` also returns false on empty `msg`? no — same | `claim-cold` calls `gate.botVerify` |
| 7 | `gate.ts:224-230` | `adminFps` reads `peer.proven && peer.fp` — a second "is this peer usable" rule beside `proved()` in `sealed.ts` | use `peer.proven`→`proved(peer)`, `fp`→`peer.fp` | −2 lines; one rule | low; note `proved` requires `keys`, `adminFps` does not | `claim-chain`, `claim-provenance` |
| 8 | `handshake.ts:691-707` | 3 `PASS_*` consts + 6-line prose between them, split apart | group consts, one comment | −4 lines, readability | none | `passbudget`, `pass-clock` |
| 9 | `gate.ts:82-117` + `1078-1117` | 76 lines of comment-only header (36 + 40) = **all** the comment mass | see detail: one is pinned, one is movable | 76 raw, 0 code | the 1078-1117 block is **immovable**, see below | `pad-record` reads it by path |
| 10 | `state/sealed.ts:126-167` | 42-line comment on `reachable`/`announceable`/`eligible`; restates the 3 one-line predicates at length | trim to ~12 lines, keep the "proof is deliberately NOT in reachable" decision | −30 lines | low (prose only) | `earshot-gate`, `pos-waiting` |
| 11 | `state/sealed.ts:320,326` `sendKeyB64`, `342` `chatHead` | `export` with no importer; used only inside `sealed.ts` (+ tests call them) | keep `export` (tests call by name) | 0 | — | not a win; listed to rule out |
| 12 | `gate.ts:189,202,215`; `sealed.ts:448` | `export` never imported anywhere (botSign/botVerify/isRootOwner/sealBatchShared) — gate passes only because test *comments* contain the names | delete the `export` keyword, keep the function | −4 exports | low, but **coupled**: `exports-test` regexes prose | `exports-test` (currently passing on prose) |
| 13 | `gate.ts:361-373` vs `370` | `stepOneAdmins` reads `peer.proven && !peer.waiting` — a hand-rolled `eligible()` | `eligible(peer)` | −1 line, one rule | low | `claim-push` |
| 14 | `handshake.ts:917-919` | three adjacent `sealedSend(peer, …)` calls (`gateq`/`wait`/`claimq`) with the same guard grammar, one duplicated `!peer.waiting` test 2 lines above `if (peer.waiting)` L936 | hoist one `const inside = !peer.waiting` | −2 lines, one test | low | `wait-record`, `seat-flag` |

### Non-findings (checked, not worth it)

- `state/sealed.ts` has **no** protocol/DOM split: its only `document.` is the `currentScript`
  read at L22. Nothing to split there.
- In-file lifts in `handshake.ts` would save **0 pin**: the pin is file-level `max-lines`, and
  handshake measures 829 against a pin of 833 — **4 lines of room**. Only moves *out* help.
- `sealedOnState` (`gate.ts:986`) at 69 raw / 38 code is the biggest "mixing" function, but
  `idle-status-test` drives the real function by name. Split *around* it, not through it.

## Detail

### 1. `handshake.ts:143` — unreachable duplicate guard (free)

```
139:  if (!key || !state.peers.has(peer.id) || !peer.pub || state.leaving) {
140:    peer.sentId = false;
141:    return;
142:  }
143:  if (!key || !state.peers.has(peer.id) || !peer.pub || state.leaving) return;   // unreachable
```
The block on 139-142 returns on every branch, so L143 can never execute. It is a leftover from
the `peer.sentId = false` reset being added around it. Delete the line. No test changes: nothing
observable moves.

### 2. `gate.ts` kick tail — 2 copies, 7 lines each

`sealedKick` L927-934 and `sealedOnKick` L957-964 are byte-identical from `const gone` onward
except the variable name and that `sealedKick` sends `toSealed({k:'kick'})` first. Proposed:

```
function dropRemoved(id) {          // one owner of "a removed id stops existing here"
  const gone = state.peers.get(id);
  if (gone && gone.fp) state.kickedFps.add(gone.fp);
  up.peers.dropPeer(id);
  state.admins.delete(id);
  resealOnLeave(id);
  up.host.markAdmins();
  up.host.paintWaiting();
}
```
`sealedOnKick` returns early when `!gone`, `dropRemoved` tolerates it, so the two callers
converge. **−6 lines.** `dispatch-gate-test` pins the survive-the-waiting-sender behaviour.

### 3. `handshake.ts` pc-close block — 4 copies

Verbatim `if (peer.pc) { peer.pc.close(); peer.pc = null; }` at 204-207, 229-232, 246-249, and
the same two statements unbraced at 308-309 inside `sealedRestart`. Lift `dropPc(peer)`.
**−6 lines, 4→1.** Note `sealedRestart`'s copy is intentionally unbraced to read as part of the
reset run; unifying it is a style call, not a behaviour one.

### 4. `gate.ts` paint tail — the three-split candidate that actually moves the pin

The mixing is real and concentrated. Every upward import of `gate.ts` used **only** by the paint
half: `video/tiles.paintName|paintRowDeaf|paintStatusFor|ownTile|rowOf`,
`audio/devices.paintPeerVideo|paintPeerScreen|dropPeerCamera|dropPeerScreen`,
`ui/flags.paintHandQueue`, `ui/chat.chatSay`, `state/sfx.playSfx`, `ui/phone.setChrome`,
`state/identity.pinPeer|forgetPin|renamePin|resetDevice` (paint-only; `pinState`/`pinLabelOf`
survive), `state/dom.$` (only `sendSealedChat`). One exception: `paintHandQueue` is called from
`applySeat` L761, so its import stays.

Proposed `p2p/sealedpaint.ts` receives:
`sealedSetName` L1146, `sealedSetE2E` L1155, `refreshCodeCard` L1166, `paintState` L1187,
`sealedCodePanel` L1212, `sealedIdentityRow` L1242, `pinButton` L1278, `renameSelf` L1055, and
the paint arms of `sealedOnState` L986.

Protocol step / DOM node per function (the split pairs):

| function | protocol step | DOM write |
|---|---|---|
| `sealedSetE2E` L1155 | "pair is ready/failed" state transition | `peer.tile.dataset.e2e`, `.state` badge via `paintState` |
| `sealedSetName` L1146 | applies decrypted name to `peer.name` | `paintName` on `peer.tile` and `peer.screenTile` |
| `renameSelf` L1055 | re-announces the name on every announceable pair | `ownTile()` + `paintName` |
| `refreshCodeCard` L1166 | reads `peer.sas` | `menu.querySelector('.sas')`, `createElement('div')` |
| `sealedCodePanel` L1212 | reads `peer.sas`, `verifyEmojis` | 6× `img`/`span`, `.sas-*` |
| `sealedOnState` L986 | applies mic/cam/deaf/hand/screen/status flags to `peer` | `paintPeerVideo`, `dropPeerCamera`, `paintPeerScreen`, `setGuestFlags`, `applyFlags`, `paintRowDeaf` |

**Measured win:** gate 705 → 569 code (−136); pin tightens 835 → 600 (−235). Exports: `paint*`
names move to a module that imports nothing protocol, so `gate.ts`'s upward edge set shrinks by
6 modules — that is the real payoff, more than the lines.

**Which side tests keep:** the *protocol* side. `idle-status-test` drives `gate.sealedOnState`
and then reads the painted status, so `sealedOnState` must stay in `gate.ts` as the entry and
call out to the paint module's arms; `restart-track` asserts `tile.dataset.sas` after a restart,
so the `dataset.sas` write in `handshake.ts:315/467` stays with the restart (it is a reset
marker, not a paint). Net: split `sealedSetE2E`/`sealedSetName`/`sealedCodePanel`/`pinButton`
out wholly; keep `sealedOnState` as a decision shell.

**Risk:** medium. Do this *last*; items 1-3 first, because 4 rewrites four call sites.

### 5. `gate.ts:1133` `sendSealedChat` — DOM read, DOM write, then seal

```
const input = $('chat-text');            // DOM read
const text = (input.value||'').trim();
if (!text || !state.self || state.waiting) return;
input.value = '';                        // DOM write
canary(text); chatSay(...); counters.chatSent++;
toSealed({k:'chat', ...});               // protocol
```
Three responsibilities in eight lines: read+clear the input, mirror the line locally, seal it.
`join-seat-test` calls `gate.sendSealedChat()` and reads the drawn line, so that name stays.
Split as `chatTextOut()` (returns the trimmed text and clears the box) + `sealedChat(text)`;
`sendSealedChat` becomes the 3-line composition. **−6 net**, and `$`/`chatSay`/`canary` leave the
protocol half — which is a prerequisite for item 4's import reduction.

### 6. `gate.ts` `keyVerify` vs `botVerify` — 2 copies of the same `idverify` call

```
keyVerify(pub,msg,sig) → pqCall(idverify, {id: pub, msg: b64e(sealUtf8.encode(msg)), sig})
botVerify(id,msg,sig)  → pqCall(idverify, {id,     msg: b64e(sealUtf8.encode(msg)), sig})
```
Identical but for the null-check (`keyVerify` also rejects `!msg`). `keyVerify`'s doc-comment
claims a second half ("and then that the key hashes to the fingerprint") that **is not in the
body** — the comment is stale. Replace the body with `return botVerify(pub, msg, sig)` and keep
only the `!msg` guard, or delete `keyVerify` and let `claimWalk` wire `botVerify` directly.
**−8 lines, 2→1.** A comment-vs-code mismatch worth flagging on its own.

### 7. `gate.ts:224` `adminFps` — second copy of the "proven" rule

`(peer && peer.proven && peer.fp) || ''` re-derives what `proved(peer)` (in `sealed.ts`) already
answers, but with a *different* definition: `proved` requires `keys && pass.done`, `adminFps`
only `proven`. They can disagree during the window between `sealedProved` (sets `proven=true`,
`handshake.ts:393`) and `sealedPassDone` (sets `pass.done`). Not a bug — `adminFps` deliberately
wants identity-proven, not room-proven — but it is an undocumented second sense of "proven".
Either use `proved(peer)` (wrong: too strict) or **comment the distinction** (right: keep as is).
Flagged as a naming hazard, not a code change.

### 9. The two comment blocks — one pinned, one movable

`gate.ts:82-117` (36 lines, "sealed room control") and `gate.ts:1078-1117` (40 lines, padding
ladder). Both are comment-only → **0 pin contribution**, so the pin argument never justifies
touching either.

- `1078-1117` is **immovable**: `pad-record-test.mjs:215` does
  `readFileSync('p2p/gate.ts')` and regex-extracts `Over the (\d+) frame kinds it binds` /
  `(\d+) leave on the 128 rung` / `(\d+) leave above it`, then asserts the counts against the
  measured ladder. Moving or rewording it fails the test — and it describes code that lives in
  `state/sealed.ts`, not here. It is a pinned comment about another file.
- `82-117` is movable prose describing `claim/3`; it belongs beside `claimchain.ts`'s
  `stepText`. Not worth moving alone.

**Candidates 10/11/12** are export/comment hygiene priced in the table.

### 13. `handshake.ts` and `gate.ts` hand-rolled eligibility

`stepOneAdmins` (gate L370) tests `peer.proven && !peer.waiting`; `eligible()` in `sealed.ts:187`
is `proved(peer) && !peer.waiting`. Same *shape*, different strictness (`proven` vs `proved`), and
`askRoot` (L669) uses the real `eligible`. Three spellings of "may be handed a control frame" in
one file. Worth one comment naming which is which, or a second predicate `identityProven(peer)` in
`sealed.ts` so the two senses are named instead of open-coded.

## State on `peer` that duplicates state elsewhere

| field pair | invariant | where it drifts |
|---|---|---|
| `peer.waiting` vs `seats.get(id)` / `insideOf(id)` | must agree: `peer.waiting === !insideOf(id)` | `gate.ts:739` keeps them in step from the record; **`room/host.ts:241` sets `peer.waiting=false` without writing `seats`**, so if `admitPeer(id)` runs for a remote id before `applySeat`, the flag says inside and the record still says held for one frame. `seat-flag-test` pins the *record's* single writer (`seats.set(` count === 1) but not the reverse direction, so this drift is untested. |
| `peer.fp` vs `state.insideFps` | a proven, admitted key is remembered for re-admit | written in two places (`handshake.ts:426` `rememberInside`, `host.ts:242`); `handshake.ts:286` clears `fp` to `''` on restart but never removes it from `insideFps` — a restart leaves the fingerprint in the set, which is intended (key unchanged) but undocumented. |
| `peer.ready` vs `peer.tile.dataset.e2e` | the painting source is the dataset, `peer.ready` is the state | `sealedSetE2E` L1159 writes both; `boot.ts:179` reads the **dataset** (`p.tile.dataset.e2e || p.ready`), so the two must agree for a test to see the truth. `restart-track` reads the dataset. |
| `peer.proven` vs `proved(peer)` (`keys && pass.done`) | two different senses of "proven" | documented in item 7/13; no single owner. |
| `state.wait` vs `state.waitingRoom` | `wait.on` should mirror the record's door | `gate.ts:754` derives `wait` from `waitingRoom`, but `sealedOnWait` L644 writes `state.wait` from the wire — so the wire can move `wait.on` without moving `waitingRoom`. `wait-record-test` pins exactly that this "moves nothing on the switch", i.e. the drift is **deliberate and tested**. |

`peer.waiting` is seeded at `peers.ts:54` via `heldOutside(id)`, which consults `seats` first, so
the record wins at birth — the drift window is only mid-call, through `host.ts:241`.

## Longest functions and the one lift each

Measured spans (code lines, eslint-style; raw in parentheses):

| file | function | span | single responsibility to lift |
|---|---|---|---|
| handshake | `sealedOnProof` L612 | 46 code (72) | the four refusal verdicts (`pin`, `kickedFps`, `banRead`) → `proofRefusal(peer)` returning a reason or `''`; body becomes check→verdict→install |
| handshake | `sealedRestart` L268 | 42 code (62) | the 16-field reset block L283-296 → `resetPairFields(peer)`; the generation/timer/ctl teardown stays |
| handshake | `sealedOnApp` L1064 | 37 code (75) | the held-frame queue (`appHeld`, the 256 cap, `sealedGapReset`) → `holdProvenFrame(peer, obj)` — it is already duplicated verbatim with `sealedHoldAppFrame` L1058 |
| gate | `sealedOnState` L986 | 38 code (69) | the `cam`/`screen`/`hand` paint arms → the paint module (item 4); decision half stays |
| gate | `sealedIdentityRow` L1242 | 32 code (36) | the three pin-button branches → `pinActions(peer)`; wholly paint, moves whole |
| gate | `issueClaim` L314 | 30 code (43) | the `n===0/1/else` admission ladder → `mayIssue(n)`; returns bool |
| gate | `applySeat` L728 | 29 code (50) | the `holding` recomputation L750-755 → `syncHoldFromSeats()` — it is the one place `waitingRoom`+`wait` move together and belongs named |

None of these lowers the pin alone (comment-free lines are conserved). They are worth doing for
`sealedOnProof` and `sealedOnApp` only because #4/#5 make those files touchable anyway.

## Comments: restate vs decide

**Restate the code (delete candidates):**
- `gate.ts:427-428` — "claimRoot is the root the claim text binds to … It is what
  rootFingerprint answers." then `return rootFingerprint(...) || '-'`. The second sentence is the
  body; keep the `'-'` reason, drop the restatement.
- `gate.ts:313` — "issueClaim makes a claim current here and sends it to every pair." The name
  plus the body say this.
- `gate.ts:782` — "doorHolder is the page the server says may admit, for painting." then
  `return doorId`. Pure restatement.
- `gate.ts:1154` — "sealedSetE2E paints the key state and the short code on one tile." The body
  is `peer.ready = status; … paintState; paintPin`.
- `handshake.ts:513` — "sealedPair is the bundle fields both calls name: ours first, then the
  peer's." The literal lists them; keep only "ours first" (ordering is a decision).
- `sealed.ts:353-354` — "chatHead is chatAAD without its counter, trailing space and all". Keep
  the `aadOf(chatHead(p),n)`-equals-`chatAAD` contract clause, drop the paraphrase.

**Explain a decision (keep):**
- `gate.ts:714-727` — why `peer.waiting` is derived from the seat, with the #184 history. This is
  the single best comment in the slice; it documents the exact invariant in the table above.
- `gate.ts:520-526` — why a `ct:1` frame still goes through `sliceFits` (#219): a real bound.
- `gate.ts:629-636` — why `sealedOnWait` does *not* write `state.waitingRoom`.
- `handshake.ts:80-108` — the curtain-vs-bundle decision, and the explicit "does NOT pair"
  fallback consequence. Load-bearing.
- `handshake.ts:1093-1123` — `WAITING_OK`'s membership justification, each entry with its reason,
  and why `gateq`/`claimq` are excluded. Keep all of it.
- `handshake.ts:296-301` — "the budget does not restart with the pair". Keep.
- `sealed.ts:159-167` — why `reachable` omits the proof (the receiver's `appHeld` buffer is the
  thing that keeps it). This is the reasoning that item 10's trim must *preserve*.
- `sealed.ts:556-561` — `ENC_MAX` mirrors `encMax` in `signaling.go`, naming the exact source of
  truth. Keep.

## Suggested order

1. Item 1 (dead line) and item 2/3 (the three duplicated tails) — no behaviour, −13 lines.
2. Item 5 (`sendSealedChat`) — prerequisite for 4, drops three upward imports.
3. Item 4 (`sealedpaint.ts`) — the only change that moves a pin (gate 835→600).
4. Item 6/14/13 — the last duplicate rules.
5. Comment pass (items 9/10) — last, and **never** touch `gate.ts:1078-1117`.

Do not attempt any in-file lift in `handshake.ts` for the pin's sake: it has 4 lines of headroom.
