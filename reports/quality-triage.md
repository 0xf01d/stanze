# Quality triage — eight reports against `a3141a5`

Read-only. Nothing in `/root/stanze` was modified (scratch under `/tmp/opencode/qtriage/`).
Gates run: `npm --prefix client run check` clean; `go test ./...` pass; `npm --prefix client test`
**146.6 s, 100 ok / 0 failed**; four slow scripts re-timed individually.

**Verdict counts (114 findings):** CONFIRMED **77** · CONFIRMED-BUT **16** · FALSE **2** ·
ALREADY-CORRECT **8** · NOT-WORTH-IT **10** · NEEDS-DECISION **1**.

A finding is one numbered/table entry across the eight reports; pure "checked and correct"
lists are recorded only where a report retracts its own premise.

---

## §1 Verdict table

`E:` is the evidence — the command+output, or the line that disproves. Paths are relative to
`/root/stanze`.

### q1 — state / hooks / wiring

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q1.1 | `state/hooks.ts:26` + `base/wire.ts:49-50` | **CONFIRMED** | `grep -n 'up\.audio\.' base/wire.ts` → only `refreshSelf`:`49`, `sealedSend`:`50`; `sendState` declared `hooks.ts:26`, called 4× `audio/audio.ts:364,551,567,574`; `grep -c 'up\.audio\.sendState *=' client/src` = **0** | 1 line; the room learns a noise-filter change again | low; `sendState` already guards `!state.self`/`leaving` |
| q1.2 | `state/hooks.ts:34-35,86-87`, `wire.ts:60-64,86-87` | **CONFIRMED** | each of the 7 `up.devices.*`/`up.host.*` slots has exactly **1** match tree-wide — its own assignment; readers use the sibling seams (`up.look.attach`, `up.tiles.wireAdmit`) | 14 lines, 2 imports | low; 0 readers since birth |
| q1.3 | `state/state.ts:60` `insideFps` | **CONFIRMED-BUT** | writes `handshake.ts:426`, `host.ts:242`, `room.ts:467`; the report's "read nowhere" is wrong — `tools/e2e/pq-browser-e2e.js:222` does `inside: [...st.insideFps]` in `snapshot()`. That value is never asserted (only `.counters`/`.peers` are read), so the field is dead *functionally*, but deleting it breaks that snapshot with `[...undefined]` | 3 statements | low — must also drop the e2e snapshot line |
| q1.4 | `base/boot.ts:1223-1231` | **CONFIRMED** | `grep -rn 'enableMic\|disableMic\|\bleave(' tools/e2e` → one comment, no call; `state`/`disableCam`/`startLost`/`stopLost` are used | 3 globals + import names | low |
| q1.5 | `state/state.ts:59` `status` → `status.ts` | NOT-WORTH-IT | the report concedes it "creates 1 upward edge" | 1 field | churn for no reader |
| q1.6 | `state/state.ts:93` `banned` → `p2p/bans.ts` | **CONFIRMED** | 11 `state.banned` refs, 10 in `bans.ts`, 1 a comment in `room.ts:437`; no outside reader | 1 field, one owner | low |
| q1.7 | `state/state.ts:30` `iceAsked` | NOT-WORTH-IT | 3 writers, only a reset collapse | 1 field | wide for a rename |
| q1.8 | `state/state.ts:41` `waiting` sole writer | NOT-WORTH-IT | 21 readers branch on it; multi-writer is documented in `gate.ts:714-727` and correct | — | medium for a naming gain |
| q1.9 | `boot.ts:155-448` `e2eApp` | **CONFIRMED** | block is 294 lines (`awk 155..448 \| wc -l`), boot 1232 | 24 % of the entry file leaves | medium, file move |
| q1.10 | `state/hooks.ts:25-29` `audio` naming | NOT-WORTH-IT | naming only; both directions work | — | nil |

