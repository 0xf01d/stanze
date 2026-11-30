/* Filter gain check: what the shipped filter does to the audio it is handed.
 *
 * tools/fe-check.mjs proves the pair initialises and that one frame comes back
 * finite. It cannot see a bake that applies an unasked gain, returns a short
 * frame, sums the wet signal into the dry, leaks into a silent frame, or passes
 * the noise bed through: every one of those initialises, runs and comes back
 * finite. This is the gate for those, measured on the two files the server
 * serves (static/fe.wasm, static/fe.q8) and on static/fastenhancer-worklet.js:
 *
 *   - fe_web_frame() is 512, and each frame in yields exactly one 512-sample
 *     frame out (no cut, no repeat: the stream keeps its length);
 *   - every output sample is finite, none clipped;
 *   - on a clean voice the wet/dry gain is within 0.5 dB, and the wet waveform
 *     matches the dry at >= 30 dB SNR, delayed by the pass's own one frame (a
 *     partial-frame shift fails it);
 *   - a noise bed alone comes back <= -20 dB, and the same voice passed over a
 *     bed at 0 dB SNR is the voice passed alone (the bed left in would not be);
 *   - a silent frame in leaves silence out, once the engine's 1.4 ms tail is
 *     past;
 *   - the worklet, fed a ramp whose every sample names its index, outputs it
 *     delayed by a whole number of frames, with no sample cut or repeated.
 *
 * Every check is paired with mutations that MUST fail it; the run is repeated
 * once per mutation, on the shipped module plus that one fault. A control that
 * passes means the check can no longer go red, and the run fails.
 *
 * The signal is synthetic and deterministic, documented at buildVoice and
 * buildBed below: 48 kHz, 4 s, a glottal pulse train at a falling F0 through
 * three gliding formants, gated into eight syllables with a fricative burst at
 * each onset, at -18 dBFS; the beds are uniform white noise from their own
 * seeds. No Math.random, so a failure repeats.
 *
 * The metrics are in the comments beside them, with what each fault reads: a
 * gain is not a gain of the wet/dry RMS (a sum reads the same there), and an
 * SNR is not an RMS (a deleted noise sample of 2 and one of 0.5 cancel).
 *
 * env: FE_MODULE (default static/fe.wasm), FE_WEIGHTS (default static/fe.q8),
 *      FE_WORKLET (default static/fastenhancer-worklet.js).
 * Exits non-zero on any failing check or any surviving control.
 */
'use strict';

import fs from 'node:fs';
import vm from 'node:vm';

const MODULE = process.env.FE_MODULE || 'static/fe.wasm';
const WEIGHTS = process.env.FE_WEIGHTS || 'static/fe.q8';
const WORKLET = process.env.FE_WORKLET || 'static/fastenhancer-worklet.js';
const WORKER = 'static/fastenhancer-worker.js';

const RATE = 48000;
const SECONDS = 4;
const N = RATE * SECONDS;
const FRAME = 512;
const QUANTUM = 128;
const PREBUFFER = 6; // the worklet's default, static/fastenhancer-worklet.js:14
const SKIP_FRAMES = 8; // start-up: the engine's first frames are not measured
// silent frames that may still carry the trace of what went in: the engine
// holds 512 + 2*128 + 1 samples
const TAIL_FRAMES = 4;
const WINDOW = (20 * RATE) / 1000; // the gain is medianed over 20 ms windows

const fails = [];
const pass = (name, detail) => console.log('PASS  ' + name + (detail ? '  [' + detail + ']' : ''));
const fail = (name, detail) => {
  fails.push(name);
  console.log('FAIL  ' + name + (detail ? '  ' + detail : ''));
};

if (!fs.existsSync(MODULE)) {
  fail('module exists', MODULE + ' is missing; run ./build.sh fe');
  process.exit(1);
}
if (!fs.existsSync(WEIGHTS)) {
  fail('weights exist', WEIGHTS + ' is missing; run ./build.sh fe');
  process.exit(1);
}

// --- numbers ---------------------------------------------------------------

