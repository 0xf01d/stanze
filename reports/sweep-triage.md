# sweep-triage — ten cursory sweeps, checked

Read-only against `main` = `014fb37`. Every row below was opened in the tree at
that commit unless the row names a branch. Probe scripts and Go test files used
are in `/tmp/opencode/triage/`; nothing in `/root/stanze` was modified
(working tree clean: `git status --short` empty after removing the scratch
`zz_*_test.go`).

Counts: **46 TRUE, 16 TRUE-BUT, 1 FALSE, 1 FIXED-IN-BRANCH, 0 UNPROVEN**
(64 rows). Note: rows marked TRUE-BUT include rows whose *mechanism* is real but
whose stated consequence is not; they are not passes.

---

## §1 Verdict table

### sweep1 — sealed handshake

| # | file:line | verdict | strongest evidence |
|---|---|---|---|
| 1 | handshake.ts:880-885 | **TRUE** | `sealedSend(peer,{k:'spakeok',c:out.conf})` is the only send; a repeated `spake` hits `if (peer.pass.finished) return;` (handshake.ts:876) and `peer.pass.mine` is never re-sent — a lost `spakeok` leaves `peerOk=false` for ever. No timer touches `finished`. |
| 2 | handshake.ts:322 vs :277 | **TRUE** | :277 `wipeKeys(peer)`; wipeKeys ends `peer.keys = null` (handshake.ts:436). :322 `if (resend && peer.keys && …)` is therefore always false. Dead branch (Low, and the comment names it a fallback, so deleting is safe). |
| 3 | handshake.ts:863 | **TRUE** | `(peer.passEarly = peer.passEarly \|\| []).push(msg);` with no cap; compare `if (peer.appHeld.length < 256)` (:1086), `< 64` (:1060), `< 8` (:953). Only `spake` frames reach it, so growth is slow, not unbounded in a practical sense. |
| 4 | signaling.ts:40,150 | **FIXED-IN-BRANCH** | `audit/residual-sec` fc7bd0e adds `badFrame()` and restarts every pass-done pair; main still only `say()`s. See §3. |
| 5 | handshake.ts:139-143 | **TRUE** | Two consecutive identical guards; the first resets `peer.sentId=false` and returns, the second returns leaving `sentId=true` — dead, and wrong if it were ever reached. |
| 6 | gate.ts:644 vs :754 | **TRUE-BUT** | Both write `state.wait` (:644 from a sealed admin frame, :754 increments from `applySeat`). It is two owners of one counter, but both monotonic and the field only orders/resends (`handshake.ts:918`); the consequence ("the duplicate-owner shape that broke `waitingRoom`") is wrong — `waitingRoom` has one writer on purpose (:625-634) and `wait` has no UI effect. |

### sweep2 — signalling server

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | peer.go:247-276 | **TRUE-BUT** | `pruneLocked` runs only at `len(l.hits) >= 1024 && now-lastSweep > window` and drops entries older than `2*l.window`. Not a hard cap, but bounded to the addresses seen in two windows; it does not grow for ever. Med overstated. |
| 2 | signaling.go:824-832,621 | **TRUE** | Go probe under `-race` (`/tmp/opencode/triage/x_test.go`): `WARNING: DATA RACE … Read at … stanze.budgetKey /root/stanze/signaling.go:828 … Previous write … p.room = nil`. Not "unproven" — the race detector sees it. |
| 3 | peer.go:39 + signaling.go:23 | **TRUE** | `send: make(chan []byte, 64)`; `encMax = 96<<10 + 2`; `socketCap := cfg.MaxRooms * cfg.MaxPeers` (signaling.go:131, =1600 default). 64 × 96 KiB per peer is not bounded by `socketCap`, only by `enqueue` dropping. Arithmetic holds. |
| 4 | signaling.go:548-563 | **TRUE** | `mintFor` sets `p.iceMinted = true` whenever `len(ice) > 0`; `iceServersFor` appends STUN **before** `turn.Generate…` and returns `out, err` (ice.go:27-38), so a failed TURN mint still hands back the STUN list and burns the one mint: every later ask is `relay-exhausted`. |
| 5 | hub.go:127-139 | **TRUE** | Reproduced with a Go test (`/tmp/opencode/triage/kindprobe_test.go`, PASS): fill `kindCap`, re-remember `id0`, add one — `id0 still remembered: false`. `kindOrder` is not moved to the back on re-remember. |
| 6 | signaling.go:243-264 | **TRUE** | `if !s.joins.allow(addr) { … }` charges first; only `s.sockets.release(addr)` runs on `Upgrade` failure (:262). No refund of the join hit. |

