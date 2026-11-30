# q6 — the WorkAdventure scripting surface

Review of `a3141a5`. Read-only. Slice: `client/src/worky/{scripthost,navapi,roomapi,uiapi,playerapi,mapstate,zones,events,npcs,path,megaphone,proximity,part}.ts`, `static/script-host.js`, and the Go bounds tests that hold the two ends together.

`npm --prefix client run check`: clean. The ten tools tests for this slice (`path`, `nav-api`, `ui-api`, `room-api`, `player-api`, `npc`, `mapstate`, `part`, `megaphone`, `zone-script`) all pass.

Nothing below removes a bound. Every item either single-sources a bound that already exists twice, deletes a copy nothing calls, or names a pair that has already drifted.

## Table

| # | Where | Finding | Change | Measured win | Risk | Pinned by |
|---|-------|---------|--------|--------------|------|-----------|
| 1 | `scripthost.ts:1194-1210` / `script-host.js:1067-1085` | The `/world/` script-path guard is written twice, word for word | One Go test over the two texts, as `zone_script_test.go` does for `ZONE_ID`; or document the copy the way `bounds.ts` documents the bounds | 17 lines copied; 0 tests name either function | Low — a test only | none today |
| 2 | `part.ts:80` `START_RE` vs `zones.ts:92` `ZONE_ID` | A 3rd literal of `/^[a-z0-9-]{1,32}$/` (the page's is `zones.ts`, the frame's is `static/script-host.js:70`) | `import { ZONE_ID }` in `part.ts` (it already imports from `./path.js`) | 1 regexp copy | Low — `part.ts` already builds a bundle in `part-test.mjs` | `zone_script_test.go` pins only 2 of the 3 |
| 3 | `part.ts:58` `ROOM_RE` vs `config.ts:6` | Respelled with a rationale ("`config.ts` reads storage on import") that is false: `config.ts` is constants + `legalPeerId` | `import { ROOM_RE }` from `../state/config.js` | 1 regexp copy, 1 false comment | Low | `nav_bounds_test.go:74` compares frame↔`config.ts`, never `part.ts`'s copy |
| 4 | `proximity.ts:45` `BUBBLE` vs `zones.ts:58` `DEFAULT_PROXIMITY` | Same 96, two names, one rule ("the bubble of a zone that names none") | Export one, import it | 1 constant | Low | `follow-earshot-test.mjs` pins `BUBBLE` only |
| 5 | `script-host.js:212-221` vs `scripthost.ts:286-308` | `emit` payload: frame accepts any ≤1024 string, page requires `JSON.parse` to succeed | Frame requires parse too (or page accepts raw) — pick one | — | Medium: a live map's `emit(name,'hi')` is silently dropped today | none |
| 6 | `script-host.js:752` vs `scripthost.ts:622-630` | `say`: frame coerces `String(text ?? '')`, page requires `typeof === 'string'`, cap 500 both | Frame requires `typeof` (match page) | — | Medium: `sayChatMessage(42)` is drawn by the frame as its own bad call, dropped by the page | none |
| 7 | `script-host.js:316-319` vs `scripthost.ts:1076-1078` | Zone `name`: frame strips only C0+DEL, page strips `\p{C}`; `ZONE_NAME_MAX=64` both | Frame uses `/\p{C}/gu` (match page) | — | Low: a stray U+202E survives to the map's handler | none |
| 8 | `script-host.js:765-772` vs `scripthost.ts:852-855` | `npc`: frame forwards `Number(x)/Number(y)` with no finiteness test; page drops non-finite | Add the finite test in the frame | — | Low | `npc-test.mjs` drives the page half only |
| 9 | `scripthost.ts:160,180,184` | `first()`, `roomLoads()`, `roomPaints()` are built, capped, and copied out; nothing reads them | Delete, with `ROOM_LOADS_KEPT`/`ROOM_TILES_KEPT` record plumbing | ~30 lines; 2 caps | Low: no caller in `client/src`, `client/tools`, `*.go` | none (that is the point) |
| 10 | `mapstate.ts:69` `mapStateStats` | The only `*Stats` a reset never clears; every other `*Reset` clears its own | Clear it in `stReset` | 3 lines | Low | `part-test.mjs` reads it but never asserts it resets |
| 11 | `navapi.ts:150,242,273`, `roomapi.ts:115,172`, `playerapi.ts:144`, `mapstate.ts:144,215,242`, `events.ts:83,113` | 11 identical 4-line `rateWindow(...) → gate → reassign → if(!gate.ok)` blocks | One `spend(window, limit, now)` helper returning the window + ok | ~33 lines; 11 sites | Low — `rateWindow` already returns the whole window | `nav-api`, `room-api`, `player-api`, `mapstate` tests each assert a refusal |
| 12 | `navapi.ts:325`, `roomapi.ts:201`, `playerapi.ts:178`, `uiapi.ts:344` | Not one Sink takes 3–4 params: 0,1,2,3. The repeat is the *getter* shape (`() => Rig|null`) re-spelled 4× | One `type SinkRig<T> = () => T\|null` + `rigOf()` in `roomworld` | ~8 lines | Low — the null-after-leave rule is the getter, kept | each sink's own `*-api-test` |
| 13 | `mapstate.ts:274-280` + `roomworld.ts:702-710` | A map change does *not* clear all of it: `stReset` is skipped on `worldLeave(true)` | Nothing to change — document as the one deliberate survivor | — | none (correct) | `mapstate-test.mjs` "leaving the room drops both tables" |

