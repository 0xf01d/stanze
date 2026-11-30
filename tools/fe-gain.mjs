/* Filter gain check: what the shipped filter does to the audio it is handed.
 *
 * tools/fe-check.mjs proves the pair initialises and that one frame comes back
 * finite. It cannot see a bake that applies an unasked gain, returns a short
 * frame, sums the wet signal into the dry, leaks into a silent frame, passes
 * the noise bed through, or runs a different number of frames than it was
 * given. Every one of those initialises, runs and comes back finite. This is
 * the gate for those, measured on the two files the server serves
 * (static/fe.wasm, static/fe.q8) and on static/fastenhancer-worklet.js, with
 * the worker's own loader.
 *
 * WHAT IT MEASURES (48 kHz, synthetic, deterministic: see buildVoice/buildBed)
 *
 *   - fe_web_frame() is 512, and a stream of whole frames in gives exactly that
 *     many frames of that size out and back (no cut, no repeat: the stream
 *     keeps its length);
 *   - every output sample is finite, none clipped;
 *   - the clean voice comes back at its own level (<= 0.5 dB over the stream);
 *   - white noise alone comes back <= -20 dB (the bed is removed, not passed);
 *   - a silent frame in leaves silence out, 100 dB under the voice, and the
 *     engine's own tail (3 frames) is reported;
 *   - the pass's delay, in whole frames, from where an impulse comes out
 *     (impulseLead). The engine has no published latency, so it is measured:
 *     one frame here. The worklet's latency is its prebuffer and it does not
 *     compensate the engine, which is fine - it is constant. The delay is
 *     reported, and only "not before its input" is asserted.
 *   - the worklet, fed a ramp whose every sample names its index, outputs it
 *     delayed by prebuffer*512 + 128 samples with no sample cut or repeated.
 *
 * WHAT IT DOES NOT MEASURE (and must not be read as measuring)
 *
 *   - intelligibility: no STOI/PESQ/ASR is run; level and frame handling are
 *     proxies. A pass that changes a word into another word without changing
 *     its level would pass this.
 *   - real speech: the phrase is synthesised (glottal pulses, three formants,
 *     a syllable gate, a fricative). No recorded human voice, no accents, no
 *     plosives that differ.
 *   - real room noise: the bed is white. Pink, brown, hum, music, chatter, a
 *     fan or a keyboard are not tested, and the engine's gate may behave
 *     differently on each.
 *   - what the pass keeps or removes at 0 dB SNR. Two versions of this check
 *     were written during this work and dropped, not tuned. (a) "the same voice
 *     through one engine alone and through another under a bed; the answers
 *     must agree": on the clean voice, with neither the voice nor the bed
 *     changed, the answer read 17 dB against the phrase alone and 6 dB against
 *     the phrase plus the bed, so the number was about which reference was
 *     picked. (b) "the bed left after the pass's least-squares fitted voice":
 *     the fit came out at 0 dB for the dry under a bed where the pass reports
 *     -0.3, and one windowed form read 47 dB, so the residual moved with the
 *     reference and not with the bed. The reason both drift is the engine's
 *     state: it keeps state across frames that fe_reset does not zero (a
 *     second pass on the same engine over the same samples differs bit for
 *     bit, and an engine that has run noise answers audio it never heard it),
 *     so two streams fed different material are not comparable to the few dB
 *     that would separate "kept the voice" from "kept the bed". The one
 *     comparison that survives the state is bed removal: a bed alone comes back
 *     tens of dB down whatever the engine heard before, and a passthrough does
 *     not. That one is asserted.
 *   - the Opus round trip: the filter runs on the raw float stream. No codec
 *     encoding/decoding, no packet loss, no jitter buffer.
 *   - browser timing: the worklet is evaluated in node:vm with a synthetic
 *     reply schedule on a ramp. Real underruns, the prebuffer under a loaded
 *     CPU, and AudioContext scheduling are not tested; that evidence is the
 *     browser run in fastenhancer-84.md, not this tool.
 *   - clock drift between the microphone's clock and the output device's. The
 *     worklet neither resamples nor drops a sample in this harness, so a clock
 *     slower or faster than nominal is not covered by any line here. There is
 *     no drift check, and an earlier mutation labelled "drift" was removed
 *     rather than kept passing (fastenhancer-84.md, Corrections).
 *   - the engine's cost: ms/frame, memory, a phone's CPU.
 *
 * The input is 4 s (375 frames), the length fastenhancer-84.md measured. The
 * length matters: at 2 s the same module on the same voice came back one frame
 * short and at -75 dB - its start-up (measured: the first frames after an
 * input comes back 3 dB down, and a noise run is more than 40 dB down until it
 * has run for about 2 s), not a fault. 4 s is past that, and it is the length
 * the report's numbers have.
 *
 * THRESHOLDS, and why (measured on the shipped module, 2026-11-30, 4 s)
 *
 *   level <= 0.5 dB      shipped 0.01, a +1 dB bake +1.0, a wet+dry sum +3.0:
 *                        the pass does not touch the voice's level, and a gain
 *                        the eye would miss is out.
 *   bed alone <= -20 dB  shipped -38.6 to -52 across runs, tiers and lengths:
 *                        the bed is removed, not damped.
 *   silence <= voice-100 measured at the float floor (bit-zero); a gate that
 *                        leaks the last frame reads 4 dB under the voice.
 *   worklet offset 3200  prebuffer*512 + 128 (one reply quantum), measured.
 *   impulse lead >= 0    a filter's output comes out after its input, never
 *                        before; the lead in frames is printed.
 *
 * Every check is paired with mutations that MUST fail it; the run is repeated
 * per mutation on a fresh engine, the shipped module plus that one fault. A
 * control that passes means the check can no longer go red, and the run fails.
 *
 * CORRECTIONS TO THE ISSUE MEASUREMENT (fastenhancer-84.md; the numbers there,
 * not the measurements, were off): its "~140 ms latency" is 64 ms of prebuffer
 * + 10.7 ms of engine frame = 74.7 ms measured, the rest transport and
 * unmeasured; its "1.4 ms tail" is 769 samples (512 + 2*128 + 1) = 3 frames,
 * 1.4 ms being the per-frame cost; its "~64 ms round trip" is 64 ms one way,
 * 128 ms of buffer round it, and the steady-state frame ratio is 1.0 (one
 * frame in, one out, no drift).
 *
 * env: FE_MODULE (default static/fe.wasm), FE_WEIGHTS (default static/fe.q8),
 *      FE_WORKLET (default static/fastenhancer-worklet.js).
 * Exits non-zero on any failing check, on any surviving control, or when the
 * run takes over BUDGET_MS. tools/fe-fake.mjs proves it goes red on a module
 * that is not a filter.
 */
