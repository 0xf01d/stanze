# T5 — UI and map-script API: are the tests real?

Read-only audit of `/root/stanze` @ `a3141a5`. Baseline: all 16 tests in the slice pass
(`sidepanel, paint-row-part, status-marks, status, rail-size, pan, ui-api, room-api,
nav-api, player-api, megaphone, megaphone-callsite, floor, podium, podium-claim,
zone-script`). The Go bounds tests pass. Mutations were made on `rsync` copies under
`/tmp/opencode/t5/` (no `.git`, no product change in the tree).

Hypothesis confirmed with a sharp distinction:

* The **functional** tests in the slice are genuinely real — they compile/bundle and
  drive the shipped TypeScript / the shipped `static/script-host.js`, and mutations
  that remove behaviour break them (see §A "controls" and the notes per row).
* The **failure cases named in the brief** are real too: `floor`/`podium` paint
  assertions are decoration (§A), the `*_bounds_test.go` pins only compare two copies
  against each other and are blind to a bound loosened on both sides (§B), and the
  frame's `say`/`emit` half of the bridge is covered by no test at all (§C).

---

## Table: one row per test file in the slice

| Test | What it asserts | Real or synthetic | Mutations tried / verdict |
|---|---|---|---|
| **floor-test.mjs** | `createFloor` queue order, grant/refusal/drop/sync; a source scan that `floor.ts` reads no clock and imports no audio/peers/gate. | Functional core **real** (bundles `ui/floor.ts`, calls the real `createFloor`). **Paint half absent**: the file bundles only `createFloor` and never calls `paintFloor`. | `paintFloor`→`return;` ⇒ still "all floor checks passed". `.hq-floor` write deleted ⇒ still passes. **Test never touches paint.** |
| **podium-test.mjs** | Judge/route/gain/silence/capacity through real `Proximity`/`presence`/`volume`; `podiumLine` string; `setPodium` marks; CSS class existence. | Routing/gain **real**. Panel/paint assertions **synthetic**: `.hq-head`/`.hq-floor` are never produced by the fake DOM, and `paintPodium` is not required to run. | `paintPodium`→`return;` ⇒ "all checks passed". `setPodium`/`paintPodium` `panel.hidden=false` removed ⇒ "the panel is shown while a stage is named" still PASS (harness `hidden:false`). |
| **podium-claim-test.mjs** | Real `posOnMessage` + `ZoneGrid` + `Proximity` + `route`; a frame claiming the stage from far is `far`; reach one-way. | **Real** (bundles the real modules; stub is only pq.wasm). | N/A — drives real code. |
| **megaphone-test.mjs** | Zone kind, reach, leaving, one-way, silence, capacity, gain; rule imported once. | **Real** for the rule; the `applyRoute` mirror is noted in source. | Removing the `hearsSpeaker` call / inverting reach breaks it (bench source says so); not re-mutated here. |
| **megaphone-callsite-test.mjs** | `judge` and `Proximity.build` agree over every ordered pair; far half only on a talk. | **Real** (grid over real `proximity.ts`). | N/A. |
| **ui-api-test.mjs** | Boxes/text/bounds/links/menu/clicks; page end is bundled `scripthost.ts`+`uiapi.ts`, frame is the shipped `static/script-host.js`. | **Mostly real**; drives the real frame for `openPopup/closePopup/registerMenuCommand`. | Frame `say`/`emit` broken ⇒ still PASS (not covered). |
| **room-api-test.mjs** | `WA.room.load`/`setTiles` through real `roomworld`/`scripthost`/`roomapi` + shipped frame; bundle contains `roomSink`. | **Real** and notably strong (bundle check + map repaint measured by `drawImage`). | Frame `say`/`emit` broken ⇒ still PASS. |
| **nav-api-test.mjs** | `javascript:`/`data:` refused at both ends; https reaches `window.open` only on click; room ids; hold cap/restore. | **Real** for both ends (frame `NAV_ROOM`/`NAV_SCHEMES`, page `navapi`). | Frame `say`/`emit` broken ⇒ still PASS. |
| **player-api-test.mjs** | `getPosition`/`onPositionChange`, `moveTo` through real `Walker`/collision, `setProperty` = `WA.player.state`, tags copy. | **Real**. | Frame `say`/`emit` broken ⇒ still PASS. |
| **zone-script-test.mjs** | A boundary held while loading, posted on ready, frame calls only the matching handler. | **Real** (real frame + real host). | N/A. |
| **sidepanel-test.mjs** | Loader carries `openWebsite`; panel opens/closes; same-origin framed, other-origin only a button that opens `(url,'_blank',…)`. | **Real** (loads shipped `.tmj`, real `sidepanel.ts`). Note: its fake DOM fabricates `world-page-head` (a class, not an id) — see §D. | N/A. |
| **paint-row-part-test.mjs** | 40-guest still tick writes 0; a door writes the row once; back hides it; call-room path. | **Real** and unusually strong (counts real DOM writes). | N/A. |
| **status-marks-test.mjs** | Still tick writes nothing; a word that moved is written once; `paintRowPart` cache. | **Real**. Contains one vacuous `check(..., true)` (§D). | N/A. |
| **status-test.mjs** | Status byte on frame, words, idle measured on receiver clock, host menu, empty podium. | **Real**; one vacuous `check('painting a mark with no tile is a no-op', true)`. | N/A. |
| **rail-size-test.mjs** | CSS source: two `--rail-w` clamps, loud strictly wider, no fixed px cap, note/pip read the var, gate on `.playing`. | **Real source check** (parses `static/style.css`); no browser. | N/A. |
| **pan-test.mjs** | Real `WorldView`; drag offset/clamp/repaint; tap walks; hold. | **Real**. | N/A. |
| **nav/ui/room/mapstate/zone bounds `*_test.go`** | Reads the frame and the page as text and asserts each named constant/regex is **equal on both ends**. | **Pairwise only** — see §B. | Widening one side fails; widening **both identically passes**. |