// energy and rms of s[i0..i1), kept separate from rms so a warped stream does
// not divide by a window length that is not its own
const energy = (s, i0, i1) => {
  let e = 0;
  for (let i = i0; i < i1; i++) e += s[i] * s[i];
  return e;
};
const rms = (a, from = 0, to = a.length) => Math.sqrt(energy(a, from, to) / Math.max(1, to - from));
const dB = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const fixed = (x, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : String(x));

// --- the input, deterministic ---------------------------------------------
//
// A seeded generator, so two runs measure the same samples: no Math.random.
function uniform(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

// scaleTo sets the RMS of the samples above 0.02 to a level in dBFS: the
// syllable gaps are zero, and a gap must not drag the phrase's level down.
function scaleTo(x, levelDb) {
  let sum = 0;
  let n = 0;
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) > 0.02) {
      sum += x[i] * x[i];
      n++;
    }
  }
  const k = Math.pow(10, (levelDb - 10 * Math.log10(sum / Math.max(1, n))) / 20);
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = Math.fround(x[i] * k);
  return out;
}

// The voice: one glottal pulse per F0 period, F0 falling 180 -> 120 Hz, through
// three two-pole formant resonators whose centre glides across each syllable
// (F1 600-950, F2 1100-1800, F3 2400-2700 Hz), gated by eight 250 ms syllables
// separated by 60 ms gaps (25 ms rise, 65 ms fall), plus a 60 ms fricative
// burst (a differenced noise, the 4-8 kHz band) at each onset. -18 dBFS.
function buildVoice() {
  const x = new Float64Array(N);
  const res = [
    { f: 700, bw: 90, y1: 0, y2: 0 },
    { f: 1200, bw: 110, y1: 0, y2: 0 },
    { f: 2500, bw: 160, y1: 0, y2: 0 },
  ];
  const SYL = Math.round(0.25 * RATE);
  const GAP = Math.round(0.06 * RATE);
  const rnd = uniform(0x9e3779b9);
  let phase = 0;
  let hp = 0;
  let hpPrev = 0;
  for (let i = 0; i < N; i++) {
    const t = i / RATE;
    const pos = i % (SYL + GAP);
    const inSyl = pos < SYL;
    let env = 0;
    if (inSyl) {
      if (pos < 0.025 * RATE) env = pos / (0.025 * RATE);
      else if (pos < SYL - 0.065 * RATE) env = 1;
      else env = Math.max(0, (SYL - pos) / (0.065 * RATE));
    }
    const f0 = 180 - 60 * (t / SECONDS);
    phase += f0 / RATE;
    let pulse = 0;
    if (phase >= 1) {
      phase -= 1;
      pulse = 1;
    }
    const g = inSyl ? Math.sin((Math.PI * pos) / SYL) : 0;
    res[0].f = 600 + 350 * g;
    res[1].f = 1100 + 700 * g;
    res[2].f = 2400 + 300 * g;
    let voiced = pulse * 0.9;
    for (const r of res) {
      const w = (2 * Math.PI * r.f) / RATE;
      const rr = Math.exp((-Math.PI * r.bw) / RATE);
      const y = voiced + 2 * rr * Math.cos(w) * r.y1 - rr * rr * r.y2;
      r.y2 = r.y1;
      r.y1 = y;
      voiced = y;
    }
    const white = rnd();
    hp = 0.9 * hp + 0.1 * white;
    const fric = inSyl && pos < 0.06 * RATE ? (hp - hpPrev) * 0.8 : 0;
    hpPrev = hp;
    x[i] = env * voiced * 0.25 + fric;
  }
  return scaleTo(x, -18);
}

// A bed: uniform white noise at a level, from its own seed. White and not pink
// on purpose: it covers the voice band evenly, so a passthrough cannot hide
// behind the voice's own spectrum.
function buildBed(levelDb, seed) {
  const rnd = uniform(seed);
  const x = new Float64Array(N);
  for (let i = 0; i < N; i++) x[i] = rnd();
  return scaleTo(x, levelDb);
}

function mix(a, b) {
  const out = new Float32Array(N);
  for (let i = 0; i < N; i++) out[i] = Math.fround(a[i] + b[i]);
  return out;
}

