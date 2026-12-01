/* sfx-gen.mjs — the source of every cue in static/sfx/.

   The cues are synthesised, not sampled, so they can be regenerated and they
   carry no licence. Run this to rewrite the WAVs, then encode them:

     node client/tools/sfx-gen.mjs            # writes .wav beside the script
     for f in /tmp/sfx/*.wav; do ...           # see the loop in the commit

   The palette is one idea held across ten sounds: a warm sine with a little
   second harmonic, a soft attack so nothing clicks, and an exponential decay so
   nothing rings. Every cue is built from the same note set, so the room sounds
   like one instrument rather than ten samples from ten places.

   A min pentatonic, low and unhurried:
     A3 220  C4 261.63  D4 293.66  E4 329.63  G4 392  A4 440  C5 523.25  E5 659.25
*/
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RATE = 48000;
const here = dirname(fileURLToPath(import.meta.url));
// The WAVs land in a build directory, never beside the shipped cues: a .wav
// left in static/sfx/ would be fetched by nobody and counted by the name test.
const out = join(here, '..', '..', 'build', 'sfx');
mkdirSync(out, { recursive: true });

const NOTE = {
  A3: 220,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  G4: 392,
  A4: 440,
  C5: 523.25,
  E5: 659.25,
};

// one voice: a sine plus a second harmonic at `h2`, with an attack that is long
// enough to hide the onset and a decay that ends where the file ends.
function voice(freq, dur, { h2 = 0.18, attack = 0.012, decay = 4.5, gain = 1 } = {}) {
  const n = Math.round(dur * RATE);
  const buf = new Float64Array(n);
  const a = Math.max(1, Math.round(attack * RATE));
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const env =
      (i < a ? i / a : 1) * Math.exp(-decay * (t / dur)) * (1 - Math.pow(i / n, 6));
    const w = Math.sin(2 * Math.PI * freq * t) + h2 * Math.sin(4 * Math.PI * freq * t);
    buf[i] = (w / (1 + h2)) * env * gain;
  }
  return buf;
}

// a sequence of notes, each starting `gap` after the last
function seq(notes, dur, gap, opts) {
  const total = Math.round(((notes.length - 1) * gap + dur) * RATE);
  const buf = new Float64Array(total);
  notes.forEach((f, k) => {
    const v = voice(f, dur, { ...opts, gain: (opts && opts.gain ? opts.gain : 1) * (k === notes.length - 1 ? 1 : 0.82) });
    const at = Math.round(k * gap * RATE);
    for (let i = 0; i < v.length && at + i < total; i++) buf[at + i] += v[i];
  });
  return buf;
}

// a soft struck body: a damped low tone with a short filtered noise tick, which
// is a knock at a door and not a click
function knock(freq, dur) {
  const n = Math.round(dur * RATE);
  const buf = new Float64Array(n);
  let lp = 0;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const env = Math.exp(-9 * (t / dur)) * (1 - Math.pow(i / n, 8));
    const body = Math.sin(2 * Math.PI * freq * t) * env;
    // the tick: noise through a one-pole low pass, gone in 8 ms
    const noise = (Math.random() * 2 - 1) * Math.exp(-55 * t);
    lp += 0.18 * (noise - lp);
    buf[i] = body * 0.9 + lp * 0.5;
  }
  return buf;
}

// the outage pad: an eight-second bed that loops without a seam.
//
// The player loops `LOST_LOOP_START`..`LOST_LOOP_END` (0.16..8.16), so the
// window is exactly 8 s. Every partial is an integer number of cycles in 8 s
// (f * 8 is a whole number), which makes the sample at the end of the window
// continue the sample at the start; the slow breathing is a whole number of
// cycles too.
function pad(seconds = 8.32) {
  const n = Math.round(seconds * RATE);
  const buf = new Float64Array(n);
  const partials = [
    [110, 0.5],
    [165, 0.2],
    [220, 0.16],
    [277.5, 0.08],
    [330, 0.05],
  ];
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    let s = 0;
    for (const [f, a] of partials) s += a * Math.sin(2 * Math.PI * f * t + f * 0.01);
    // breathing: three whole cycles in the window, so the swell meets itself
    const breathe = 0.72 + 0.28 * Math.sin(2 * Math.PI * (3 / 8) * t);
    // the file's own edges fade, and they sit outside the loop window anyway
    const edge = Math.min(1, t / 0.16, (seconds - t) / 0.16);
    buf[i] = s * breathe * Math.max(0, edge) * 0.5;
  }
  return buf;
}

// MASTER_PEAK is where a cue's loudest sample lands, in linear gain.
//
// It is a loudness decision, not a headroom one: `playSfx` multiplies every cue
// by SFX_RATE (0.35), so a file normalised to -1 dBFS would come out far louder
// than the cues this replaced, which peaked at -18.3 dBFS. This puts a cue at
// the loudness the room had before it was rebuilt, so the overhaul changes the
// sound and not the volume.
const MASTER_PEAK = 0.122; // -18.3 dBFS

function wav(samples) {
  const n = samples.length;
  let peak = 0;
  for (const v of samples) peak = Math.max(peak, Math.abs(v));
  const norm = peak > 0 ? MASTER_PEAK / peak : 1;
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] * norm));
    data.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVE', 8);
  head.write('fmt ', 12);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// The palette. Each cue is one gesture, and the pairs answer each other: the
// microphone on rises, the microphone off falls, and so do joining and leaving.
const CUES = {
  // joining: a warm rise, three notes, unhurried
  joined: () => seq([NOTE.A4, NOTE.C5, NOTE.E5], 0.34, 0.072, { decay: 5 }),
  // leaving: the same three notes falling, and quieter
  left: () => seq([NOTE.E5, NOTE.C5, NOTE.A4], 0.34, 0.072, { decay: 5.5, gain: 0.8 }),
  // microphone on: up a fifth
  unmuted: () => seq([NOTE.A4, NOTE.E5], 0.2, 0.058, { decay: 7 }),
  // microphone off: down the same fifth, softer
  muted: () => seq([NOTE.E5, NOTE.A4], 0.2, 0.058, { decay: 7, gain: 0.85 }),
  // deafen on: a low closing pair
  hammer: () => seq([NOTE.D4 / 2, NOTE.A3], 0.26, 0.062, { decay: 6, gain: 0.9 }),
  // deafen off: the same pair opening upward
  timp: () => seq([NOTE.A3, NOTE.D4], 0.26, 0.062, { decay: 6 }),
  // a knock at the lobby door: soft, low, one body
  knock: () => knock(NOTE.D4, 0.16),
  // a hand going up: a small bell, allowed to ring a little
  raisehand: () => voice(NOTE.E5, 0.42, { decay: 6.5, h2: 0.3 }),
  // a chat line: one short high note, the quietest thing in the room
  msg: () => voice(NOTE.C5, 0.16, { decay: 8, h2: 0.22, gain: 0.8 }),
  // the socket is down: a bed, not a notice
  lost: () => pad(),
};

for (const [name, make] of Object.entries(CUES)) {
  const buf = wav(make());
  writeFileSync(join(out, name + '.wav'), buf);
  console.log(`${name}.wav  ${(buf.length / 1024).toFixed(1)} KiB  ${(buf.readUInt32LE(40) / 2 / RATE).toFixed(2)} s`);
}