'use strict';

import fs from 'node:fs';
import vm from 'node:vm';

const MODULE = process.env.FE_MODULE || 'static/fe.wasm';
const WEIGHTS = process.env.FE_WEIGHTS || 'static/fe.q8';
const WORKLET = process.env.FE_WORKLET || 'static/fastenhancer-worklet.js';
const WORKER = 'static/fastenhancer-worker.js';

const RATE = 48000;
const SECONDS = 4; // fastenhancer-84.md's length: 375 frames
const N = RATE * SECONDS;
const FRAME = 512;
const QUANTUM = 128;
const PREBUFFER = 6; // the worklet's default, static/fastenhancer-worklet.js:14
const SKIP_FRAMES = 8; // start-up: the engine's first frames are not measured
// silent frames that may still carry the trace of what went in: the engine
// holds 512 + 2*128 + 1 samples
const TAIL_FRAMES = 4;
// a slow machine is visible, not fatal: the run is ~15 s here, and 60 s is
// several times that
const BUDGET_MS = 60000;

const frameCount = Math.floor(N / FRAME);

// The fake module used to prove the tool goes red on something that is not a
// filter (an empty module, a passthrough) is built by /tmp/opencode/mkfake.cjs;
// these are the only exports its loader needs.
const WANTED_EXPORTS = ['memory', 'malloc', 'fe_run'];