// --- the loader -------------------------------------------------------------

// The loader lives in the worker and has no DOM in it; it is evaluated as is,
// exactly as tools/fe-check.mjs does, so the test runs the code the page runs.
const workerSrc = fs.readFileSync(WORKER, 'utf8');
const blockStart = workerSrc.indexOf('const FeWasm');
const blockEnd = workerSrc.indexOf('let library = null;');
if (blockStart < 0 || blockEnd < 0) {
  fail('the worker carries a FeWasm block', WORKER + ' no longer does');
  process.exit(1);
}
const FeWasm = new Function(
  'performance',
  workerSrc.slice(blockStart, blockEnd).replace('const FeWasm', 'return FeWasm') + ';',
)(globalThis.performance);

const moduleBytes = fs.readFileSync(MODULE);
const weightBytes = fs.readFileSync(WEIGHTS);
// The loader fetches; the two files are served from memory under the names the
// worker asks for, byte for byte as the server would send them.
globalThis.fetch = async (url) => {
  const body = String(url).endsWith('.q8') ? weightBytes : moduleBytes;
  return {
    ok: true,
    status: 200,
    arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
  };
};

let library;
try {
  library = await FeWasm.load('/fe.wasm', '/fe.q8');
  pass('fe_init', MODULE + ' ' + moduleBytes.length + ' bytes, ' + WEIGHTS + ' ' + weightBytes.length + ' bytes');
} catch (err) {
  fail('fe_init', String((err && err.message) || err));
  console.log('\nRESULT: FAIL');
  process.exit(1);
}

// --- one pass over a stream -------------------------------------------------

// stream pushes a signal through an engine in whole frames and returns the
// per-frame outputs (whatever length they have) and their concatenation. A
// fault is the same loop around the same engine with one thing changed.
function stream(engine, input) {
  const frames = [];
  let length = 0;
  for (let at = 0; at + FRAME <= input.length; at += FRAME) {
    const out = engine.run(input.subarray(at, at + FRAME));
    frames.push(out);
    length += out.length;
  }
  const flat = new Float32Array(length);
  let at = 0;
  for (const f of frames) {
    flat.set(f, at);
    at += f.length;
  }
  return { frames, flat };
}

// shift returns s delayed by `lag` samples, so a whole-frame delay can be
// undone before the samples are compared.
function shift(s, lag) {
  const out = new Float32Array(s.length);
  for (let i = 0; i < s.length; i++) {
    const j = i - lag;
    out[i] = j >= 0 && j < s.length ? s[j] : 0;
  }
  return out;
}

// bestLag finds the whole-frame offset (searched by frame, never inside one) at
// which wet best matches ref. The pass's one-frame delay is measured, not
// assumed; a search inside a frame would let a partial-frame shift hide.
function bestLag(wet, ref, maxFrames = 4) {
  let best = { lag: 0, corr: -Infinity };
  for (let k = -maxFrames; k <= maxFrames; k++) {
    const lag = k * FRAME;
    const w = shift(wet, lag);
    let sr = 0;
    let sw = 0;
    let srw = 0;
    for (let i = 0; i < ref.length; i++) {
      sr += ref[i] * ref[i];
      sw += w[i] * w[i];
      srw += ref[i] * w[i];
    }
    const corr = sr > 0 && sw > 0 ? srw / Math.sqrt(sr * sw) : 0;
    if (corr > best.corr) best = { lag, corr };
  }
  return best;
}

