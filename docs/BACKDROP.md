# Virtual background: the room behind the guest

WorkAdventure lets a guest blur what is behind them, or replace it. Issue #33
asks for the same thing in stanze. This is what it needs, what is already in the
tree, and the one file that is missing.

## The shape, and why

**Blur, with replace as configuration.** The two shapes are one compositor with a
different base: a blurred copy of the sharp frame, or a flat fill. Building the
compositor once for blur and making replace a colour is what `#36` assumes, and
it is the honest split — `replace` with no picture behind it is a flat panel, and
that is a real choice a guest may prefer to a blurred messy room.

**Blur is not a whole-frame blur.** The cheap approximation — `ctx.filter =
'blur(16px)'` on the outgoing frame — is not this feature. It blurs the person
too, so the guest is a smudge in front of a smudge, and no map ported from WA
looks like that. It is worse than nothing, which is why this change does not fall
back to it: without a person mask, the frame goes out **unprocessed** and the
menu says so in one line.

**Nothing here is a server or a peer concern.** WA's virtual background is a
guest setting, not a map property. Nothing about the choice is in the map
contract, in a sealed frame, or in any message to the relay. The test
`client/tools/backdrop-gate-test.mjs` fails if a sealed frame ever names it.

## What the tree already has

The heavy half of this feature — segmenting a face — is partly there already:

| Piece | Where | State |
| --- | --- | --- |
| A per-frame canvas pipeline with a worker clock | `look.ts` `lookStart`, `lookClock`, `lookDraw` | done; the background is one more draw step |
| `canvas.captureStream(fps)` published as `state.lookOut` | `look.ts:151`, `lookPublish` | done; the processed track already has a home |
| The drawn track through the one attach path | `lookPublish` → `devices.attach` | done; **this is why the earshot gate needs no change** |
| A hidden tab drawing its background too | `lookHold` | done; the frame clock is a worker timer, so the drawn track never goes back to the camera |
| The MediaPipe browser bundle, with `ImageSegmenter` in its exports | `static/facemesh/vision_bundle.mjs` | vendored, `ImageSegmenter` is exported as `Wc` |
| The segmenter **model** | `static/facemesh/selfie_segmenter.tflite` | **missing — this is the blocker** |

`find . -name '*.task'` returns only `face_landmarker.task`. No `.tflite` is in
the tree. `vision_bundle.mjs` exports the task, but the task is a loader: without
a model file `ImageSegmenter.createFromOptions` fails, and the compositor falls
back to the unprocessed frame.

## The missing asset

| | |
| --- | --- |
| File | `selfie_segmenter.tflite` (MediaPipe Selfie Segmenter, landscape, float16) |
| Size | **249,537 bytes (244 KiB)** — not 5–10 MB |
| From | `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite` |
| sha256 | `191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b` |
| Licence | Apache-2.0, Google LLC (same terms as `face_landmarker.task`) |
| Output | one category mask at 256×256: `0` background, `1` person |

It is small enough that the embedded-binary size argument in the issue's comment
(10 MB archive, a build decision) does not bite: 244 KiB against a 15 MB
`facemesh/` folder and a 10 MB `packed/static.tgz` is noise. But it is still a
**binary asset added to the tree**, so it is the owner's call and not a
side effect of a feature branch. That is the only reason this change stops here.

Alternatives, for the record, and why they are worse:

- `selfie_multiclass_256x256` (16.4 MB) splits hair, body and clothes as well.
  It is the better cut and 67× the size; a separate decision.
- No MediaPipe model at all: a hand-rolled chroma or skin-tone segmenter is
  exactly what the issue says `look.ts` already fails to be — "a drawn face mesh
  and masks, not a background segmenter".

## What this branch delivers

1. **The compositor** — `client/src/backdrop.ts`. Blur and flat base, the person
   cut out by a category mask, reused surfaces, a stride that follows the cost
   the way the mesh's does, and a model load that fails soft.
2. **The wiring** — `lookOn` counts a background, `lookDraw` calls the compositor
   before the look and the masks, `lookStop` drops the surfaces, and the effects
   menu carries the picker
   (`#backdrop-pick`) and one line of state (`#backdrop-note`).
3. **The gate proof** — `client/tools/backdrop-gate-test.mjs`, 27 checks, in
   `npm --prefix client test`.
4. **This document.**

The feature is one model file away. Drop `selfie_segmenter.tflite` into
`static/facemesh/` and the picker starts working: no Go change (`folderNames()`
already serves `facemesh/`), no packer change, no config change.

## Finishing it, once the asset lands

```
curl -sLo static/facemesh/selfie_segmenter.tflite \
  https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite
sha256sum -c <<'EOF'
191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b  static/facemesh/selfie_segmenter.tflite
EOF
```

then, in the same commit:

- **`static/facemesh/NOTICE.txt`** — the model line, in the shape the
  `face_landmarker.task` line already has: the upstream URL, the size, the
  sha256, "Apache License, Version 2.0, in LICENSE".
- **`static/LICENSES.txt`** — a `FACE SEGMENT: static/facemesh/selfie_segmenter.tflite`
  block beside the face mesh block, same wording, same two upstream links.
- **`cmd/pack/main.go`** — the must-check list is `{"fe.wasm", "fe.q8"}`. Add
  `facemesh/selfie_segmenter.tflite`, for the reason that list exists: a missing
  model would otherwise ship as a silently inert feature with no error until a
  guest picks it. (This is the only Go change the feature needs, and it is one
  string.)
- **`tools/e2e/browser-e2e.js`** — a case beside the look ones: `setBackdrop('blur')`,
  wait for `effects().senders[0] === 'drawn'` and `backdropState === 'ready'`, and
  check that B's decoded frame differs from the raw camera's. The check the
  existing suite already makes for a look is the same check, so this is a
  fixture, not new machinery.
- **`docs/WORLD_CONTRACT.md` §2.5** — one paragraph saying the background is a
  guest-side picture setting with no map or room field. (That file is not in this
  tree; the sentence belongs there and nowhere else.)

## Two behaviours settled here, so they are not surprises

- **A hidden tab keeps drawing its background.** The drawn pipeline runs on a
  worker frame clock, which a hidden tab still gets, so the segmentation step
  and the paint keep running there and the senders keep the drawn track. A
  move of the tab calls `lookHold`, which only re-plays the camera element and
  paints a frame if none was painted yet; the raw camera is never put back
  while an effect is on. If a browser stalls the camera element, the canvas
  holds its last drawn (masked, blurred) frame. `#backdrop-note` always says the
  background is drawn in this tab.
- **A look and a background stack.** The sharp frame takes the colour step and
  the base is a blurred copy of that same filtered frame, so `soft` plus `blur`
  is not one of them winning.

## The earshot gate

This is the rule the change could have broken, and does not:

```
picker → lookRestart → lookStart → canvas.captureStream → state.lookOut
                                                              │
                                        lookPublish ──────────┤
                                                              ▼
                                                    devices.attach(peer,'video',track)
                                                              │
                                          proof · waiting room · isRouted
```

There is exactly one `replaceTrack` in the client, at `devices.ts:517` inside
`attach`. `backdrop.ts` builds no track, holds no `RTCPeerConnection`, and never
imports `devices.js`. `backdrop-gate-test.mjs` enforces all three by reading the
sources, then drives the real modules: a processed track out of earshot leaves
the sender empty, the same track reaches a pair in earshot, and a pair that
walks out of earshot loses a picture it already had. A regression that gave the
compositor its own publication path fails that file.