const speed = { creates: 0, frames: 0 };
const startedAt = Date.now();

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

// energy and rms of s[i0..i1)
const energy = (s, i0, i1) => {
  let e = 0;
  for (let i = i0; i < i1; i++) e += s[i] * s[i];
  return e;
};
const rms = (a, from = 0, to = a.length) => Math.sqrt(energy(a, from, to) / Math.max(1, to - from));
const dB = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const fixed = (x, n = 2) => (Number.isFinite(x) ? x.toFixed(n) : String(x));

// --- the input, deterministic ---------------------------------------------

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

// missingExports answers why a module is not one the deployed worker can run:
// a module without the exports fe_init/fe_run/malloc/memory cannot be the
// filter at all, and fe_init failing on it says nothing about the pass.
function missingExports() {
  let names;
  try {
    names = WebAssembly.Module.exports(new WebAssembly.Module(moduleBytes)).map((e) => e.name);
  } catch (err) {
    return MODULE + ' does not compile: ' + String((err && err.message) || err);
  }
  const missing = WANTED_EXPORTS.filter((n) => !names.includes(n));
  return missing.length ? MODULE + ' exports no ' + missing.join(', ') : null;
}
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
  const why = missingExports();
  if (why) fail('the module is the deployed worker loader', why);
  console.log('\nRESULT: FAIL');
  process.exit(1);
}

// create is the only place an engine is made. The engine keeps state its own
// fe_reset does not clear (see the header), so every measurement gets a fresh
// one; the count is reported.
function create() {
  speed.creates++;
  return library.create();
}

// --- one pass over a stream -------------------------------------------------

// stream pushes a signal through an engine in whole frames and returns the
// per-frame outputs (whatever length they have) and their concatenation. A
// fault is the same loop around the same engine with one thing changed.
function stream(engine, input) {
  const frames = [];
  let length = 0;
  let trap = null;
  for (let at = 0; at + FRAME <= input.length; at += FRAME) {
    let out;
    try {
      out = engine.run(input.subarray(at, at + FRAME));
    } catch (err) {
      // a module that traps is a failed measurement, not a lost run: the
      // frames it did answer are kept so the checks can say what they saw
      trap = String((err && err.message) || err);
      break;
    }
    frames.push(out);
    length += out.length;
  }
  speed.frames += frames.length;
  const flat = new Float32Array(length);
  let at = 0;
  for (const f of frames) {
    flat.set(f, at);
    at += f.length;
  }
  return { frames, flat, trap };
}

// impulseLead is the pass's delay, in whole frames: one impulse in a frame of
// zeros is run through a fresh engine, and the frame the largest output sample
// lands in names the delay (the rest is ringing around it, not a second
// delay). Positive: the output comes out after its input; negative: before it,
// which a filter cannot do.
function impulseLead() {
  const input = new Float32Array(8 * FRAME);
  const at = 3 * FRAME + 137;
  input[at] = 0.25;
  const out = stream(create(), input).flat;
  let peak = 0;
  for (let i = 0; i < out.length; i++) if (Math.abs(out[i]) > Math.abs(out[peak])) peak = i;
  return { lead: Math.round((peak - at) / FRAME) * FRAME, peak, at };
}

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
  vm.runInContext(src, vm.createContext(sandbox));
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
// sample cut or repeated. The engine is not between the ramp and the play
// buffer here (the transform is the identity); its own delay is the lead.
function workletResult(transform) {
  const w = runWorklet(transform);
  const want = PREBUFFER * FRAME + QUANTUM;
  return {
    ok: w.offset === want && w.offStep === 0 && w.repeated === 0 && w.zeros === 0,
    detail: 'offset ' + w.offset + ' (expect ' + want + '), off-step ' + w.offStep + ', repeated ' + w.repeated,
  };
}