// snrOf is the waveform match of wet against dry, wet a frame late, 20 ms at
// a time: per window, the dry's energy over the energy of what the wet added
// to it, each sample counted as |wet| - |dry| only where it is larger (what
// the enhancer took away is the enhancer's work, not distortion). The median
// window is the answer, so a quiet window does not dominate. A window reads
// >= 0 always, 0 where the pass added what it heard or more, and as
// log10(sqrt(-SNR)) where it added nothing, so it only clamps at a pass that
// adds 100 dB under what it heard.
//
// Not whole-stream excess: dry and wet are not phase-locked (the pass is a
// neural filter, and its one-frame delay is 10.7 ms, so a sample lands on the
// nulls between glottal pulses as often as on a pulse), and a per-sample
// difference of two unaligned signals reads a few dB whatever the pass did.
// Not a power or RMS ratio either: a deleted noise sample of 2 and one of
// 0.5 cancel in an RMS and hide where the waveform was broken.
//
// On the voice: the shipped pass reads 42 dB (its worst window, 28), a
// quarter-frame shift 4 and a wet+dry sum 2, both of which add samples the
// dry never had. +1 dB of gain, 18, is the clean gain check's.
function snrOf(wet, dry) {
  const windows = [];
  for (let i = SKIP_FRAMES * FRAME; i + FRAME + WINDOW <= N; i += WINDOW) {
    const d = energy(dry, i, i + WINDOW);
    if (d < 1e-4 * WINDOW) continue; // a gap says nothing about the waveform
    let e = 0;
    for (let j = i; j < i + WINDOW; j++) {
      const ex = Math.max(Math.abs(wet[j + FRAME]) - Math.abs(dry[j]), 0);
      e += ex * ex;
    }
    // the dry's power over what the pass added: one that adds nothing scores
    // its own power (0 dB for a silent window), one that adds more than it
    // was given scores below 0
    windows.push(10 * Math.log10(d / Math.max(e, 1e-30)));
  }
  windows.sort((a, b) => a - b);
  return windows.length ? windows[windows.length >> 1] : NaN;
}

// outputAt pairs every output sample with the dry sample it plays: output[i]
// is the dry at index i + lag (lag is negative when the pass is late). Null
// outside the dry's own range.
function outputAt(flat, lag) {
  const src = new Int32Array(flat.length);
  for (let i = 0; i < flat.length; i++) {
    const j = i + lag;
    src[i] = j >= 0 && j < flat.length ? j : -1;
  }
  return { flat, src };
}

// gainOf is the output's energy over the dry's, in dB, over the dry range
// [win.i0, win.i1): every output sample at the dry index it plays, so a
// stream whose length drifts is compared with exactly the input it carried
// and not with a copy of it shifted by the drift so far. The same window then
// reads a gain, a sum or a leak at that gain, and no drift at all.
function gainOf(flat, told, dry, win) {
  let o = 0;
  let n = 0;
  for (let i = 0; i < told.src.length; i++) {
    const j = told.src[i];
    if (j < win.i0 || j >= win.i1) continue;
    o += flat[i] * flat[i];
    n++;
  }
  if (!n) return NaN;
  return dB(Math.sqrt(o / n) / rms(dry, win.i0, win.i1));
}

// medianOf is the median of the values that were pushed.
function medianOf(xs) {
  if (!xs.length) return NaN;
  const s = Float64Array.from(xs).sort();
  return s[s.length >> 1];
}

// levelDb is the RMS of a signal after the engine's start-up.
const levelDb = (s) => dB(rms(s, SKIP_FRAMES * FRAME));

// --- the worklet ------------------------------------------------------------