### q2 — sealed / p2p

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q2.1 | `p2p/handshake.ts:143` | **CONFIRMED** | L139-142 returns on every branch (`!key \|\| !has \|\| !pub \|\| leaving`), L143 repeats the identical test → unreachable | −1 line | none |
| q2.2 | `p2p/gate.ts:927-934,957-964` | **CONFIRMED** | both tails run `kickedFps.add→dropPeer→admins.delete→resealOnLeave→markAdmins→paintWaiting`; the only diff is `toSealed`/the id var | −6 lines, 2→1 | low; `dispatch-gate` pins ordering |
| q2.3 | `p2p/handshake.ts:205,230,247,308` | **CONFIRMED** | `grep -c 'peer.pc.close()'` = 4; three braced blocks + one unbraced at 308 | −6 lines, 4→1 | low |
| q2.4 | `p2p/gate.ts:1119-1285` paint tail → new module | **CONFIRMED-BUT** | code 705 (eslint-equivalent count), pin 835 (`eslint.config.mjs:120`); split is real, but the stated payoff is imports, not lines, and it moves `sealedOnState`, which `idle-status` drives | gate edge set −6 modules | medium; do last |
| q2.5 | `p2p/gate.ts:1133` `sendSealedChat` | **CONFIRMED** | DOM read+clear (`$('chat-text')`), local echo, then `toSealed` in 8 lines | −6 net | low; `join-seat` calls it |
| q2.6 | `p2p/gate.ts:174-182` `keyVerify` vs `botVerify` | **CONFIRMED-BUT** | bodies are the same `idverify` call; but the report's "same" guard is wrong: `keyVerify` checks `!pub \|\| !sig`, `botVerify` adds `typeof sig !== 'string'`. The doc-comment's "hashes to the fingerprint" half is genuinely missing from the body | −8 lines | low; unify the guard deliberately |
| q2.7 | `p2p/gate.ts:224` `adminFps` second "proven" | **CONFIRMED-BUT** | `peer.proven && peer.fp` ≠ `proved(peer)` (`keys && pass.done`); the report already says "not a code change — comment it" | none (naming) | nil |
| q2.8 | `p2p/handshake.ts:691-707` PASS consts | NOT-WORTH-IT | −4 lines of cosmetics | — | nil |
| q2.9 | `p2p/gate.ts:1078-1117` comment immovable | **CONFIRMED** | `pad-record-test.mjs:215` reads `p2p/gate.ts` and regexes `Over the (\d+)…128 rung…above it` | 0 | none — leave it |
| q2.10 | `state/sealed.ts:126-167` 42-line comment | NOT-WORTH-IT | prose trim, no code | — | taste |
| q2.11 | `gate.ts:320,326,342` exports w/ no importer | ALREADY-CORRECT | the report rules it out ("keep export, tests call them") | 0 | — |
| q2.12 | `gate.ts:189,202,215`, `sealed.ts:448` un-export | **CONFIRMED-BUT** | `exports-test` passes because `namedInTests` matches `tools/*.mjs`; `claim-cold-test.mjs:290` calls `gate.botVerify(...)` by name at runtime — **deleting `botVerify`'s export breaks that test**. `isRootOwner`/`botSign`/`sealBatchShared` appear only in comments/stub doubles | −3 exports, not 4 | medium — the report's "coupled" note understates it |
| q2.13 | `gate.ts:370` `stepOneAdmins` vs `eligible()` | **CONFIRMED-BUT** | `peer.proven && !peer.waiting` vs `proved(peer) && !peer.waiting` — same shape, different strictness | −1 line, one rule | low |
| q2.14 | `handshake.ts:917-919` hoist `inside` | NOT-WORTH-IT | −2 lines | — | nil |

### q3 — world / map

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q3.1 | `roomworld.ts:1354` `paintRowParts` 2nd call | **CONFIRMED** | `step:1336 → paintTick → paintStatusMarks:1354` and `judgePairs:1232 → route:1392`; I patched a copy (`/tmp/opencode/qtriage/src2`) to drop :1354 and **both** `status-marks-test` and `paint-row-part-test` stayed green | N `rowOf`+`acrossWord` per tick | low — verified |
| q3.2 | `roomworld.ts:1188` `worldStats.zones` | **CONFIRMED-BUT** | no reader of the field; but the report proposes *adding* a reader at the hook. Simpler and smaller: delete the line and the field | −2 `join` + 1 field/tick | low |
| q3.3 | `roomworld.ts:1424` `recv` | **CONFIRMED** | `pos-waiting-test.mjs:223` is prose only | −1 field/store | low |
| q3.4 | `roomworld.ts:911,954` `doors` | **CONFIRMED** | 0 readers | −1 field | low |
| q3.5 | `roomworld.ts:912,956,977` `lastDoor` | **CONFIRMED** | 0 readers | −1 field | low |
| q3.6 | `roomworld.ts:841` `lastSentAt` | **CONFIRMED** | 0 readers | −1 field | low |
| q3.7 | `roomworld.ts:1198,1224` double zone test | **CONFIRMED-BUT** | `ZoneGrid.at` is memoised (`zones.ts:222`), so repeats are cache hits; `2+2N → 1+N` is real but the memo hides most of it | small, per tick | medium; `zoneLoad` has a 9-line pin |
| q3.8 | `part.ts:331` `asideFrom` cellAt hoist | **CONFIRMED** | `near` recomputes `cellAt(at)` per candidate; report itself calls it a legibility fix | ~2·(6·8) lookups per landing | low |
| q3.9 | `part.ts:301-330` doc block above `asideFrom` | **CONFIRMED** | `asideFrom` at :331, `landingAt` at :404, landing comment at :301 | −18 misplaced lines | trivial |
| q3.10 | `roomworld.ts:385` `loadRoom` vs `worldEnter` | **CONFIRMED** | comment sits above `export async function worldEnter` at :399 | 1 wrong name | trivial |
| q3.11 | `roomworld.ts:768` `worldToggle` tombstone | **CONFIRMED** | `grep -rn worldToggle client/src` → only this comment | −4 lines | trivial |
| q3.12 | `roomworld.ts:94` group 7 lets | NOT-WORTH-IT | correct, but 29 lets touched | — | medium churn |
| q3.13 | `roomworld.ts:155` group clock lets | NOT-WORTH-IT | same | — | medium churn |
| q3.14 | `roomworld.ts:1635` `[...avatars.keys()]` per tick | **CONFIRMED** | allocates all keys to filter by `NPC_KEY`, while `syncAvatars:1573` already iterates-and-deletes correctly | 1 array/tick + two sweeps agree | low |

