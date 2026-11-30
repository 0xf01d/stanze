# Auditing the media / effects / audio tests: do they test the product or the code?

Slice: `client/tools/{look-hold,backdrop-gate,mesh-track,gains,bands,multishare,1euro,audience,sfx-ext,sfx-names}-test.mjs`
(plus `earshot-gate`, `room-api` where they touch the same paths). Read-only on `/root/stanze`; all copies and
mutations under `/tmp/opencode/t4`.

Method: `cp -a /root/stanze tree` (full repo, so `static/sfx` and `static/facemesh` resolve), mutate one line in
`client/src`, run the slice and then the **full 100-script `test:list`**. Everything below is measured output,
not reasoning.

---

## **The raw-camera mutation: `lookPublish` accepts the raw camera unconditionally**

Mutation (`client/src/video/look.ts`, the one guard at the only place a camera sender is handed a track):

```ts
- if (track === state.camTrack && lookOn()) track = lookTrack();
+ if (false) track = lookTrack(); // MUTATION: raw camera accepted unconditionally
```

Result on the **full 100-script suite**:

```
1 of 100 script(s) failed:
  ✗ tools/look-hold-test.mjs (exit 1)
summary: 99 ok · 0 skipped · 1 failed · 100 run · 147.4 s
```

**Exactly one file fails, and it is the one written and wired in today (`look-hold-test.mjs`,
commit `4db0027`, "look-hold-test.mjs was in the tree but not in the client test list, so nothing ran it").**
The failing check is a *behavioural* one, and it fails correctly:

```
FAIL  a raw camera handed to the publication under an effect is answered the drawing  [{"sent":"camera"}]
```

Every other test in the slice **passes with the raw camera reaching every sender**:

```
backdrop-gate  exit=0 fails=0
mesh-track     exit=0 fails=0
gains          exit=0 fails=0
bands          exit=0 fails=0
multishare     exit=0 fails=0
1euro          exit=0 fails=0
audience       exit=0 fails=0
sfx-ext        exit=0 fails=0
sfx-names      exit=0 fails=0
earshot-gate   exit=0 fails=0   (also run: the earshot gate on the same senders)
room-api       exit=0 fails=0
dirty          exit=0 fails=0
dispatch-gate  exit=0 fails=0
```

In particular `backdrop-gate-test.mjs` — whose header says *"every `lookPublish(` argument in the video path is a
drawn track … the raw-camera arms the old code took read as a camera argument and fail"* — **passes**, because the
mutation changed the guard's *body*, not the call-site spellings its scan reads. The whole slice was green on the
exact bug the slice exists for; one newly-wired file is the only thing standing between the tree and the raw-camera
leak. **That is the headline.**

They are not entirely alone: mutation 3 (`adoptCam` publishing `track`) is caught by `look-hold` too
(`a camera switch under an effect hands the camera to no sender` → `camera(B)`), again as the sole failure in the
full suite (`99 ok · 1 failed`). So the *only* camTrack/`lookPublish` guard in the tree is defended by a single
file.

---

## Mutation matrix (all run against the full `test:list` unless noted)

