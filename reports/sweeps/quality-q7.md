# Comments, docstrings and in-tree documentation vs the code

Slice: comments/docstrings/docs in `/root/stanze` at `a3141a5`. Read-only.

| # | Sev | Location | Claims | Code actually does | One-line fix |
|---|---|---|---|---|---|
| 1 | **High** | `client/src/worky/zones.ts:50` | the audience rule "is `megaphone.ts` `hearsAudience`" | No such function. It is `inAudience`, `client/src/worky/megaphone.ts:182`, called at `:168` and `:217` | `inAudience` |
| 2 | **High** | `docs/NAV_CONTROLS.md:17` | `WA.nav.openTab(url)` is "**absent** … no `nav` key" | Implemented: `static/script-host.js:928` posts `{k:'tab'}`; `client/src/worky/navapi.ts:144` `armTab`, one `window.open` at `:202` | Delete the row; `:18` already says the sibling is present |
| 3 | **High** | `docs/NAV_CONTROLS.md:139-151` | "What is left to build": `openTab`, `goToRoom`, `disablePlayerControls` | All three shipped (`script-host.js:928`, `:933`, `:966`; `navapi.ts:144`, `:232`, `:253`) | Retitle "What was built", or drop |
| 4 | **High** | `docs/WA_UI_INVENTORY.md:10-11` | `ScriptSink` at `client/src/scripthost.ts:284`, `HANDLERS` at `:401`, drop at `:562` | File is `client/src/worky/scripthost.ts`; `ScriptSink` at `:336`; the ladder is `scriptHandlers` at `:877`; `Object.hasOwn` drop at `:909`. **`HANDLERS` exists nowhere** | Rename `HANDLERS`→`scriptHandlers`, fix paths |
| 5 | **High** | `client/src/state/identity.ts:39-62` | 24-line "before issue #226" history block | Accurate (matches `curtain.ts:34`, `handshake.ts:104,1093-1123`) but is history, not rule | Keep the two-shape table, move the story to `docs/` |
| 6 | **High** | `client/src/state/pinlist.ts:9-16` | "This was not always so. The store was keyed by the label alone…" | Accurate history; the rule above it (`:5`) already says the same thing | Move to `docs/`, leave `:5` |
| 7 | Low | `docs/NAV_CONTROLS.md` (whole file) | header: "Line numbers are against `244f16c`" | Drifted at `a3141a5`: `world.ts:447 held`→`603`; `zones.ts:24`→`39`; `proximity.ts:49 judge`→`135`; `screen.ts:33`→`144`; `boot.ts:946/951`→`1138/1143`; `boot.ts:941`→`1135`; `world.ts:589 startPan`→`772`; `:657 panTo`→`955`. 8 of 10 spot-checked wrong | Drop line numbers, name only |
| 8 | Low | `docs/NAV_CONTROLS.md:6-11` | `static/script-host.js:407` builds `WA`, hands at `:559`; `HANDLERS` at `:341` | `WA` built at `static/script-host.js:746`, assigned `:1057`; no `HANDLERS` | Same |
| 9 | Low | `docs/NAV_CONTROLS.md:19,84` + `docs/WA_UI_INVENTORY.md:21` | `main.go:658` is `frame-src 'self'`, pinned at `csp_test.go:22` | `frame-src 'self'` is `main.go:728` (`:658` is worklet concat); `csp_test.go:22` is `object-src 'none'`, frame-src is `:23` | `main.go:728`, `csp_test.go:23` |
| 10 | Low | `docs/WA_UI_INVENTORY.md:18-19,24` | `roomworld.ts:156 paintNav`, `:179 paintHold`; `menu.ts:11 MENUS`, `:40 menuSet`, `:129 wireMenuBar`; `boot.ts:743` | `paintNav` `:237`, `paintHold` `:307`; `MENUS` `:12`, `menuSet` `:45`, `wireMenuBar` `:232`; called `boot.ts:925` | Drop line numbers |
| 11 | Low | `nav_bounds_test.go:10` | page copy in `client/src/bounds.ts` and `client/src/config.ts` | `client/src/state/bounds.ts:263`, `client/src/state/config.ts:6` | `client/src/state/…` |
| 12 | Low | `static/script-host.js:65` | "the page's loader uses (`client/src/zones.ts` `ZONE_ID`)" | `client/src/worky/zones.ts:92` | `client/src/worky/zones.ts` |
| 13 | Low | ~30 Go test messages (`mapstate_bounds_test.go:109,144,152,155,161,177,187`; `nav_bounds_test.go:12,134,149,152,159,163`; `ui_bounds_test.go:13,45,64,116,121,133,137`; `npc_test.go:57,63,70,91,94`; `zone_script_test.go:11,78,81`) | `client/src/<x>.ts` | Same pre-move paths; `client_src_test.go:31` resolves bare names so they pass while printing a path that is not there | Reword to `<x>.ts under client/src` |
| 14 | Low | `docs/BACKDROP.md:34` | `canvas.captureStream` "published as `state.lookOut`" at `look.ts:151` | `state.lookOut` is written `look.ts:317`, `:2489`; `captureStream` at `:256`, `:2388`. `:151` is a `@type` jsdoc on `meshOpenTask` | `look.ts:317` |
| 15 | Low | `docs/BACKDROP.md:146` | the one `replaceTrack` is at `devices.ts:517` | `client/src/audio/devices.ts:535` | `:535` |
| 16 | Low | `docs/BACKDROP.md:72` | "`client/src/backdrop.ts`" | `client/src/video/backdrop.ts` | `client/src/video/` |
| 17 | Low | `docs/ARTIFACT_INTEGRITY.md:27,45` | `wasm.ts:35,41`; "`build.sh:151`, `Dockerfile` `test -s`" | `client/src/p2p/wasm.ts:35,41` correct; `build.sh:151` is `strip-all`, the existence check is `:161` `fe-check` | Fix line, or cite `fe-check` |
| 18 | Low | `docs/NAV_CONTROLS.md:18,146` | `goToRoom` "bounded by `ROOM_RE`" / "matched against `config.ts` `ROOM_RE`" | Today's bound is `NAV_ROOM` (`script-host.js:101`) + `navRoom` (`bounds.ts`); `config.ts` `ROOM_RE` (`:6`) is never on this path | Name `NAV_ROOM`/`navRoom` |
| 19 | Low | `docs/E2E.md:8` | sealed rooms "passed the two browser suites there (29 checks)" | `tools/e2e/browser-e2e.js` alone has 89 `check(` calls; no suite totals 29 | Drop the count |
| — | dup | door/part rule — 6 code copies | `roomworld.ts:394`, `:928-940`, `part.ts:15`, `:122-123`, `map.ts:1334`, plus `WORLD_CONTRACT.md:147-215` | Same rule, `roomworld.ts:928` and `part.ts:122` near-verbatim | Keep `part.ts`'s, one-line elsewhere |
| — | dup | route/earshot (megaphone) — 5 copies | `devices.ts:505-516`, `presence.ts:328-344`, `proximity.ts:179-193`, `roomworld.ts:1233`, `:1363` | Four repeat "the megaphone is the one place the two ends disagree / `judge` asks from the listener's places"; the HEAD fix made 4 of 5 stale in tone | Keep `presence.ts`'s |
| — | dup | pin rule — 5 copies | `pinlist.ts:5`, `:21`, `:86-98`, `:92`, `identity.ts:746-748` | "a pin is one fingerprint in one room" told five times | Keep `pinlist.ts:5` |
| — | dup | space-bar refusal — 4 copies | `WA_UI_INVENTORY.md:23`, `:55`, `script-host.js:1006`, `:1025`, `uiapi.ts:31` | Fact verified (`keys.ts:41` `MOVE_DEFAULT`, `:50` `NAMED_MOVE` holds `' '`) | One |