## Detail

### 1. The `/world/` path guard, twice, unheld

`scriptTarget` (`client/src/worky/scripthost.ts:1194-1210`) and `scriptUrl` (`static/script-host.js:1067-1085`) are the same algorithm: parse against `location.origin`, require `origin` equality, `parts[1] === 'world'`, `parts.length >= 3`, every segment `^[A-Za-z0-9_.-]+$` and not `.`/`..`, the last segment `.js`/`.mjs`, return `origin + pathname`. A `diff` of the two bodies differs only in local names.

This is exactly the pair `zone_script_test.go` exists to hold, but no test names `scriptTarget` or `scriptUrl`. The change is a Go test of the `zoneAlphabet` shape: read both files, extract the guard, and assert the segment regexp, the `/world/` root, the suffix list and the `origin` equality appear in both. Measured win: the 17-line copy is admitted and pinned instead of silently drifting; a later edit to one end that loosens a segment rule (say, dropping the `..` test) fails the build rather than becoming a way out of `/world/`.

The bound is the security property here ("a frame is reachable on its own"), so the recommendation is **not** to delete either copy — it is to make the copy a tested contract, the way `bounds.ts` deliberately keeps its numbers.

### 2–4. Three constants with two spellings and no pin

- `part.ts:80` `START_RE = /^[a-z0-9-]{1,32}$/` is `zones.ts:92` `ZONE_ID` a third time (the frame's is the second). It reads a door's `#<start>` fragment, which is a zone id by definition (`START_RE`'s own comment says so). The frame and page copies are pinned by `zone_script_test.go`; `part.ts`'s is not, so it can drift to, e.g., `{1,64}` and a start area the loader accepts becomes a door `part.ts` refuses.
- `part.ts:58` `ROOM_RE = /^[a-z0-9._-]{1,64}$/` is `config.ts:6`. The comment justifies the copy with "`config.ts` reads a page's storage on import" — `config.ts` is 98 lines of constants plus `legalPeerId`, and `part.ts` already imports `./path.js`, so nothing is blocked. `nav_bounds_test.go:74` compares the frame to `config.ts`, never to `part.ts`'s copy.
- `proximity.ts:45` `BUBBLE = 96` and `zones.ts:58` `DEFAULT_PROXIMITY = 96` are one number: `DEFAULT_PROXIMITY` is "the bubble of a zone that names none", and `BUBBLE` is "the radius of a conversation with no area". `zones.ts` already imports from `bounds.ts`; `proximity.ts` can import `DEFAULT_PROXIMITY` (or `zones.ts` can export it). `follow-earshot-test.mjs` pins `BUBBLE` and never compares it to `DEFAULT_PROXIMITY`.

All three are one-line imports with the risk carried by the existing bundler — `part-test.mjs` bundles `part.ts` and `follow-earshot-test.mjs` bundles `proximity.ts`, both by esbuild, so an import costs no new infrastructure.

### 5–8. Four kinds whose two validators disagree

These are the asymmetry the brief asks for. Each is a message the frame bounds one way and the page bounds another. None is a page bypass — the page is the stricter end in all four — but each is a documented call that vanishes in silence, which is the fault class every one of these tests was written to remove.

- **`emit`** — `static/script-host.js:799-804` calls `eventData(data)` (`:212-221`), which for a string returns it as-is if `length <= EVENT_MAX` (1024) with **no** parse. `scripthost.ts:286-308` `eventText` for a string requires `JSON.parse(data)` to succeed or returns `''`. So `WA.event.emit('ping','hello')` passes the frame and the page's `emit` arm (`:631-641`) drops it. Either parse in the frame (a script's bad payload is then its own console, which is the stated rule) or accept raw text on the page (the wire already carries `d` as text and `eventIn` re-bounds its length).
- **`say`** — `static/script-host.js:752` `sendChatMessage: (text) => send({ k: 'say', text: clean(text) })`, where `clean` (`:41`) is `String(text ?? '').slice(0,500)`. `scripthost.ts:622-630` requires `typeof data['text'] === 'string'`. `sayChatMessage(42)` is coerced to `"42"` and sent, then dropped. Cap agrees (`CHAT_TEXT_MAX = 500`, `bounds.ts:39`, and `BOUNDS.text` in the frame). Requiring `typeof` in the frame makes the refusal visible to the script.
- **`zone` name** — `static/script-host.js:316-319` strips `[\u0000-\u001f\u007f]` only; `scripthost.ts:1076-1078` strips `/\p{C}/gu` (which also catches Cf like U+202E RLO, and Cs/Co). `ZONE_NAME_MAX = 64` agrees (`zones.ts:102` == `:71`). A name with a bidi override reaches a map handler here and would be stripped by the page. Cheap to align: use `/\p{C}/gu` in the frame.
- **`npc`** — `static/script-host.js:765-772` sends `x: Number(x), y: Number(y)` with no finite check; `scripthost.ts:852-855` rejects a non-finite place. `NPC_MAX = 8` agrees. `addNpc('a','b',NaN,NaN)` is forwarded then dropped; the frame should refuse it first, as `moveTo` already does (`:477-480`).

Test that pins the fix: add one case per kind to the matching `*-bounds` or `*-test` file — a value the frame accepts must be one the page adopts, so the two validators can be compared as text the way `nav_bounds_test.go` compares the numbers.

### 9. Three read beacons nothing reads

`ScriptHost` publishes `first()` (`scripthost.ts:159`), `roomLoads` (`:180`) and `roomPaints` (`:184`). Each has a record array (`said[0]`, `roomLoadsAsked`, `roomPaintsAsked`), a cap (`SAYS_KEPT`, `ROOM_LOADS_KEPT`, `ROOM_TILES_KEPT`), a `shift()` on overflow, a `.map` copy in `portReads`, a line in `inert`, and an entry in the `close()` clear list. `roomworld.ts` `script()` exposes `said/npcs/events/zones/moves` and nothing else; `roomLoads`, `roomPaints` and `first` appear nowhere in `client/src`, `client/tools` or `*.go`.

Deleting them removes ~30 lines and two exported caps (`ROOM_LOADS_KEPT`, `ROOM_TILES_KEPT`, `bounds.ts:414-415`) with no behaviour change. The `rdl`/`rtl` arms still act; only the test-only record goes. Risk: none measurable — but confirm `roomLoads`/`roomPaints` are not part of the documented debug surface before removing (they are absent from `roomworld.ts`'s `nav()` and `script()` today, so they are already unreachable).

### 10. The one counter a reset forgets

Every module with a `*Reset` clears its own `*Stats`: `navReset` (`navapi.ts:108-114`), `roomReset` (`roomapi.ts:86-89`), `playerReset` (`playerapi.ts:76-77`), `uiReset` (`uiapi.ts:114-119`). `stReset` (`mapstate.ts:274-280`) clears both tables, the target and the two windows but **not** `mapStateStats` (`:69`). So `stKeys()`/`pvKeys()` read 0 after a leave while `mapStateStats.sent` keeps the previous room's count. That is a stale observable a test could read across a leave; clearing three fields in `stReset` makes it uniform, and `part-test.mjs` (which reads `mapStateStats` at `:175`) would then be able to assert the reset.

### 11. Eleven copies of the rate-gate block

The same four lines appear eleven times:

```ts
const gate = rateWindow(w.start, w.count, LIMIT, now);
w = gate;
if (!gate.ok) { stats.refused++; return false; }
```

Sites: `navapi.ts:150,242,273`, `roomapi.ts:115,172`, `playerapi.ts:144`, `mapstate.ts:144,215,242`, `events.ts:83,113`. `rateWindow` (`util.ts:84`) already returns the whole window (`{start,count,ok}`), which is why each site reassigns. A `spend(ref, limit, now)` that takes the window object and returns `{ ok, next }` collapses the reassignment and the check into one call. ~33 lines saved across 11 sites; the refusal branch stays at each site (its `return` value and stat differ), so the bound is untouched. Every one of those modules already imports `rateWindow` and has a test that asserts a refusal at the limit.

### 12. The Sink shapes

Answering the brief directly: **none** of the four sinks takes 3–4 parameters.

| Sink | Params | What they are |
|------|--------|---------------|
| `playerSink(rig)` | 1 | `() => PlayerRig \| null` |
| `navSink(enter, keys)` | 2 | `(id)=>void`, `()=>NavKeyHold \| null` |
| `uiSink()` | 0 | — (binds via `uiBindHost`) |
| `roomSink(enter, rig, note)` | 3 | `(text)=>boolean`, `()=>RoomCanvas \| null`, `(line)=>void` |

The repeated shape is not the parameter count; it is the **getter**: three of the four take a `() => X | null` and call it at the moment of the request, which is what makes a map that has been left answer `null` instead of walking/painting the room it walked out of. That rule is the bound, so a generic sink-combiner would hide it. The honest reduction is a single named type —

```ts
export type SinkRig<T> = () => T | null;
```

— plus one `rigOf()` in `roomworld.ts`, which today spells the same "read `view`/`walker` now, or null" closure three times (`:540`, `:549`, `:566`). ~8 lines, and it names the invariant instead of repeating it. Do **not** merge the four sinks into one: `uiSink` has no rig and must not gain one.

### 13. `mapstate.ts` growth and reset discipline

What it holds: `shared: Map<string,{v,c,by}>` and `player: Map<string,StateValue>` (`:81-82`), capped at `KEYS_MAX = 64` each (`:135,:165,:180`); `target`; `outWindow`/`inWindow`; `mapStateStats`. Who clears it: `stReset` (`:274`), called from `worldLeave` **only when `!keep`** (`roomworld.ts:702-710`). A `part` move is `worldLeave(true)`, so a part move keeps both tables — deliberately, and correctly: a part is a map of the same room and a `WA.state` table is the room's (the comment at `roomworld.ts:640-646` says so, and `stSeed` re-seeds the new frame from the table this page already holds).

So "does a map change clear all of it" is **no, by design** — and the design is right. The only gap is `mapStateStats` (§10), which no reset touches even on a real leave. A room change (`keep=false`) clears tables + target + windows; a part change clears none of them. Both are pinned by `mapstate-test.mjs`'s "leaving the room drops both tables" / "a value after the reset reads undefined"; a part-move case (table survives) is the one the test does *not* have and would be worth adding next to them.