| # | Mutation (`client/src/...`) | Files that fail | Verdict |
|---|---|---|---|
| 1 | `lookPublish`: `if (false) track = lookTrack()` (raw camera unconditional) | **look-hold only** (1 of 100) | slice blind; one file catches it |
| 2 | `lookStop`: `const track = state.camTrack` (the old leak, commit 81de7f6) | **none — 100/100 pass** | **silent**; see worst #1 |
| 3 | `adoptCam`: `if (true) { … publishTrack(track) }` (publish raw camera) | look-hold only (1 of 100) | caught by one file |
| 4 | `setVoiceReach` removed (+ call site voided) | earshot-gate (1), room-api (crash) | caught, but not by look-hold/backdrop |
| 5 | `lookTrack()` returns `state.camTrack` when nothing drawn | look-hold (4 fails) | caught by look-hold only |
| 6 | `lookCamera()` returns `state.camTrack` unconditionally | look-hold (2 fails) | caught by look-hold only |
| 7 | `screenCeiling`: never step down for a crowded room | multishare (9 fails) | caught, correctly |
| 8 | `attach`: drop the audience `micPlaceHeld` refusal | audience (1 fail) | caught, correctly |
| 9 | `world.draw`: re-add `flush(height)` (the 699-call regression) | bands (9 fails) | caught, correctly |
| 10 | `positions`: `MIN_CUTOFF = 120` (no smoothing) | 1euro (2 tests fail) | caught, correctly |
| 11 | `screenCeiling`→ but also `lookCamera` in `lookStop`/`setFreeze` (`lookCamera` mutation, full slice) | look-hold (2 fails) | caught by look-hold only |
| 12 | `lookHold` publishes `own.lastDrawn \|\| state.camTrack` (direct spelling) | backdrop-gate (scan), look-hold (scan) | caught by source-scan only, not behaviour |
| 13 | same leak via `const held = own.lastDrawn \|\| state.camTrack` | **none — both pass** | scanner's `held` allowance hides it |
| 14 | `world`/`flags` sealed-frame leak **in a nested module** (`room/files.ts`) | none | see worst #3 (vacuous scan) |
| 15 | sealed-frame leak in a **top-level** `src/*.ts` (`lab.ts`) | backdrop-gate (1) | proves the scan sees only top level |

---

## Table: claim vs assertion, per file

| File | What its header claims | What it actually asserts | Verdict | Missed mutation | Severity |
|---|---|---|---|---|---|
| **look-hold** | 6 paths: armed publish → nothing; un-freeze → drawing/nothing; preview under effect; **camera switch "at any point", read tick by tick**; raw camera handed in → drawing; structural "no `lookPublish` call can receive a camera", "no `\|\|` fallback" | Behaviours via real `lookPublish`/`setFreeze`/`camSource`/`adoptCam`; plus a regex scan of `lookPublish(...)` argument spellings across 3 files | Mostly real, but two holes. The switch checks **sample 3 coarse points** around the `await`, not `replaceTrack` calls; the structural checks are **spelling allowlists** (`track`, `p.track`, `lookCamera()`, `held`, …) that pass when the *guard body* is gutted | **M2** (silent), M12/M13 (scan holes) | **High** |
| **backdrop-gate** | processed track only reaches a sender via `attach`; earshot holds for drawn track; hidden tab keeps drawing; "every `lookPublish(` argument … not a list of spellings"; "no sealed frame names the background" | Real `lookPublish(painted)` + `attach` + `setRouted` behaviours; several source scans, incl. `readdirSync(src)` for a backdrop leak | The `attach`/earshot behaviour is real. The **"no sealed frame" scan reads only `src/*.ts` = 2 files** (`lab.ts`, `globals.d.ts`) after the src regroup — vacuous. The `lookPublish` scan is still a spelling allowlist | **M14** (nested-module leak passes), M1 (guard gutted passes) | **High** |
| **gains** | four sites of one rule; "the exact arithmetic written once more, because a test that asked `volGain` would agree with a broken `volGain`"; PAIR_SRC shows red before the change | 76 `check`s on `remoteGain` and every site's *outputs* (gain node + element), plus one source scan "rule spelled once" | **Honest and strong.** M6 (`remoteGain` ignores routing/deaf) → many fails. The self-described oracle is independent | none | Low (caveat below) |
| **multishare** | ceiling from live received tracks; 1 share=chosen, 2+=step down ≤1280×720; sender `maxBitrate`; release via real dispatcher; liar bit moves nothing | Real `screenCeiling`/`capScreenSenders`/dispatcher behaviour on fake tracks, `setParameters` recorded | **Honest.** M7 (never step down) → 9 fails. Independent of the code under test | none | Low |
| **1euro** | walk forward/no growing lag; 200 ms stall closed without a jump; stop settles, no creep; teleport on first frame; `remotePoints` unfiltered | `node:test` over real `posOnMessage`/`posAt` frame series on an owned clock | **Honest.** M10 (cutoff 1.2→120) → 2 tests fail | none | Low |
| **audience** | audience zone loads; podium reach; silence first; mic gate (`micPlaceHeld`) holds voice; video still sent; walking out restores; no prefs write | Real `judgeAll`/`attach`/`setMicPlace` behaviours on tracks; a few source scans for "stores nothing" and spelling-once | **Mostly honest**; M8 (drop mic hold in `attach`) → 1 fail. The `store(`/`micPlaceHeld` scans are source, but they substitute for a side-effect that behaviour can't easily observe | none | Low |
| **bands** | one repaint copies one band per map row; no source row past canvas end; order; one sort == two sorts | Drives real `WorldView.draw()` on a recording 2d context, counts `drawImage` by source image | **Honest and precise.** M9 (`flush(height)`) → 9 fails incl. `past:699, worst:23008` | none | Low |
| **mesh-track** | TrustedScriptURL sink; silent landmarker says 'no model'; `place:'box'` anchor; `meshDue` pacing bound (≥10/s) | Real `withScriptSink` against a mock `HTMLScriptElement.prototype.src` that throws on a string; `meshDue` loop | **Honest for its scope**; header admits node has no WebGL, so it follows the load to the sink and no further. `MESH_SRC` hook exists but see caveat | none in scope | Low (admitted limit) |
| **sfx-ext** | table = 2 Opus entries, no mp3; every name has both files; browser with neither is a loud failure that fetches nothing | Parses `SFX_TYPES` from source, `readdir` of `static/sfx`, imports real `sfx.ts` for the decode-refusal path | **Appropriate** — the claim *is* about file/source shape, so parsing source is not a substitute here. Only the decode path is behaviour | n/a | Low |
| **sfx-names** | every file on disk is playable; every listed name has each ext; every name the source plays is listed | Parses `SFX_NAMES` from source, compares to `static/sfx` dir, greps call sites | **Appropriate for its claim** (a static manifest consistency check). Substitutes source-parse for the page's real `playSfx` lookup, which is acceptable for "is the manifest complete" | n/a | Low |

