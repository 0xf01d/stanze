/*
 The page's own sound effects.
*/

import { $ } from './dom.js';
import { state } from './state.js';

// The state only this module owns: `state` is the page's, and these
// are not shared with any other module.
export const own = {
  sounds: true, // the room's event cues and the lost connection chime
  lostGain: null,
  lostWanted: false,
  sfxCtx: null,
  sfxSource: null,
};
import { disconnectQuietly, clamp, say, stopQuietly } from './util.js';
import { newAudioCtx } from '../audio/audio.js';

// ---------------------------------------------------------------- sound effects
// The one-shot cues from sfx/<name>.<ext>, decoded once into a cache. Two
// containers ship and no third: Ogg Opus first, WebM Opus next. A browser that
// decodes neither is turned away by the lobby before a cue matters (see
// `sealingAvailable`), so an mp3 copy was a fallback for a guest who never
// arrived, and a third of the cue bytes were files nothing could play (#256).
//
// The cues are real recordings from two CC0 packs, chosen per event by MEASURED
// character — spectral centroid, attack, decay — and not by filename. They all
// peak at -18.3 dBFS, which is the loudness this room has always had, because
// `playSfx` scales by SFX_RATE and a hotter master would make this a volume
// change rather than a sound change.
//
// `docs/SFX.md` has the mapping and the two packs; `client/tools/sfx-build.sh`
// rebuilds the files from them, and `client/tools/sfx-loudness-test.mjs` holds
// the loudness line.
const SFX_NAMES = [
  'joined',
  'left',
  'knock',
  'raisehand',
  'msg',
  'unmuted',
  'muted',
  // The deafen toggle. `playSfx` drops a name it does not list here, so leaving
  // one out is a toggle that goes silent with no error anywhere;
  // `client/tools/sfx-names-test.mjs` pins the rule that every file on disk is
  // playable, in both directions.
  'hammer',
  'timp',
];

// The looping pad the outage chime reads. It is decoded with the cues but is
// deliberately not one: `playSfx` accepts only a name in SFX_NAMES and the pad
// is started by `startLost`, so it keeps its own list rather than being a
// one-shot that happens to loop. It was missing from the fetch loop for as long
// as it shipped, which made `startLost` read an always-empty cache and return:
// the outage chime never sounded.
const PAD_NAMES = ['lost'];

const SFX_RATE = 0.35;

// The pad sits under the room for as long as the socket is down, so it plays
// quieter than a one shot cue.
const LOST_RATE = 0.2;

// The lost cue loops a middle slice, so the codec padding at the file edges
// stays outside the loop point.
const LOST_LOOP_START = 0.16;

const LOST_LOOP_END = 8.16;

export const sfxCache = new Map();

let sfxExt = '';

// SFX_TYPES is the whole set of containers a cue ships in, in the order the page
// tries them. It is exported because the count is a promise: ten names, two
// files each, twenty files on disk, and `client/tools/sfx-ext-test.mjs` reads
// this table rather than a copy of it to hold that. A third entry here without
// a third file on disk is a 404 for the whole page of cues.
export const SFX_TYPES = [
  ['ogg', 'audio/ogg; codecs=opus'],
  ['webm', 'audio/webm; codecs=opus'],
];

// pickSfxExt returns the first container the browser plays: Ogg Opus, then WebM
// Opus, and null when it decodes neither. There is no third try: the lobby
// already refuses a browser without the transform, X25519 and a wasm worker, so
// a page that reaches a cue decodes at least one of the two.
function pickSfxExt(): string | null {
  if (sfxExt) return sfxExt;
  const probe = document.createElement('audio');
  for (const [ext, type] of SFX_TYPES) {
    if (probe.canPlayType && probe.canPlayType(type)) {
      sfxExt = ext;
      return ext;
    }
  }
  // No guessing a container and letting every fetch 404 into a silent catch:
  // the caller is told, once, that this browser plays no cue at all.
  return null;
}

export function ensureSfx() {
  if (!own.sfxCtx) own.sfxCtx = newAudioCtx();
}

