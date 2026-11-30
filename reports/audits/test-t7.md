# Root-package Go test audit (t7)

Scope: the 35 `*_test.go` files in `/root/stanze` plus `internal/pq` and
`internal/spake2`. Read-only on the repo; all mutation work was done in
`cp -a` copies under `/root/.cache/t7/` (scratch `/tmp` is a shared 32 GB tmpfs
that was full during the run). `go test` and `go test -race` were the only
actions against the tree; no server was started.

**Headline: the tests assert what the code does, not what the product must do.**
The origin check is decoration (every guard-weakening mutation of it passes),
the source-reading "bounds" tests pin that two copies of a constant agree — not
that either is enforced — and the `budgetKey` data race survives `-race`
because no Go test ever calls the writer and the reader concurrently.

---

## §1 Coverage table (root package)

`go test -coverprofile` + `go tool cover -func`:

- **total: 78.1% of statements** (139 `Test*` funcs in 35 files).
- internal/pq 81.2%, internal/spake2 91.4%.

### Functions at 0.0%

| function | file:line | what it guards | class |
|---|---|---|---|
| `runSweeper` | hub.go:495 | idle-room sweep loop (calls `sweepIdle`) | **lifecycle** |
| `waitSweeper` | hub.go:272 | shutdown join of the sweeper | lifecycle |
| `pruneLocked` | peer.go:270 | stale-key eviction in the join-window limiter | **rate-limit / auth-adjacent** |
| `broadcast` | hub.go:599 | relay fan-out to a room | **relay** |
| `startTURN` | ice.go:87 | embedded TURN relay startup | **relay / transport** |
| `ReadFrom` | ice.go:289 | relay UDP read path | **relay** |
| `voskJSGzip` | vosk.go:99 | vocab JS gzip cache | misc |
| `logLevel` | config.go:394 | debug level | misc |
| `main` | main.go:73 | process entry | misc |
| `WriteHeader`/`Hijack`/`Flush` | main.go:893/898/906 | test status-recorder shims | misc |

### Security-relevant functions at low coverage (not 0, but effectively unexercised)

| function | file:line | cover | note |
|---|---|---|---|
| `checkOrigin` | signaling.go:192 | **20.0%** | only the empty-Origin early-return is hit. Lines 198–222 — the `AllowedOrigin` match, the scheme/host/path/port rejection, the final `EqualFold(u.Host, r.Host)` — are **all 0%**. The one websocket test that dials sets `srv.upgrader.CheckOrigin = func(...) bool { return true }` (harden_test.go:1159), i.e. it replaces the function under test. |
| `requireServeOrigin` | config.go:310 | **10.0%** | only the empty-`AllowedOrigin` branch is hit (config.go:311-313). Every validation of a non-empty `-allowed-origin` (scheme, host, wildcard, path/query, credentials — lines 314-339) is 0%. No test anywhere sets `AllowedOrigin`. |
| `recoverSocket` | signaling.go:408 | 50.0% | panic recovery |
| `handleEnc` | signaling.go:653 | 56.5% | sealed relay frame handler |
| `acceptSocket` | signaling.go:324 | 71.4% | socket-cap door |
| `handleHold` | signaling.go:800 | 81.8% | hold/admit switch |

**The 0% security/lifecycle list to act on:** `runSweeper`, `waitSweeper`
(lifecycle), `pruneLocked` (rate-limit memory), `broadcast` (relay),
`startTURN` / `ReadFrom` (relay transport). And the near-zero pair
`checkOrigin` / `requireServeOrigin`, whose *deciding* branches are entirely
untested even though the function percentages look non-zero.

---

## §2 The `budgetKey` race — is it covered? Why does `-race` pass?

`budgetKey` (signaling.go:906) reads two Peer fields **without the hub lock**:

```go
func budgetKey(p *Peer) string {
	if p.leaveRoom != "" {      // line 907 — unlocked read
		return "room:" + p.leaveRoom
	}
	if p.room != nil {          // line 910 — unlocked read
		return "room:" + p.room.id
	}
	return "peer:" + p.id
}
```

`hub.leave` (hub.go:512) writes `p.leaveRoom = room.id` (hub.go:527) and
`p.room = nil` (hub.go:528) **under `h.mu`**; `sweepIdle` (hub.go:458) writes
both too (hub.go:474/479). The reader takes `s.budgetMu`, a *different* lock, so
there is no happens-before edge between the two.