**Source-scan vs behaviour, named explicitly.** Where a check is proven by reading source rather than driving the
code, this is what it substitutes for:

- `look-hold` *"no `lookPublish` call can receive a camera track"* / *"no camera track read is a `\|\|` fallback"*:
  substitutes a **regex over argument spellings** for the guard *behaviour*. Mutation 1 keeps the spelling and
  guts the guard → scan stays green (only the behavioural check catches it).
- `backdrop-gate` *"every `lookPublish` argument …"*: same substitution, same hole. Its own `held` allowance
  (`/^held$/`) lets mutation 13 through entirely.
- `backdrop-gate` *"no sealed frame names the background"*: `readdirSync(client/src)` non-recursive scan,
  substituting for "no module writes the setting into a sealed frame". Post-regroup it sees **2 of ~59** modules.
- `gains` *"the rule is spelled once"*: substitutes a textual `state.deaf \|\| !isRouted` count for "there is no
  second implementation". Fine as a drift guard; not a behavioural oracle (the behavioural checks are).
- `audience` *"stores nothing"* / *"`attach` refuses the voice while the place holds it"*: `store(` regex and a
  `/micPlaceHeld/` grep, substituting for observing storage writes and refusal (the refusal is *also* driven).

---

## The three worst, with output

### Worst 1 — `lookStop` restoring the raw camera is a **total blind spot**, even though the file claims to cover it

Mutation (`client/src/video/look.ts`), the exact regression commit `81de7f6` says it fixed:

```ts
- const track = lookCamera();
+ const track = state.camTrack; // the old leak: restore the raw camera
```

Full suite:

```
100/100 ok   tools/look-hold-test.mjs (91 ms)
all 100 script(s) passed or skipped
summary: 100 ok · 0 skipped · 0 failed · 100 run · 146.8 s
```

The leak is **real and reaches the sender inside the switch**. Instrumenting `replaceTrack` on the video sender
during `adoptCam(camB)` under an effect, on the real tree vs the mutated tree:

```
REAL | test-style samples: ["drawn","drawn","none"]
     every replaceTrack during switch: ["none"]
MUT2 | test-style samples: ["drawn","drawn","none"]
     every replaceTrack during switch: ["CAM-B","none"]
```

