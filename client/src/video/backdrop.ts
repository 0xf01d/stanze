/*
 The background of the outgoing picture: the person kept, the room behind them
 blurred or painted out.

 This is one more draw step in the drawn camera, not a second pipeline. The
 compositor paints into the same canvas `lookDraw` paints into, so the track the
 peers receive is still `state.lookOut`, and the only way that track reaches a
 sender is `devices.attach` — the proof, the waiting room and the earshot rule
 are asked there once, for a processed frame exactly as for a raw one. This
 module never touches a sender, never builds a track, and never makes a second
 publication path.

 The one thing it needs that the tree does not carry is the segmenter itself:
 `static/facemesh/selfie_segmenter.tflite`. Until that file is there the step
 leaves the frame exactly as it found it and says so in one line, because a
 whole frame blur is not this feature — it blurs the person too. See BACKDROP.md
 at the root for the asset, its licence and the three lines that finish the
 wiring once it lands.
*/

import { MESH_DIR } from '../state/config.js';
import { state } from '../state/state.js';

// The page state only this module owns.
export const own = {
  backdropState: 'off', // why the choice is or is not drawn: off, loading, ready, no model
};
import { clamp } from '../state/util.js';
import { withScriptSink } from '../state/trust.js';

// ---------------------------------------------------------------- the choice
// The two shapes this issue asks for, on one compositor: a blurred room, or a
// flat one. A picture behind the person is the same step with an `drawImage`
// where the fill is, so #36 is configuration and not a second compositor.
const BACKDROPS = ['none', 'blur', 'flat'];

// backdropOn is true when a background is chosen. lookOn reads it, so the
// drawn pipeline starts for a background the same way it starts for a look.
export function backdropOn() {
  return !!state.backdrop && state.backdrop !== 'none';
}

// backdropSet reads a stored or a picked value into the state. A name this page
// does not know is dropped, so a stale preference can not hold the pipeline.
export function backdropSet(value) {
  const name = String(value || '');
  state.backdrop = BACKDROPS.includes(name) ? name : 'none';
  if (!backdropOn()) own.backdropState = 'off';
  backdropNote();
  return state.backdrop;
}

// ---------------------------------------------------------------- the model
// The one asset this feature is missing. It is looked for at the path the
// landmarker already comes from, so a file dropped in beside it is picked up
// with no other change: no Go, no packer, no config.
const BACKDROP_MODEL = 'selfie_segmenter.tflite';

const MODEL_URL = MESH_DIR + BACKDROP_MODEL;

// The category a person lands in, in the model's own label map. selfie_segmenter
// labels 0 background and 1 person; a model that names them the other way round
// is this one constant and nothing else.
const PERSON_LABEL = 1;

// The blur behind the person, in css filter pixels: about a thumb's width at a
// 720p frame, enough that a room reads as a room and not as a shape.
const BLUR_PX = 16;

// The flat fill a `flat` backdrop puts behind the person. The panel grey of the
// page, so the picture still looks like it belongs to the room.
const FLAT_FILL = '#20262b';

// segTask is the one segmenter of the page; it outlives a pipeline, so a camera
// switch or a mask does not load the model again. A failure is remembered as
// null: the frame goes out unprocessed and the note says why.
/** @type {Promise<any> | null} */
let segTask = null;

let segTried = false;

// The segmenter once it has loaded, or null while it loads and for ever when it
// failed. Read by the frame path, which has to answer at once and not wait.
/** @type {any} */
let segReady = null;

// segOpen loads the segmenter in the background and never throws into a call. A
// browser without wasm, too little memory, or a tree without the model file all
// give null, and the picture is sent as it came in.
//
// The load runs inside `withScriptSink`, for the reason `look.ts` `meshOpen`
// does: MediaPipe builds its wasm loader as a <script> element and assigns it a
// plain string, and a page served with `require-trusted-types-for 'script'`
// refuses that at the sink. Without the wrapper the segmenter never opens — the
// page holds a policy it can not apply — so a background was permanently
// `no model` and the menu said the segmenter was not in the build, which was
// true only of this call site. Measured in a real Chromium:
// "This document requires 'TrustedScriptURL' assignment. The action has been
// blocked."
function segOpen() {
  if (!segTask) {
    segTask = withScriptSink(async () => {
      // The bundle is local, so the specifier stays a constant string.
      // eslint-disable-next-line no-unsanitized/method
      const vision = await import(MESH_DIR + 'vision_bundle.mjs');
      const files = await vision.FilesetResolver.forVisionTasks(MESH_DIR.slice(0, -1));
      // The cpu delegate, for the reason the landmarker uses it: a software
      // renderer and a driver without webgl2 both refuse the gpu graph, and one
      // small frame of a person is not the work webgl would earn.
      return await vision.ImageSegmenter.createFromOptions(files, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: 'CPU' },
        runningMode: 'VIDEO',
        outputCategoryMask: true,
        outputConfidenceMasks: false,
      });
    });
  }
  return segTask;
}