### sweep3 — positions / presence

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | roomworld.ts:1518 + positions.ts:259 | **TRUE (user-visible)** | Driven by `points`, not membership: `syncPeers` passes `herePoints()`, which drops away-part guests (`herePoints` `if (away) hereView.delete(id)`, :1391). So `if (!peers.has(id) \|\| !points.has(id)) { … posForget(id); }` fires for a peer still in `state.peers`. Probe: a sender at n=4000, receiver forgotten → **4005/4005 frames dropped** (`seqprobe3b.mjs`). Browser proof in `e2e-ownership.md`: `pos-rate` 0 places seen, `presence-box` second name never arrives. Confirmed. |
| 2 | positions.ts:546 | **TRUE** | `if (!raw \|\| typeof raw.s !== 'string') return posDrop('held');` — no reachability test, so an admitted peer's junk frame is billed `held`. |
| 3 | presence.ts:567 | **TRUE-BUT** | `for (const id of [...routed.keys()].sort())` allocates every tick, but the file records a measured decision that a signature/fold cache was tried and **lost** (presence.ts:496-501: "it is out"). The cost is real and already accepted; not a defect to fix. |
| 4 | presence.ts:201 | **TRUE** | `setPodium` compares membership only; `paintPodium` (the only writer of the names, :217) is called from there and nowhere else (grep: one caller). A rename with unchanged membership never repaints. |
| 5 | sidepanel.ts:112 | **TRUE** | `if (pages.some((one) => one.zone === zone.id)) return true;` returns before comparing `url` (computed at :108). |
| 6 | proximity.ts:93 | **TRUE** | `const b = them.zones.find((one) => one.id === a.id);` inside the per-pair loop. Mechanical, Low. |

### sweep4 — world loop

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | roomworld.ts:400 | **TRUE** | `const world = await loadWorld(...); if (gen !== generation …) return; sheets = await loadSheets(); if (gen !== generation …) return;` — the assignment happens before the second check, so a losing load can write the module global. |
| 2 | roomworld.ts:422,597 | **TRUE** | `if (view) view.destroy(); view = new WorldView(canvas, world);` with `constructor { const ctx = canvas.getContext('2d'); if (!ctx) throw … }` (world.ts:674). The catch (`roomworld.ts:597-600`) only `worldSet(false)`; `view` keeps the destroyed object. |
| 3 | roomworld.ts:805 | **TRUE** | `posFrame(…, avatarIndex(), …)` per send; `avatarIndex()` = `parseInt(load('avatar') \|\| '0', 10)` (world.ts:141) — a localStorage read on the send path. |
| 4 | roomworld.ts:400 + world.ts:173 | **TRUE-BUT** | `loadSheets` loops `AVATARS` and `loadImage` on every `worldEnter`. The HTTP bytes are cache/304; what repeats is a fresh `Image` decode per sheet per move. "Re-fetches" is overstated. |
| 5 | roomworld.ts:1291,1329 | **TRUE** | `step` → `judgePairs` → `route` → `paintRowParts` (:1329), then `paintTick` → `paintStatusMarks` → `paintRowParts` (:1291). Twice per tick. |
| 6 | roomworld.ts:963-969 | **TRUE-BUT** | No generation capture around `await partExists(to)`, true. But the move is guarded downstream: `worldEnter`'s `if (gen !== generation \|\| state.leaving) return;` and `movePart`'s `if (!landed \|\| !view)` restore path. The stated "leave during the HEAD still runs `worldLeave(true)`" is real but self-corrects. |

