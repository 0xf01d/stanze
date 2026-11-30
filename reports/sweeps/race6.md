# Race hunt — identity, pins, bans, local stores (`a3141a5`)

Read-only. Primitives driven with the real `identity.ts` / `bans.ts` bundled by
the client's own esbuild over a shared-store IDB shim (`/tmp/opencode/race6/shim.mjs`),
so two module imports are two tabs over one database. Probes: `p1`–`p12` in
`/tmp/opencode/race6/`.

Every finding below was reproduced. Probes that did **not** reproduce are listed
at the end as UNPROVEN so the coordinator knows what was ruled out.

| # | Finding | file:line | Severity |
|---|---|---|---|
| 1 | A taken-back revocation comes back on the next load: the old bare-`fp` `revoked` row is re-keyed, never removed, and `pinPeer` deletes only the new key | `identity.ts:588-592`, `identity.ts:833-836` | high |
| 2 | `renamePin`'s delete retried on a stale handle lands *after* its put: the renamed pin is deleted from the store | `identity.ts:872-875`, `identity.ts:200-205` | high |
| 3 | `sweepPins` evicts by key from the tab's own stale copy, deleting a row a second tab just re-pinned | `identity.ts:640-647`, `identity.ts:796-799` | medium |
| 4 | `loadPins` never sweeps, so an over-cap pin store is read whole on every load and stays over the cap for ever | `identity.ts:557-599` | low |
| 5 | `banLoad`'s `clear()` wiped a `banPeer` that landed during its read (page-only) | `bans.ts:111`, `bans.ts:78` | low (UNPROVEN trigger) |
| 6 | Two tabs renaming/resetting the same key disagree on its label until a reload | `identity.ts:921` vs `identity.ts:875` | low |

---

## 1. A revocation taken back by a click returns on the next load

**file:line** `client/src/state/identity.ts:588-592` (load re-keys), `:833-836` (`pinPeer` deletes), `client/src/p2p/banlist.ts`-style keying from `scoped.ts`.

**Interleaving** (single tab, store written by the build before `e215e90`):

1. A store row `revoked[<fp>] = {fp, room, label, at}` exists — the pre-`e215e90` key (bare fingerprint, room inside the record).
2. Load: `loadPins` reads it (`:588`) and does `own.revoked.set(roomFpKey(held.room, held.fp), held)` (`:591`). It does **not** rewrite or delete the stored bare-`fp` row.
3. The guest clicks "this device was reset"'s opposite — a deliberate pin of the revoked key in the same room. `pinPeer` reaches `:833` `if (revokedIn(...))`, deletes `own.revoked[roomFpKey(room,fp)]` and `idbDelete('revoked', roomFpKey(room,fp))` — the **new** key. The bare-`fp` row is untouched.
4. Reload: `loadPins` reads the bare-`fp` row again and re-keys it. `pinState` is `rollback` again.

**Real trigger** the deliberate "pin this device" click on a peer that reads `old key came back`, after a browser upgrade from a pre-`e215e90` build. Proven in `p1-revoked-rekey.mjs`:

```
after pin    keys: [ 'gsuf-…' ]        (the row the delete did not reach)
after pin    map : []                  (in-page: taken back, pinState 'known')
after reload keys: [ 'gsuf-…' ]
after reload map : [ '26:aaaa…gsuf-…' ]
pinState     : rollback   <- the click was undone
```

**What breaks** the guest's explicit "this was a real device, pin it again" answer to the alarm is silently reverted on the next reload; the room keeps refusing the key as a rollback. The alarm the user cleared comes back, and the pin they made reads `rollback` instead of `known`.

**Severity** high: a deliberate user action on the security-sensitive path is lost on reload, for every browser that upgraded with a stored revocation.

**Proof** `p1-revoked-rekey.mjs`, reproduced above. Fix shape: `loadPins` should `idbPut`/`idbDelete` the re-keyed row (rewrite under `roomFpKey`, delete the bare key) instead of only filling the map.

---

## 2. A rename's delete retried on a stale handle lands after its put

**file:line** `client/src/state/identity.ts:872-875` (`renamePin`: `pinForget` then `pinWrite`), `:200-205` (`idbRequest` retries by opening a **new** transaction), `:173-178` (`isStale`).

**Interleaving:**