## Detail

### High

**1. `zones.ts:50` names a function that does not exist.** The comment on
`audienceZone` says "The rule that reads it is `megaphone.ts` `hearsAudience`".
`grep -rn hearsAudience` returns nothing in the tree. The predicate that reads
the audience kind is `inAudience` (`client/src/worky/megaphone.ts:182`), used at
`:168` (`silentPlace || inAudience`) and `:217` (`seated`). A reader following
the comment lands on nothing, then has to guess between `inAudience` and
`audienceZone` — which is exactly the pair the sentence exists to distinguish.
Fix: one word.

**2–3. `NAV_CONTROLS.md` says `openTab` is absent and lists all three shipped
features as unbuilt.** `:17` gives the verdict "**absent** … no `nav` key under
`static/script-host.js:407`", and `:139-151` opens a section titled "What is left
to build" with `WA.nav.openTab`, `WA.nav.goToRoom` and
`WA.controls.disablePlayerControls`. All three are in `static/script-host.js`
(`openTab` `:928`, `goToRoom` `:933`, `disablePlayerControls` `:966`) and in the
page (`navapi.ts:144 armTab`, `:232 goToRoom`, `:253 holdControls`). The same
file's `:18` correctly marks `goToRoom` "**present**", so the document
contradicts itself in adjacent rows. This is the class of stale comment that
makes a reader rebuild shipped code, or defend a decision that was already made.