### sweep5 — media / effects

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | devices.ts:780-800, 956-971 | **TRUE-BUT** | The await/no-recheck exists (`await lookRestart()` after `state.camTrack = track`), but the stated consequence is wrong: `disableCam` sets `camTrack=null`, calls `lookStop()` which detaches (`attach(peer,'video',null)`), and stops the *new* track (it is `state.camTrack` by then). The camera track is **not** left on senders. What can leak is a **drawn** track re-published by a `lookStart` that straddled the disable. See careful-claims note below. |
| 2 | look.ts:288 vs :2401 | **TRUE** | `document.addEventListener('visibilitychange', () => pipe.wake && pipe.wake())` adds an arrow; `lookStop` removes `p.wake` (`if (p.wake) document.removeEventListener('visibilitychange', p.wake)`). Different function → removal is a no-op; one leaked listener per `lookStart`. Still true on `audit/effects-hidden` (line 304/2497, same shape). |
| 3 | screen.ts:144-161 | **TRUE** | `startShare` has no `if (state.screen) return`; `state.screen = display` is set only after `await getDisplayMedia`. Two quick clicks open two captures; the second overwrites `state.screen` and the first is never stopped. |
| 4 | room.ts:360-367 | **TRUE** | `leave` does `stopTracks(state.screen); state.screen=null;` + tile removal, and does not call `releaseShareEnded`, disconnect `own.screenSource`, or `replaceScreenTrack(null)` (screen.ts:199-222 has all four). |
| 5 | devices.ts:260-267 | **TRUE-BUT** | `const wasOn = state.cam; await adoptCam(track); if (!wasOn) track.enabled=false;` — `adoptCam` does `publishTrack(track)` before the flag. So it is attached-then-disabled. But `attach` gates on routing/pass and a disabled track is black; real, but cosmetic next to #1. |
| 6 | audio.ts:356-363 | **TRUE-BUT** | `if (want === 'off') { state.micSource.connect(state.micGain); state.denoiseOn=false; }` with no `dropMicFilter()`. The filter is left **unfed** (`disconnectQuietly(state.micSource)` ran), so it outputs silence into the gain; `state.denoiseEngine` stays stale but `setNoise(on)` drops it before reuse. A leak of a node, not a wrong signal. |
| 7 | devices.ts:76-109 / look.ts:2253-2260 | **TRUE** | Two row builders exist; `own.freezeVideo` is created at look.ts:2253-2259 and grep finds no removal path (only `freezeVideo: null` and the two reads). Live `srcObject` retained. |

### sweep6 — worky sandbox

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | bounds.ts:446 | **TRUE** | `return raw.trim();` vs `static/script-host.js:363` `send({ k: 'rdl', room: text })` untrimmed; the doc claim is "refuses and never repairs". |
| 2 | script-host.js:115-116 | **TRUE-BUT** | `UI_PANELS_MAX`/`UI_ROWS_MAX` are declared in the frame and read nowhere in it (frame caps at `UI_TABLE_MAX = 32`, :665/:699). But the **page** enforces 3/5 (`uiapi.ts:162,290`), so the frame's 32 is a superset bound, not a missing limit. The Go pin holds two numbers the frame does not use — cosmetic. |
| 3 | scripthost.ts:1126-1142 | **TRUE-BUT** | `close()` does not clear `said`/`events`/`npcs`/`zonesSent`, true. But the host is not reused: `startScript` makes a fresh `openBox` (scripthost.ts:1226) and `worldLeave` calls `host.close(); host = null`. The stated "record outlives the map in a page that reuses the host" does not happen. |
| 4 | script-host.js:440,476 | **TRUE** | `const x = Number(msg.x);` in `onPos`/`moveTo` vs `typeof`-guarded `roomTiles`. Inconsistent spellings, both bounded. Low. |
| 5 | script-host.js:290-292 | **TRUE** | `if (perPlayer.size >= STATE_MAX) return;` inside the `for` — abandons the whole list; the page's `stateEntries` drops per-entry. |

### sweep7 — identity / pins

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | identity.ts:557 | **TRUE** | `loadPins()` only `own.pins.set(...)`; `sweepPins` is reached only from `pinWrite` (:782). `banLoad` does call `sweepBans` (bans.ts:120). Cap not applied on load. |
| 2 | identity.ts:886 | **TRUE (security)** | Proved with a node probe against the bundled module (see careful claims): on a fresh page the label lookup returns nothing, **zero** revocations are written, and the replaced key reads `known`. |
| 3 | identity.ts:816 | **TRUE-BUT** | `pinPeer` does delete the revocation row, true. But the gate offers "pin this device" only when `pinState(peer) === 'new'` (gate.ts:1268); a revoked key reads `rollback`, so the button shown is "this device was reset". The only caller that can pin a rollback key is the e2e hook `boot.ts:192`. Reachability as stated is wrong. |
| 4 | identity.ts:212 | **TRUE** | `idbAll` is `s.getAll()` (values only, :211); `sweepPins` deletes `pinKey(rec.room, rec.fp)` (:646), which for a row with no room is `roomFpKey('', undefined)` — not the store key. The junk row survives every load. `bans.ts` has the same shape. |
| 5 | identity.ts:60 | **TRUE** | `pinValid` bounds only `typeof === 'string'` and `length > 0` for `fp`; no upper bound on `label`/`fp`/`room`. The 32-char cap lives on the write path (:802,:852). |
| 6 | state.ts:86,95 | **TRUE-BUT** | `idKey` and `banned` are single-module page-globals living in the shared bag; true, but it is a consistency nit with no behaviour attached (`own.pins`/`own.revoked` show the pattern). |
| 7 | identity.ts:775 | **TRUE** | `let pinSerial = 0` per module instance, while stored rows keep the writer's serial; `prunePins` tie-breaks on `[last, serial]`. A new pin in the same millisecond can sort before an old one after reload. |