### q4 — media

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q4.1 | `devices.ts:80-113` vs `:159-173` | **CONFIRMED** | `complete = list.some(d=>!!d.label)` guard exists only in the `<select>`; `deviceRows` uses `!seen.has(wanted)` | 2 builders→1; drift named | low; needs a new `devices-test` |
| q4.2 | `devices.ts:619,627,1015` | **CONFIRMED** | three `createMediaStreamSource(new MediaStream([track]))` | 3→1 | low; preserve `setNoise` order |
| q4.3 | `look.ts:277-299` Pipeline type | **CONFIRMED-BUT** | 46 fields over 3 homes; real, but the report itself puts it last and it rewrites `look-hold` fixtures | type safety (dynamic `p['feat'+slot]`) | medium |
| q4.4 | `look.ts` 6 scratch canvases | **CONFIRMED** | six `if(!p.X){create+getContext}` blocks (:1082,1173,1268,1369,1409,1584) | ~18→6 lines; removes string-keyed field | low |
| q4.5 | `look.ts` 5 clamped source rects | NOT-WORTH-IT | report concedes each clamps/pads differently → behaviour change unless parameterised | — | high for the win |
| q4.6 | `host.ts:230,247` attachAll | **CONFIRMED** | two identical `for kind of ['audio','video','screen'] attach(peer,kind)` loops | 2→1 | low |
| q4.7 | `media.ts:132,154`, `screen.ts:112` | **CONFIRMED-BUT** | the real defect is `media.ts:132` `return true` on a thrown `getParameters` — success reported on failure. The warns are secondary | correct false return | low |
| q4.8 | `devices.ts:149-155` `QUALITY_LABEL` | **CONFIRMED** | 5 labels hand-mirror `config.ts:41-47` `QUALITY` keys; `qualityRows:176` falls back to the raw key | collision impossible | low |
| q4.9 | `1280/720` fallback 9× | **CONFIRMED** | `look.ts:248,250,251,273,608,609,2771,2772,2773` + `backdrop.ts:271,272` | one `FRAME_FALLBACK` | low |
| q4.10 | `backdrop.ts:262` vs `look.ts:492` stride ladder | **CONFIRMED** | same `0.9/0.55/3`; look uses `MESH_STRIDE_MAX`, backdrop hardcodes `3` | 1 shared `strideFor` | low |
| q4.A1 | `attach`/`replaceTrack` drift | **ALREADY-CORRECT** | report retracts: one `replaceTrack` (`devices.ts:535`), rule asked once in `attach:524` | — | — |
| q4.A2 | `createMediaStreamSource` per frame | **ALREADY-CORRECT** | report retracts: all per-track/per-adopt, none in a clock handler | — | — |
| q4.A3 | 30 silent catches | **CONFIRMED** | classification verified; 6 one-shot sites (`media.ts:132,154,179`, `screen.ts:112`, `devices.ts:140,535`) | +6 warns | nil |

