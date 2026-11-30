# UI slice — code-quality review

Commit `a3141a5`. Read-only audit of `client/src/ui/` (11 files, 3 063 lines),
`static/index.html` (481), `static/style.css` (2 870).

Baseline: `npm --prefix client run check` clean; `floor-test`, `visitors-test`,
`sidepanel-test` pass. No files modified, no server started.

## Table

| # | Kind | Site | Change | Win | Risk | Pinned by |
|---|------|------|--------|-----|------|-----------|
| 1 | correctness (bug) | `ui/floor.ts:221` | scope the head lookup to `#hand-queue` | restores the visitors heading on every non-host | none — strictly narrower | `tools/e2e/floor-e2e.js:235` (currently passes only by accident) |
| 2 | uncond. write (hot) | `ui/flags.ts:122-143` | compare in `setCtrl` + the five `.checked`/`.value` | 16 writes + 5 attrs removed per redundant call, 18 call sites | low | none; copy `stats.ts:768` `setText` |
| 3 | uncond. write (hot) | `ui/flags.ts:84-108` | signature cache in `paintHandQueue` (as `host.ts:404`) | N-row rebuild removed per duplicate tick | low | none; copy `status-test.mjs:312` recorder |
| 4 | uncond. write | `ui/floor.ts:224` | `putText`-style compare on the head | 1 write/tick removed | none | `floor-test.mjs` |
| 5 | uncond. write | `ui/stats.ts:900` | patch kept rows in place, don't re-parent | 1 reflow/peer/second removed | medium | none |
| 6 | repeated DOM shape | `ui/flags.ts:91-108` vs `host.ts:402-415` | one `paintNameRows` helper | −18 lines duplicated | low | `visitors-test`, `floor-test` |
| 7 | `getElementById` hot | `ui/floor.ts:226,228` | take the node from `paintHandQueue`'s build | 2 lookups × N ticks | low | #1/#3 |
| 8 | `getElementById` hot | `ui/whisper.ts:92-110` (5) | module-scoped cache | 5 lookups per `sidePanel` | low | `whisper-test.mjs` |
| 9 | event listener lost | `ui/flags.ts:104` | keep listener keyed by row id | listener survives a rebuild | low | `floor-test.mjs` |
| 10 | dead id | `static/index.html:93` | delete the duplicate `<select id="path">` | 1 dead control gone | none | none (see note) |
| 11 | lookup → absent id | `ui/chat.ts:122` | `$('chat-empty')` and the mode | type-safe, no behaviour change | none | `chatstore-test.mjs` |
| 12 | class w/o rule | `ui/floor.ts:234` `hq-floor` | add `.hq-floor` rule **or** drop the toggle | a class that paints nothing | none | e2e reads it, so: add the rule |
| 13 | dead CSS | `style.css:967-982` `.file-image/.file-video` | keep — written by `room/files.ts:229` | none (false positive) | — | `file-offer-*` |
| 14 | dead CSS | `style.css:1237-1241` `.ui-box-*` | keep — written by `worky/uiapi.ts:215` | none (false positive) | — | `ui-api-test.mjs` |
| 15 | `innerHTML` | — | none found | — | — | — |

---

## 1. `paintFloor` writes the visitors heading (correctness)

`client/src/ui/floor.ts:221`

```js
const head = document.querySelector('.hq-head');
```

`static/index.html` has two `.hq-head`: the visitors panel at `:419`
(`in the room now`) and the hand queue at `:424` (`hands up`). Visitors come
first in document order, so this resolves to the **visitors** head and writes
`floor: alice` / `hands up` into it.

On a host the damage is transient: `markAdmins` (`host.ts:300-303`) calls
`repaintFloor()` then `paintVisitors()`, and `paintVisitors` rewrites its own
head. On an ordinary guest `paintVisitors` returns at `host.ts:391` before
touching the head, so the visitors title is replaced and stays replaced the
first time a floor is painted.