---

## (a) floor / hq-floor mutation result

**Claim under test:** the brief's two known failures — `ui/floor.ts:221` writes the
visitors heading on every non-host page, and `.hq-floor` has no CSS rule though a test
reads the class as a feature.

**What the tests assert about paint:**

* `floor-test.mjs` bundles `client/src/ui/floor.ts` as the entry and imports **only**
  `createFloor` (lines 38–46). It exercises the pure `HandFloor` data structure
  (`raise`, `grant`, `sync`, `drop`, `lower`) and a source scan that `floor.ts` calls
  no clock. It **never calls `paintFloor`** and never loads a DOM.
* `podium-test.mjs` imports `presence`, and its "panel" block calls `presence.setPodium`
  and reads `presence.podiumLine`. It reads `presence.isPodium`/`podiumIds` and one
  document node (`element('hand-queue').hidden`). It does **not** assert the `.hq-head`
  text, the `.hq-floor` class on a row, or the `hq-podium` line element.

**Mutations (each on a fresh copy):**

| Mutation | File | Result |
|---|---|---|
| `paintFloor` first line → `return;` (paints nothing at all) | `client/src/ui/floor.ts` | `floor-test.mjs`: **all floor checks passed** (unchanged) |
| delete `row.classList.toggle('hq-floor', mine)` | `client/src/ui/floor.ts` | `floor-test.mjs`: **all floor checks passed** (unchanged) |
| `paintPodium` first line → `return;` (no line, no `podium`/`hq-podium-row` class) | `client/src/room/presence.ts` | `podium-test.mjs`: **all checks passed** (unchanged) |
| remove `panel.hidden=false` from both `setPodium` and `paintPodium` | `client/src/room/presence.ts` | `podium-test.mjs`: **"the panel is shown while a stage is named" still PASS** |

**Why:** `.hq-floor` has **zero** rules in `static/style.css` (confirmed:
`grep -c hq-floor static/style.css` → `0`). The only consumer of `.hq-floor` is the
browser e2e `tools/e2e/floor-e2e.js`; no headless test reads it. `podium-test`'s
"panel is shown" check passes vacuously because the `pair-harness` fake node has
`hidden: false` by default, so `setPodium` need not write it.

