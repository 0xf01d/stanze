# Media slice — read-only code-quality review

**Commit:** `a3141a5` · **Slice:** `client/src/video/` (all), `client/src/audio/` (all)
**Method:** read every file, `grep -n 'catch'`, counted fields with a script. `npm --prefix client run check` clean; `mesh-track`, `1euro`, `look-hold`, `backdrop-gate`, `earshot-gate`, `audience`, `multishare`, `gains`, `restart-track` all pass at this commit.
**Scope:** structure only. No media behaviour is proposed to change. Working tree was already dirty (`tools/e2e/megaphone-e2e.js`, `world-e2e.js`); nothing outside `/tmp/opencode/q4/` was written.

## Table

| # | Where | Change | Measured win | Risk | Test that pins it |
|---|---|---|---|---|---|
| 1 | `devices.ts:80-113` + `:159-173` | One `deviceEntries(kind)` returning `[{value,label}]`; `paintDeviceSelect` renders it, `deviceRows` returns it | **2 copies → 1**; 49 lines → ~30; removes a **live drift** (see D1) | Low | none pins it — needs a new unit test |
| 2 | `devices.ts:611-638` + `:1008-1020` | One `attachMicSource(track)`; `buildAudio` and `adoptMic` both call it | **3 copies of `createMediaStreamSource(new MediaStream([t]))` → 1** (`:619`, `:627`, `:1015`); ~8 dup lines | Low–med (ordering of analyser vs gain) | `gains` (partial), `audience` |
| 3 | `look.ts:277-299` + 25 implicit `p.*` | Declare the pipeline shape once (`Pipeline` type / factory), fill the 25 lazily-assigned fields | **46 fields, 3 homes → 1**; 4 fields currently **invisible to `tsc`** (`p['feat'+slot]`, `:1352`) | Med | `look-hold`, `backdrop-gate`, `mesh-track` |
| 4 | `look.ts:1082`, `1173`, `1268`, `1369`, `1409`, `1584` | One `scratch(p, key)` canvas helper | **6 copies of the `if (!p.X) {create+getContext}` block → 1**; ~18 lines → ~6 | Low | `look-hold` |
| 5 | `look.ts:1050-1141` + `:1147-1210` + `:1260-1300` + `:1360-1400` + `:1575-1600` | `warpWide`/`lookSmall`/`warpRing`/`warpBand`/`warpEllipse` each re-derive `W,H` and the clamped-source-rect idiom | **5 copies → 1** `srcRect(p, cx, cy, rx, ry)`; ~25 lines | Low | `look-hold` (draws) |
| 6 | `host.ts:230` + `:247` | Extract `attachAll(peer)` | **2 identical 3-line loops → 1** | Low | `restart-track`, `audience` |
| 7 | `media.ts:132`, `:154`; `screen.ts:112` | Keep the swallow, but carry the error into the existing `refused` path | diagnostic only; 0 lines saved | Low | `multishare` |
| 8 | `devices.ts:57`+`:149-155`+`media.ts:23,63`+`screen.ts:31` | One `QUALITY_LABEL` / default-step table in `config.ts` | **`'1280x720@30'` default spelled 3×**, `'1920x1080@30'` 2×, labels 5 entries | Low | `multishare` (bitrates only) |
| 9 | `look.ts:248-251,273,608-609,2771-2773`; `backdrop.ts:271-272` | One `FRAME_FALLBACK = {w:1280,h:720}` | **`1280`/`720` fallback spelled 9×** across 2 files | Low | none |
| 10 | `backdrop.ts:239,262` vs `look.ts:492-493` | Share `strideFor(cost, period)` | **same 0.9/0.55/3 ladder spelled 2×** | Low | `backdrop-gate`, `mesh-track` |

**Not confirmed (brief premise did not survive):** §A1 (`attach`/`replaceTrack` drift), §A2 (`createMediaStreamSource` per frame), §A3 (`look.ts` module-level `let`s). Details below.

---

## D1 — the duplicated device list (item 1) is already drifting

`paintDeviceSelect` (`devices.ts:80-113`) and `deviceRows` (`:159-173`) build four of the same five things:

| | `paintDeviceSelect` | `deviceRows` |
|---|---|---|
| auto row | `:85-88` `createElement('option')` | `:161` inline object |
| dedupe guard | `:91` `if (!device.deviceId \|\| seen.has(...)) continue` | `:165` identical |
| label | `:96` `device.label \|\| \`${noun} ${count}\`` | `:168` identical |
| last-used row | `:103-109` **only when `!complete`** | `:171` **whenever `!seen.has(wanted)`** |

The `complete` guard exists only in the select. So a stored camera id that the enumeration carries but that has **no label yet** (before the first permission): the `<select>` drops it and falls back to `system camera`, while the toolbar menu keeps it as "camera (last used)". `paintDevices:122` then only notices a *disappeared* id, not this disagreement. That is a real behavioural divergence between two pickers that the comment at `:54-56` says "can not disagree".

Whether to align on `complete` or on `!seen` is a **behaviour decision, not structure** — so the recommendation is only: extract one builder that yields `[{value,label}]`, then let the two callers apply their own policy in one visible line each. That collapses 49 lines to ~30 and makes the divergence a named choice instead of an accident.

**Test:** nothing currently pins device rows. There is no `devices` unit test (`grep` over `client/tools/*.mjs` finds `cam-select` only in `tools/e2e/join-race-e2e.js`, an e2e). This change needs a new `client/tools/devices-test.mjs` over a stubbed `navigator.mediaDevices.enumerateDevices`.

## D2 — the microphone graph built twice (item 2)

`buildAudio:1008-1020` (called from `adoptMic:616`) and `adoptMic:611-638` itself both do:

```
micSource = audioCtx.createMediaStreamSource(new MediaStream([track]))   // :619, :627, :1015
await setNoise(...)                                                      // :620, :628, :1016
startMeter()                                                             // :631, :1018
```

`:619` and `:1015` are the same statement; `:627` is the third. The analyser branch (`startMeter:1024-1029`) is guarded on `state.micAnalyser`, so it is *idempotent*, which is what keeps the duplicate from being a bug. One `attachMicSource(track)` that owns "wind a source, wire the filter, tap the meter" removes the risk that a future edit updates one path and not the other.

**Risk, stated honestly:** the current order is `buildAudio` → (source) → `setNoise` → `startMeter`, and `setNoise:356` does `disconnectQuietly(state.micSource)` before reconnecting. Extracting must preserve "source exists before `setNoise` runs". `gains-test.mjs` exercises `routeAudio`/`applyGain`, not `adoptMic`; `audience-test.mjs` reaches `attach` and `micPlaceBlocked`. Neither pins this ordering — a new test should.

## D3 — `look.ts` pipeline state (item 3)

**Module-level `let`s: 3.** `meshOpenTask:144`, `wigArt:1930`, `wigTried:1932`. None is pipeline state — the first is the page's one landmarker (deliberately outlives a pipeline, `:137-141`), the last two are the rastered wig bitmap, page-wide by design. **No "one pipeline's state" is held in a module-level `let`.** The brief's premise does not hold.

What *is* true: one pipeline's state is spread over **three homes**:

| home | fields | note |
|---|---|---|
| `pipe` literal, `:277-299` | **21** | `src, video, canvas, ctx, sample, sctx, meshCanvas, meshCtx, stream, track, fps, clock, clockURL, anchor, frame, mesh, meshTried, meshBusy, meshLast, wake, armApply` |
| implicit `p.X =` assignments | **25** | `painted, hash, meshRVFC, meshFrames, meshFrameAt, meshSkips, meshMark, meshAt, meshCost, meshStride, meshLm, meshZ, meshBox, wideCanvas, wideCtx, smallCanvas, smallCtx, smallFeat, smallFeatCtx, ringCanvas, ringCtx, bandCanvas, bandCtx, warpCanvas, warpCtx` |
| `own` (7 of 17 keys) | **7** | `lookSrc, lookGrace, lookGraceMs, lookTimer, lookSwaps, lastDrawn, drawnTracks` |