**4. `WA_UI_INVENTORY.md` names a table that never existed.** "the closed ladder
`HANDLERS` at `client/src/scripthost.ts:401`; a kind that is not in `HANDLERS` is
dropped at `:562` after an `Object.hasOwn` check." The ladder is
`scriptHandlers` (`client/src/worky/scripthost.ts:877`), assembled at `:1229`,
and the `Object.hasOwn` drop is `:909`. `HANDLERS` appears in the tree only in
this doc, `NAV_CONTROLS.md:11`, and as the unrelated `HANDLERS_MAX` /
`PLAYER_HANDLERS` / `ZONE_HANDLERS` constants in `static/script-host.js`. The
directory (`client/src/` vs `client/src/worky/`) is also pre-move. Severity is
High rather than Low because the doc's whole argument — "a kind that is not in
the table is dropped" — is stated in terms of a symbol a reader cannot find.

**5–6. Two long history blocks that could be one rule line plus a `docs/`
pointer.** `identity.ts:39-62` re-tells "a page from before issue #226 put its
public half in the key bundle … it now crosses under the pair's curtain …
unless this page has no WebCrypto X25519". Every fact checks out
(`curtain.ts:34`, `handshake.ts:104` and `:1093-1123`), and the two-shape table
(`webcrypto` / `sealed`) is the useful part. But the 8-line "before #226"
narrative is history. `pinlist.ts:9-16` is the same shape: "This was not always
so. The store was keyed by the label alone …", 8 lines, and the rule is already
stated one paragraph earlier at `:5` ("A pin is one key in one room"). Both read
well and both are correct; the cost is that the rule a reader needs is buried in
a story about a bug that is fixed.

### Low

**7–8. `NAV_CONTROLS.md` line numbers are stale in bulk.** The header admits the
baseline (`244f16c`) but the file is read as current. Spot-checked: `held` is at
`world.ts:603` not `447`; `ZONE_KINDS` at `zones.ts:39` not `24`; `judge` at
`proximity.ts:135` not `49`; `startShare` at `screen.ts:144` not `33`; the two
device buttons at `boot.ts:1138,1143` not `946,951`; `startShare()` wired at
`:1135` not `941`; `startPan` at `world.ts:772` not `589`; `panTo` at `:955` not
`657`. Eight of ten. `WA` is built at `script-host.js:746`, not `:407`.

**9. Two CSP numbers wrong in three places.** `frame-src 'self'` is
`main.go:728`; `main.go:658` is the worklet-bundle concat. `csp_test.go:22` is
`object-src 'none'`; `frame-src 'self'` is pinned at `:23`. The claim itself
("the policy names one frame and it is this origin's") is right.

