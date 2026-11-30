# Page state and the wiring seams — read-only review at `a3141a5`

Scope: `client/src/state/state.ts` (154 lines, **73** fields — the brief says 78; 73 is what the
parser and `layering-test.mjs:50` both count), `state/hooks.ts` (118), `base/wire.ts` (101),
`base/boot.ts` (1232, 58 imports), and the `up.*` seams.

Measurement basis: a writer is a source match for
`state.<f>` followed by `=`, `+=`, `-=`, `++`, `--`, `.push/.add/.delete/.set/.clear`, or a
subscript store `state.<f>[...] =`. Readers are any other `state.<f>` mention. "Free move" means
the writer module sits at or below every reader in the pinned group order
(`state` < `room` < `worky` < `audio` < `video` < `p2p` < `ui` < `base`), so moving the field
into the writer's module creates **no** new upward import. Gates run: `npm --prefix client run
check` clean; `layering-test`, `exports-test`, `groups-test`, `complexity-test` all PASS.

| file:line | change | win (measured) | risk | pinned by |
|---|---|---|---|---|
| `state/hooks.ts:26` + `base/wire.ts` (missing) | `up.audio.sendState` is declared and called 4× from `audio/audio.ts` but **never assigned**; add `up.audio.sendState = sendState` in `wirePage()` | 4 dead calls become live: a noise-filter change now ships `stateFrame.outFilter` to the room. 1 line. | low — `sendState` already idempotent/guarded at `flags.ts:29` | **no** — tests call `client.flags.sendState()` directly, which is why this regressed in `0899d2e` |
| `state/hooks.ts:34-35,86-87` | delete the 7 never-read slots `devices.attach/paintSelfCam/lookRestart/lookStop/lookTrack`, `host.wireAdmit/wireDots`; drop their 7 assignments in `wire.ts:60-64,86,87` | 7 slot lines + 7 assignment lines gone; `wire.ts:33` import disappears entirely; `lookRestart/lookStop/lookTrack` and `wireAdmit/wireDots` leave 2 import lists. **14 lines, 2 imports.** | low — all 7 have 0 readers since birth in `7bad082` | no (0 readers anywhere) |
| `state/state.ts:60` | delete `state.insideFps` (write-only: `room/room.ts:467`, `p2p/handshake.ts:426`, `room/host.ts:242`; 0 readers — the "quick return" was never written) | 1 field + 3 statements. `layering` state count 73→72. | low | no |
| `base/boot.ts:1223-1231` | drop `enableMic`, `disableMic`, `leave` from the `Object.assign(globalThis,…)` block | 3 of 6 exposed names are read by no test; 3 lines + 3 import names | low | no |
| `state/state.ts:59` | `state.status` → `state/status.ts` with a `setStatusBits()` (writer `room/presence.ts` already imports `status.ts`) | 1 field; `presence.ts` stops writing a byte that `status.ts` and `positions.ts` both decode | low, but **creates 1 upward edge** (`status.ts` is below `presence.ts`) | no |
| `state/state.ts:93` | `state.banned` → owned by `p2p/bans.ts` (10 refs) with an accessor; `room/room.ts` only *mentions* it in comments | 1 field; the only genuinely free single-module move found | low | no |
| `state/state.ts:30` | `state.iceAsked` → owner `p2p/handshake.ts` (the only module with the `legalPeerId` rule, line 416); other 2 writers only reset | 1 field; 3-writer contract becomes 1 owner + `resetIceAsked()` | low | no |
| `state/state.ts:41` | `state.waiting` — 4 writers (`p2p/gate.ts:759`, `p2p/signaling.ts:229`, `room/host.ts:220`, `room/room.ts:463`), 21 readers | make `p2p/gate.ts` sole writer via `setWaiting()`; `signaling.ts` currently writes it from the socket layer | **medium** — 21 readers, seat logic | partial: `hold-seat-test`, `pos-waiting-test`, `join-seat-test` |
| `base/boot.ts:143,155-448` | extract `senderName` + the `e2eApp` object to `base/e2eapp.ts`, imported once after `wirePage()` | **294 of 1232 lines (24%)** and **45 of 58 imports** leave `boot.ts` | medium — new module, test-graph | `roommode-path-test:736` pins only `paintLinkMode`, which stays |
| `state/hooks.ts:25-29` | the seam `audio` mixes both directions: `sendState` calls *up* into `ui/flags.ts`, while `refreshSelf`/`sealedSend` are called *up* by `ui/flags.ts` | rename to `flags` / split so the name matches the callee | low (naming only) | no |

## Detail

### 1. `up.audio.sendState` is a no-op — a real regression, not just dead weight
`state/hooks.ts:26` declares the slot; `grep -c 'up.audio.sendState\s*='` over the tree is **0**,
while `audio/audio.ts:364,551,567,574` call it. In `9d792b4b` those four sites were a *local*
`sendState()` inside `client/src/audio.ts` (same line numbers 364/551/567/574). Commit `0899d2e`
moved `sendState` into `ui/flags.ts` and rewired the four call sites to the slot — and **never
added the assignment**. The moved function is exactly what ships the noise-filter flags:
`ui/flags.ts:153 stateFrame()` emits `outFilter: state.denoiseOn ? state.denoiseEngine : 'off'`.
So today, toggling the noise filter or switching its engine never tells the room. Fix is one
line in `wirePage()`. Note `flags.ts` cannot be imported by `audio.ts` (it would be an upward
`audio → ui` edge), so the slot is the right mechanism — it is only the assignment that is
missing. No test caught it because every test drives `client.flags.sendState()` by name.

### 2. Seven slots that were born dead
`/tmp` slot scan over all files except `wire.ts`/`hooks.ts`: `devices.attach`,
`devices.paintSelfCam`, `devices.lookRestart`, `devices.lookStop`, `devices.lookTrack`,
`host.wireAdmit`, `host.wireDots` have **0 readers**. `git log -S` puts all seven in `7bad082`
("no rings, one wiring point") and they have never had a reader. The real calls go through the
sibling seams: `video/look.ts:2337,2509` uses `up.look.attach`, `audio/screen.ts:127` uses
`up.screen.attach`, `video/tiles.ts:270-271,330-331` uses `up.tiles.wireAdmit/wireDots`. So the
`devices.*` and `host.*` copies are pure duplication. Deleting them removes `wire.ts:33`
(`import { lookPublish, lookRestart, lookStop, lookTrack }` — only `lookPublish` survives, used at
line 65) and two names from the `room/host.js` import block. `boot.ts` keeps its own `look.js`
root import, so no edge changes. `layering-test` is unaffected (no field, no cycle).

### 3. The 78-vs-73 field count, and why most single-writer fields cannot move
The bag declares **73** fields, matching `layering-test.mjs:50 PIN.state = 73`. The brief's 78
does not reproduce. Of the 73, **21 have exactly one writer**. Running the group-order test on
those 21, only **7** are free moves (`micAway`, `lostSource`, `wasmOk`, `statsTimer`, `banned`,
`voiceTiles`, `noiseEngine`); the other 14 would put the field's accessor *above* an existing
reader and add an upward edge — the exact debt `groups-test` pins. And of the 7 free ones, **5
are already pinned by browser-test reads** (`micAway` ×10, `lostSource` ×5, `wasmOk` ×10,
`statsTimer` ×5, `muteOnHidden` ×1 in `tools/e2e/*.js`) — these are precisely the five the
`layering-test.mjs:43-48` comment says were moved out and had to come *back* because "a test
outside the bundle reads `globalThis.state`". So the bag is not 73 fields of laziness: ~60 are
either genuinely shared or held by an out-of-bundle reader. The only real single-module wins are
`banned` (detail 6) and the two dead/owner cases below.

### 4. `state.insideFps` — dead, with a comment that promises a feature
Written at `p2p/handshake.ts:426` and `room/host.ts:242`, cleared at `room/room.ts:467`, read
nowhere. Its comment ("for a quick return") describes a fast-path that was never written. Safe
delete: 1 field, 3 statements, `api` count 73→72.

### 5. `state.waiting` — the one real multi-writer hazard
4 writers, 21 readers. The defect is not the count but the *layers*: `p2p/gate.ts:759` owns the
seat decision, yet `p2p/signaling.ts:229` (the socket layer) also sets it from a `held` frame and
`room/host.ts:220` clears it from a menu action. A single `setWaiting()` in `gate.ts` with the
other two calling it would make "who may change this guest's held state" explicit. Risk is
medium because 21 readers branch on it; `hold-seat-test`, `pos-waiting-test` and `join-seat-test`
cover parts of the seat path, so the change is testable.

### 6. `state.banned` — the one free single-owner move
10 references, all in `p2p/bans.ts` (`get/set/delete/clear/size`); `room/room.ts:437` mentions it
only in a comment explaining why `leave` does *not* clear it. Moving the map into `bans.ts`
behind `banRead/banOf/banPeer/unbanPeer` (which already exist and are the only entry points)
removes 1 field and makes the "bans outlive the call" rule a property of the owner. No reader
outside `bans.ts` touches `.banned` directly, so there is no new edge.

### 7. `boot.ts`: the `e2eApp` block is a quarter of the file and most of its imports
The block at `boot.ts:155-448` is **294 lines**; `boot.ts` is 1232, so 24% of the entry point
exists only for the browser harness. Parsing each import against (a) the `e2eApp` block and (b)
the rest of the module: **45 of 58 imported names are read only inside `e2eApp`**. `build.mjs`
has no `define`/`minify`, so none of them are tree-shaken and all ship. Extracting the block plus
`senderName` (used only at `boot.ts:391`, inside `e2eApp`) into `base/e2eapp.ts` would cut boot to
~938 lines and ~13 imports, with the new module importing its 45 names itself. It must be
imported eagerly (tests read `window.e2eApp` on the same page; `room/presence.ts:67` reads
`e2eApp.presenceDebug`), and it only *sets* `win().e2eApp` at module scope, so
`import './e2eapp.js'` after `wirePage()` in `init()` is enough — no ordering hazard. This is the
single largest measured win in the slice, but it is a file move, not a one-liner; flagging it as
the highest-value option rather than the smallest.

### 8. Smaller, real, but not worth a commit alone
- `boot.ts:1223-1231` exposes six names on `globalThis`; `enableMic`, `disableMic` and `leave`
  are read by **no** test. Three dead lines plus their import names.
- `boot.ts` exports exactly one symbol, `paintLinkMode` (line 502), and it cannot move: the test
  `roommode-path-test.mjs:736` asserts on the source text `/paintLinkMode\(\)/.test(boot)`, and it
  is also called from `restorePrefs` (530) and the join handler (619). Correct as-is.
- The `up.audio` seam (`hooks.ts:25-29`) is misnamed: `sendState` is called *upward* by
  `audio.ts` into `flags.ts`, while `refreshSelf`/`sealedSend` are filled *from* `audio.ts` and
  called by `flags.ts`. Two of the three slots point the other way from the object's name. A
  rename (or splitting `sendState` into a `flags` seam) is naming hygiene only.
- `paintWaiting` is assigned to both `up.devices` and `up.host` (`wire.ts:59,84`) and
  `isRouted` to both `up.volume` and `up.devices` — not hazards: distinct consumer modules,
  idempotent assignment guarded by `done`, and no slot is assigned twice. Leave them.
- `state.keyWait` (writers `p2p/handshake.ts` + `p2p/frame.ts`, plus a `clear` in `room/room.ts`)
  is a genuine two-party protocol, not a hazard. Leave it.
- `state.iceAsked` has 3 writers but one real rule (`p2p/handshake.ts:416 legalPeerId`); moving it
  there with a `resetIceAsked()` collapses the resets in `signaling.ts:248` and `room/room.ts:522`
  into calls. Small, clean, but only 1 field.

### Not proposed
No rewrite of the 73-field bag. The evidence says most of it is load-bearing (shared readers or
out-of-bundle test reads pinned by `layering-test.mjs`), so the smallest changes that remove real
coupling are: the missing `sendState` assignment (detail 1), the 7 dead slots (detail 2), the
dead `insideFps` field (detail 4), the 3 dead globals (detail 8), and — if a file move is in
scope — the `e2eApp` extraction (detail 7).