// segModel is the segmenter when it is open, and it starts the one load on the
// first ask. It answers null until then, so a first frame draws at once instead
// of waiting for a model.
function segModel() {
  if (!segTried) {
    segTried = true;
    own.backdropState = 'loading';
    segOpen()
      .catch(() => null)
      .then((seg) => {
        segReady = seg || null;
        own.backdropState = segReady ? 'ready' : 'no model';
        if (segReady && backdropOn()) warmMask();
        backdropNote();
      });
  }
  return segReady;
}

// warmMask is one throwaway segment so the first painted frame has a mask to cut
// with instead of showing one frame of the blurred base.
function warmMask() {
  const p = state.lookPipe;
  if (!p || !segReady) return;
  const bd = surfaces(p);
  bd.seg = segReady;
  if (!p.segCanvas) {
    p.segCanvas = document.createElement('canvas');
    p.segCtx = p.segCanvas.getContext('2d', { alpha: false });
  }
  if (segFrame(p)) segRun(p, bd, true);
}

// ---------------------------------------------------------------- the frame
// The surfaces the compositor reuses, so a frame does not build one per tick:
// the sharp frame at the picture size, the person cut out of it, and the mask at
// the model's own resolution.
function surfaces(p) {
  if (!p.bd) {
    const make = (w, h) => {
      const c = document.createElement('canvas');
      c.width = Math.max(2, w);
      c.height = Math.max(2, h);
      return c;
    };
    p.bd = {
      frame: make(p.canvas.width, p.canvas.height),
      cut: make(p.canvas.width, p.canvas.height),
      mask: make(2, 2),
      maskAt: 0,
      after: null,
      last: 0,
      cost: 0,
      stride: 1,
      tick: 0,
      open: false,
    };
  }
  const bd = p.bd;
  if (bd.frame.width !== p.canvas.width || bd.frame.height !== p.canvas.height) {
    bd.frame.width = bd.cut.width = p.canvas.width;
    bd.frame.height = bd.cut.height = p.canvas.height;
  }
  return bd;
}

// maskBuild reads one category mask into the small canvas the cut is made
// through. The value is the person category, so the alpha is 255 there and 0
// elsewhere; a scaling drawImage up to the picture size is what softens the
// edge, and it costs one bilinear pass instead of a blur of our own.
function maskBuild(bd, mask) {
  if (!mask) return;
  const w = mask.width;
  const h = mask.height;
  if (!w || !h) return;
  if (bd.mask.width !== w || bd.mask.height !== h) {
    bd.mask.width = w;
    bd.mask.height = h;
  }
  const g = bd.mask.getContext('2d');
  if (!g) return;
  let raw;
  try {
    raw = mask.getAsUint8Array();
  } catch {
    return;
  }
  if (!raw || raw.length < w * h) return;
  const rgba =
    bd.rgba && bd.rgba.length === w * h * 4
      ? bd.rgba
      : (bd.rgba = new Uint8ClampedArray(w * h * 4));
  for (let i = 0; i < w * h; i++) {
    const on = raw[i] === PERSON_LABEL;
    rgba[i * 4] = 255;
    rgba[i * 4 + 1] = 255;
    rgba[i * 4 + 2] = 255;
    rgba[i * 4 + 3] = on ? 255 : 0;
  }
  try {
    g.putImageData(new ImageData(rgba, w, h), 0, 0);
    bd.maskAt = Date.now();
  } catch {
    bd.maskAt = 0;
  }
}

// segRun detects one frame, at most one at a time and never twice on the same
// frame, and keeps the last mask between detections. The stride follows the cost
// the same way the mesh does, so a slow machine sends a coarser cut rather than
// a frozen picture. `force` is the one warm detect, which skips the stride.
//
// It runs while the tab is hidden too: the drawn pipeline keeps painting there,
// and a frame cut with a mask that stopped moving would hand the room a stale
// cutout. The last mask stands between detections either way.
function segRun(p, bd, force = false) {
  const seg = bd.seg;
  if (!seg || bd.busy) return;
  const period = 1000 / (p.fps || 30);
  bd.tick += 1;
  if (!force && (bd.tick - 1) % bd.stride !== 0) return;
  bd.busy = true;
  const t0 = performance.now();
  try {
    // The segmenter refuses two detections with one timestamp, so the stamp is
    // the clock and never a repeat of the one before.
    const now = Math.round(performance.now());
    const last = bd.last || 0;
    bd.last = now > last ? now : last + 1;
    const res = seg.segmentForVideo(p.segCanvas, bd.last);
    if (res) {
      maskBuild(bd, res.categoryMask);
      if (res.close) res.close();
    }
  } catch {
    // A frame that came in half decoded can fail a segment; the last mask stays
    // in place and the next frame tries again.
  } finally {
    bd.busy = false;
    const cost = performance.now() - t0;
    bd.cost = bd.cost ? bd.cost * 0.75 + cost * 0.25 : cost;
    bd.stride = bd.cost > period * 0.9 ? 3 : bd.cost > period * 0.55 ? 2 : 1;
  }
}