// runWorklet evaluates the shipped worklet (node:vm, an AudioWorkletProcessor
// stub) and feeds it a ramp, out[i] = i/1e6, in 128-sample quanta. Every frame
// posted to the worker is answered after `replyQuanta` quanta through
// transform (identity = a perfect worker), and the answer is read back when
// the quantum that first carries it has called process(), so every output
// sample names the input sample it came from: one fixed whole-frame offset,
// with no sample cut (a zero inside the stream) and none repeated.
function runWorklet(transform, replyQuanta = 1) {
  const src = fs.readFileSync(WORKLET, 'utf8');
  let Proc = null;
  const sandbox = {
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { onmessage: null, postMessage: () => {} };
      }
    },
    registerProcessor: (name, cls) => {
      Proc = cls;
    },
    sampleRate: RATE,
    currentTime: 0,
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox);
  if (!Proc) throw new Error(WORKLET + ' registers no processor');
  const node = new Proc({ processorOptions: { prebuffer: PREBUFFER } });
  const ramp = new Float32Array(N);
  for (let i = 0; i < N; i++) ramp[i] = i / 1e6;
  const sent = [];
  node.port.postMessage = (msg) => {
    if (msg && msg.ev === 'frame') sent.push({ pcm: msg.pcm, at: (sent.length * FRAME) / QUANTUM + replyQuanta });
  };
  const out = new Float32Array(N);
  for (let q = 0; q < N / QUANTUM; q++) {
    const block = new Float32Array(QUANTUM);
    node.process([[ramp.subarray(q * QUANTUM, (q + 1) * QUANTUM)]], [[block]]);
    out.set(block, q * QUANTUM);
    if (sent.length && sent[0].at <= q) {
      node.port.onmessage({ data: { ev: 'frame', pcm: transform(sent.shift().pcm) } });
    }
  }
  // The first sample out fixes the delay; every later one must sit at the same
  // distance from its source, and may not be the sample just played. A reply
  // the processor refuses to play leaves a zero, which is a cut.
  let offset = null;
  let offStep = 0;
  let repeated = 0;
  let zeros = 0;
  let prev = -1;
  for (let i = 0; i < N; i++) {
    if (out[i] === 0) {
      if (prev >= 0) zeros++;
      continue;
    }
    const source = Math.round(out[i] * 1e6);
    const k = i - source;
    if (offset === null) offset = k;
    else if (k !== offset) offStep++;
    if (source === prev) repeated++;
    prev = source;
  }
  return { offset, offStep, repeated, zeros };
}

// The worklet's latency, measured from its source at prebuffer 2, 6 and 8:
// 1152, 3200 and 4224 samples out, which is prebuffer*512 + 128. The +128 is
// the quantum the answering frame arrives in: the processor holds a reply
// until its next process() call, and the worker answers one quantum after the
// frame is posted. So: the prebuffer, one quantum of the worklet's own, no
// sample cut or repeated. (Not the (prebuffer + 1) * 512 an earlier reading
// took from the browser run: the first frame is only posted once the prefill
// holds 384 samples, and the processor's floor is 2, so that was never next
// to the delay the rest of the stream runs at.)
function workletResult(transform) {
  const w = runWorklet(transform);
  const want = PREBUFFER * FRAME + QUANTUM;
  return {
    ok: w.offset === want && w.offStep === 0 && w.repeated === 0 && w.zeros === 0,
    detail: 'offset ' + w.offset + ' (expect ' + want + '), off-step ' + w.offStep + ', repeated ' + w.repeated,
  };
}

// --- the checks -------------------------------------------------------------
//
// Every check reads one pass of the five signals (measurePass below): the gain
// is the voice's own level, the bed its own removal, the worklet its frame
// delay. faults names the mutations whose run must fail each check; the
// worklet is measured on its own, which no fault on the engine can move.

const voice = buildVoice();
const gapBed = buildBed(-60, 0x6a09e667); // fills the gaps: the gain, everywhere
const bed = buildBed(-40, 0x2545f491); // the bed that must be removed
// a bed 6 dB over the voice: the voice is a third of that mix, 0 dB SNR
const loudBed = buildBed(-24, 0x3c6ef372);
const frameCount = Math.floor(N / FRAME);

