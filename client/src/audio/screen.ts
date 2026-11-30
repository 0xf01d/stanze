/*
 Screen share: one display capture, sent to every pair on its own screen
 transceiver, and the ceiling that keeps several shares in one room affordable.
*/

import { QUALITY } from '../state/config.js';
import { state } from '../state/state.js';

// The state only this module owns: `state` is the page's, and these
// are not shared with any other module.
export const own = {
  screenSource: null,
};
import { up } from '../state/hooks.js';
import { disconnectQuietly, say, stopTracks } from '../state/util.js';
import { layoutStage, makeTile } from '../video/tiles.js';
import { capVideoSender, shareVideo } from './media.js';
import { resumeAudio } from './audio.js';
import { sendState, updateButtons } from '../ui/flags.js';
import { sealingAvailable } from '../state/sealed.js';

// ---------------------------------------------------------------- screen share
// A room carries one share per guest and any number of guests. Each pair has its
// own screen transceiver in each direction, so two sharers never write to the
// same sender and neither replaces the other. What the room has to hold to is
// the uplink, and that is the ceiling below.

// shareStep is the chosen share step, with the default for a value this build
// does not know (a stored string from an older page).
function shareStep() {
  return QUALITY[state.shareQuality] || QUALITY['1920x1080@30'];
}

// sharerCount is how many guests are sharing as far as this page can see,
// itself included. It counts the one thing the receiver owns: a screen track the
// media path actually delivered, live and unmuted. The sealed `screen` bit of a
// pair is a number a peer writes, so it is news for the stage and never a bound —
// a claim with no picture behind it moves nothing here. One share per guest, the
// same rule WA has, so a count of tracks is a count of shares and no index and no
// count travel on the wire.
function sharerCount() {
  let n = state.screen ? 1 : 0;
  for (const peer of state.peers.values()) if (screenLive(peer)) n += 1;
  return n;
}

// screenLive is whether one pair is carrying a share this page can see: a
// received screen track that has not ended and is not muted. A share that stops
// leaves its track in place and mutes it, and a track that ends says so, so both
// endings are observable here without trusting a word.
export function screenLive(peer) {
  const track = peer && peer.screenTrack;
  return !!track && track.readyState === 'live' && !track.muted;
}

// SHARE_CROWDED_MAX is the hardest ceiling a share may have when the room
// already carries one: one quality step under 1080p30, which is 1280x720 and
// 1.5 Mbit/s. It is a ceiling and not a capture: a 1080p display stays 1080p
// and is only encoded smaller, which reads fine for text.
const SHARE_CROWDED_MAX = QUALITY['1280x720@30'].max;

// screenCeiling is what this page's screen senders may spend. One share in the
// room gets the chosen step. Two or more step down one quality level and never
// sit above SHARE_CROWDED_MAX, so two 1080p shares cost about what one did.
// Every page works this out from the same rule, so two sharers agree.
export function screenCeiling() {
  if (!state.screen) return 0;
  const step = shareStep();
  if (sharerCount() < 2) return step.max;
  const below = Object.values(QUALITY)
    .map((q) => q.max)
    .filter((max) => max < step.max)
    .sort((a, b) => b - a)[0];
  return Math.min(below || step.max, SHARE_CROWDED_MAX);
}

// capScreenSoon marks one pass of capScreenSenders on the next frame, coalesced
// the way stageLayoutSoon coalesces a layout. The events that move the count are
// media events, and a track that mutes and unmutes in a tight loop would
// otherwise buy an encoder reconfiguration per event, on the thread that also
// carries the mesh. One pass per frame is the whole cost of any number of them.
let capPending = false;