Change: `document.querySelector('#hand-queue .hq-head')`, matching what the e2e
already does at `tools/e2e/floor-e2e.js:222`. Better: have `paintHandQueue`
hand back the head it built next to (see #7).

Risk: none, the selector is strictly narrower.

Test: `tools/e2e/floor-e2e.js:235` asserts "the floor is written on the
raised-hands panel and not on the list of who is here" but passes today because
alice is not a host, the visitors box is hidden, and it never checks the text of
a *hidden* head. It needs `!h.hidden` or a non-host floor case to actually bite.

## 2. `updateButtons` writes unconditionally — the hottest painter in the slice

`client/src/ui/flags.ts:122-143`, 18 call sites.

`setCtrl` writes the label and the `aria-pressed` attribute with no comparison:

```js
if (label) label.textContent = text;
btn.setAttribute('aria-pressed', String(!!on));
```

then `updateButtons` writes five more controls raw (`:136-142`):
`mirror`, `pip`, `voice-tiles`, `noise-live` `.checked`, `noise-engine` `.value`.

That is 11 node writes + 5 attribute writes per call. Callers include
`devices.ts` (10 sites), `screen.ts:196,221`, `room.ts:332`, `boot.ts:799,811,972,988`,
`tiles.ts:624`, and `audio.refreshSelf`'s tail — several of them on paths where
nothing changed (a device enumeration that returned the same list).

Change: the pattern already in this directory, `stats.ts:768`:

```js
function setText(node, s) { s = String(s); if (node.textContent !== s) node.textContent = s; }
function setAttr(node, k, v) { if (node.getAttribute(k) !== v) node.setAttribute(k, v); }
```

Apply in `setCtrl` and to the five form controls (`.checked`/`.value` both
compare cheaply).

Win: 16 writes removed per redundant call. I did not count how many of the 18
sites are redundant; at minimum the `screen.ts` and `tiles.ts` ones follow a
state the caller just set to the value already painted.

Risk: low. Guard `btn` — `$(id)` is typed non-null here but `dom.ts:141` returns
`null` for a dropped id, and `setCtrl` would throw on `btn.querySelector`.

## 3. `paintHandQueue` rebuilds the list on every sealed state frame

`client/src/ui/flags.ts:84-108`, called from `peers.ts:126,401`,
`gate.ts:761,1049`, `signaling.ts:305`, `room.ts:469`, `host.ts:282`.

```js
list.replaceChildren();          // unconditional
```

`gate.ts:1049` is the end of `sealedOnState` — **every sealed state frame from
every peer**, and `sendState` is called on every toggle and every
`refreshSelf`. The list is rebuilt from `handRows()` each time, allocating
`li` + `span` + optional `button` per row and re-attaching every listener.

The fix already exists one panel over: `host.ts:404` keeps `visitorsDrawn` as a
`\u0000`-joined signature and returns early. Build the same signature from
`rows.map(r => r.id + '\u0000' + r.name + r.self)`.

Win: one full N-row rebuild removed per duplicate frame. With 40 guests and a
hand up that is 80+ node allocations plus 40 listeners per dropped frame.

Risk: low, but the early return must be dropped whenever `isAdmin(state.self)`
changes, because the admin-only `lower` button is part of the built row — fold
`isAdmin` into the signature (that is also #9's fix).

Test: `client/tools/status-test.mjs:312-337` already contains a write recorder
that asserts "writes nothing at all" for a repeated paint; the same harness
drops straight onto `paintHandQueue`.

## 4. `paintFloor` writes the head text every tick

`client/src/ui/floor.ts:222-225` — `head.textContent = …` with no compare,
while `presence.ts:503` `putText` in the same feature area does
`if (node.textContent !== text)`.

Win: one write per call, and `paintFloor` runs from `repaintFloor`, which runs
from `paintWaiting` — which `gate.ts` calls on nearly every seat change.

## 5. `updateStats` re-parents every kept row once a second

`client/src/ui/stats.ts:900`

```js
body.replaceChildren(...rows, ...sealedCards(), legend);
```

`keptRows` (`:764`) exists so guest cards are patched in place — `writeGuestRow`,
`writeCells`, `meterInto` all compare before writing. Then the last line detaches
and re-attaches every one of those same nodes, plus builds a fresh `legend` and
fresh `sealedCards()` per tick. The comment at `:761-763` states the intent
("a new card per second costs a reflow of the panel and loses the focus of
anything inside it") and the final line defeats it.

Same for `:894` `$('stats-sum').replaceChildren(...sealedAlarms(), statsSummary(...))`
— `statsSummary` creates a new `div` every second regardless.

Win: removes one full reflow of the stats panel per second while it is open,
and the focus loss the comment is about. `setInterval(…, STATS_MS)` at `:49`.

Risk: medium — the row set genuinely changes when a peer joins or leaves, so
this needs a "same set, same order" check before patching rather than an
unconditional patch. Worth doing, not a one-liner.

## 6. Two panels, two hand-built row shapes

`client/src/ui/flags.ts:91-108` and `client/src/room/host.ts:402-415` build the
same thing — an `li.hq-row`, a `span.hq-name` holding `name` or `` `${name} (you)` ``
— twice, by hand, and `host.ts:407` adds `visitors-row` + `dataset.visitor` while
`flags.ts` adds nothing.

Meanwhile `menu.ts:137-156` (`paintMenuChoice`) is the helper the codebase
already wrote for exactly this: a fragment, one row builder, one
`replaceChildren(frag)`. Its own comment says a second copy "is a second place a
tick can be drawn wrong".

Change: one `paintNameRows(list, rows, {suffix, extraClass, onRow})` shared by
both, with the two differences as options.

Win: −18 duplicated lines, and #3's signature cache then lands once.

## 7. `getElementById` re-resolved inside the painters

`grep -c getElementById` per file: `whisper.ts` 15, `sidepanel.ts` 4 (by design,
through its `doc()` seam), `flags.ts` 2, `floor.ts` 2, `chat.ts` 1, `menu.ts` 1,
`stats.ts` 0, `lobby.ts` 0, `phone.ts` 0, `badge.ts` 0.

Inside a tick or a per-peer handler:

- `floor.ts:226,228` — `hand-queue`, `hand-queue-list`, called from
  `repaintFloor` on every seat change. Both were just resolved by
  `paintHandQueue` (`flags.ts:85-86`) a few lines earlier in the same call stack.
- `floor.ts:231` — `row.querySelector('.hq-name')` per row, plus
  `row.textContent` compare, to find the holder: a per-row selector walk on a
  list that `handRows()` had by id one call up.
- `whisper.ts:92-110` — five lookups per `sidePanel()`; `sidePanel` is called
  from `sideSay` → so once per received whisper line, plus on every close/open.

`paintPresence` (`presence.ts:562-564`) resolves three ids on **every 5 Hz
world tick** — bottom of the list for value, but it is the one painter that
runs forever, so a module-level cache there is the cheapest single win in this
category. `stats.ts` and `phone.ts` are already clean.

Change: hoist to module scope bound on first use, or pass the nodes in.
Win: for `floor.ts`/`whisper.ts`, 2–5 lookups per paint removed.
Risk: low — a cached node survives because none of these painters replaces its
container; `clearStatsPanel` and `sideWire` only empty children.

## 8. A listener attached to a node a repaint replaces

`client/src/ui/flags.ts:104` — the admin `lower` button gets
`addEventListener('click', () => askLower(row.id))` and is then thrown away by
the next `list.replaceChildren()` from any of the six callers. Every rebuild
allocates a new closure per admin row.

This is the "listener then lost" case in its benign form: the listener is
re-created immediately, so nothing breaks — but it is the reason #3's signature
cache must key on `isAdmin` and not just the row list, or an admin whose role
flips keeps a `lower` button with a stale closure.

`sidepanel.ts:253,274` attach to nodes cached on the `PageTab` (`tab.button`,
`tab.offer`) so they are stable — correct by construction, and worth keeping as
the reference shape.

## 9. `textContent` vs string concatenation into `innerHTML`

None. Every text write in the slice is `textContent` or `createTextNode`
(`chat.ts:96,108,133,136`, `stats.ts:481,488,516`, `sidepanel.ts:251-272`,
`flags.ts:96,125-126`, `whisper.ts:100,102,109`). `linkify` (`chat.ts:89-110`)
and the side panel's `pageTabButton`/`pageOffer` both carry a comment saying why.
No `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `createContextualFragment`
in `client/src/ui/`.

## 10. `id="path"` is in the markup twice

`static/index.html:71` (in the main form) and `:93` (inside
`<details class="advanced">`) are both `<select id="path">` with the same three
options. `getElementById` returns the first, so all four readers —
`boot.ts:552`, `boot.ts:874-875`, `room.ts:222` — only ever see the main one.
The advanced copy is dead: picking `relay` there changes nothing.

Change: delete `index.html:92-98`. The advanced block keeps the passphrase field.

Risk: none. No test references the second select; `bands-test`/`follow-earshot`
hits of the word are unrelated (path routing).

Note: no test asserts the markup has unique ids, which is why this survived.
A one-line check (parse `id="` values, assert no duplicates) would pin it — the
same generated list that found it also found `room-hint`, `pick-*` and
`waiting-room-pick` as ids nothing reads, but those are `data-pick`/`aria-controls`
targets and are legitimately read only by CSS, so `path` is the only real one.

## 11. `chat.ts` names an id through the untyped overload

`client/src/ui/chat.ts:122` — `document.getElementById('chat-empty')` while the
rest of the file uses `$`. `chat-empty` *is* in the `Elements` interface
(`dom.ts:40`), so `$('chat-empty')` type-checks and `#'s the same lookup.
Behaviour is identical today; the change is that a future rename of the id
breaks the build instead of silently returning `null`.

Also in this category, outside the slice but reachable from it: `host.ts:191`
`$('waiting-banner')` and `dom.ts:116` name `waiting-banner`, which is **not in
`index.html`** at all. `paintWaiting` therefore never draws the waiting notice,
and the `body.self-waiting` CSS at `style.css:2670` styles a node that is never
created. `host.ts:192`'s `if (banner)` is the only thing keeping it from
throwing. That is either a missing `<p id="waiting-banner">` or a dead branch —
it needs a decision, and `join-seat-test.mjs` mentions the id, so it was
intended to exist.

## 12–14. CSS classes and ids

Written by JS, no rule anywhere:

- `ui/floor.ts:234` `hq-floor` — `.hq-floor` has **no rule**. `hq-podium-row`
  next door is styled (`style.css:2811`). The class is only read by
  `tools/e2e/floor-e2e.js:95,197,223`. So the "marked as answered" row the
  comment at `floor.ts:214-218` describes has no visible mark: the e2e pins the
  DOM and the stylesheet never caught up. Fix: add
  `.hq-row.hq-floor .hq-name { ... }` beside `:2811`, or drop the toggle and the
  e2e's assertions with it. Given the e2e reads it as a *feature*, add the rule.

Checked and **not** dead (my first-pass grep was too narrow — both are built by
string concatenation, which is why they looked orphaned):

- `style.css:967-982` `.file-image`/`.file-video` ← `room/files.ts:229`
  `leaf.className = 'file-' + rec.kind`.
- `style.css:1237-1241` `.ui-box-primary|success|warning|error|disabled`
  ← `worky/uiapi.ts:215` `'ui-box-button ui-box-' + one.cls`, bounded by
  `bounds.ts:527` `UI_CLASSES`.
- `style.css:1440-1443` `.world-pad-*` ← `audio/keys.ts:223`.

Rules that style nothing and that no code applies: none found. `#room-label` is
the only `#id` selector in the sheet with no matching element, but it is a
legacy rule with no writer — dead CSS, safe to delete (`style.css`, one rule).

## Not worth it

- `presence.ts` `paintPresence` has 3 uncached `getElementById` per tick (#7).
  At 5 Hz that is 15 lookups/second — real but small, and `presence.ts` is
  outside this slice; noted, not claimed.
- `menu.ts:186-226` `wirePicks` already compares via the `painted` WeakMap and
  is a model of the discipline. No change.
- `sidepanel.ts` re-resolves 4 ids on every paint **by design** (`doc()` seam at
  `:74`), so a headless bundle works. Do not cache these.