### q5 — UI

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q5.1 | `ui/floor.ts:221` head lookup | **CONFIRMED-BUT** | selector `document.querySelector('.hq-head')`; `#visitors` (`.hq-head` "in the room now") is at `index.html:419`, `#hand-queue` at :424 — visitors wins. **But** the report's repair story is wrong: `paintVisitors` (`host.ts:383-414`) never writes the head, so on a host the corruption is *not* transient — it is permanent like a guest's | scope to `#hand-queue .hq-head` | none |
| q5.2 | `ui/flags.ts:122-143` | **CONFIRMED** | `setCtrl` writes `textContent` + `aria-pressed` unconditionally; five `.checked/.value` raw | 16 writes/redundant call | low; guard `$` |
| q5.3 | `ui/flags.ts:84-108` rebuild | **CONFIRMED** | `list.replaceChildren()` unconditional, `gate.ts:1049` runs it per sealed state frame | N-node rebuild per duplicate | low; fold `isAdmin` into signature |
| q5.4 | `ui/floor.ts:222-225` no compare | **CONFIRMED** | `head.textContent = …` with no `!==`; subsumed by q5.1 | 1 write/tick | nil once 5.1 lands |
| q5.5 | `ui/stats.ts:900` re-parent | **CONFIRMED** | `body.replaceChildren(...rows, …)` every `STATS_MS`, after patching rows in place | 1 reflow/s + focus loss | medium |
| q5.6 | `flags.ts:91-108` vs `host.ts:402-415` | **CONFIRMED** | same `li.hq-row`+`span.hq-name` built twice | −18 lines; #3 lands once | low |
| q5.7 | `ui/floor.ts:226,228` getElementById | **CONFIRMED** | re-resolves `hand-queue`, `hand-queue-list` right after `paintHandQueue` had them | 2 lookups/paint | low |
| q5.8 | `ui/whisper.ts:92-110` 5 lookups | **CONFIRMED** | 15 `getElementById` in the file, five per `sidePanel` | 5/line received | low |
| q5.9 | `ui/flags.ts:104` listener churn | **CONFIRMED-BUT** | report calls it "benign"; true, it is folded into #3's signature key | — | nil |
| q5.10 | `static/index.html:71,93` duplicate `id="path"` | **CONFIRMED** | two `<select id="path">`; `getElementById` returns the first, so the advanced copy does nothing | delete :92-98 | none |
| q5.11 | `ui/chat.ts:122` untyped lookup | **CONFIRMED** | `chat-empty` is in `Elements` (`dom.ts`), rest of the file uses `$` | type-safe rename | nil |
| q5.12 | `ui/floor.ts:234` `.hq-floor` no rule | **CONFIRMED** | `grep -c hq-floor static/style.css` = **0**; `.hq-podium-row` is styled at `style.css:2811`, `.hq-floor` is not | add rule (or drop toggle + e2e) | none |
| q5.13 | `style.css:967-982` file-image | **ALREADY-CORRECT** | report retracts: built by `files.ts:229` `'file-'+rec.kind` | — | — |
| q5.14 | `style.css:1237-1241` ui-box | **ALREADY-CORRECT** | report retracts: built by `uiapi.ts:215` | — | — |
| q5.15 | `innerHTML` | **ALREADY-CORRECT** | report: none found | — | — |
| q5.wb | `host.ts:191` `waiting-banner` | **NEEDS-DECISION** | `$('waiting-banner')` and `dom.ts:116`/`state.ts:141` name it, `style.css:2670` styles it, but **no element exists in `index.html`**; `paintWaiting` therefore never draws the waiting notice, and `join-seat-test:435` asserts on a `fakeNode` it invented | add the `<p>` or drop the branch | — |

### q6 — worky script API

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q6.1 | `scripthost.ts:1194` / `script-host.js:1067` `/world/` guard | **CONFIRMED** | both parse against origin, require `parts[1]==='world'`, segment `^[A-Za-z0-9_.-]+$`, `.js/.mjs`; no test names either | 17-line copy pinned | low (test only) |
| q6.2 | `part.ts:80` `START_RE` vs `zones.ts:92` `ZONE_ID` | **CONFIRMED** | both `/^[a-z0-9-]{1,32}$/`; frame's copy is `script-host.js:70`; `part.ts` imports from `./path.js` already | 1 regexp copy | low |
| q6.3 | `part.ts:58` `ROOM_RE` + false comment | **CONFIRMED** | `part.ts:57` justifies copying because "`config.ts` reads a page's storage on import"; `grep -n storage state/config.ts` = **0** | 1 copy + 1 false comment | low |
| q6.4 | `proximity.ts:45` `BUBBLE` vs `zones.ts:58` `DEFAULT_PROXIMITY` | **CONFIRMED** | both `96`, both "WA's conversation bubble"; `proximity.ts` already imports from `./megaphone`/config | 1 constant | low |
| q6.5 | `script-host.js:212` vs `scripthost.ts:286` `emit` | **CONFIRMED** | frame `eventData` returns any `string` ≤1024 **unparsed**; page `eventText` requires `JSON.parse` to succeed. Direction: **frame accepts what the page drops** (`emit('ping','hello')` → frame sends, page `''`) | one validator | medium: live maps silently lose raw-string emits |
| q6.6 | `script-host.js:752` vs `scripthost.ts:622` `say` | **FALSE** | frame `clean = String(text ?? '').slice(0,500)`; page requires `typeof data['text']==='string'`. Since the frame always coerces, `sayChatMessage(42)` arrives as `"42"` and **is delivered**. I traced both: `say 42 frame->"42" page->"42"` | — | — |
| q6.7 | `script-host.js:316` vs `scripthost.ts:1076` zone name | **CONFIRMED** | frame strips `[\u0000-\u001f\u007f]`; page strips `/\p{C}/gu` (also Cf/Co/Cs) | one strip | low |
| q6.8 | `script-host.js:765` npc no finite test | **CONFIRMED** | frame `x:Number(x)` unguarded; page rejects non-finite; `moveTo:480` already guards | one guard | low |
| q6.9 | `scripthost.ts:160,180,184` beacons | **CONFIRMED** | `first()/roomLoads()/roomPaints()` built in `portReads` + `inert`, read by nothing in `client/src`, `client/tools`, `*.go` | ~30 lines, 2 caps | low |
| q6.10 | `mapstate.ts:69` stats not reset | **CONFIRMED** | `stReset` (:274-280) clears tables/target/windows, not `mapStateStats` | 3 lines | low |
| q6.11 | 11 `rateWindow` blocks | **CONFIRMED** | 11 sites verified across `events/navapi/roomapi/playerapi/mapstate` | ~33 lines | low |
| q6.12 | `Sink` 3-4 params premise | **ALREADY-CORRECT** | report retracts: none takes 3-4; it proposes a `SinkRig` alias instead | — | — |
| q6.13 | `mapstate` reset on part move | **ALREADY-CORRECT** | report: "nothing to change, it is by design and correct" | — | — |