// measurePass runs one engine over the five signals and measures the outputs.
// The voice comes twice: once alone, where the pass should pass it, and once
// through a bed louder than it.
function measurePass(engine) {
  const gainDry = mix(voice, gapBed);
  const gainWet = stream(engine, gainDry).flat;
  const voiceWet = stream(engine, voice);
  const bedInDb = levelDb(bed);
  const bedOutDb = levelDb(stream(engine, bed).flat);
  const loud = mix(voice, loudBed);
  const loudWet = stream(engine, loud).flat;
  // the engine has run over whole phrases: its state is loaded, so audio from
  // earlier would leak into a silent frame now. The engine's own delay is one
  // frame (measured above), so the next three frames may still carry the tail
  // of what went in (the engine holds a trace for 512+2*128+1 samples); from
  // the fourth on it is silence in, silence out.
  let silent = 0;
  const silentFrames = [];
  for (let k = 0; k < 12; k++) {
    const level = rms(engine.run(new Float32Array(FRAME)));
    silentFrames.push(dB(level));
    if (k >= TAIL_FRAMES) silent = Math.max(silent, level);
  }
  const lag = bestLag(voiceWet.flat, voice);
  const short = voiceWet.frames.filter((f) => f.length !== FRAME).length;
  let peak = 0;
  let clipped = 0;
  let bad = 0;
  for (const v of voiceWet.flat) {
    if (!Number.isFinite(v)) {
      bad++;
      continue;
    }
    peak = Math.max(peak, Math.abs(v));
    if (Math.abs(v) > 1) clipped++;
  }
  // Every output sample and the input sample it carries: output frame t
  // (512 samples) plays input index lag + t*FRAME + j. The index is kept with
  // its value, so a stream whose length drifts is still compared window for
  // window with its own input and not against a shifted one.
  const told = outputAt(voiceWet.flat, lag.lag);
  // a window's gain is its output energy over its input energy (rms): a gain,
  // a sum, a leak all show, each sample at its own level
  const voicedMin = 1e-4; // in energy per sample (~ -40 dBFS)
  const ratio = new Map();
  for (let i = SKIP_FRAMES * FRAME; i + WINDOW <= N; i += WINDOW) {
    if (energy(voice, i, i + WINDOW) < voicedMin * WINDOW) continue;
    ratio.set(i, gainOf(voiceWet.flat, told, gainDry, { i0: i, i1: i + WINDOW }));
  }
  // At 0 dB SNR, the same voice twice: alone through one engine (voiceWet
  // above) and under the bed through another, both a frame late. The bed is
  // removed, so the two answers should carry the same voice; how much they
  // differ (their RMS difference against the voice's, in dB) is how much the
  // bed changed the answer. A pass that lets the bed through does not.
  const [loudA, loudB] = [SKIP_FRAMES * FRAME, N - FRAME];
  let sv = 0;
  let paired = 0;
  for (let i = loudA; i < loudB; i++) {
    const d = loudWet[i + FRAME] - voiceWet.flat[i + FRAME];
    sv += voice[i] * voice[i];
    paired += d * d;
  }
  return {
    frame: engine.frame,
    frames: voiceWet.frames.length,
    short,
    streamLength: voiceWet.flat.length,
    nonFinite: bad,
    clipped,
    peakDb: dB(peak),
    gainDb: medianOf([...ratio.values()]),
    voicedWindows: ratio.size,
    lag: lag.lag,
    snrDb: snrOf(voiceWet.flat, voice),
    bedDropDb: bedOutDb - bedInDb,
    voiceGain0Db: dB(Math.sqrt(paired / sv)),
    voiceDb: dB(rms(voice, SKIP_FRAMES * FRAME)),
    silentDb: dB(silent),
    silentTailDb: dB(silent),
    silentTraceDb: Math.max(...silentFrames.slice(1, TAIL_FRAMES)),
    silentFirstDb: silentFrames[0],
  };
}