// segFrame draws the picture into the small copy the segmenter eats, at the
// shape of the camera, so a mask pixel maps to the same fraction of the frame
// the cut is made on.
function segFrame(p) {
  if (!p.segCanvas || !p.segCtx) return false;
  const vw = p.video.videoWidth || 1280;
  const vh = p.video.videoHeight || 720;
  const long = Math.max(vw, vh) || 1;
  // A 256 on the long side is what the landmarker uses and what a segmenter of
  // this size is trained near; the model rescales to its own input anyway.
  const k = 256 / long;
  const w = Math.max(64, Math.round(vw * k));
  const h = Math.max(64, Math.round(vh * k));
  if (p.segCanvas.width !== w || p.segCanvas.height !== h) {
    p.segCanvas.width = w;
    p.segCanvas.height = h;
  }
  try {
    p.segCtx.drawImage(p.video, 0, 0, w, h);
  } catch {
    return false;
  }
  return true;
}

// backdropDraw paints one frame with the room behind the person blurred or
// filled. It answers true when it painted the frame itself and false when the
// caller should draw the plain picture, which is every frame until the model is
// in the tree.
//
// `filter` is the look of the moment, so a colour step and a background stack
// instead of one winning: the sharp frame takes the filter and the base is a
// blurred copy of that same filtered frame.
export function backdropDraw(p, filter) {
  if (!backdropOn()) return false;
  const seg = segModel();
  if (!seg) {
    own.backdropState = own.backdropState === 'loading' ? 'loading' : 'no model';
    return false;
  }
  const bd = surfaces(p);
  bd.seg = seg;
  if (!p.segCanvas) {
    p.segCanvas = document.createElement('canvas');
    p.segCtx = p.segCanvas.getContext('2d', { alpha: false });
  }
  if (!segFrame(p)) return false;

  const W = p.canvas.width;
  const H = p.canvas.height;
  const fg = bd.frame.getContext('2d', { alpha: false });
  const cg = bd.cut.getContext('2d');
  if (!fg || !cg) return false;

  // The sharp frame, with the look on it, once: the base is a copy of it.
  fg.filter = filter && filter !== 'none' ? filter : 'none';
  fg.drawImage(p.video, 0, 0, W, H);
  fg.filter = 'none';

  // The base: the room, out of focus, or a flat panel.
  const g = p.ctx;
  if (state.backdrop === 'flat') {
    g.fillStyle = FLAT_FILL;
    g.fillRect(0, 0, W, H);
  } else {
    g.filter = 'blur(' + clamp(BLUR_PX, 1, 60) + 'px)';
    g.drawImage(bd.frame, 0, 0, W, H);
    g.filter = 'none';
  }

  // The person, cut out of the sharp frame. Until the first mask lands there is
  // nothing to cut with, so the blurred base is what goes out for a frame.
  segRun(p, bd);
  if (!bd.maskAt) {
    own.backdropState = 'ready';
    backdropNote();
    return true;
  }
  cg.globalCompositeOperation = 'source-over';
  cg.drawImage(bd.frame, 0, 0);
  cg.globalCompositeOperation = 'destination-in';
  cg.imageSmoothingEnabled = true;
  cg.imageSmoothingQuality = 'high';
  cg.drawImage(bd.mask, 0, 0, W, H);
  cg.globalCompositeOperation = 'source-over';
  g.drawImage(bd.cut, 0, 0);
  own.backdropState = 'ready';
  backdropNote();
  return true;
}

// backdropDrop lets go of the surfaces of a pipeline that is going away. The
// segmenter itself stays: it is the page's, and a camera switch would otherwise
// pay for the model a second time.
export function backdropDrop(p) {
  if (!p || !p.bd) return;
  p.bd = null;
  p.segCanvas = null;
  p.segCtx = null;
}

// segClose is for a page that is leaving a call for good. Nothing in the call
// path calls it: the segmenter is small and reopening it is a fetch of the
// model, which is the one thing worth keeping.
function segClose() {
  const task = segTask;
  segTask = null;
  segTried = false;
  if (!task) return;
  task.then((seg) => {
    if (seg && seg.close) seg.close();
  });
}

// ---------------------------------------------------------------- the note
// backdropNote puts one line under the picker saying what the picture is doing,
// so a page without the model says so instead of pretending. It is the same
// sentence the failure would otherwise have to invent at the sender.
//
// It is module-local: look.ts no longer has a state of its own to report here,
// because a hidden tab draws its background like any other.
function backdropNote() {
  const box = document.getElementById('backdrop-note');
  if (!box) return;
  let text = '';
  if (backdropOn()) {
    if (own.backdropState === 'no model') {
      text = 'the segmenter is not in this build, so the picture goes out as it came in';
    } else if (own.backdropState === 'loading') {
      text = 'loading the segmenter';
    } else {
      // A hidden tab draws too, so the background stays on whatever tab is in
      // front. Saying otherwise would invite a guest to trust a tab that is not
      // being watched.
      text = 'the background is drawn in this tab';
    }
  }
  box.textContent = text;
  box.hidden = !text;
}