### q7 — comments / docs

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q7.1 | `zones.ts:50` `hearsAudience` | **CONFIRMED** | `grep -rn hearsAudience` = 0; the predicate is `inAudience` (`megaphone.ts:182`) | 1 word | nil |
| q7.2 | `NAV_CONTROLS.md:17` openTab absent | **CONFIRMED** | doc: "**absent** … no `nav` key"; code: `script-host.js:928 openTab`, `navapi.ts:144 armTab` | delete the row | nil |
| q7.3 | `NAV_CONTROLS.md:137-151` "left to build" | **CONFIRMED** | section lists `openTab`/`goToRoom`/`disablePlayerControls`; all ship (`:928,:933,:966`; `navapi.ts:144,232,262`) | retitle / drop | nil |
| q7.4 | `WA_UI_INVENTORY.md:10-11` `HANDLERS` | **CONFIRMED** | `HANDLERS` appears only in two docs; the ladder is `scriptHandlers` (`scripthost.ts:877`), drop at `:909`; `ScriptSink` is `:336` | rename + paths | nil |
| q7.5 | `identity.ts:39-62` history | **CONFIRMED-BUT** | facts check out; "High" overstates a comment-quality issue | move story to docs | nil |
| q7.6 | `pinlist.ts:9-16` history | **CONFIRMED-BUT** | same; the rule is already at :5 | trim | nil |
| q7.7 | `NAV_CONTROLS.md` line numbers | **CONFIRMED** | `ZONE_KINDS` at `zones.ts:39` not 24; `judge` at `proximity.ts:135` not 49; `startShare` at `screen.ts:144` not 33 | drop numbers | nil |
| q7.8 | `NAV_CONTROLS.md:6-11` script-host lines | **CONFIRMED** | `WA` at `:746`, `globalThis.WA = WA` at `:1057`; doc says 407/559 | same | nil |
| q7.9 | doc CSP numbers | **CONFIRMED** | `frame-src 'self'` at `main.go:728`; `csp_test.go:23` (22 is object-src) | fix 3 refs | nil |
| q7.10 | `WA_UI_INVENTORY.md` lines | **CONFIRMED** | `paintNav` `:237`, `paintHold` `:307`, `MENUS` `:12`, `wireMenuBar` `:232` | drop numbers | nil |
| q7.11 | `nav_bounds_test.go:10` paths | **CONFIRMED** | text says `client/src/bounds.ts`; actual `client/src/state/bounds.ts` | fix paths | nil |
| q7.12 | `script-host.js:65` zones path | **CONFIRMED** | says `client/src/zones.ts`; actual `client/src/worky/zones.ts` | fix | nil |
| q7.13 | ~30 Go failure messages | **CONFIRMED** | pre-move `client/src/<x>.ts` strings; `client_src_test.go:31` resolves bare names so they pass while printing a dead path | reword once | nil |
| q7.14 | `BACKDROP.md:34` lookOut | **CONFIRMED** | `state.lookOut` written `look.ts:317,2489`; `:151` is a jsdoc on `meshOpenTask` | fix | nil |
| q7.15 | `BACKDROP.md:146` replaceTrack | **CONFIRMED** | actual `devices.ts:535`, doc says 517 | fix | nil |
| q7.16 | `BACKDROP.md:72` path | **CONFIRMED** | `client/src/video/backdrop.ts` | fix | nil |
| q7.17 | `ARTIFACT_INTEGRITY.md` build.sh | **CONFIRMED** | `build.sh:151` is `--strip-all`; the existence check is `fe-check` at :160 | fix | nil |
| q7.18 | `NAV_CONTROLS.md:18,146` goToRoom bound | **FALSE** | the report says `config.ts ROOM_RE` "is never on this path", but the *page* half imports it: `navapi.ts:55 import { ROOM_RE } from '../state/config.js'`, used at `:138`. Only the frame uses `NAV_ROOM`. The doc is right about the page | — | — |
| q7.19 | `E2E.md:8` "29 checks" | **CONFIRMED-BUT** | `browser-e2e.js` has 89 `check(`; no suite totals 29; the report already calls it unverifiable | drop the count | nil |