The test's three samples are identical on both trees, so it reports success while camera B is actually handed to
the sender (`CAM-B`) inside the `await`. `look-hold-test.mjs`'s header says:

> *"Every send the pipe makes is recorded, so the switch is read tick by tick and not only at its end: the leak was
> a moment, not a state."*

It is **not** recorded tick by tick — it samples `sent(peer)` three times at `record()` calls straddling the
`await`, and the leak happens *between* them. The very defect the file was written to pin (`81de7f6`: "a restore
under an effect hands the senders the drawing") is the one it cannot see. This is the cleanest example of the
coordinator's hypothesis: a test asserting the shape of a correct run, not the moment the product fails.

### Worst 2 — the guard on the raw camera is defended by **one file**, added today

Mutation 1 (raw camera accepted unconditionally) — full suite:

```
100/100 FAIL tools/look-hold-test.mjs (319 ms)
1 of 100 script(s) failed:
  ✗ tools/look-hold-test.mjs (exit 1)
summary: 99 ok · 0 skipped · 1 failed · 100 run · 147.4 s
```

`backdrop-gate-test.mjs` — whose stated purpose is the drawn-camera gate — stays green through the same mutation:

```
backdrop-gate  exit=0 fails=0
```

and its own `lookPublish` scan even prints a clean call list while the guard is dead:

```
PASS  every lookPublish argument is a drawn track, a held one, or null
       [{"calls":["video/look.ts: pipe.armApply ? null : track","video/look.ts: p.track",
                   "video/look.ts: track","video/look.ts: track","video/look.ts: lookCamera(",
                   "video/look.ts: held","video/look.ts: lookCamera("],"raw":[]}]
```

So before `4db0027` (today) the gate had **zero** defenders in `test:list`; after it, **one**, and that one is
wrong about "tick by tick" (worst 1). The privacy fix is real, the gate around it is a single thread.

### Worst 3 — `backdrop-gate`'s "no sealed frame names the background" scan is **vacuous** after the src regroup

The scan is non-recursive over `client/src`:

```js
for (const name of fs.readdirSync(path.join(here, '..', 'src'))) {
  if (!name.endsWith('.ts')) continue;          // only top-level .ts
```

After commit `0899d2e` ("grouped into concerns") the tree has:

```
top-level .ts files scanned by backdrop-gate:
globals.d.ts
lab.ts
count=2   (the flat tree when the scan was written: 59)
```

Proof it passes the real leak: a sealed-frame leak placed in a nested module **passes**:

```
(files.ts)  // padPayload frame builder names backdrop:
            export const frameBackdropLeak = (st) => ({ frame: st.backdrop, padPayload: true });
→ backdrop-gate exit=0 fails=0
```

while the same leak in a top-level file is caught:

```
(lab.ts)    → FAIL  no sealed frame names the background  [{"leaks":["lab.ts: … frame: st.backdrop …"]}]
```

The check that "the choice is this page's alone: it never reaches the wire" therefore reads almost none of the
wire-building code. It kept passing only because the leak it guards is not currently present.

---

## The good list (tests that would fail on a broken product)

These are real behaviour proofs; each was killed by a mutation aimed at its subject:

- **`gains-test.mjs`** — 76 checks on real `remoteGain` and every site's *outputs*; the intended answer is
  re-derived independently (`talk = pow(min(vol,200)/100, 5/3)`) precisely so a broken `volGain` cannot agree
  with it. M6 → 10+ fails. A model of how to test "one rule, four sites".
- **`bands-test.mjs`** — drives the real `WorldView.draw()` on a recording context and counts band copies and
  source rows, not pixels-by-eyeball. M9 → `past:699, worst:23008`, exactly the issue's numbers. The claim and the
  assertion match.
- **`multishare-test.mjs`** — real `screenCeiling`/`capScreenSenders`/dispatcher; the "liar" (sealed `screen:true`
  with no track) is driven, not assumed. M7 → 9 fails.
- **`1euro-test.mjs`** — real filter over a synthetic frame series on an owned clock; each claim (walk, stall,
  stop, teleport, `remotePoints` unfiltered) is a separate `node:test`. M10 → 2 fails.
- **`audience-test.mjs`** — real `judgeAll`/`attach`/`setMicPlace` on tracks; the mic hold is behavioural. M8 →
  1 fail.
- **`look-hold-test.mjs`** — despite worst 1/2, its *behavioural* checks are the **only** thing in the suite that
  catches mutations 1, 3, 5, 6 and 11. It is a real test with a real gap, not a synthetic one.

---

## The `*_SRC` question: which tests are pinned to today's tree and would fail on an older one?

A test with a working `PAIR_SRC` / `MESH_SRC` hook is honest in a stronger sense: it can be shown red on the code
*before* the fix. I ran each hook against the **parent commit of the change it guards**.

**They work only for tests written *after* the src regroup (`0899d2e`)** — because the harness now bundles
`audio/devices.ts`, `state/state.ts`, `p2p/handshake.ts`, … and older trees those tests were written against are
**flat** (`src/devices.ts`, `src/state.ts`). Those bundles fail to build, so the hook is decorative:

| Test | `*_SRC` hook | Target (its own parent) | Result of `PAIR_SRC`/`MESH_SRC` on that tree |
|---|---|---|---|
| **look-hold** | `PAIR_SRC` | `94c8d6d^` (grouped, pre-fix) | **works — 3 honest fails** (`lookParked \|\| … ? src : track`, `lookTrack() \|\| camTrack`, `!p \|\| !camTrack \|\| lookParked`) |
| **backdrop-gate** | `PAIR_SRC` | `d1891fa^` (flat) → also runs on grouped `94c8d6d^` | **works on `pre94` — 5 honest fails**; own parent (flat) does not bundle |
| gains | `PAIR_SRC` | `3306060` (flat) | **build error** — "Could not resolve …/p2p/handshake.ts" |
| multishare | `PAIR_SRC` | `457e4b0` (flat) | **build error** |
| 1euro | `PAIR_SRC` | `e5df7af` (flat) | **build error** — cannot resolve `src/state/positions.ts` |
| audience | `PAIR_SRC` | `85403fd` (flat) | **build error** |
| mesh-track | `MESH_SRC` | `d3be38c` (flat) | **build error** — cannot resolve `src/state/trust.ts` |

So: **`look-hold` and `backdrop-gate` have the honest "pinned to today's tree" property (they go red on the
post-regroup pre-fix tree).** The other five advertise the property in their comments but can no longer exercise
it: their target trees predate the regroup, and the harness's grouped paths make `PAIR_SRC`/`MESH_SRC` die at the
bundler before a single check runs. Their PAIR_SRC comments ("runs these same assertions against a copy of the
sources from before the change") are, today, **not true** — a reader cannot reproduce "red before the fix" for
`gains`, `multishare`, `1euro`, `audience`, or `mesh-track`.

`bands`, `sfx-ext`, `sfx-names` have no `*_SRC` hook at all; they read the live tree and cannot be pointed at an
older one.

---

## Bottom line

- The raw camera *is* caught, but by **one** file, added today. Before `4db0027` the slice had **no** defender of
  the effect gate at all, despite ~150 checks across `backdrop-gate`, `gains`, `bands`, etc. — because none of them
  drive the guard; they drive the *manifest* and the *call spellings*.
- The single most important regression in this area (`lookStop` restoring `state.camTrack`, the exact bug in
  commit `81de7f6`) is **not caught by anything**, and `look-hold`'s header explicitly claims it is "read tick by
  tick". It samples 3 boundaries and misses the swap inside the `await`.
- `backdrop-gate`'s wire-leak scan is **vacuous** (2 of 59 modules) after the src regroup, and its `lookPublish`
  scan is a spelling allowlist that accepts a gutted guard.
- The genuinely behavioural tests — `gains`, `bands`, `multishare`, `1euro`, `audience` — are good and die on
  targeted mutations. The failure mode is concentrated in the **privacy/camera gate**, which is guarded by
  structure-scan and one partially-blind behavioural file.