export function capScreenSoon() {
  if (capPending) return;
  capPending = true;
  const run = () => {
    capPending = false;
    capScreenSenders();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}

// capScreenSenders puts the ceiling on the screen sender of every pair. It is
// asked again whenever the count can have changed: a share that starts or ends
// here, a received screen track that arrives, ends or mutes, and a pair that has
// just negotiated. A sealed `screen` bit never asks it: that bit is a peer's
// number, and it does not decide this page's encoders.
// The ceiling the sender carries is read back and compared, so a repaint that
// changes nothing costs no setParameters call, and a sender that was not
// negotiated when the ceiling was worked out is capped on the next ask.
export function capScreenSenders() {
  const max = screenCeiling();
  if (!max) return;
  for (const peer of state.peers.values()) {
    const tr = peer.tx && peer.tx.screen;
    if (!tr || !tr.sender || !tr.sender.track) continue;
    let encodings;
    try {
      encodings = tr.sender.getParameters().encodings;
    } catch {
      continue;
    }
    // A sender with no encodings has not negotiated yet.
    if (!Array.isArray(encodings) || encodings.length === 0) continue;
    if (encodings.every((enc) => enc.maxBitrate === max)) continue;
    capVideoSender(tr.sender, max);
  }
}

// replaceScreenTrack points the screen sender of every peer at the display
// track, or at nothing. The camera sender is not touched, so the two pictures
// travel side by side and a share needs no renegotiation. attach owns the
// earshot rule: a share started while a guest is away never reaches it.
function replaceScreenTrack(track) {
  for (const peer of state.peers.values()) up.screen.attach(peer, 'screen', track || null);
  // A sender has to carry a track before its ceiling is worth setting, and a
  // pair that was not negotiated yet is capped when it connects.
  capScreenSenders();
}

// A share ends once: the track that stops fires `ended`, and the guest can
// also press the stop switch. One handler runs one stopShare, and stopShare
// takes it off before it stops the tracks, so the second path finds nothing.
let shareEnded: (() => void) | null = null;
let capturePending = false;

function releaseShareEnded(video) {
  if (!shareEnded || !video) return;
  video.removeEventListener('ended', shareEnded);
  shareEnded = null;
}

export async function startShare() {
  if (capturePending || state.screen) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
    say('screen sharing is not supported by this browser');
    return;
  }
  if (!sealingAvailable() || !state.worker) {
    say('this browser cannot seal media frames, so screen sharing stays off');
    return;
  }
  const worker = state.worker;
  let display;
  capturePending = true;
  try {
    display = await navigator.mediaDevices.getDisplayMedia({ video: shareVideo(), audio: true });
  } catch (err) {
    if (err && (err as Error).name === 'NotAllowedError') return;
    say('screen sharing failed');
    return;
  } finally {
    capturePending = false;
  }
  if (state.worker !== worker || state.leaving || state.deaf) {
    stopTracks(display);
    return;
  }
  state.screen = display;
  const video = display.getVideoTracks()[0];
  if (video) {
    video.contentHint = 'detail';
    releaseShareEnded(video);
    shareEnded = () => stopShare();
    video.addEventListener('ended', shareEnded, { once: true });
    replaceScreenTrack(video);
    // The screen gets its own tile, so the own camera keeps its picture, its
    // mirror and its badge.
    const tile = makeTile(state.name, state.name, true, true);
    tile.dataset['state'] = 'connected';
    tile.querySelector('.state').textContent = 'your screen';
    tile.classList.add('playing');
    const el = tile.querySelector('video');
    el.srcObject = display;
    el.play().catch(() => {});
    // A capture on a slow display gives its first frame after this function
    // returns; the own tile waits for it like a guest's, or the sharer sees
    // nothing of the screen that everyone else sees.
    el.addEventListener('resize', () => layoutStage());
    el.addEventListener('loadedmetadata', () => layoutStage());
    state.screenTile = tile;
  }
  const audio = display.getAudioTracks()[0];
  if (audio && state.audioCtx) {
    own.screenSource = state.audioCtx.createMediaStreamSource(new MediaStream([audio]));
    own.screenSource.connect(state.mixer);
    resumeAudio();
  }
  // The page knows it is sharing now, so the ceiling may have just halved: the
  // step depends on how many shares the room already carries.
  capScreenSenders();
  sendState();
  layoutStage();
  updateButtons();
}

export async function stopShare() {
  if (!state.screen) return;
  // The listener goes before the tracks stop: an `ended` from them finds no
  // handler and can not start a second stopShare on the share that is going.
  const video = state.screen.getVideoTracks()[0];
  releaseShareEnded(video);
  stopTracks(state.screen);
  if (own.screenSource) {
    disconnectQuietly(own.screenSource);
    own.screenSource = null;
  }
  state.screen = null;
  sendState();
  replaceScreenTrack(null);
  if (state.screenTile) {
    state.screenTile.remove();
    state.screenTile = null;
  }
  // Nothing to cap here: this page sends no share, so its ceiling is zero. The
  // guests still sharing hear the flag, and their own drop of this pair's tile
  // is where their ceiling goes back up.
  layoutStage();
  updateButtons();
}