### q8 — tests / tooling

| id | file:line | verdict | evidence | win | risk |
|---|---|---|---|---|---|
| q8.1 | `badframe-test.mjs:97` | **CONFIRMED** | `time node …` = **20 466 ms**; literal `setTimeout(…,20100)` waits out `BAD_FRAME_PROBE_MS=20000` (`signaling.ts:83`) | −20 s | low; same assertion |
| q8.2 | `file-offer-pair-test.mjs` | **CONFIRMED** | **20 156 ms**; `fileArmIn` `setTimeout(…,20000)` (`files.ts:859`); patched to 150 ms → **256 ms**, 24/24 PASS | −20 s | low |
| q8.3 | `dispatch-gate-test.mjs` | **CONFIRMED** | **30 247 ms**; cause is `RoomKey` `DERIVE_MS=30000` (`roomkey.ts:45`) armed on a `gate` frame, not teardown; patched `DERIVE_MS=200` → **430 ms**, 36/36 PASS | −30 s | low |
| q8.4 | `claim-push-test.mjs` | **CONFIRMED** | **30 142 ms**; same `DERIVE_MS`; patched → **341 ms**, 26/26 PASS | −30 s | same knob as #3 |
| q8.5 | 3× identical `fakeNode` | **CONFIRMED** | `sed -n '/^function fakeNode/,/^}/p'` md5 = `1f2028fd…` in all three; 25 lines | −75 lines | none |
| q8.6 | other 10 `fakeNode` adoption | **CONFIRMED-BUT** | 13 files, 9 303 lines total; incremental, not a single change | up to ~900 lines | medium |
| q8.7 | 48 esbuild sites | **CONFIRMED** | 11 files `import('esbuild')`, 37 `execFileSync(.bin/esbuild)`; a `bundle()` helper | ~12 identical argv blocks | low |
| q8.8 | 38 `check(` defs | **CONFIRMED** | `grep -rl 'function check(' client/tools/*.mjs \| wc -l` = **38**; 4 output spellings | 38→1 | low; keep trailer text |
| q8.9 | `pan-test.mjs:443` tautology | **CONFIRMED** | `bare.local === bare.local` | 1 dead check | nil if merged |
| q8.10 | `status-test.mjs:184` literal true | **CONFIRMED** | `paintStatus(null,'busy',false); check(…, true)` never asserts no-throw | 1 fake check→real | nil |
| q8.11 | `pan-test.mjs:431` duplicate | **CONFIRMED** | same `bare.local === undefined` as :430 | 1 redundant | nil |
| q8.12 | `pad-ladder-test.mjs:292` opaque | **CONFIRMED** | collapses N frames into one `all` bool, no failing name | better reporting | nil |
| q8.13 | `client_src_test.go:31` walk | **CONFIRMED** | `WalkDir` per call, 4 bounds files; `go test ./...` 28.5 s dominated elsewhere | small | nil |
| q8.14 | 4 bounds-test readers | **CONFIRMED** | near-identical `read()`/`plain()`/`t.Run` in 4 files | ~40 lines each | low |
| q8.15 | `run-tests.mjs` vs `run-all.js` | **CONFIRMED** | 263 vs 252 lines, same spawn/tail/kill; differ only in discovery+format | ~70 lines | low |

---

## §2 False, already-correct and not-worth-it

**FALSE — do not act.**

- **q6.6 `say` asymmetry.** The frame coerces (`String(text ?? '')`), so `sayChatMessage(42)` leaves as `"42"` and the page — which needs a string — receives one. No line is dropped. Only the *kinds of value* differ, not the outcome. (Trace: `say 42 frame->"42" page->"42"`.)
- **q7.18 `goToRoom` bound.** "`config.ts ROOM_RE` is never on this path" is wrong for the page: `navapi.ts:55` imports it and `:138` uses it. Only the frame uses `NAV_ROOM`; the doc's page-half statement is correct.

**ALREADY-CORRECT — the report retracted these; record it so nobody re-litigates.**