**46 distinct fields, 57 `p.*` reads/writes over 374-1597.** The strongest argument is not tidiness: `:1352` does `p[key]` / `p[key + 'Ctx']` with `key = 'feat' + slot`, so `p.feat0/feat1/feat0Ctx/feat1Ctx` are **dynamically keyed** and `tsc` cannot see them at all. A declared `Pipeline` type (or a factory returning the literal with the 25 fields initialised to `null`/`0`) brings them into the type system and gives every `p.X = …` a home. `look-hold-test.mjs:143,267,318` constructs `state.lookPipe` literals by hand — those would need the new shape, which is the honest cost.

**Leave `own` alone.** `lookGraceMs:31` and `lookGrace:30` are written by a test seam (`boot.ts:423-424`), and `lookSwaps`/`lastDrawn`/`drawnTracks` are readback/test surface by their own comments (`:32-42`). Moving those into the pipeline object would change the test contract, not the structure.

## D4 — scratch canvases (items 4-5)

`look.ts` writes the same three-line "make it once, keep the context" block six times: `:1082-1085` (`wideCanvas`), `:1173-1179` (`smallCanvas` + `smallFeat`), `:1268-1272` (`ringCanvas`), `:1369-1373` (`bandCanvas`), `:1409-1414` (`p['feat'+slot]`, string-keyed), `:1584-1588` (`warpCanvas`). One `scratch(p, key)` helper with a `Map`-backed store removes the copies **and** removes the string-keyed field access at `:1409`.

Similarly `warpWide:1072-1105`, `lookSmall:1147`, `warpRing:1260`, `warpBand:1360`, `warpEllipse:1575` each re-derive `W = p.canvas.width; H = p.canvas.height` and a clamped source rectangle. A `srcRect(p, cx, cy, rx, ry)` returning `{bx,by,bw,bh}` collapses five hand-rolled clamp blocks. **Risk:** each site clamps slightly differently (`warpWide:1097-1100` scales by `vw/W`, `warpRing:1263-1266` pads by `E = ceil(max(rx,ry)) + 2`). Unifying them is a behaviour change unless `srcRect` takes the padding as an argument — so this is the weakest item in the table and I would do item 4 alone first.

## A1 — `attach` / `replaceTrack`: **premise not confirmed**

13 `attach` call sites; exactly **one** `replaceTrack` (`devices.ts:535`), inside `attach`. The "which track should this sender hold" decision lives in **one** place, `liveTrack:477-480`, and every other caller passes either nothing (⇒ live track) or an explicit track/`null`:

| site | track argument |
|---|---|
| `devices.ts:579` `preparePeer` | default → `liveTrack` |
| `devices.ts:588` `publishTrack` | explicit `track` |
| `devices.ts:933,944` `setMicPlace` | `null` / default |
| `host.ts:230,247` `admitPeer` | default |
| `presence.ts:143` `setRouted` | `send ? undefined : null` |
| `presence.ts:373` `setVoiceReach` | `next.has(id) ? undefined : null` |
| `look.ts:2337,2509` | explicit drawn track / `null` |
| `screen.ts:127` | explicit display track / `null` |

The *rule* (proof, waiting room, earshot, `micPlaceHeld`) is asked once inside `attach:524-531`, exactly as its comment claims. **There is no drift risk here and I do not propose a change.** The only duplication is `host.ts:230` and `:247` being the same loop (item 6).

## A2 — `createMediaStreamSource` per frame: **none**

Every `createMediaStreamSource` is per-track, not per-frame: `audio.ts:450` (per peer track), `screen.ts:187` (per share), `devices.ts:619,627,1015` (per mic adopt). No call inside `lookDraw`/`backdropDraw`/any clock handler. `captureStream` is called twice per pipeline (`look.ts:256`, `:2388` freeze), never per frame. **Clean.**

## A3 — silent `catch` blocks, one by one