1. `renamePin` calls `pinForget(room, fp)` → `idbDelete('pins', key)` (tx 1 queued), then `pinWrite(...)` → `idbPut('pins', key, row)` (tx 2 queued). In order the delete finishes first and the renamed row survives.
2. A second tab opens a new DB version, replacing this tab's handle (`onversionchange` closes it, `:152-155`).
3. Tx 1 is created on the closed handle → throws `InvalidStateError`. `idbRequest` catches it (`:201`) and calls `idbOnce` again — a **new** transaction, tx 3, created now.
4. Tx 3's delete runs *after* tx 2's put. The just-renamed row is deleted.

**Real trigger** a rename click in one tab while a second tab of the same origin triggered a version upgrade (or any handle replacement) at the same moment.

**What breaks** a pin is **lost**: in-page it shows the new label, the store has no row, the next load reads `new`. Proven in `p5-delete-after-put.mjs`:

```
renamePin answered        : known
in-page map label         : bobby
store keys after rename   : []            <- deleted
pinState after reload     : new
```

**Severity** high: the pin silently disappears on reload; the next join shows the guest as unverified and any honesty property of the pin list is gone for that key.

**Proof** `p5-delete-after-put.mjs`. The same retry-after-a-later-write shape applies to `pinPeer`'s `idbDelete('revoked', …)` (`:835`) and `forgetPin`, and to `resetDevice`'s put; the delete direction is the one that loses data.

---

## 3. `sweepPins` deletes a row a second tab just re-pinned

**file:line** `client/src/state/identity.ts:640-647` (`sweepPins` computes evictions from `own.pins`, deletes by key), `:796-799` (`pinWrite` calls it every write).

**Interleaving:**

1. Room is at `PIN_ROOM_CAP` (32). Tab A and tab B both hold the same 32 (both loaded the store).
2. Tab B re-pins the oldest key `fp-0` (a "still here" click). `pinWrite` writes `last = now, serial = …` for `fp-0` to the store. B's copy has `fp-0` newest.
3. Tab A, still holding its stale copy where `fp-0` is the oldest, pins a new key. `sweepPins` runs `prunePins([...own.pins.values()])`, decides `fp-0` is the one to drop, and calls `idbDelete('pins', pinKey(room,'fp-0'))` — deleting **B's newer row**.
4. Reload: `fp-0` is `new`.

**Real trigger** two tabs of one browser in the same room, one re-pinning a key the other's copy still ranks oldest, then the other pinning anything.

**What breaks** a pin is lost; the store now disagrees with tab B's map (B still shows `fp-0` known until it reloads). Proven in `p6-sweep-vs-repin.mjs`:

```
B re-pinned fp-0       : true
A swept; fp-0 row left : false   <- B's re-pin deleted
B map has fp-0         : true    (B disagrees with the disk)
after reload fp-0      : new
```

**Severity** medium: needs two tabs at the cap; loses a pin and leaves the tabs inconsistent until a reload.

**Proof** `p6-sweep-vs-repin.mjs`. The delete is by key, not by the `(last,serial)` the sweep decided on, so it cannot tell the row it meant from a newer one.

---

## 4. `loadPins` never sweeps: an over-cap store stays over the cap

**file:line** `client/src/state/identity.ts:557-599`. `sweepPins` (`:640`) is called only from `pinWrite` (`:799`). `banLoad` (`bans.ts:120`) *does* call `sweepBans` after loading; `loadPins` does not.

**Interleaving** not a race — a missing sweep on the read path:

1. The store holds 40 pins in one room (written by an older build, or by a page that crashed between `pinWrite`'s `idbPut` and `sweepPins`).
2. Every load reads all 40 into `own.pins` and writes nothing back.
3. A page that only reads (joins, shows the list, leaves) never trims it.

**What breaks** the promised bound ("a room keeps 32 pins and a browser 256") is not enforced on disk. Memory and the stored list stay over the cap indefinitely; the cap only bites the next time that page happens to pin something. Proven in `p9-load-no-sweep.mjs`: 40 rows before load, 40 in map, 40 on disk, still 40 after two loads.

**Severity** low (storage hygiene, no data loss; the file itself calls the cap "storage hygiene rather than a defence").

**Proof** `p9-load-no-sweep.mjs`. Fix: call `sweepPins()` at the end of `loadPins`, as `banLoad` calls `sweepBans`.

---

## 5. `banLoad`'s clear wipes a ban written during its read  — UNPROVEN trigger

**file:line** `client/src/p2p/bans.ts:111` (`state.banned.clear()`), `:78` (`banPeer` sets), `:104-121` (`banLoad`).

**Interleaving** if `banLoad` runs while a `banPeer` put is pending:

1. `banLoad` awaits `banStoreAll()`.
2. `banPeer` sets `state.banned[...]`, fires `banStorePut` (slow).
3. `banLoad`'s read answers, `state.banned.clear()`, re-fills from the rows it read — which do not include the new ban.
4. For the rest of the call the page enforces no ban on that key; the disk row survives for the next join.

Proven mechanically in `p12.mjs` (`after banLoad clear: false`, row on disk `true`), **but** `banLoad`'s only caller is `room.ts:287`, which runs before `connectWS()`, so no peer exists to click "ban" on. Reachable only if `banLoad` is ever called a second time without a socket teardown. **UNPROVEN** as a live trigger; documented so a future second caller is not surprised.

---

## 6. Two tabs disagree on one key's label until a reload

**file:line** `client/src/state/identity.ts:921` (`resetDevice`'s `pinWrite`) vs `:875` (`renamePin`'s `pinWrite`) — two `put`s on the same `pinKey(room,fp)` with different labels.

**Interleaving** tab A resets the guest (writes label `reset`) while tab B renames the same key (writes label `renamed`). Last put wins in the store; the loser's page keeps its own label in `own.pins` until reload.

**What breaks** no data loss, only a label the two tabs disagree on; the store settles one and the next load agrees. Proven in `p11-rename-vs-reset.mjs` (`store label: reset`, A `reset`, B `renamed`, reload `reset`).

**Severity** low (cosmetic inconsistency).

---

## Ruled out — probes that did not reproduce

- **`loadPins` snapshot overwriting a click** (`identity.ts:557-568`): mechanically a write not in the read's snapshot is overwritten when `.then` runs (`p7`), but `ensureIdentity` awaits `loadPins` before resolving and `identityLoad` is only reset on a create failure (`:729-732`), so no click can land during a load. **UNPROVEN / unreachable today.**
- **`adoptThisRoot` vs the join's `roomRoot` read** (`boot.ts:456-469` vs `room.ts:275-282`): the click's `setRoot` lands before `startAuthSeed`'s 1200 ms timer (`gate.ts:600-611`), so the made room still seeds step 0 (`p2`). **Not reachable.**
- **`moveLegacy` put/verify/delete across two tabs** (`identity.ts:624-634`): a second tab loading in the read-back window still leaves `legacy` holding the row and the first sighting intact (`p8`). **Not reachable.**
- **`pinPeer` erasing a revocation a second tab raised** (`identity.ts:833`): the click answers `changed` (label still held) and short-circuits before the delete (`p3`). **Design, not a race.**
- **`banLoad` vs a live ban click**: no click target exists during the load (`state.peers` is cleared in `leave`, the rail is emptied). See finding 5 for the mechanical form.
- **`ChatBook.forget` / `clearChat`** (`chat.ts:280-284`, `room.ts:519-529`): `leave` is synchronous from `state.room=''` to `clearChat`, and `state.self` is only set by the `joined` frame after `connectWS`, so no `chatSay` lands in the window. `forget` does leave `this.room` set, contrary to its comment, but the next `restore` reassigns it and no writer is reachable in between. **Not reachable.**
- **`prunePins` serial tie across tabs** (`pinlist.ts:120-128`): `serial` is per-page and restarts at 0, but the `last` comparison decides first; the tie only fires when two records share `last` *and* both sit at the eviction edge (`p10`, `p10b`). **UNPROVEN as reachable.**
- **`prefs.ts` place writes**: `placeKeeper` holds the cell and writes once per tile cross, all synchronous `localStorage` calls; no `await` between the check and the write. **No async boundary.**
- **`chatstore.ts`**: pure functions over a string, plus `ChatBook.flush` (synchronous `store()`). The `sweep` on write reads `keys()` and drops others' rooms, but it never touches the room being written. **No race.**

## Shared across tabs — what a second tab can do

- **Finding 1**: a bare-`fp` `revoked` row is shared, so tab A's take-back and tab B's load both miss the rewrite. Tab B does not need to be involved; any tab re-keys and re-alarms.
- **Finding 3**: a second tab's re-pin is silently deleted by the first tab's sweep.
- **Finding 2**: a second tab's upgrade is what makes the delete retry stale.
- **Identity record** (`id`/`idwrap`): `convergeRow` (`:368-376`) rewrites the row on load; two tabs both rewriting it write whole fresh objects (same key/shape) — a harmless last-writer-wins, no torn row. Not counted.
- **Bans**: `state.banned` is per page and both tabs write whole records under the same `banKey`; last writer wins, and the TTL/`by` fields differ only in `at`. Not counted.