- q4.A1 (`attach`/`replaceTrack` drift) — one `replaceTrack`, rule asked once in `attach`.
- q4.A2 (`createMediaStreamSource` per frame) — all per-track/per-adopt.
- q5.13 / q5.14 (`.file-*` / `.ui-box-*` "dead CSS") — both are built by string concatenation (`files.ts:229`, `uiapi.ts:215`).
- q5.15 (`innerHTML`) — none found.
- q6.12 (`Sink` 3-4 params) — none takes 3-4; the repetition is the getter shape.
- q6.13 (`mapstate` reset on a part move) — deliberately kept, correct.
- q2.11 (`sealed.ts` unimported exports) — tests call them; not a win.

**NOT-WORTH-IT — true, but the churn or the risk is bigger than the win.** (One line each.)

- q1.5 `state.status` → `status.ts`: adds the one upward edge it means to remove.
- q1.7 `iceAsked` owner: 1 field, a rename across 3 writers.
- q1.8 `waiting` sole writer: 21 readers branch on it; the invariant is documented and works.
- q1.10 `up.audio` rename: naming only.
- q2.8 PASS consts: −4 cosmetic lines.
- q2.10 `sealed.ts` comment trim: prose only.
- q2.14 `handshake` `inside` hoist: −2 lines.
- q3.12 / q3.13 group 29 module lets: wide, mechanical, no behaviour.
- q4.5 `srcRect`: each clamp pads differently, so unifying is a behaviour change.
- q1.9 is *not* here — it is real, just big (ranked 10 in §4 is docs, so this sits just outside).

---

## §3 Needs a decision (one sentence each)