**13. The pre-move path is systemic.** `client_src_test.go:10-14` documents the
move and says "thirteen of them only said 'no such file'"; the helper now
resolves bare names, so the tests pass. But ~30 failure messages and doc lines
still print `client/src/bounds.ts`, `client/src/scripthost.ts`,
`client/src/playerapi.ts`, `client/src/world.ts`, `client/src/mapstate.ts`,
`client/src/uiapi.ts`, `client/src/zones.ts`, `client/src/navapi.ts`,
`client/src/roomworld.ts` — every one of which now lives one directory deeper.
The failure text is the only thing a reader sees when one of these fires, so it
is the worst place to leave a path that does not resolve.

### Duplication counts

- **route/earshot, 5 copies.** `devices.ts:505-516`, `presence.ts:328-344`,
  `proximity.ts:179-193`, `roomworld.ts:1233`, `roomworld.ts:1363`. The sentence
  "the megaphone is the one place the two ends of a pair disagree about it:
  `judge` asks from the listener's places" appears in four of them near-verbatim.
  Note `proximity.ts:189-192` still says the voice "was exempt from the sender
  gate … now that `attach` asks the earshot", which was the framing for the
  `else` arm the HEAD commit removed. It is not now false (the reasoning still
  explains *why* the outward half must be named), but it was written to justify
  a branch that no longer exists, so read against `:221-228` it argues the OLD
  shape. One of the two should go.
- **door/part, 6 code copies.** `roomworld.ts:394`, `:928-940`, `part.ts:15`,
  `:122-123`, `map.ts:1334`, plus `WORLD_CONTRACT.md:147-215`. `roomworld.ts:928`
  and `part.ts:122` are the same two bullets with the words reordered.
- **pin, 5 copies.** `pinlist.ts:5`, `:21`, `:86-98` (the `new` arm restates it),
  `identity.ts:746-748`.
- **space-bar refusal, 4 copies** (5 if the two `script-host.js` lines count
  twice): `WA_UI_INVENTORY.md:23`, `:55`, `script-host.js:1006`, `:1025`,
  `uiapi.ts:31`. The underlying fact is verified correct.

### Checked and correct (not defects)

- `proximity.ts:221-228` (the HEAD commit's new comment): `speaksTo` really is
  `podiumReach(...).heard` (`megaphone.ts:268`), and `judge` really does answer
  from this page's places (`proximity.ts:135`). The comment matches the fix.
- `roomworld.ts:130-134` + `:1266`: `partFrom` is cleared only once no exit zone
  is under the guest, so "refused until it steps out of the door" holds.
- `pinlist.ts:40-48`: `PIN_ROOM_CAP = 32`, `PIN_ALL_CAP = 256` match
  `banlist.ts:34-35`.
- `docs/E2E.md:91-96`: `claim/3` and `stanze/claim/3|<room>|<n>|<root>|<by>|<admins,>|<fps,>|`
  match `claimchain.ts:182` and `gate.ts:94` exactly; 12 KiB matches
  `SLICE_BYTES = 12 * 1024` (`claimchain.ts:51`).
- `client/src/state/sealed.ts:557-560`: "`encMax` in signaling.go: 96 KiB plus
  the two quotes" matches `signaling.go:23` (`encMax = 96<<10 + 2`).
- `docs/WORLD_CONTRACT.md:345`: `ZONE_ID` is declared in both `zones.ts:92` and
  `static/script-host.js:70`, both `/^[a-z0-9-]{1,32}$/`.
- `docs/WORLD_CONTRACT.md:357-364`: `roomAsk` at `bounds.ts:439`,
  `ROOM_LOAD_MAX = 256` at `:409`, `{k:'rdl'}` at `scripthost.ts:729`.
- `positions.ts:1-10` header cadence: `MOVING_DELAY = 30`, `IDLE_DELAY = 1000`
  (`:38-39`).
- `WA_UI_INVENTORY.md:23`'s space-bar facts: `keys.ts:41` `MOVE_DEFAULT`,
  `:50` `NAMED_MOVE` holds `' '`.

### Not settled

`docs/E2E.md:8` "two browser suites … (29 checks, 0 failed)" cannot be
reconciled with the tree: `browser-e2e.js` has 89 `check(` calls and no suite in
`tools/e2e/` totals 29. The numbers may refer to a pre-merge tree that is no
longer here; I am recording it as unverifiable rather than wrong.