### sweep8 — HTTP / assets

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | omni.go:118-138 | **TRUE** | `omniSum` locks, checks the map, **unlocks**, hashes, locks, stores. No singleflight: N concurrent `/omni/models` all miss and stream the file. |
| 2 | omni.go:119 | **TRUE** | Cache key is `name + ":" + size + ":" + modified` with `st.ModTime().Unix()` (:78) — whole seconds. Same-size replace within the second returns the old hash. |
| 3 | main.go:470-499 + artifacts-check.sh | **TRUE-BUT** | `unpackArchive` trusts the tgz; `artifacts-check.sh` only checks git/embed. But the *pq.wasm* half is now checked on `audit/residual-sec` (773f744 `internal/artifact`): pack and `-static-dir` refuse a module the record does not name. The `static.tgz` archive itself remains unchecked — that is the open part. |
| 4 | vosk.go:181-193 | **TRUE** | GET+gzip goes through `http.ServeContent(w,r,"",mod, bytes.NewReader(body))` with `Content-Encoding: gzip`; HEAD serves `f` with no encoding. Range is served over the gzip stream while HEAD reports the raw size. |
| 5 | vosk.go:180, omni.go:289 | **TRUE** | `Cache-Control: no-cache` set, no `ETag`; main assets get `h.Set("ETag", tag)` (main.go:288). Revalidation falls back to `If-Modified-Since`. |
| 6 | main.go:432-451 | **TRUE** | The `dir != ""` branch reads files verbatim; `keyIndex` is only in `cmd/pack` (`writeMember`, :138). `static/index.html` carries literal `?v=20261129a` (line 479). Dev serves source keys, pack rewrites. |
| 7 | main.go (structure) | **TRUE** | `wc -l main.go` = 902; the four seams named exist and `main()` is small. A refactor suggestion, not a defect. |