// preloadSfx decodes the cues once, so the first event that plays one does not
// wait for a fetch. When the browser decodes neither container it says so out
// loud: once on the console, once on the notice line. The cues carry no
// information a guest cannot see elsewhere, so this does not stop the join, but
// a room that is silent leaves a reason behind instead of a shrug.
export function preloadSfx() {
  ensureSfx();
  const ctx = own.sfxCtx;
  if (!ctx) {
    sfxFault();
    return;
  }
  const ext = pickSfxExt();
  if (!ext) {
    sfxFault();
    return;
  }
  for (const name of [...SFX_NAMES, ...PAD_NAMES]) {
    if (sfxCache.has(name)) continue;
    fetch(`sfx/${name}.${ext}`)
      .then((r) => r.arrayBuffer())
      .then((b) => ctx.decodeAudioData(b))
      .then((buffer) => {
        sfxCache.set(name, buffer);
      })
      .catch((err) => {
        // A cue that does not decode is the bug the mp3 copies hid for as long
        // as they shipped: nothing tested them either. Name the file.
        console.warn(`cue sfx/${name}.${ext} did not decode`, err);
      });
  }
}

// sfxFault is the one line the page owes a guest whose browser can not play the
// cues. It is spoken once per page load: preloadSfx runs on every join, and a
// move between rooms must not stack the same sentence.
let sfxSaid = false;

function sfxFault() {
  if (sfxSaid) return;
  sfxSaid = true;
  console.error('sound cues unavailable: this browser decodes neither Ogg Opus nor WebM Opus');
  say('this browser plays no sound cue: neither Ogg Opus nor WebM Opus decodes');
}

// playSfx plays one cue in full. A cue never waits in a line: it replaces the
// one that is playing, so the newest event is the one that is heard. The rate
// scales the cue's own gain, for a caller that wants it quieter.
export function playSfx(name, rate = 1) {
  if (!own.sounds) return;
  if (!own.sfxCtx || !SFX_NAMES.includes(name)) return;
  const ctx = own.sfxCtx;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  const buffer = sfxCache.get(name);
  if (!buffer) {
    // Not decoded yet: this cue is dropped, the file is tiny and the next
    // click finds it ready.
    return;
  }
  stopSfx();
  try {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = SFX_RATE * clamp(rate, 0, 1);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.onended = () => {
      if (own.sfxSource === src) own.sfxSource = null;
    };
    own.sfxSource = src;
    src.start();
  } catch {
    // The context is gone; the next join builds a new one.
  }
}

// stopSfx cuts the one shot that plays now, if any: the next cue replaces it.
function stopSfx() {
  if (!own.sfxSource) return;
  stopQuietly(own.sfxSource);
  own.sfxSource = null;
}

// startLost loops the waiting chime while the signaling socket is down. A second
// call while it already plays does nothing, so reconnects never stack copies.
export function startLost() {
  // The wish stays, so a guest who switches the sound back on in the middle of
  // an outage hears the chime from then on.
  own.lostWanted = true;
  if (!own.sounds) return;
  if (state.lostSource) return;
  const ctx = own.sfxCtx;
  const buffer = sfxCache.get('lost');
  if (!ctx || !buffer) return;
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  try {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    // The file has a little head and tail around the 8.0 s loop, so the codec
    // padding at the file edges stays outside the loop point: the pad runs on
    // with no gap and no click.
    if (buffer.duration >= LOST_LOOP_END) {
      src.loopStart = LOST_LOOP_START;
      src.loopEnd = LOST_LOOP_END;
    }
    const gain = ctx.createGain();
    gain.gain.value = LOST_RATE;
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    state.lostSource = src;
    own.lostGain = gain;
  } catch {
    state.lostSource = null;
    own.lostGain = null;
  }
}

// setSounds is the switch for the cues and the lost connection chime. Off
// cuts whatever plays now.
export function setSounds(on) {
  own.sounds = on;
  const box = $('sounds');
  if (box) box.checked = on;
  if (!on) {
    if (own.sfxSource) {
      stopQuietly(own.sfxSource);
      own.sfxSource = null;
    }
    // Cut the pad but keep the wish for it.
    const wanted = own.lostWanted;
    stopLost();
    own.lostWanted = wanted;
  } else if (own.lostWanted) {
    startLost();
  }
}

// stopLost cuts the pad as soon as the client is connected again.
export function stopLost() {
  own.lostWanted = false;
  const src = state.lostSource;
  state.lostSource = null;
  if (own.lostGain) {
    disconnectQuietly(own.lostGain);
    own.lostGain = null;
  }
  if (!src) return;
  stopQuietly(src);
  disconnectQuietly(src);
}