**Verdict:** these paint assertions are **decoration**. A `paintFloor`/`paintPodium`
that painted nothing — including the `.hq-head` bug (it writes the *first* `.hq-head`,
which is the **visitors** panel at `static/index.html:419`, not the raised-hands one at
`:424`) — passes the headless suite. Only the real browser e2e sees it.
*(The product bug itself is real: `document.querySelector('.hq-head')` returns the
visitors heading because it precedes `#hand-queue` in the document.)*

---

## (b) Bounds pins: each number, the file it reads, and whether a loosening fails

Shape of every pin: read `const NAME = <value>;` out of `static/script-host.js` and a
`const`/`export const` of the same name (sometimes a renamed one) out of the page file,
then `t.Fatalf` **iff the two text values differ**. There is no absolute-value assertion
except the one noted. So the pin answers "are the two copies equal?", not "is the bound
tight?".

**Method:** for each bound I ran three states: (1) frame widened only, (2) both ends
widened identically (i.e. a genuine product loosening with the copies kept in sync),
(3) a control that deletes/renames the constant (regex won't match → `t.Fatalf`).

### nav_bounds_test.go → static/script-host.js vs client/src/{bounds,state/config}.ts

| Constant | Page source | Frame-only widen | **Both-identical widen** | Notes |
|---|---|---|---|---|
| `NAV_URL_MAX` 2048 | `state/bounds.ts` | **FAIL** | **PASS** | pairwise only |
| `CONTROLS_HOLD_MS_MIN` 1000 | `state/bounds.ts` | **FAIL** | **PASS** | pairwise only |
| `CONTROLS_HOLD_MS_MAX` 30000 | `state/bounds.ts` | **FAIL** | **PASS** | pairwise only |
| `CONTROLS_HOLD_MS_DEFAULT` 10000 | `state/bounds.ts` | **FAIL** | **PASS** | pairwise only |
| `NAV_SCHEMES` /^https?:\/\//i | `state/bounds.ts` | **FAIL** | **PASS** | adds `data:` on both ⇒ passes |
| `NAV_ROOM` /^[a-z0-9._-]{1,64}$/ | `state/config.ts` (`ROOM_RE`) | **FAIL** | **PASS** | widening to `{1,128}` + `A-Z` on both ⇒ passes |
| (control: delete `NAV_ROOM`) | — | **FAIL** (`no longer states`) | — | structural, not value |

### ui_bounds_test.go → static/script-host.js vs client/src/state/bounds.ts

| Constant | Frame-only widen | **Both-identical widen** |
|---|---|---|
| `UI_TEXT_MAX` 500→5000 | **FAIL** | **PASS** |
| `UI_LABEL_MAX` 40→400 | **FAIL** | **PASS** |
| `UI_BUTTONS_MAX` 4→40 | **FAIL** | **PASS** |
| `UI_PANELS_MAX` 3→30 | **FAIL** | **PASS** |
| `UI_ROWS_MAX` 5→50 | **FAIL** | **PASS** |
| `UI_ID` {1,32}→{1,64} | **FAIL** | **PASS** |

### room_bounds_test.go → static/script-host.js vs client/src/state/bounds.ts

| Constant | Frame-only widen | **Both-identical widen** |
|---|---|---|
| `ROOM_LOAD_MAX` 256→25600 | **FAIL** | **PASS** |
| `ROOM_TILES_MAX` 32→3200 | **FAIL** | **PASS** |
| `ROOM_GID_MAX` 0x1fffffff→0x7fffffff | **FAIL** | **PASS** |
| `ROOM_LAYER` {1,32}→{1,64} | **FAIL** | **PASS** |

### mapstate_bounds_test.go → static/script-host.js vs client/src/{state/bounds,worky/zones}.ts

| Constant (frame / page) | Page source | Frame-only | **Both-identical** |
|---|---|---|---|
| `STATE_KEY` (alphabet) | `state/bounds.ts` | **FAIL** | **PASS** |
| `STATE_TEXT_MAX` 256→4096 | `state/bounds.ts` | **FAIL** | **PASS** |
| `STATE_NUM_MAX` 1e9→1e18 | `state/bounds.ts` | **FAIL** | **PASS** |
| `STATE_MAX`→`KEYS_MAX` 64→640 | `state/bounds.ts` | **FAIL** | **PASS** |
| `EVENT_NAME` (alphabet) | `state/bounds.ts` | **FAIL** | **PASS** |
| `EVENT_MAX`→`EVENT_DATA_MAX` 1024 | `state/bounds.ts` | **FAIL** | **PASS** |
| `ZONE_ID` (alphabet) | `worky/zones.ts` | **FAIL** | **PASS** (see below) |
| `ZONE_NAME_MAX` 64→128 | `worky/zones.ts` | **FAIL** | **PASS** |
| `PLAYER_POS_MAX` 65535 | `state/bounds.ts` | **FAIL** | **PASS** |
| `PLAYER_SPEED_MIN` 1→0 | `state/bounds.ts` | **FAIL** | **PASS** |
| `PLAYER_SPEED_MAX` 500→5000 | `state/bounds.ts` | **FAIL** | **PASS** |
| `PLAYER_HANDLERS` 8→80 | `state/bounds.ts` | **FAIL** | **PASS** |
| `PLAYER_TAGS_MAX` 4→40 | `state/bounds.ts` | **FAIL** | **PASS** |
| `PLAYER_TAG_MAX` 16→160 | `state/bounds.ts` | **FAIL** | **PASS** |
| `BOUNDS = {name,text}` chat table widened | `state/bounds.ts` | **FAIL** | **PASS** |

**The one real value pin:** `zone_script_test.go` `TestZoneAlphabetIsOneValue` also
asserts `loader == "/^[a-z0-9-]{1,32}$/"` literally. Widening **both** `ZONE_ID`
copies to `{1,64}` **FAILS** with *"the zone alphabet is /^[a-z0-9-]{1,64}$/,
docs/WORLD_CONTRACT.md names /^[a-z0-9-]{1,32}$/"*. That is the only pin in this area
that is not decoration: it anchors the value, not just the agreement.

**Verdict:** every `*_bounds_test.go` number except the zone alphabet is **decoration
against a loosening**. It catches a **drift between two copies** and nothing else. The
named mutations — widen `NAV_ROOM`, raise `UI_TEXT_MAX` (the brief says `UI_TABLE_MAX`;
the real constant is `UI_TEXT_MAX`) — **pass the pin when applied to both ends**, which
is exactly how a product loosening would ship (edit both the frame's copy and the
page's copy). And because the runtime behaviour reads the same loosened bound, the
`*-api-test.mjs` files that read `bounds.UI_TEXT_MAX`/`bounds.NAV_URL_MAX` also stay
green: `ui-api` and `nav-api` still print `RESULT: PASS` with the caps widened on both
ends. So the loosening is invisible to the entire suite, Go and JS.

---

## (c) Does any test drive the **frame** side of the bridge? (`say` / `emit`)

**What "frame side" means here.** The brief's asymmetry is the map-script frame speaking
**to** the page. In `static/script-host.js`:

* outbound `say`: `chat.sendChatMessage: (text) => send({ k: 'say', … })` (line 752)
* outbound `emit`: `event.emit: … => send({ k: 'emit', name, data })` (line 803)
* inbound `onChatMessage` / `event.on` handlers (what the page pushes **into** the frame)

**Coverage today:**

* The real shipped frame **is** loaded by ui-api, room-api, nav-api, player-api,
  zone-script, mapstate-frame, chatstore and npc. So the frame side is not wholly
  untested.
* But the frame's **outbound `say` and `emit` are exercised by no test**. The four
  `*-api-test` fixtures:
  * `ui-fixture.js` — `globalThis.__frameReady = true;` only.
  * `nav-fixture.js` — same.
  * `player-fixture.js` — registers `onPositionChange`; never says or emits.
  * `room-fixture.js` — **does** call `WA.chat.sendChatMessage('room fixture script
    is running')` at load, but `room-api-test.mjs` never reads `host.says()` and its
    `ScriptSink` (built by the real `roomworld.ts`) writes the line to the chat log,
    which the test does not inspect. So the outbound `say` path runs but its effect is
    not asserted anywhere.
  * `mapstate-frame-test.mjs` only imports the frame with a script that posts
    `{k:'say'}` **directly via `parent.postMessage`** — i.e. it tests the *page's*
    receive side, not the frame's `sendChatMessage`.
* The inbound handlers `onChatMessage`/`event.on` are registered by
  `room-fixture.js` and `evt-*.js`, but no client `tools/*-test.mjs` delivers a
  `chat`/`event` message into a frame and asserts a handler ran. (`map-e2e.js` does, but
  that is the browser e2e, not this suite.)

**Mutation proof (the decisive test):**

| Mutation | Tests run | Result |
|---|---|---|
| frame `sendChatMessage` → `{}` and `event.emit` → no send | ui-api, room-api, nav-api, player-api, zone-script, mapstate-frame, npc | **all PASS** |
| page `scriptWrites.say` → `return` (drops the line) | same seven | **all PASS** |

So breaking the frame's `say`/`emit` **and** breaking the page's inbound `say` both leave
the headless suite fully green. The only place the frame's outbound channel is really
observed is `tools/e2e/map-e2e.js` (browser).

**Verdict:** No headless test drives the frame's **outbound** `say`/`emit`. The `*-api`
tests cover the *page* receive side (bounded, source-checked) and the *inbound-to-frame*
kinds they choose to exercise (pos/tags/pick-state), but the frame→page direction of
`say`/`emit` is untested except at the browser e2e. This is exactly the asymmetry the
hypothesis predicts: an `emit`/`say` bug that lived only on the frame side survives the
whole Go+node suite.

---

## (d) Fixtures with a dead DOM id / vacuous assertion (§4 of the brief)

1. **`sidepanel-test.mjs` fabricates `world-page-head` as an id that does not exist.**
   The test does `make('div', 'world-page-head')` and wires children onto it. But
   `static/index.html:375` has `<div class="world-page-head">` — a **class, not an id**,
   and `client/src/ui/sidepanel.ts` never looks it up (it queries only `world-page`,
   `world-page-tabs`, `world-page-body`, `world-page-close`, all of which do exist as
   ids). The fixture node is inert: nothing reads it, and removing it would not change
   any assertion. Not a false pass (the real assertions hit real ids), but it is a
   fixture naming a DOM id that no longer exists.

2. **`status-test.mjs` `check('painting a mark with no tile is a no-op', true)`.** The
   preceding call `tiles.paintStatus(null,'busy',false)` could throw (then the file
   aborts), but the assertion itself is the literal `true`. It proves only "did not
   throw", labelled as a real check.

3. **`podium-test.mjs` `check('the panel is shown while a stage is named',
   element('hand-queue').hidden === false)`** is vacuous because the harness node starts
   with `hidden:false` and no code path is forced to set it (proved in §A). This is the
   "assertion passes on a state the code never had to produce" form of §4.

4. No selector-matches-nothing case was found in the functional files: the real ids the
   modules query (`hand-queue`, `hand-queue-list`, `visitors`, `visitors-list`,
   `world-page*`, `stage-rail`, `presence-near`) all exist in `static/index.html`.
   `.hq-floor` is the one selector the browser relies on and the headless tests ignore
   (§A), so it is not a "passes on an empty list" case — it is a "nothing asserts it".

---

## Bottom line for the coordinator

* **floor/podium paint assertions are decoration** — a `paintFloor`/`paintPodium` that
  paints nothing passes the suite; `.hq-floor` is a class with no CSS rule that only the
  browser e2e reads. (§A)
* **The `*_bounds_test.go` pins are pairwise-equality pins, not bound pins.** Every
  named number (all 6 nav, 8 ui, 7 room, 16 mapstate/player/zone) passes when it is
  widened on **both** copies; only `ZONE_ID`'s absolute value is anchored. (§B)
* **The frame's outbound `say`/`emit` is covered by no test** in this suite; breaking
  either side leaves every JS and Go test green. The `*-api` files drive the page side
  and the frame's inbound kinds, not the frame→page outbound channel. (§C)
* Minor: a dead `world-page-head` id fixture and two vacuous `check(..., true)` /
  default-`hidden` assertions. (§D)