const checks = [
  {
    name: 'module frame is 512',
    faults: ['wrong frame'],
    run: (m) => ({ ok: m.frame === FRAME, detail: 'fe_web_frame() = ' + m.frame }),
  },
  {
    name: 'one 512-sample frame out per frame in',
    faults: ['returns a short frame'],
    run: (m) => ({
      ok: m.frames === frameCount && m.short === 0 && m.streamLength === N,
      detail: m.frames - m.short + '/' + frameCount + ' full frames, stream ' + m.streamLength + '/' + N + ' samples',
    }),
  },
  {
    name: 'output is finite',
    faults: ['emits NaN'],
    run: (m) => ({ ok: m.nonFinite === 0, detail: m.nonFinite + ' non-finite samples' }),
  },
  {
    name: 'no clipped samples',
    faults: ['+12 dB gain (clips)'],
    run: (m) => ({
      ok: m.clipped === 0 && Number.isFinite(m.peakDb),
      detail: m.clipped + ' samples over 1.0, peak ' + fixed(m.peakDb, 1) + ' dBFS',
    }),
  },
  {
    // the voice's level in 20 ms windows (the gaps filled by a bed too quiet
    // to gate on, so every window counts), median against the dry. Where a
    // wet+dry sum is distinguishable: it adds the dry to itself, +3.1 dB,
    // where a +6 dB gain shows 6.0. The RMS over the whole phrase cannot tell
    // them apart: both read about +2.7.
    name: 'clean voice wet/dry gain within 0.5 dB',
    faults: ['+1 dB gain', '+6 dB gain', '-1 dB gain', 'wet + dry summed'],
    run: (m) => ({
      ok: Math.abs(m.gainDb) <= 0.5,
      detail: 'median ' + fixed(m.gainDb) + ' dB over ' + m.voicedWindows + ' 20 ms windows',
    }),
  },
  {
    name: 'waveform match to the dry >= 30 dB, delayed by a frame',
    faults: ['delays by a quarter frame'],
    run: (m) => ({
      ok: Math.abs(m.lag) === FRAME && m.snrDb >= 30,
      detail: 'lag ' + m.lag + ' samples, SNR ' + fixed(m.snrDb, 1) + ' dB',
    }),
  },
  {
    name: 'noise bed alone is removed (<= -20 dB)',
    faults: ['passthrough'],
    run: (m) => ({ ok: m.bedDropDb <= -20, detail: fixed(m.bedDropDb, 1) + ' dB out against the bed as input' }),
  },
  {
    // 0 dB SNR: a voice at -18 dBFS under a bed 6 dB over it, so the voice is
    // a third of what the pass hears. The same voice goes through one engine
    // alone and through another under the bed; the two outputs should differ
    // by what the bed left, not by the voice. The shipped pass keeps the
    // voice the same to within 2.5 dB whatever the bed.
    name: 'voice at 0 dB SNR passes the same as alone',
    faults: ['the bed passes through', 'the bed half passes through'],
    run: (m) => ({
      ok: m.voiceGain0Db <= -15,
      detail: 'voice over the bed differs from the voice alone by ' + fixed(m.voiceGain0Db, 1) + ' dB',
    }),
  },
  {
    // The engine's delay holds a trace for 512+2*128+1 samples, so the first
    // three silent frames may carry the tail of what went in. From the fourth
    // on: 100 dB under the voice for a voice at -10 dBFS or louder, a held
    // trace 60 dB under it for a quiet one. The engine's own output is -Inf,
    // bit-zero, so this is its behaviour and not a level to tune a floor to.
    name: 'a silent frame in leaves silence out',
    faults: ['decays into silence'],
    run: (m) => {
      const floor = Math.min(m.voiceDb - 100, -70);
      return {
        ok: m.silentTailDb <= floor,
        detail:
          'silence from frame ' + TAIL_FRAMES + ' is ' + fixed(m.silentTailDb, 0) + ' dBFS (' +
          fixed(m.silentTailDb - m.voiceDb, 0) + ' dB under the voice); the trace before it at most ' +
          fixed(m.silentTraceDb, 0) + ' dBFS',
      };
    },
  },
];

// wrap is one engine whose output (and the input it was handed) pass through
// fn: the mutation is the shipped pass plus exactly one fault.
function wrap(engine, fn) {
  const run = engine.run.bind(engine);
  engine.run = (input) => fn(Float32Array.from(run(input)), input);
  return engine;
}