30 `catch` tokens across the slice (12 `look.ts`, 5 `backdrop.ts`, 7 `devices.ts`, 10 `audio.ts`, 4 `media.ts`, 3 `screen.ts`, 25 `asr.ts`, 2 `tiles.ts`). Classification: **silence is correct** where the operation is per-frame (logging at 30 Hz floods the console), where the outcome is already surfaced in state, or where it is best-effort teardown of a possibly-dead object. **Silence is wrong** only where a one-shot user action fails and nothing else reports it.

### Silence correct — per-frame, outcome surfaced in state or a return value

| site | why silence is right |
|---|---|
| `look.ts:241` `video.play()` in `lookStart` | autoplay refusal; first frame arrives later, `armPublish` handles it |
| `look.ts:429` `lookPainted` `getImageData` | tainted canvas; count still moves (`:417`), hash stays — comment says so |
| `look.ts:593` `lookMesh` detect | half-decoded frame; last anchor kept, next tick retries — comment says so |
| `look.ts:862` `lookAnchor` `drawImage` | 30 Hz; `return` skips one anchor, next tick retries |
| `look.ts:868` `lookAnchor` `getImageData` | same |
| `look.ts:306` `pipe.wake` play | visibilitychange handler, retried on next move |
| `look.ts:2363` `freezeShot` play | one-shot but the `videoWidth` wait at `:2366` is the real check |
| `look.ts:2472` `lookHold` play | tab move; "it plays already" is the normal case |
| `look.ts:2649` `customInit` `JSON.parse` | corrupt pref ⇒ defaults; comment says so |
| `backdrop.ts:205` `getAsUint8Array` | per-frame; last mask stays |
| `backdrop.ts:223` `putImageData` | per-frame; sets `maskAt = 0` so the frame is retried |
| `backdrop.ts:255` `segmentForVideo` | per-frame; stride governor handles it |
| `backdrop.ts:285` `segCtx.drawImage` | per-frame; returns `false` |
| `backdrop.ts:129` `.catch(() => null)` | **fixed already** — `meshState`/`backdropState` carries 'no model' into the menu; `mesh-track-test.mjs` exists because this used to be silent |
| `audio.ts:395` `newAudioCtx` | returns `null`, every caller checks |
| `audio.ts:432,443` `el.play()`/`pump.play()` | autoplay; `routeAudio:465` says it out loud if still suspended |
| `audio.ts:371,375,414,415` resume | autoplay policy; retried on click by design |
| `audio.ts:192` `prefetchNoise` warm | best-effort prefetch |
| `devices.ts:674,699,752` `video.play()` | autoplay; mirrors the `audio.ts` rule |
| `devices.ts:287` `switchDevice(...).catch(()=>{})` | the failure is already `say()`-ed inside `switchDevice:246,256-260,842` |
| `screen.ts:177` `el.play()` | same autoplay class |
| `tiles.ts:562,592` `setPointerCapture`/`release` | documented "no capture" / "already gone" |
| `asr.ts:429,485,491,528,831,839,878,1060,1072,1097,1110,1138,1302` | teardown of possibly-dead recognizer/worker/cache; each is a `return`/`null` that the caller handles |
| `asr.ts:133,153` model probe | documented "offline or blocked: not offered" — the menu simply lacks the entry |
| `asr.ts:366,473,696` | cache miss / recognizer gone / no storage estimate — all fall through to a working path |
| `asr.ts:1275,1025,385` | **already logged or rethrown** — `post({ev:'error'})` / `throw err` |

### Silence questionable — one-shot, user-initiated, nothing else names the cause