**In production the two run on different goroutines:**
- Reader: `handleEnc` → `spend` → `budgetKey` runs on the connection's **read
  goroutine** (signaling.go:653 → 703).
- Writer: `socketClosed` → `hub.leave` runs from `p.close()`. That is called by
  `writeLoop` on a write/ping failure (peer.go:380,387 — the **write goroutine**)
  and by `handleWS`'s deferred `p.close()`; `sweepIdle` runs on the
  **`runSweeper` goroutine** (main.go:120).

So the race is real and cross-goroutine.

**Do any Go tests exercise it concurrently? No.**
- `sweepIdle` is only ever called **synchronously, on the test goroutine**
  (harden_test.go:371, 609, 777, 858 and the keepalive test at 834). `runSweeper`
  is never started in any test — it is called only from `main.go:120`.
- `spend(...)` and `hub.leave(...)` are always called **sequentially on the
  same goroutine** in the budget tests (harden_test.go:336-353, 356-385,
  260-282, 303-334).
- The full-socket tests await a close before sending again; no test has one
  goroutine relaying `enc` frames while the peer's socket closes on another
  goroutine.

**`go test -race ./...` passes today** — confirmed, all six packages `ok`
(stanze 38.9s, cmd/*, internal/pq, internal/spake2).

**Why the race is not caught:** there is no concurrent test. It is *not* a
"window too narrow" story. A probe added only in the scratch copy (one
goroutine looping `srv.spend(p,64)`, another calling `srv.hub.leave(p)`) makes
the detector fire immediately:

```
WARNING: DATA RACE
Read at 0x00c000040318 by goroutine 10:
  stanze.budgetKey()   signaling.go:907      // p.leaveRoom read
  stanze.(*server).spend() signaling.go:703
Previous write ... by goroutine 11:
  stanze.(*Hub).leave() hub.go:527           // p.leaveRoom = room.id
```

The detector reported the `p.leaveRoom` pair (line 907 vs hub.go:527); `p.room`
(line 910) is read in the same unlocked function and written at hub.go:528, so
it races identically — the probe simply observed the first branch's write first.
This is a **gap in the tests**, not a property of the code: the production
goroutine layout reaches the race, but no test puts the reader and writer on two
goroutines at once.

---

## §3 Five mutations (in `cp -a` copies; product guard weakened, tests re-run)

| # | guard mutated | product change | tests that FAIL | tests that still PASS |
|---|---|---|---|---|
| 1 | **Origin check** `checkOrigin` | final `return strings.EqualFold(u.Host, r.Host)` → `return true` (all rejection removed) | **none** | **all 139** — `ok stanze 28s` |
| 2 | **Admit state** `hub.admit` | deleted `if room.admitRight != p.id { return nil }` | `TestARefusedDecisionCostsNoFrameAndNoBudget`, `TestOnePageHoldsTheDoorAndAnothersAdmitIsDropped`, `TestClearRoomCommandsAreIgnored` | rest |
| 3 | **Socket cap** `liveSockets.acquire` | deleted the global-total check (`l.total >= l.all → socketAtTotal`) | `TestLiveSocketsGlobalCap`, `TestGlobalSocketCapRefusesTheDoor`, `TestGlobalSocketCapWarnsInTheProductionShape`, `TestLiveSocketsTotalCapUnits`, `TestGlobalSocketCapRefusesAtTheTotal`, `TestGlobalSocketCapLogsOnceAMinute` | rest |
| 4 | **Relay budget** `spend` | deleted the refusal branch `if b.tokens < 1 || b.bytes < size { return false }` (kept deductions) | `TestLeavingPeerLeavesTheRoomsTokens` (hangs → timeout, drain loop never ends); same loop sinks `TestBudgetIsTheRoomsNotThePeers` | rest |
| 5 | **Artifact hash** `artifact.CheckPQModule` | replaced `if got != want { return error }` with `return nil` | `TestPackRefusesAModuleTheRecordDoesNotName`, `TestLoadAssetsRefusesAModuleTheRecordDoesNotName` | rest |

**Reading:** four of the five guards are genuinely bristling — mutations 2, 3,
4, 5 all produce failures. Mutation 4's failure is a **timeout**, not an
assertion (the drain loop `for srv.spend(...)` never terminates once the refusal
is gone) — still caught, but fragile: it depends on a loop bound, not on an
explicit `want refused` assertion. **Mutation 1 is the smoking gun:** turning the
whole origin check into `return true` breaks **no test at all**. `checkOrigin`
is decoration: the only test that opens a real websocket replaces
`CheckOrigin` with `return true` itself, and `checkOrigin`'s rejecting logic
is 0% covered. `requireServeOrigin` (the config-side half of the same origin
surface) is likewise unexercised for any non-empty value.

---

## §4 Source-reading pins

What each reads, and whether it fails when the thing changes meaning:

- **`client_src_test.go`** — a helper (`findClientSrc`), 0 `Test*` funcs. It
  walks `client/src` (`WalkDir`, line 34) and matches a **bare filename**
  (`d.Name() == name`, line 38), requiring exactly one match.
  - *Moved file:* confirmed a move still matches. Moving
    `client/src/state/bounds.ts` → `client/src/zz_moved/bounds.ts` leaves all
    four bounds pins **passing** (`ok 0.017s`). So the pins do not pin a
    location — only that *some* file of that name exists. This is intentional
    (the comment at lines 10-14 says naming the directory is "how these tests
    went stale once already"), but it means "the test names a module at a path"
    is not asserted.
  - *Duplicate:* correctly refused — two `bounds.ts` fail with the `dupErr`
    message. So the one-match rule works.

- **`mapstate_bounds_test.go`, `nav_bounds_test.go`, `ui_bounds_test.go`,
  `room_bounds_test.go`** — read `static/script-host.js` (fixed path) and
  `clientSrc(t, "bounds.ts")` / `"config.ts"` / `"zones.ts"` (bare name,
  resolved), then regex-compare the **declaration text** of each constant
  (`const STATE_KEY = ...` etc.) between the two ends.
  - Changing a **value** is caught: setting the frame's `STATE_KEY` to a
    permissive regexp fails `TestFrameBoundsAreThePageBounds/state_key_alphabet`
    ("drifted").
  - Changing **enforcement** is NOT caught. In scratch I kept every `const`
    declaration intact but rebound the regexp and swapped all **9** uses of
    `STATE_KEY.test(...)` to a permissive one — the pin **passes**.
  - **Verdict: these are self-consistency ("the two copies agree") pins, not
    enforcement pins.** They go vacuously green with the actual guard neutered.
    As drift detectors they are fine; as security tests they assert nothing
    about the product behaviour.

- **`world_art_test.go`** — reads the real PNG art and map JSON
  (`static/world/map.json`, `maps/*.tmj`, `atlas.json`) and checks every map
  pixel is covered by an opaque tile (`TestFloorArtCoversEveryPixel`) and that
  `floor.marble` has no transparent rim (`TestMarbleTileHasNoTransparentRim`).
  This is a real property test over shipped bytes: a transparent rim returning
  would fail it. **Not vacuous.** Caveat: it only checks maps listed in `cases`
  (`TestFloorArtCoversEveryPixel`); a new map added under `maps/` and not listed
  is silently unchecked.

- **`static_refs_test.go`** — reads `static/index.html` refs and checks each is
  served. But `servedName` **re-implements** `requestRoute` (compares against
  `assetNames()`/`folderNames()`) instead of calling it, so it can agree with a
  router that is itself broken: it catches "index references a name not in the
  table", not "the table says served and the handler disagrees". Partly
  decorative. `TestIndexNamesTheEntryScripts` pins three literal `src=`/`href=`
  substrings — a presence check, not a route check.

---

## §5 `TestRelaySeesOnlyCiphertext` (internal/pq) — confirmed flaky

- **6 / 300** runs failed (`go test -run TestRelaySeesOnlyCiphertext`), matching
  the reported ~3/300 order of magnitude.
- A 3000-iteration probe of the same construction shows **only the `"bob"`**
  needle ever hits: `map[bob:22]` over 3000 runs (≈ 0.73%), and **0** hits for
  `"alice"` or `"secret words"`. So the flake is purely base64 ciphertext
  randomly containing the 3-character substring `"bob"`.
- **It should not assert on the encoded form.** `"bob"` is not in the plaintext
  (`{"n":"alice","x":"secret words"}`) nor in any header — it is a throwaway
  "name the relay might guess" tested by substring search over a long random
  base64 blob, where a 3-letter run is common by chance. Fix: drop `"bob"` from
  the needle list and/or assert on the decoded structure (e.g. `json.Unmarshal`
  the relayed body and require its keys ⊆ {epk,ct,sig,ok,b}), and assert the
  chat blob does not decode to the plaintext, rather than substring-searching
  the base64 for short English words.
