# Race hunt 7 — script host and painted DOM

Commit `a3141a5`. Read-only. Scratch: `/tmp/opencode/race7/`. No source changed.

Slice: `client/src/worky/{scripthost,roomapi,navapi,uiapi,mapstate}.ts`,
`static/script-host.js`, `client/src/ui/*.ts`, plus the call sites in
`client/src/room/{roomworld,room}.ts` that drive them.

Six findings below are **real and reproduced**. Three more are recorded as
UNPROVEN because a later read closed them; they are listed so the next hunt does
not re-walk them.

Baseline: `node client/tools/{room-api,ui-api,sidepanel,zone-script}-test.mjs` all
PASS on this commit, so none of these are caught by the shipped suites.

---

## 1. A peer event acknowledged as delivered, then dropped by the frame — HIGH

**`client/src/worky/scripthost.ts:935-948`** (`portEvent.event`), with
**`client/src/room/roomworld.ts:592`** (`eventBind(host…)`).

`event()` posts straight into the iframe with **no `phase` check**, while every
other early-arrival path in the same file holds until `ready`:
`state`/`playerState`/`pos`/`tags` use `seedHold` (`:970`, `:988`, `:1017`,
`:1039`), `zone`/`chat` use `pending` (`:1082`, `:1097`). `roomworld.ts:592` binds
the event target while the frame is still `loading` (the frame only says `ready`
after `await import(src)` in `script-host.js:1095`), so a peer `evt` that lands in
that window is posted into a frame whose `eventHandlers` map
(`script-host.js:138`) is empty — `onEvent` finds no handler and drops it.

Interleaving:

1. `worldEnter` builds the host and calls `startScript`, phase = `loading`.
2. `eventBind(host)` binds (`roomworld.ts:592`); `stBind`/`stSeed` follow.
3. A peer's sealed `evt` arrives → `handshake.ts:1267` → `eventIn` → `target.event(...)`.
4. `event()` posts and **returns `true`**; `events()` records it; `eventIn` does
   `if (target.event(...)) eventStats.recv++` (`events.ts:119`).
5. The frame has not run `await import` yet, so no listener exists for the
   message (the bridge's `addEventListener` at `script-host.js:555` is registered
   when the module body runs, which is the same turn as the import).
6. The frame finally says `ready`; the event is gone.

**Trigger:** any peer map script calling `WA.event.emit` while this guest's map
script is still importing — routine on a slow map script or a cold `/world/`
fetch, and guaranteed for a joiner racing a busy room.

**What breaks:** a counted delivery that never happened (`eventStats.recv`
over-reports), plus the map logic that event was meant to drive — a counter, a
"welcome" handler — never runs, with no error anywhere. Silently asymmetric
between guests.

**Proved:** `/tmp/opencode/race7/probe-event-early.mjs` — drives the shipped
`scripthost.ts` and the shipped `static/script-host.js` through one loopback:
`host.event('ping',…)` answers `true` while `phase()==='loading'`, the message is
posted, the handler runs **0** times, and a second event after `ready` arrives.
All 9 checks PASS.

**Fix sketch:** give `event()` the same `seedHold` treatment as `state` — queue by
`name` (newest wins) and flush in `scriptReady`, or return `false` while
`box.phase !== 'ready'` so `eventIn` does not count it.

---

## 2. `pagePaint` detaches and re-attaches every panel iframe on each repaint — HIGH

**`client/src/ui/sidepanel.ts:215`** (`body.replaceChildren(...nodes)`), comment at
`:202-205` says exactly the opposite.

The comment promises "every page stays mounted … taking a frame out of the
document and putting it back is a reload in every browser … `hidden` is a paint
and nothing else." But `nodes` (`:206-214`) contains the **same `tab.frame`
elements that are already children of `body`**, and `replaceChildren` is the
spec's *replace all*: it removes every existing child, then inserts the new list.
A node present in both is therefore detached and re-attached — precisely the
reload the comment says is avoided.

Interleaving (one tick, two zones):

1. Guest stands in zone `board` → `pagesOn` → `pageOpen` → `pagePaint` builds
   `frame#board` and mounts it.
2. Same tick (or a later one) guest enters zone `notes` → `pageOpen` →
   `pagePaint` again.
3. `body.replaceChildren(frame#board, frame#notes)` detaches `frame#board`
   (reload starts) and re-appends it (load restarts).

**Trigger:** entering a second zone whose area names a same-origin page, or
clicking any tab (`pageFront` → `pagePaint`, `:287`), or any zone enter/leave.

**What breaks:** the framed board/form the guest was reading is reloaded —
scroll position, typed form state and any in-page work are lost, and the page is
re-fetched each time. The module's stated design goal is defeated.