| site | problem | suggested (structure only) |
|---|---|---|
| **`media.ts:132`** `capVideoSender` `getParameters` | returns `true` (success!) on a throw | return `false` or carry the error; today a sender that can't be read is indistinguishable from one that was capped |
| **`media.ts:154`** `capVideoSender` `setParameters` | returns `false`; caller `applyQuality:188` folds it into one generic "the browser refused the new camera quality" (`:192`) — no sender, no error, no encoding index | one `console.warn('cap', err)` at `:154`; the sentence stays |
| **`media.ts:179`** `applyConstraints` | sets `refused = true`; same generic sentence | same — `console.warn` beside the flag |
| **`screen.ts:112`** `capScreenSenders` `getParameters` | bare `continue`; a share silently keeps the wrong ceiling | `console.warn` once per pass |
| **`devices.ts:140`** `refreshDevices` `enumerateDevices` | bare `return`; pickers keep a stale list with no trace | `console.warn` — device enumeration failing is a real user-visible condition (no picker entries) |
| **`devices.ts:535`** `replaceTrack().catch(()=>{})` | **the one `replaceTrack` in the tree**; a rejected swap leaves a sender on the wrong picture and nothing records it. The comment at `:592-596` acknowledges Firefox rejects even when idle, so a rejection here *can* be benign — but "can be" is why it should be logged, not dropped | `console.warn` with `kind`/peer id |
| **`audio.ts:349,562`** | **already correct** — both `console.warn` then degrade gracefully. Cited as the model the four above should follow |

### Recommended change for A3

Six one-line `console.warn`s (four in `media.ts`/`screen.ts`, one in `devices.ts:140`, one at `:535`). Net **+6 lines, 0 behaviour change**, and it converts four "silent false" returns into a diagnosable path. **Risk:** none — the existing `say()` sentences and return values are unchanged; only the console gains a line. **Test:** `multishare-test.mjs` asserts the *ceiling values*, not the logging, so it stays green; a warning is not observable to it either way.

## D5 — duplicated numeric constants

| constant | spelled at | count |
|---|---|---|
| default quality `'1280x720@30'` | `media.ts:23`, `state.ts:53` (initial value), `media.ts:23` fallback | 2 code homes (+1 initial) |
| default share step `'1920x1080@30'` | `media.ts:63`, `screen.ts:31`, `state.ts:54` | 3 |
| `QUALITY['1280x720@30'].max` as the crowded ceiling | `screen.ts:60` | 1 (fine — derived) |
| quality **labels** | `devices.ts:149-155` `QUALITY_LABEL` duplicates the keys of `QUALITY` in `config.ts:41-47` | 5 entries, hand-synced |
| frame fallback `1280 × 720` | `look.ts:248,250,251,273,608,609,2771,2772,2773`, `backdrop.ts:271,272` | **9 sites, 2 files** |
| mesh/segment input `256` | `config.ts:88 MESH_W`, `backdrop.ts:276` hardcoded `256` | 2 (one could import `MESH_W`) |
| frame rate fallback `30` | `look.ts:89,247,600`, `backdrop.ts:239` | 4 |
| camera ceiling `MESH_HZ_MIN/MAX 5/60` | only `config.ts:92,94` — **already single-sourced** | 1 ✔ |
| stride ladder `0.9 / 0.55 / 3` | `look.ts:492-493`, `backdrop.ts:262` | 2 |
| sample rate `48000` | `devices.ts:1009` only; `16000` at `asr.ts:898,899,972` for ASR | each once ✔ — **not duplicated** |

Two entries from the brief are **already correct** and should not be touched: `MESH_HZ_MIN/MAX` is imported everywhere from `config.ts`, and the 48 kHz/16 kHz rates each appear in exactly one module (the mixer context and the ASR resampler respectively — different quantities, not copies).

`QUALITY_LABEL:149-155` is the sharpest one: it is a hand-kept parallel to `QUALITY`'s keys, so adding a quality step to `config.ts` silently shows the raw key (`qualityRows:176` falls back to `value`) in both pickers. Co-locating the label in `QUALITY` (e.g. `{w,h,fps,max,label}`) makes that impossible; `devices.ts:175-177` then becomes a `map`.

## Suggested order

1. **A3 warns** (+6 lines, zero risk, highest diagnostic value)
2. **Item 1** device-row builder (removes a live drift; needs a new test)
3. **Item 2** `attachMicSource` (removes 3→1 source construction)
4. **Item 8/9** constants into `config.ts` (mechanical)
5. **Item 4** `scratch(p, key)` (also removes string-keyed fields)
6. **Item 3** the typed `Pipeline` (largest win, but touches `look-hold`/`backdrop-gate` fixtures)
7. **Item 5** `srcRect` — *only* if the padding variations can be expressed as arguments; otherwise leave it.