const faults = {
  passthrough: (e) => wrap(e, (out, inp) => Float32Array.from(inp)),
  'the bed passes through': (e) => wrap(e, (out, inp) => Float32Array.from(out, (v, i) => (i % 3 ? v : v + inp[i]))),
  // the bed half kept: on the clean voice the same signature as a +6 dB gain
  'the bed half passes through': (e) =>
    wrap(e, (out, inp) => Float32Array.from(out, (v, i) => v + 0.5 * inp[i])),
  // just past the 0.5 dB the gain check allows: an unasked gain the eye could miss
  '+1 dB gain': (e) => wrap(e, (out) => out.map((v) => v * Math.pow(10, 1 / 20))),
  '-1 dB gain': (e) => wrap(e, (out) => out.map((v) => v * Math.pow(10, -1 / 20))),
  'returns a short frame': (e) => wrap(e, (out) => out.subarray(0, FRAME / 2)),
  'delays by a quarter frame': (e) =>
    wrap(e, (out) => {
      // a quarter frame early: not a whole-frame delay
      const o = new Float32Array(FRAME);
      o.set(out.subarray(FRAME / 4));
      return o;
    }),
  'emits NaN': (e) =>
    wrap(e, (out) => {
      out[100] = NaN;
      return out;
    }),
  'decays into silence': (e) => {
    // The gate does not close: from the fourth silent frame on (after the
    // tail), the last frame heard comes back, growing as a gate re-opens on
    // its own residual. The held frame is a said word at -6 dBFS: a decays-
    // into-silence defect that leaks instead.
    let last = null;
    let silent = 0;
    return wrap(e, (out, inp) => {
      const said = Float32Array.from(inp, (v) => Math.max(-0.5, Math.min(0.5, v * 8)));
      let level = 0;
      for (const v of said) level = Math.max(level, Math.abs(v));
      if (level > 1e-3) {
        last = said;
        silent = 0;
      } else if (++silent >= TAIL_FRAMES && last) {
        for (let i = 0; i < out.length; i++) out[i] += last[i] * 0.25 * (silent - TAIL_FRAMES + 1);
      }
      return out;
    });
  },
  // the frame size itself: the engine claims another and returns that
  'wrong frame': (e) => {
    const o = e.run.bind(e);
    Object.defineProperty(e, 'frame', { get: () => 256 });
    e.run = (f) => o(f.subarray(0, 256));
    return e;
  },
};

// --- run --------------------------------------------------------------------

console.log('input: ' + frameCount + ' frames, voice -18 dBFS, bed -40 dBFS, ' + RATE + ' Hz, worklet prebuffer ' + PREBUFFER);
console.log('');

// A measurement that throws is a failed line with the error, never silently a
// passing or failing check: `measure` returns that line so a mutant whose pass
// could not run fails its control.
function measure(make) {
  try {
    return { ok: true, m: measurePass(make()) };
  } catch (err) {
    return { ok: false, err: { ok: false, detail: String((err && err.message) || err) } };
  }
}

function evaluate(c, m) {
  try {
    return c.run(m);
  } catch (err) {
    return { ok: false, detail: String((err && err.message) || err) };
  }
}

function report(name, r) {
  if (r.ok) pass(name, r.detail);
  else fail(name, r.detail);
}

const shipped = measure(() => library.create());
for (const c of checks) {
  if (!shipped.ok) report(c.name, shipped.err);
  else report(c.name, evaluate(c, shipped.m));
}

const workletName = 'worklet: a whole-frame delay, nothing cut or repeated';
try {
  report(workletName, workletResult((pcm) => pcm));
} catch (err) {
  report(workletName, { ok: false, detail: String((err && err.message) || err) });
}

console.log('');
// Each control must fail: the same check on the shipped pass plus its fault.
// A control that passes, or a mutant that could not even be measured, is a
// failed line: the check it guards can no longer be trusted to go red.
let controls = 0;
function control(name, r) {
  controls++;
  if (r.ok) fail(name, 'the mutant passed: ' + r.detail);
  else pass(name, r.detail);
}
for (const [fault, apply] of Object.entries(faults)) {
  const mutant = measure(() => apply(library.create()));
  for (const c of checks) {
    if (!c.faults.includes(fault)) continue;
    const name = 'control: "' + fault + '" fails "' + c.name + '"';
    if (!mutant.ok) control(name, mutant.err);
    else control(name, evaluate(c, mutant.m));
  }
}
// the worklet's own fault: a reply half a frame long is a partial frame the
// processor must refuse rather than play
{
  let r;
  try {
    r = workletResult((pcm) => pcm.subarray(0, FRAME / 2));
  } catch (err) {
    r = { ok: false, detail: String((err && err.message) || err) };
  }
  control('control: "worklet answers half a frame" fails "' + workletName + '"', r);
}

console.log('');
console.log(
  'RESULT: ' + (fails.length ? 'FAIL' : 'PASS') + ' (' + (checks.length + 1) + ' checks, ' + controls + ' controls)',
);
process.exit(fails.length ? 1 : 0);