- **q5.wb — the waiting notice.** `waiting-banner` is referenced by three modules and styled, but exists in no markup: add `<p id="waiting-banner" class="waiting-banner" hidden>` to `static/index.html` (the feature was intended — `join-seat-test` names it), or delete the branch and the CSS.
- **q5 floor — does the floor cross the wire at all?** `handFloor` is a per-page singleton and `grant()` only mutates the host's copy; no sealed kind carries the holder, so `floor-e2e`'s premise ("every page reads the same holder") cannot hold — ship a `{k:'floor'}` grant or drop the e2e's cross-page assertions. (New; not in any report — see §5.)
- **q6.5 — `emit` payload rule.** Make the frame require `JSON.parse` (the script's bad payload becomes its own console error) or let the page accept raw text (the wire already carries `d` as a string): pick one so raw-string emits stop vanishing.
- **q4.1 — device picker policy.** The `<select>` drops a label-less stored device and the toolbar menu keeps it; align both on `complete` (drop) or on `!seen` (keep) — the extraction only makes the choice visible.

---

## §4 The ten to do first (ranked by win-per-risk)

Each is one change, with the test that proves it.

1. **`client/src/base/wire.ts` — assign `up.audio.sendState`.** Add `up.audio.sendState = sendState;` beside line 49 and add `sendState` to the `../ui/flags.js` import. *Test:* a new `client/tools/wire-test.mjs` — since `pair-harness.mjs:337` already calls `wirePage()`, after stubbing `up.audio.sealedSend` to a recorder, set `state.self` and one reachable peer, call `up.audio.sendState()`, assert one `state` frame. Fails today (slot is `noop`), passes after. (No existing test can see it — `hooks.wired()` is itself listed dead in `client/tools/dead-code.json`.)
2. **`client/src/ui/floor.ts:221` — scope the head lookup.** `document.querySelector('.hq-head')` → `document.querySelector('#hand-queue .hq-head')` (match `floor-e2e.js:92`). *Test:* tighten `floor-e2e.js:234` to also assert the visitors head still reads "in the room now" and that the `#hand-queue` head text changed — today the check passes because it only looks at hidden heads.
3. **`client/src/room/roomworld.ts:1354` — drop the second `paintRowParts(peers)` from `paintStatusMarks`.** *Test:* `status-marks-test.mjs` and `paint-row-part-test.mjs`; I ran both against a patched copy and both are green, including the "still tick of 40 guests: 0 DOM writes" measurement.
4. **The four production timers (q8.1-4).** Export `BAD_FRAME_PROBE_MS` from `signaling.ts`, `FILE_ARM_MS` from `files.ts`, `DERIVE_MS` from `roomkey.ts` (or accept an override); have `badframe-test` pass a small probe window (and drop its literal `setTimeout(…,20100)` at `:97`), `file-offer-pair` a small arm, and `dispatch-gate`/`claim-push` a small `DERIVE_MS`. *Test:* the four files themselves — measured `430 ms` and `341 ms` vs `30.2 s` with only `DERIVE_MS` patched, `256 ms` vs `20.2 s` with the arm patched, all assertions intact. Takes the suite from 146.6 s to ~46 s.
5. **`static/index.html:92-98` — delete the duplicate `<select id="path">`.** *Test:* none exists; add a one-line markup check (parse `id="` values, assert unique) next to `static_refs_test.go`-style checks.
6. **`client/src/ui/floor.ts:234` + `static/style.css:2811` — give `.hq-floor` a rule** (` .hq-row.hq-floor .hq-name { font-weight: bold; }` plus the `::before` mark copied from `.hq-podium-row`). *Test:* `floor-e2e.js` already reads the class (`:95,197,223`); a CSS assertion is the missing half — grep-level is enough.
7. **`client/src/room/roomworld.ts` — delete the five write-only `worldStats` fields** `recv`(:1424), `doors`(:911,:954), `lastDoor`(:912,:956,:977), `lastSentAt`(:841), `zones`(:1188, with the two `join`s). *Test:* `map-e2e.js:855` reads `stats().npcs`, `world-e2e.js:741` `stats().sent`, `loaded` elsewhere — none of the five; `go test ./...` and `npm run check` clean.
8. **`client/src/p2p/handshake.ts:143` — delete the unreachable duplicate guard.** *Test:* nothing observable moves; `pass-clock`/`identity-bundle` stay green.
9. **`client/src/worky/part.ts` + `proximity.ts` — the three constant copies.** `import { ROOM_RE } from '../state/config.js'` (and delete the false "config reads storage" comment at :57), `START_RE` → `import { ZONE_ID } from './zones.js'`, `BUBBLE` → `import { DEFAULT_PROXIMITY }` (export it from `zones.ts`). *Test:* `part-test.mjs` and `follow-earshot-test.mjs` both bundle by esbuild and pass; `zone_script_test.go` then holds the third spelling too.
10. **`docs/NAV_CONTROLS.md` + `docs/WA_UI_INVENTORY.md` — the two "High" doc defects.** Delete the `openTab` "absent" row (`:17`) and the "What is left to build" section (`:137-151`); rename `HANDLERS` → `scriptHandlers` and fix `client/src/` → `client/src/worky/` in `WA_UI_INVENTORY.md:10-11`. *Test:* `grep -rn 'hearsAudience\|HANDLERS' docs` returns nothing; a reader no longer concludes shipped features are unbuilt.

*Just outside the ten, in this order:* q1.2 (7 dead slots), q2.1+2.2+2.3 (three duplicate tails), q5.wb (once decided), q1.9 (`e2eApp` extraction — largest measured win, largest risk), q2.4 (`sealedpaint.ts` — the only change that moves an eslint pin).

---

## §5 What the eight reports missed

1. **The floor is never transmitted.** `handFloor` is a per-page singleton (`ui/floor.ts:212`); `grant()` is private-mutating; `repaintFloor()` rebuilds only from `peer.hand` bits; and the sealed ladder (`handshake.ts:1160-1256`) has no floor/grant kind. So a grant is visible **only on the host's own page**. `floor-e2e.js` expects bob's page to read `floor: bob` (checks at `:192-205`) — that premise cannot hold on this tree. This is a bigger correctness gap than q5#1 and no report noticed it; it needs the §3 decision (ship the kind, or drop the cross-page checks).
2. **q5#1's "transient on a host" is wrong.** `paintVisitors` (`host.ts:383-414`) writes `panel.hidden` and rebuilds `#visitors-list`, but **never writes `.hq-head`**. So the visitors heading is corrupted permanently on *every* page, host included — there is no repaint that repairs it.
3. **`insideFps` is not unread** — `pq-browser-e2e.js:222` spreads it into `snapshot()` (unasserted). Deleting the field needs that line removed too; q1 missed it.
4. **The one guard that could have caught q1.1 is itself dead.** `hooks.wired()` (`hooks.ts:116`) exists precisely to assert the page filled its slots, but `client/tools/dead-code.json:44` records `"hooks.wired" … "nothing calls it"`. So q1's "no test would have caught it" has a sharper cause: the watchman was never wired.
5. **`dispatch-gate`'s 30 s is not a teardown leak.** It is `RoomKey.fire` arming `DERIVE_MS` on a `gate` frame delivered mid-test (`sealedOnGate → adoptGate → deriveRoomW`). q8 said "left live past all checks passed" — true, but the fix is the constant, not a harness teardown; a teardown alone would leave the timer running in the page.
6. **The dead `worldStats` set is five, not "five of ten" misleadingly framed.** `frames` is also reset-and-never-incremented (`:475`) yet `stats()` overwrites it with `view.frames`; q3's table lists it but only as a footnote, and the docs/README could reasonably imply all ten are asserted.
7. **`hq-floor` and `hq-head` are two halves of the same unfinished feature** — the queue mark has no CSS and the heading is written to the wrong panel. Fixing one without the other leaves the e2e still describing a feature a user cannot see.
8. **`main.go:728` is the CSP line, and the doc drifted by 70 lines** (`:658` is now the worklet concat) — q7 caught the number but not that the *test* line also moved (`csp_test.go:22` → `:23`), so a reader "verifying" against the cited test lands on the wrong assertion.
