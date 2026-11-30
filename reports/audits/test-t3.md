# Slice T3 — identity, pins, bans, stores: are the tests real?

Scope audited: `client/tools/{pin-scope,pin-reload,identity-reload,identity-bundle,banlist,chatstore,wait-record,seat-flag,seat-order,one-pad,pad-ladder,pad-record,hold-seat,join-seat,admit-permission,claim-bound,visitors}-test.mjs`, plus `client/src/state/{identity,pinlist,chatstore,prefs}.ts`, `client/src/p2p/{bans,banlist}.ts`, `client/src/state/scoped.ts`, `client/src/ui/chat.ts`.

All 17 scripts pass on `HEAD` (verified). Mutations were run in `cp -a` copies under `/tmp/opencode/t3/`; sources were not modified. Old trees for the red-on-old check were extracted from git history with `git archive`.

Note: `prefs.mjs`, `scoped.mjs`, `banlist.mjs` do **not** exist under `client/tools/`; the modules live in `client/src/state/`/`client/src/p2p/`. There is no dedicated `prefs` test — `prefs` is exercised only inside `pos-restore-test.mjs`. `scoped.ts` has no test of its own (covered indirectly by the ban/pin tests).

---

## Table

| File | Claim (as the header states it) | What the assertion actually reads | Verdict | Missed mutation (seen passing) | Sev |
|---|---|---|---|---|---|
| **pin-scope-test.mjs** | 1. "pinned in room A is `new` in room B, under any label" | `pinState` on a fresh `page()` import over the same shim DB; also `db.rows('pins')` key includes room | **real** (red on `acba17d`, `add54fc`) | — | — |
| pin-scope | 1b. "a reload knows room A's key in A, and not in B" | two pins, second `page()`, `pinState` per room | **real** | — | — |
| pin-scope | 2. "same label, different fingerprint = changed; only that room asks" | `pinPeer(...)==='changed'`, `pinState`, `db.rows` untouched | **real** | — | — |
| pin-scope | 3. "reload keeps the pin: known, counted once, label kept; not a change" | second import, `own.pins.size===1`, `pinState==='known'`, `pinLabelOf==='bob'`, `first` preserved | **real** | — | — |
| pin-scope | 4. "TOFU default; no load adopts anything" | `pinState==='new'`, `own.pins.size===0` before and after a reload | **real** | — | — |
| pin-scope | 5. "revoke is alarm in its room, stranger in the next" | `pinState==='rollback'` room A, `'new'` room B, `own.revoked.get(roomKey)` has `.room` | **real** (but crashes, see #5) | — | — |
| pin-scope | 5b. "revocation in one room survives a pin+reset in another" | both `roomKey` rows present, third load both `'rollback'` | **real** (red on `e215e90`) | — | — |
| pin-scope | 5c. "a reset finds the device it replaced under another name" | `resetDevice` with `label ''`, old key `'rollback'`; 2-pin room revokes nothing | **real** (red on `c3e2095` parent) | — | — |
| pin-scope | 6. "legacy label-keyed store is set aside, not trusted" | `moveLegacy` puts into `legacy`, deletes from `pins`; page `pins.size===0` | **real for the *happy* path only** | m2 (delete-before-verify) still passes; m8 (put no-ops) caught | **High** (below) |
| pin-scope | 7. "revocation is not the label; survives rename/forget" | `renamePin`, `forgetPin`, `pinState==='rollback'` after each | **real** | — | — |
| pin-scope | 8. "a pin set aside by one load is read back by the next" | second `page()`, `own.legacy.size===1`, `first===1000` after adopt | **real** (m7 caught) | — | — |
| pin-scope | 9. "pins bounded as bans: room + browser caps, oldest goes" | `PIN_ROOM_CAP===32`, `PIN_ALL_CAP===256`, one room over cap → `own.pins.size===32`, `db.rows===32`, oldest 5 dropped | **proxy** — only the **room** cap is driven; the 256 **browser-wide** cap is only asserted as a constant `===256` | **m1** (browser cap removed) **still passes**, 70/70 | **High** |
| pin-scope (unstated) | — | the *no-room* guard `if (!room) return 'new'` | **no test at all** | the guard can be deleted; nothing red (see missing invariants) | **Med** |
| **pin-reload-test.mjs** | 1,2,3,5,6,7 (identity shapes, non-extractable handle, no CryptoKey, sealed reopens, broken record stays 'fresh', 224 rewrite) | real `ensureIdentity` over the shim; `db.row('id','self')` inspected for `CryptoKey`; real WebCrypto | **real** | — | — |
| pin-reload | 4. "pin is still `known` after reload; no false changed" | `second.own.pins.size===1`, `pinState==='known'`, `pinPeer` again `'known'` | **real** for the *WebCrypto-key-survives* half | — | — |
| pin-reload | "6. two tabs: the record is read twice, neither stalls" | two `page()`s, **sequentially** (await A then B), assert same pub + `took<1200ms` | **proxy** — it is a sequential re-open, not two in-flight handles; no `onversionchange`/blocked path is driven | a missing `onversionchange`/`dropDb` is invisible (m9: retry removed, all 3 pass) | **Med** |
| pin-reload | NOT PROVED section | honestly says browser clone/2-tab is not proved | **honest** | — | — |
| **identity-reload-test.mjs** | 1–7 (sealed/webcrypto reopen, broken stays fresh, peer pin survives, issue 222 signature-after, 224 row rewrite, real wasm) | real `ensureIdentity`, `verify` through the stubbed/real bridge, `zeroedSignature` control | **real** — the issue-222 check is a genuine differential (zero-seed control) | — | — |
| identity-reload | §7 real-module half | gated on `static/pq.wasm` existing, else prints `skip:` | **skip-on-missing-fixture** but honest; wasm *is* present in this tree, so it ran | — | Low |
| **identity-bundle-test.mjs** | #226: bundle has no `id`, curtain delivers key, handshake proves | real pq.wasm + real sealed/handshake modules | **real** | — | — |
| identity-bundle | whole file | `if (!fs.existsSync(wasmPath)) { console.log('skip'); process.exit(0); }` | **skip → exit 0 on a tree without the generated artifact**; in CI without `build.sh wasm` this whole test is a green no-op | — | **Med** |
| **banlist-test.mjs** | cap, expiry, key shape, torn record, stability | pure functions from `banlist.ts` only | **real as a unit test of `banlist.ts`** | — | — |
| banlist | (implied) the ban *store* works | — | **there is no test of `bans.ts`** (`banPeer`/`banLoad`/`unbanPeer`/`sweepBans`/`state.banned`). Persistence, admin-gate, and reload-adopt of bans are **unproven** | delete `banStorePut` call → every test still green | **High** |
| **chatstore-test.mjs** | key per room, line shape/caps, control/bidi strip, foreign/torn refused, restored bounded | pure `chatstore.ts` functions; `BOX_MAX===CHAT_STORE_MAX` | **real** for the codec | — | — |
| chatstore | "the browser keeps only CHAT_ROOMS_MAX logs, LRU" | **nothing** — `ChatBook.sweep()` lives in `ui/chat.ts`, unreferenced by any test (`CHAT_ROOMS_MAX>=1` is the only touch) | **unproven** — the room-count cap and the LRU drop have no assertion | remove `this.sweep(key)` from `flush()` → green | **Med** |
| **wait-record-test.mjs** | one owner of the switch; frame moves counter not switch | real `deliver`/`gate`; `state.waitingRoom`, `state.wait.on/n` | **real** (PAIR_SRC block documented) | — | — |
| **seat-flag / seat-order / hold-seat / join-seat / admit-permission** | seat is record-owned; flag follows seat; knock born held; join seat applied last; admit is a server frame | real `gate`/`peers`/`sealed`, recording socket, real `handle()` for join | **real** — behaviour-level, consequence assertions (`reachable`, `sent(guest,'audio')`, wire frames) | — | — |
| seat-flag / join-seat | "fails on the old tree with PAIR_SRC/JOIN_SEAT_SRC" | red-on-old hooks exist | **hook present**, but see reproducibility note (old trees must be extracted at the *module path* the test expects) | — | Low |
| **one-pad / pad-ladder / pad-record** | one seal/encode per broadcast; rung sizes; position padding split | instrumented `sealUtf8`/`btoa` counts; real frames | **real** for the perf/padding claims | — | — |
| pad-ladder | real-vs-stub agreement | gated on wasm; prints `SKIP` if it will not start | **skip-capable** but honest | — | Low |
| **claim-bound-test.mjs** | chain bounded in bytes not links; flood held ~0 bytes | real claimchain + Ed25519; measures bytes held | **real** — asserts the byte count, not words | — | — |
| **visitors-test.mjs** | present-only, no record, no storage, hidden for non-host | `stored.length===0`, `idbOpened.length===0`, `disk` keys; real `peers`/`gate`/`host` | **real** — "nothing written down" is proved by refusing indexedDB and recording localStorage | — | — |

Legend: **real** = fails on a product mutation that violates the claim (demonstrated or by red-on-old). **proxy** = asserts a constant/shape that can stay true while behaviour is wrong. **unproven** = no assertion reaches the code path.

---

## The three worst (with mutation output)

All mutations applied to a `cp -a` copy under `/tmp/opencode/t3/`; command `node client/tools/pin-scope-test.mjs`.

### 1. `m1` — browser-wide pin cap removed (`PIN_ALL_CAP` ignored) → **70/70 PASS**

`client/src/state/pinlist.ts`, `prunePins`: replaced

```ts
for (const rec of oldestOver(rest, allCap, oldestFirst)) over.add(pinKey(rec.room, rec.fp));
```
with `oldestOver(rest, Number.MAX_SAFE_INTEGER, …)` (i.e. the 256 browser cap is never applied).

```
$ node client/tools/pin-scope-test.mjs
… (70 PASS lines) …
all checks passed
```

Why: the test drives **one** room of 37 rows and checks the *room* cap (32); the 256 browser-wide cap is only read as `PIN_ALL_CAP === 256` and through `pruneBans` in banlist-test. Nothing pins across >8 rooms, so the all-cap branch is never executed. (I confirmed `m1` *is* visible to a cross-room probe: 12 rooms × 32 → base=256 keep, m1=384 — i.e. the suite could catch it, but does not.)

Header claim 9 says "a room **and the browser** have caps"; the browser half is a constant assertion, not a behaviour assertion.

### 2. `m2` — `moveLegacy` deletes the source **before** verifying the copy (the exact "renamed pin deleted by a stale-handle retry" class) → **70/70 PASS**

`client/src/state/identity.ts`, `moveLegacy`:

```ts
// before: put → read-back → delete if it matches
await idbPut('legacy', label, rec);
const back = await idbGet('legacy', label);
if (back && back.fp === rec.fp && back.first === rec.first) await idbDelete('pins', label);

// mutation: delete first, then put (unconditional)
await idbDelete('pins', label);
await idbPut('legacy', label, rec);
```

```
$ node client/tools/pin-scope-test.mjs
all checks passed        (70/70)
```

Why: the shim's `put` always resolves and always stores, so the read-back guard is decorative in this harness. Case 8 checks `own.legacy` was read back and `first===1000`, both of which the delete-first order still satisfies on a healthy shim. The whole *reason* `moveLegacy` verifies the copy ("a put that resolves but leaves nothing behind … keeps the source row") **has no test**: the shim never models a refused/no-op put. Contrast `m8` (put made a silent no-op *and* source deleted) → 5 FAIL, so the suite catches the no-op case only because the *row disappears*; the "resolve-but-write-nothing, delete-anyway" interleaving that the code comment promises to survive is untested.

This is precisely the shape the task names: a renamed/migrated pin lost to a stale-handle retry, and `pin-scope-test` passes through it.

### 3. `m5` — `renamePin` leaves a stale delete of the store row after the write (stale-handle retry deletes the renamed pin) → **70/70 PASS**

`client/src/state/identity.ts`, `renamePin`, after the `pinWrite`:

```ts
pinWrite({ fp: peer.fp, room, label: name, first: …, last: now });
idbDelete('pins', pinKey(room, peer.fp)).catch(() => {});   // mutation
```

```
$ node client/tools/pin-scope-test.mjs
all checks passed        (70/70)
```

Why: case 7 only checks `renamePin`'s return value and the **page copy** (`own.pins`, `pinState`) after the rename — it never reloads after a rename and never inspects `db.rows('pins')` for the renamed key. So a rename that updates the page but wipes the store row reads `known` for the rest of the session and `new` after the next load — and the suite cannot see it.

Proof that a rename-and-reload assertion *would* catch this (probe I added to a copy, `scratch2.mjs`):

```
=== base (correct rename):        RENAME: known after reload [known],  label [robert]
=== m5  (store row deleted):      RENAME: known after reload [new],    label [""]
```

i.e. the product bug is real and the shipped test simply never does the reload-after-rename.

Supporting mutations I ran and **did** catch (good) vs. **missed** (bad):

| id | mutation | result |
|---|---|---|
| m3 | `pinPeer` clears **every** room's revocation of the key ("today's bug" shape) | **caught** — 2 FAIL (5b) |
| m4 | cap enforcement (`sweepPins`) disabled | **caught** — 3 FAIL (room cap) |
| m6 | revocation never written to the store (page copy only) | **caught** — 3 FAIL |
| m7 | `loadPins` does not read `legacy` back | **caught** — 2 FAIL (case 8) |
| m8 | `moveLegacy` put no-ops, source deleted | **caught** — 5 FAIL |
| m9 | stale-handle retry (`idbRequest`) removed entirely | **missed** in pin-scope / pin-reload / identity-reload (all PASS) |

`m9` is worth naming: the retry loop in `idbRequest` is commented "a database another tab has just replaced" and no test ever delivers a `NotFoundError`/`InvalidStateError`/`TransactionInactiveError` to it, so removing it changes nothing.

---

## The good list (genuinely real)

- **pin-scope 1, 1b, 2, 3, 4, 5, 5b, 5c, 7, 8** — these read state through `pinState`/`pinLabelOf`/`verifiedPeers` and the shim DB, on real `fingerprint.mjs` fingerprints. They fail on the pre-fix trees where a `*_SRC`/`PAIR_SRC` hook can reach the module (`acba17d` for cross-room; `e215e90` for 5b). Case 5c fails on `c3e2095^`.
- **pin-scope 6 (happy path)** — real for "legacy is moved and not read"; m8/m7 red. Only the failure interleaving is missing.
- **pin-reload 1–7** — real `ensureIdentity`, real WebCrypto, asserts the *row* left behind (`db.row('id','self')` has no `CryptoKey`), which is a behaviour not a shape. The 224 rewrite check is a genuine upgraded-row test.
- **identity-reload 1–7** — the issue-222 check is a true differential: it compares the page's signature against a `zeroedSignature` control through the same honest stub, so an emptied seed fails. The real-wasm section is the assertion a stub cannot fake.
- **identity-bundle** — real pq.wasm, real curtain; asserts the decoded relay blob contains no `id` in any encoding.
- **banlist** — 29 assertions over `banlist.ts` pure rules; order-stable sweep, torn-record drop, TTL boundary are all real unit-level properties.
- **chatstore** — codec is real: field caps, bidi/control strip, foreign-room refusal, over-size pre-parse refusal, re-bounding on restore.
- **wait-record** — drives the real `deliver`/`gate`; asserts the *consequence* ("a guest that knocks after the stale frame is not born held") and has a real `PAIR_SRC` red-on-old.
- **seat-flag / seat-order / hold-seat / join-seat / admit-permission** — best in the slice: they assert behaviour a user feels (`reachable`, `sent(guest,'audio')`, the wire frame `{t:'admit',to}`, chat box disabled), not internal fields, and each names a concrete issue with a red-on-old hook.
- **one-pad / pad-ladder / pad-record** — instrument the actual encode/seal call counts and frame byte sizes.
- **claim-bound** — measures bytes the buffer holds (the issue's own metric), refuses a flood, keeps the honest widest chain assembling.
- **visitors** — "nothing is written down" is *proved* by installing an `indexedDB` that throws and a `localStorage` that records every write; the panel is driven through the real `host.paintVisitors`.

### Red-on-old reproducibility caveat (hooks)
- `pin-scope` uses `PAIR_SRC`; `seat-flag` uses `PAIR_SRC`; `join-seat`/`visitors` use `<NAME>_SRC`. All hook into **bundling the named source dir**. That works only if the extracted tree has the module at the *same relative path* the test's entry expects. `PAIR_SRC=/tmp/.../e215e90-src` (full `client/src`) works and shows 5c red. `PAIR_SRC` pointed at a `361f6cc` **state-only** dir fails to resolve `state/pinlist.ts` (that file did not exist then) — i.e. the "old tree" must be a complete `client/src`, which the doc comment implies but does not enforce.
- `join-seat`'s `JOIN_SEAT_SRC` expects `<dir>/p2p/gate.ts` etc. — the same "must be a full `client/src`" requirement.

So the red-on-old claims are real **when** a full pre-fix `client/src` is supplied; a partial tree errors out (a crash, not a clean red), which is a minor hazard for whoever runs them in CI.

---

## Store invariants with **no test at all** (the most valuable output)

These are the properties the code and comments promise that nothing in the suite exercises. Ordered by how close they are to today's lies.

1. **Load racing a write.** No test starts `ensureIdentity()`/`loadPins()` and issues a `pinPeer`/`renamePin`/`forgetPin` before it settles. `loadPins` *replaces* `own.pins` from a snapshot taken at `idbAll` time; a write that lands during that window is overwritten in the page copy (and the store/page then diverge). I reproduced this on unmodified source with a probe:
   ```
   FAIL  RACE: page copy and store agree on the label after a load racing a write
         [{"page":["bob"],"store":["robert"]}]
   ```
   The suite has no such case; every `page()` is `await`ed before any write. **This is the exact interleaving race 6 reproduced.**

2. **A load of an over-cap store is never bounded.** `sweepPins()` runs only from `pinWrite`; `loadPins` does **not** call `prunePins`. A store a pre-cap build or another tab left at 300 rows stays 300 rows in page and store after load. Probe on unmodified source:
   ```
   FAIL  LOAD: a load of an over-cap store bounds it  [{"store":300,"page":300}]
   ```
   No test seeds an over-cap store and reloads. Claim 9 quietly assumes the cap is enforced on the write path only — which is true, and therefore not a bound on what a load *adopts*.

3. **Second tab / `onversionchange` / `blocked` open / stale handle.** The shims all set `onversionchange: null` and `close(){}`; `idbRequest`'s retry on `NotFoundError|InvalidStateError|TransactionInactiveError` is never triggered. `m9` (retry deleted) leaves all three pin tests green. The "two tabs" block in pin-reload is two *sequential* opens, not two live handles.

4. **Reload after a *write* to the store, for every mutator except `pinPeer`.** Case 3 reloads after `pinPeer`; case 5/7 read `resetDevice`/`renamePin`/`forgetPin` results only in the same page. There is **no** "rename → reload", "forget → reload", "reset → reload" assertion on the *store rows* (m5 proves the gap). `forgetPin` never asserts its `idbDelete` landed across a reload either.

5. **`moveLegacy` failure interleavings.** The read-back guard is untested: a `put` that resolves and writes nothing, or a `get` that answers nothing while the source is still deleted. Only the all-or-nothing no-op (m8) is incidentally caught.

6. **The no-room guard.** `pinPeer`'s `if (!room) return 'new'` (a fix in `ad9dedb`, whose commit message claims "the empty-room page" was added to pin-scope) has **no check**: `state.room` is never left `''` in any block. Deleting the guard writes pins under room `''` with nothing red. (`ad9dedb`'s message says "pin-scope-test gains … the empty-room page" — it does not.)

7. **The whole ban store (`bans.ts`).** `banPeer`/`unbanPeer`/`banLoad`/`sweepBans`/`state.banned` are referenced by **no test** (`banlist-test` only covers `banlist.ts` pure rules). So: bans persisting across reload, the admin-role gate on write, lapse-on-load deletion, and the caps applied to the *store* are all unproven. A mutation that drops `banStorePut` is invisible to the suite.

8. **`budget` / `roots` stores.** `budgetStoreGet/Put/Delete` and `adoptRoot`/`roomRoot` (in `identity.ts`) have no test here. `rootfp-test` only checks `rootFingerprint` string slicing, not the recorded-root adoption/ownership (`adoptRoot` returning false for another identity's root). Mutating `adoptRoot` to ignore the stored root passed `rootfp-test`.

9. **`ChatBook.sweep()` (LRU over `CHAT_ROOMS_MAX` rooms).** Lives in `ui/chat.ts`, called from `flush`; no test reaches it. `chatstore-test` stops at the codec. The "least recently written room goes" invariant is unproven.

10. **`storageAudit()`** (the e2e "no session secret on disk" helper) is not exercised by any of these unit tests; it is the function that *would* prove the "no CryptoKey / no seed in the clear" claim end-to-end, and it has no harness here.

### One-line summary
`pin-scope-test` is a strong test of the *read* rules (cross-room, changed, rollback, legacy-adopt, cap-eviction on write) and genuinely fails on the pre-fix trees. What it cannot see — and what today's bugs lived in — is everything about **the store as a concurrent, persistent object**: a load racing a write, a load that adopts an over-cap store, a second tab/stale handle, and a reload *after* a mutation other than `pinPeer`. On top of that, three whole subsystems named in this slice's remit — the **ban store**, the **root store**, and the **chat-log LRU** — have no test that reaches them.