### sweep9 — boot / UI

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | index.html:93 | **TRUE** | `grep -n 'id="path"' static/index.html` → 71 and 93, identical `<select id="path">` blocks. |
| 2 | boot.ts:855 | **TRUE** | `$('path').addEventListener('change', …)` binds the first node; the second has no listener and `$('path').value` reads only the first. The advanced control is inert. |
| 3 | room.ts:183 | **TRUE-BUT** | The button is disabled at :229, after `await ensureReady()`, true. But `own.entering` is set at :184 and the guard `if (own.entering \|\| state.ws) return;` refuses a fast second submit regardless. Only the button's visual state lags. |
| 4 | room.ts:231 | **TRUE-BUT** | `store('room', state.room)` at :213; the `ensureReady` failure sets `state.room=''` and returns (:231-233) without clearing the stored room — true, stale stored room. The "`finally` does not reset `state.leaving`" half is not demonstrated: `state.leaving=false` is set at :207 before that failure path, and only `leave()` (catch) sets it true. |
| 5 | boot.ts:483 | **FALSE** | The claim is that a second call "re-captures the overwritten hint text". It does not: `if (!modeHintHome) modeHintHome = hint.textContent \|\| '';` captures only when empty, so the original survives every later call. |
| 6 | boot.ts:135 | **TRUE** | `get state() { return state; }` plus `setLook/setBackdrop/…` are exposed on `e2eApp` — write access a person does not need. By design for the tests; still true. |
| 7 | state.ts:21 | **TRUE** | The bag is large (sweep counted 74 fields; the file's own comment cluster is right). A design observation. |
| 8 | boot.ts:1207 | **TRUE** | `Object.assign(globalThis, { state, disableCam, enableMic, … })` puts the whole bag on `window` for tests as well as `e2eApp`. |

### sweep10 — tests / build

| # | file:line | verdict | evidence |
|---|---|---|---|
| 1 | suite-list-test.mjs:75 | **TRUE** | The guard only compares `test:list` names against `*-test.mjs` on disk; it never runs a suite. `identity-bundle-test.mjs:59` / `seal-burst-test.mjs:45` `console.log('skip: …'); process.exit(0)`. |
| 2 | loader-parity-test.mjs:64 | **TRUE** | `run-tests.mjs` marks a skip with `/^SKIP\b/m`; `identity-bundle-test.mjs:60` prints lowercase `skip:`, so it counts as `ok`, not `SKIP`. |
| 3 | pad-ladder-test.mjs:200 | **TRUE** | `if (fs.existsSync(wasmPath) && fs.existsSync(execPath)) { … }` with no `else`; a checkout without the artifact silently passes the "stub agrees with the real module" check. |
| 4 | tools/e2e/run-all.js:118 | **TRUE** (e2e tip) | On `e2e/wa-features`, `NOT_A_SUITE = new Set([...])` with no liveness check, unlike `NOT_A_TEST`'s `staleExceptions` (suite-list-test.mjs:88). |
| 5 | Makefile:105-142 / :275 | **TRUE** | `check: artifacts-check typecheck lint readme-check smoke` on both `main` (:147) and `e2e/wa-features` (:275); `e2e-all` exists as a target and is not in `check`. |
| 6 | run-tests.mjs:167 | **TRUE-BUT** | `const TIMEOUT_S = rawTimeout === undefined ? 300 : …`, true; but the timer is armed **per part** (`run(part)` → `setTimeout(…, TIMEOUT_S*1000)`), and `RUN_TESTS_TIMEOUT` overrides it. It does not "turn the whole run into failures". |

---

## §2 False and wrong-severity claims (blunt)

**FALSE — sweep 9 #5.** `boot.ts:483` `paintLinkMode` does **not** re-capture the
overwritten hint. The line is `if (!modeHintHome) modeHintHome = hint.textContent || '';`
— it captures once and keeps the original for the life of the page. Nothing to fix.

**Wrong severity / wrong consequence (kept as TRUE-BUT):**

- **sweep 5 #1** — the *raw camera track* is **not** left on the senders.
  `disableCam` sets `camTrack=null`, and its `lookStop()` detaches every sender
  (`attach(peer,'video',null)`), and it stops the new track (which is
  `state.camTrack` by then). The real race is narrower: a `lookStart` that was
  already awaiting can re-publish the **drawn** track after the disable.
- **sweep 7 #3** — the UI never offers `pinPeer` for a `rollback` key:
  `gate.ts:1268` shows "pin this device" only when `pinState(peer) === 'new'`.
  Only the e2e hook `boot.ts:192` can re-arm a revoked key. The delete is real;
  the "one click on the chip re-arms it" story is not.
- **sweep 6 #3** — the `said`/`events`/`npcs`/`zonesSent` arrays are not left
  alive in a reused host: `startScript` builds a fresh `openBox` every call and
  `worldLeave` nulls the host. Memory is collected with the box.
- **sweep 2 #1** — "no ceiling" is wrong; `pruneLocked` sweeps at 1024 entries
  and drops anything older than two windows. Growth is bounded by addresses in
  2×window, not unbounded.
- **sweep 9 #3** — `own.entering` already refuses the fast second submit; only
  the button paint lags.
- **sweep 10 #6** — the timeout is per part, not "the whole run".
- **sweep 4 #4** — sheets are not re-*fetched* per move (browser cache/304);
  they are re-*decoded*.
- **sweep 3 #3** — the presence allocation is real, but `presence.ts:496-501`
  records that a fold/signature cache was measured and lost. It is a considered
  cost, not an oversight.

---

## §3 Already fixed in a branch

| what | branch / commit | proven? |
|---|---|---|
| `bad-frame` restarts the links, not just a line | `audit/residual-sec` **fc7bd0e** — `badFrame()` restarts every `peer.pass.done` pair (rate-limited to one per 20 s), plus `badframe_test.go` and `client/tools/badframe-test.mjs` | Proven by reading the diff and the handler: `else if (msg.code === 'bad-frame') { … badFrame(); }` and `sealedRestart(peer, true)` inside `restartAfterBadFrame()`. So **sweep 1 #4 is not open.** |
| pq.wasm digest checked at pack and at `-static-dir` | `audit/residual-sec` **773f744** (`internal/artifact/artifact.go`, `cmd/pack` `requirePqModule`, `main.go` `loadAssets`) | Read; `docs/ARTIFACT_INTEGRITY.md` on the branch states B is implemented. Partially closes **sweep 8 #3** (the `static.tgz` archive itself is still unverified). |
| door moves guest between rooms; `joinedPass`; `acrossWord(null)` | `audit/world-door-map` bba6c15 / 635e919 | Not a sweep finding — the `e2e-ownership` report already says `door` is a branch conflict, not a bug. |
| camera-switch publish path | `audit/effects-hidden` 94c8d6d / 81de7f6 (`adoptCam` no longer hands a raw camera under an effect; `lookCamera()` is the one picture) | Read. **Does not add a generation guard**, so the `disableCam`-during-`lookStart` race of sweep 5 #1 is not fully closed; the branch is still being reworked. |

---

## §4 The five worth doing first (by evidence, not by label)

1. **sweep 2 #2 — `budgetKey` reads `p.room` without the hub lock.** Evidence:
   race detector output at `signaling.go:828`. Fix in `signaling.go` / `hub.go`:
   snapshot the room id under `h.mu` (pass it in) instead of reading the field.
2. **sweep 3 #1 — `posForget` for an away-*part* peer kills the pair's position
   stream for the rest of the call.** Evidence: two-instance node probe
   (4005/4005 frames dropped after the sweep) plus browser proof in
   `e2e-ownership.md` (`pos-rate` 0 places, `presence-box` missing name,
   `world` "in the conversation [far]"). Fix in `roomworld.ts`: forget on peer
   membership, not on `herePoints()`, and keep the seq tables across a part
   move (`worldLeave`'s `posReset()` is the sibling defect — see §5).
3. **sweep 7 #2 — `resetDevice` writes no revocation when the label does not
   match.** Evidence: node probe over the bundled `identity.ts` — fresh page,
   pin `bob`, key changes, `peer.pinLabel === ''`, `resetDevice(peer,'')` →
   `revoked rows: []`, old key reads `known`. Fix in `identity.ts:874` /
   `gate.ts:1273`: revoke by the old fingerprint from the closed pair, not only
   `pinHeld(room, name, fp)`.
4. **sweep 2 #5 — kind memory evicts a re-remembered id.** Evidence: Go test
   reproduced (`id0 still remembered: false`). Fix in `hub.go:127-139`:
   move-to-back on re-remember.
5. **sweep 2 #4 — a failed TURN mint still spends `iceMinted`.** Evidence: read
   of `mintFor` + `iceServersFor` (STUN appended before the TURN error, so
   `len(ice)>0`). Fix in `signaling.go:548`: spend the mark only when a TURN
   credential is in the list, else answer `relay-off`.

---

## §5 What the sweeps missed (only what I actually saw)

1. **`worldLeave` calls `posReset()` unconditionally, so a *part* move (a door
   inside the room, `movePart` → `worldLeave(true)`) wipes both sequence tables
   for a pair whose session did not change.** `roomworld.ts:692` sits *after*
   the `if (!keep) { stReset(); posDropReset(); }` block, so it runs for
   `keep=true` too, while the comment right above it says "a move between parts
   keeps them, because it is the same call" (about the drop counters). Measured:
   after one side's `posReset()`, the first 5 frames of the live pair are
   dropped (`open`), then the `n=0` fallback in `openBody` recovers. This is the
   same user-visible failure as sweep 3 #1 and is not a separate sweep row.
2. **Megaphone: `setVoiceReach` is applied before `route`** (`roomworld.ts:1174-1175`),
   so a listener already in earshot has no track to the newly-podiumed speaker.
   Browser-proven in `e2e-ownership.md` (inbound packets flat at 76 for 6 s).
   No sweep names it.
3. **Floor: the guest who made the room has no admin**, and the floor text is
   written on the `#visitors` head (`e2e-ownership.md`). No sweep names it.
4. **Documentation drift I checked while reading (all TRUE against `main`):**
   `README.md:263` says `-turn-ttl` defaults to `1h`, `config.go:115` is
   `10*time.Minute`; `README.md:375` gives `joined` an `ice[]`, `handleJoin`
   (`signaling.go:938`) writes `self`, `mode`, `admit` and no `ice`;
   `docs/E2E.md:51` says "about 5.2 MB", the built `static/pq.wasm` is
   6,264,576 bytes. These are `code-flow.md`'s drift items, confirmed.