**Proved:** `/tmp/opencode/race7/probe-sidepanel-reload.mjs` — shipped
`sidepanel.ts`, DOM that records detach/attach: after the first `pageOpen` the
frame is `attached:1`; a second `pageOpen` gives `detached:1, attached:2`; a
`pageFront` tab click gives `detached:2, attached:3`. All 3 checks PASS. The
shipped `sidepanel-test.mjs` misses it because its fake `replaceChildren` does
not model detach (`client/tools/sidepanel-test.mjs:101`).

**Fix sketch:** only append/remove the delta (or set `hidden` on the existing
children and only `replaceChildren` when the set actually changed).

---

## 3. An in-flight stats round repaints the panel after the room was left — MEDIUM

**`client/src/ui/stats.ts:843-906`** (`updateStats`), against
**`client/src/room/room.ts:501-503`** (`stopStats(); clearStatsPanel(); hide`).

`updateStats` is `async`: it snapshots `state.peers` at `:851`, `await`s
`getStats()` at `:854`, then unconditionally does
`$('stats-sum').replaceChildren(…)` at `:894` and `body.replaceChildren(…)` at
`:900`. `stopStats()` only clears the interval — a round already parked on the
`await` keeps its continuation. `leave()` clears and hides the panel, then the
continuation resumes and repaints it with the departed room's guest cards,
`sealedCards()` and graphs. `own.statsBusy` is reset in `finally` (`:903`) but
nothing checks `state.leaving`, the room id, or `statsOpen()` after the await.

Interleaving:

1. Panel open, `updateStats` round starts; snapshots `peers`; parks on `getStats`.
2. Guest leaves → `room.ts:501-503` clears the panel, hides it, `stopStats()`.
3. `getStats` resolves → `:894`/`:900` write the old room's rows into the hidden
   panel and `:901 drawStatsGraphs()` draws.

**Trigger:** pressing leave while the stats panel is open (it polls 1/s, so the
window is up to a full second wide).

**What breaks:** the next join (`startStats` → `clearStatsPanel` at `:47`) races
this continuation; if the stale round lands after the new round's first paint the
panel shows a mixture, and `keptRows` (`:890`) carries stale peer ids into the
new room. Also a repaint of a hidden panel — wasted work with DOM writes after
teardown.

**Proved:** `/tmp/opencode/race7/probe-stats-after-leave.mjs` — shipped
`stats.ts`, one peer whose `getStats` is held open; the leave is performed, then
the await is released: 2 writes to `stats-sum`/`stats-body` after the clear, with
`stats-panel.hidden === true`. Both checks PASS.

**Fix sketch:** capture `const gen = generation` (or the room id) before the await
and bail after it, the way `worldEnter` does at `roomworld.ts:400/418`.

---

## 4. Every map mount stacks another click listener on `#world-page-close` — MEDIUM (leak, not a mis-draw)

**`client/src/ui/sidepanel.ts:329-336`** (`pageWire`), called per mount at
**`client/src/room/roomworld.ts:507`**.

`pageWire` does `close.addEventListener('click', …)` on the **persistent** node
the markup ships (`static/index.html:377`) and never removes it. `roomworld.ts`
calls it on every `worldEnter`, and a part move is `worldLeave` + `worldEnter`, so
the count grows by one per door. `paintNav` guards the identical pattern with
`navWired` (`roomworld.ts:241`); `pageWire` has no such flag.

Interleaving: N part moves → N listeners on one node; one click runs
`pageCloseAll()` N times.

**Trigger:** walking through N `part:` doors, or N reloads, in one call.

**What breaks:** the listener list grows without bound for the life of the call
and every click runs `pageCloseAll` N times. `pageCloseAll` is idempotent, so the
guest sees nothing wrong — this is a correctness/leak bug, not a visible break,
which is why it is ranked below 1–3.

**Proved:** `/tmp/opencode/race7/probe-pagewire-leak.mjs` — shipped `sidepanel.ts`:
`pageWire()` five times gives click-listener counts `[1,2,3,4,5]`; and the
source after `export function pageWire` contains no wiring guard. All 3 checks
PASS.

**Fix sketch:** a module-level `let wired = false` in `pageWire`, as `paintNav`
already does.

---

## 5. Two independent rate gates admit two concurrent `movePart`s — LOW (self-healing)

**`client/src/room/roomworld.ts:1019`** (`movePart`) and **`:892`** (`walkToPart`),
against **`client/src/worky/roomapi.ts:103`** and **`client/src/worky/navapi.ts:232`**.

`movePart` has no in-flight guard, `worldLeave` takes no generation
(`:647`), and `walkToPart` has no gate of its own. The two script doors rate-limit
on **two different counters**: `WA.room.load` → `loadRoom` on `ROOM_LOADS_PER_SEC`,
`WA.nav.goToRoom` → `goToRoom` on `NAV_ROOMS_PER_SEC` (each = 1 in `bounds.ts`).
So one of each in the same second both pass and both enter `movePart`.

Interleaving:

1. A: `walkToPart` → `movePart` → parks on `await partExists(HEAD)`.
2. B: `walkToPart` → `movePart` → parks on its own `await partExists`.
3. A resumes → `stopLoop(); worldLeave(true)` → parks on its `worldEnter` (gen 1).
4. B resumes → `stopLoop(); worldLeave(true)` **again** → parks on its `worldEnter` (gen 2).
5. A's `worldEnter` sees `gen !== generation` and returns without building.
6. B's builds.

**Trigger:** a map script that calls both `WA.room.load('part:x')` and
`WA.nav.goToRoom('x')` in the same tick (a ported map calling both spellings), or
a script door and a real zone door in the same window.

**What breaks:** two teardowns and two HEADs for one move. The generation counter
(`roomworld.ts:400`/`:418`) keeps the *final* state correct — B wins and the guest
lands — so this is a flicker plus doubled work, not a wrong map. Reported
honestly as low.

**Proved:** `/tmp/opencode/race7/probe-double-move.mjs` — structural, against the
shipped sources: no guard matches in `roomworld.ts`, `worldLeave` takes only
`keep`, `walkToPart` has no `rateWindow`, and the two gates are provably separate
counters (`loadWindow` only in `roomapi.ts`, `roomWindow` only in `navapi.ts`).
All 5 checks PASS. The exact step-by-step double teardown is *not* driven through
a DOM here — call it reproduced-structurally, the trace is the argument.

---

## 6. `openArmed` spends the offer before it tests it — LOW

**`client/src/worky/navapi.ts:181-195`.**

`openArmed` sets `armed = null; paint(null)` **before** the staleness test, so a
click on a stale offer clears the button *and* opens nothing, while a click that
races a fresh arm loses the fresh one. The button's own handler also sets
`button.hidden = true` (`roomworld.ts:248`) unconditionally.

**Trigger:** a link armed by a script, then not clicked for `NAV_OFFER_MS`, then
clicked; or a click queued on the button across an `armTab` that replaced the
offer.

**What breaks:** the guest's click is consumed with no tab opened and the offer
gone. The page also loses a *newer* offer if a stale click lands after a re-arm.

**Proved:** by reading only — **UNPROVEN** as a live sequence; I did not build a
DOM probe. The "click on a hidden button" half needs a browser's event timing to
confirm, and a synthetic click on `hidden` may simply not be delivered.

---

## Checked and closed — do NOT re-walk

- **`startScript` replaced while an old frame's message is in flight.**
  `close()` (`scripthost.ts:1128-1144`) removes the `message` listener
  (`:1130`), so a late message from the closed frame has no handler. The new
  `Box` is a different closure. **Not reachable.** The one gap is the `evt` path
  (finding 1), which is about `loading`, not about a replaced host.
- **`stBind` left on a closed host across a part move.**
  `worldLeave(true)` does not call `stReset` (`roomworld.ts:703` only on
  `!keep`), so `target` stays the closed host until `worldEnter` rebinds at
  `:597`. A peer `st` in that window calls `target.state(...)` on the closed
  host, which `postMessage`s to a detached `contentWindow` — a no-op, no write
  into the new map. **Not a wrong-map write; benign.**
- **A queued click on an old popup box firing the new map's callback.**
  `pickClick` (`uiapi.ts:246-251`) validates the id against the page's *current*
  `boxes`, and `uiReset` empties that list on leave, so a click on a detached old
  button finds no box and is dropped. The frame's `uiSeq` can reuse `box-1` in the
  new frame, but the page never posts a pick for the old node.
  **Not reachable.**
- **`WA.room.setTiles` painting the wrong map.** `roomSink.tiles` reads `rig()`
  at call time (`roomapi.ts:215`), `setTiles` reads `canvas.width/height` and
  calls `canvas.draw` inside **one synchronous call** (`roomapi.ts:158-178`), and
  the frame that sent it is closed by `worldLeave` before the map changes. **Not
  reachable.**
- **`bindUi()` re-appending the old map's boxes before `uiReset()`**
  (`roomworld.ts:495-496`). Two synchronous calls in one function; the nodes are
  removed before any paint. Detached-then-removed, no frame drawn. **Benign.**

---

## Severity summary

| # | file:line | severity | proved |
|---|---|---|---|
| 1 | `scripthost.ts:935-948` | high | yes, probe |
| 2 | `sidepanel.ts:215` | high | yes, probe |
| 3 | `stats.ts:843-906` | medium | yes, probe |
| 4 | `sidepanel.ts:329-336` | medium (leak) | yes, probe |
| 5 | `roomworld.ts:1019` | low | structural |
| 6 | `navapi.ts:181-195` | low | unproven |

Probes: `probe-event-early.mjs`, `probe-sidepanel-reload.mjs`,
`probe-stats-after-leave.mjs`, `probe-pagewire-leak.mjs`,
`probe-double-move.mjs` — all under `/tmp/opencode/race7/`, all PASS on
`a3141a5`.