// --- one pass over the signals ----------------------------------------------

const voice = buildVoice();
const bed = buildBed(-40, 0x2545f491); // the bed that must be removed

// rmsOf is the level of a signal's measured span.
const rmsOf = (s) => rms(s, SKIP_FRAMES * FRAME);

// measurePass runs one engine over the voice, the bed and twelve silent frames
// and measures the outputs.
function measurePass(engine) {
  const voiceRun = stream(engine, voice);
  const voiceWet = voiceRun.flat;
  const bedInDb = dB(rmsOf(bed));
  const bedRun = stream(engine, bed);
  // The engine has run over whole phrases: its state is loaded, so audio from
  // earlier would leak into a silent frame now. Its own delay is one frame (the
  // lead), so the next three frames may still carry the tail of what went in;
  // from the fourth on it is silence in, silence out. A module that traps here
  // stops where it trapped rather than making the whole measurement throw:
  // "silence" is then the loudest frame it did answer.
  let silent = 0;
  const silentFrames = [];
  let silentTrap = null;
  for (let k = 0; k < 12 && !silentTrap; k++) {
    try {
      const level = rms(engine.run(new Float32Array(FRAME)));
      silentFrames.push(dB(level));
      if (k >= TAIL_FRAMES) silent = Math.max(silent, level);
    } catch (err) {
      silentTrap = String((err && err.message) || err);
    }
  }
  let peak = 0;
  let clipped = 0;
  let bad = 0;
  for (const v of voiceWet) {
    if (!Number.isFinite(v)) {
      bad++;
      continue;
    }
    peak = Math.max(peak, Math.abs(v));
    if (Math.abs(v) > 1) clipped++;
  }
  const trap = voiceRun.trap || bedRun.trap || silentTrap;
  const trapText = trap ? 'crashed (the module trapped: ' + trap + ')' : '';
  return {
    frame: engine.frame,
    frames: voiceWet.length / FRAME,
    streamLength: voiceWet.length,
    trap,
    nonFinite: bad,
    clipped,
    peakDb: dB(peak),
    // over the stream, the voice's own level: a gain multiplies every sample,
    // so the ratio of two levels is the gain whatever the pass removed. A
    // module that answers nothing is a NaN, which no threshold can be met by
    // and every control fails.
    gainDb: voiceWet.length ? dB(rmsOf(voiceWet) / rmsOf(voice)) : NaN,
    bedDropDb: bedRun.flat.length ? dB(rmsOf(bedRun.flat)) - bedInDb : NaN,
    voiceDb: dB(rmsOf(voice)),
    silentDb: silentFrames.length ? dB(silent) : NaN,
    silentTraceDb: silentFrames.length > 1 ? Math.max(...silentFrames.slice(1, TAIL_FRAMES)) : NaN,
    silentFirstDb: silentFrames.length ? silentFrames[0] : NaN,
    trapText,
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
      ok: m.frames === frameCount && m.streamLength === N,
      detail: m.frames + '/' + frameCount + ' frames, stream ' + m.streamLength + '/' + N + ' samples',
    }),
  },
  {
    name: 'output is finite',
    faults: ['emits NaN', 'emits Infinity'],
    run: (m) => ({ ok: m.nonFinite === 0, detail: m.nonFinite + ' non-finite samples' }),
  },
  {
    name: 'no clipped samples',
    faults: ['+12 dB gain'],
    run: (m) => ({
      ok: m.clipped === 0 && Number.isFinite(m.peakDb),
      detail: m.clipped + ' samples over 1.0, peak ' + fixed(m.peakDb, 1) + ' dBFS',
    }),
  },
  {
    // a +1 dB bake is an unasked gain the eye could miss: it does not leave the
    // range, so the clips cannot see it; a wet+dry sum is +3 dB on this voice
    name: 'the clean voice comes back at its own level (<= 0.5 dB)',
    faults: ['+1 dB gain', 'wet + dry summed'],
    run: (m) => ({
      ok: Math.abs(m.gainDb) <= 0.5,
      detail: 'level out/in ' + fixed(m.gainDb) + ' dB' + (m.trap ? '; ' + m.trapText : ''),
    }),
  },
  {
    name: 'noise bed alone is removed (<= -20 dB)',
    faults: ['passthrough'],
    run: (m) => ({
      ok: m.bedDropDb <= -20,
      detail: fixed(m.bedDropDb, 1) + ' dB out against the bed as input' + (m.trap ? '; ' + m.trapText : ''),
    }),
  },
  {
    // The engine's delay holds a trace for 512+2*128+1 samples, so the first
    // three silent frames may carry the tail of what went in. From the fourth
    // on: 100 dB under the voice. The engine's own output is -Inf, bit-zero, so
    // this is its behaviour and not a level to tune a floor to.
    name: 'a silent frame in leaves silence out',
    faults: ['decays into silence'],
    run: (m) => {
      const floor = Math.min(m.voiceDb - 100, -70);
      return {
        ok: m.silentDb <= floor,
        detail:
          'silence from frame ' + TAIL_FRAMES + ' is ' + fixed(m.silentDb, 0) + ' dBFS (' +
          fixed(m.silentDb - m.voiceDb, 0) + ' dB under the voice); the trace before it at most ' +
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

// a gain in dB, on every sample
const dbGain = (g) => (out) => out.map((v) => v * Math.pow(10, g / 20));

const faults = {
  // just past the 0.5 dB the level check allows: an unasked gain the eye could
  // miss (it does not clip, so only the level sees it)
  '+1 dB gain': (e) => wrap(e, dbGain(1)),
  passthrough: (e) => wrap(e, (out, inp) => Float32Array.from(inp)),
  '+12 dB gain': (e) => wrap(e, dbGain(12)),
  'wet + dry summed': (e) => wrap(e, (out, inp) => Float32Array.from(out, (v, i) => v + inp[i])),
  'returns a short frame': (e) => wrap(e, (out) => out.subarray(0, FRAME / 2)),
  'emits NaN': (e) => wrap(e, (out) => out.map((v, i) => (i === 100 ? NaN : v))),
  'emits Infinity': (e) => wrap(e, (out) => out.map((v, i) => (i === 100 ? Infinity : v))),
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

const shipped = measure(create);
for (const c of checks) {
  if (!shipped.ok) report(c.name, shipped.err);
  else report(c.name, evaluate(c, shipped.m));
}

// The pass's delay, and the one line about it that is not an assertion: the
// worklet's latency is its prebuffer, and the engine adds what it adds. An
// output before its input would be no filter at all.
{
  let r;
  try {
    const p = impulseLead();
    r = {
      ok: p.lead >= 0,
      detail:
        'the impulse out at ' + p.peak + ' for the impulse in at ' + p.at + ': ' + p.lead / FRAME +
        ' frame(s), on top of the worklet\'s prebuffer',
    };
  } catch (err) {
    r = { ok: false, detail: String((err && err.message) || err) };
  }
  report('the pass delays, it does not anticipate (lead >= 0 frames)', r);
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
  const mutant = measure(() => apply(create()));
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

// --- time -------------------------------------------------------------------

const elapsed = Date.now() - startedAt;
const note = (elapsed / 1000).toFixed(1) + ' s (budget ' + BUDGET_MS / 1000 + ' s), ' + speed.creates + ' engines, ' + speed.frames + ' frames';
if (elapsed > BUDGET_MS) fail('run within the time budget', note);
else pass('run within the time budget', note);

console.log('');
console.log(
  'RESULT: ' + (fails.length ? 'FAIL' : 'PASS') + ' (' + (checks.length + 2) + ' checks, ' + controls + ' controls)',
);
process.exit(fails.length ? 1 : 0);
