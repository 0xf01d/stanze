/*
 Per peer volume, remembered by identity when one is pinned.
*/

import { state } from './state.js';
import { up } from './hooks.js';
import { load, store } from './prefs.js';
import { layoutStage, paintRowHand, rowOf } from '../video/tiles.js';
import { clamp } from './util.js';

// ---------------------------------------------------------------- volume
// The volume of one participant is a percent from 0 (silent) to 200. It is kept
// under the key fingerprint of a peer that proved its key, never under a name,
// so a shared machine keeps no list of who was called. A peer without a proven
// key keeps its setting in memory for this call only.
const volCall = new Map(); // peer id -> percent, this call only

// purgeNamedVolume drops the name-keyed volume entries that older builds wrote,
// so nothing on the disk is indexed by guest name.
export function purgeNamedVolume() {
  if (!window.localStorage) return;
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('rooms.vol.') && !key.startsWith('rooms.vol.fp.'))
        localStorage.removeItem(key);
    }
  } catch {
    /* private mode */
  }
}

// The slider is a position, not an amplitude. Loudness is heard on a log scale,
// so the gain is a power of the position: 100 is unity, and every 100 points of
// travel is about 10 dB, which the ear takes for half or double the loudness.
// 0 is silence, 200 is +10 dB. The stored value is the position.
const VOL_MAX = 200;

const VOL_EXP = 5 / 3; // 2^(5/3) is 3.17, +10 dB

// volGain turns a slider position (0 to 200) into the gain of the node.
export function volGain(pos) {
  const n = Number(pos);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.pow(Math.min(n, VOL_MAX) / 100, VOL_EXP);
}

// remoteGain is the one rule for how loud a remote guest is: zero unless this
// page is listening and the pair is in this page's conversation, the guest's own
// slider otherwise. It sits here because the answer needs both halves — the
// slider arithmetic of this module and `isRouted`, which the presence owns — and
// this module already imports the presence, so the rule can live below both.
//
// The direction of a pair does not reach this function and must not. A pair this
// page opened to hear a speaker on a podium is a routed pair like any other: it
// carries the slider the *listener* set, and the speaker's place on a stage says
// nothing about how loud the speaker arrives. A rule that read the direction here
// would be a gain chosen by somebody else's place on the map, which is the one
// thing routing is kept separate from.
//
// Nothing else may spell it. Two answers to one question drift, and the one that
// drifts leaves a guest audible while out of earshot.
export function remoteGain(peer) {
  if (!peer) return 0;
  // A no-audio zone is silence before the rule below is asked: the guest hears
  // nobody while it stands in one. It is a separate flag rather than another
  // term in the sentence, because that sentence is pinned as spelled once and
  // this is a different question — a place, not the guest's own deafen.
  if (state.quietPlace) return 0;
  // The earshot answer comes through the slot the page wires to the presence;
  // the rule itself is spelled here and nowhere else.
  //
  // `state.quietPlace` is a no-audio zone: a place that says the guests in it
  // hear nobody. It is not the deafen. A deafen is the guest's own hammer — it
  // also drops the camera and any screen it was sharing, and it stays until the
  // guest lifts it — while a quiet place is the map's rule and it is left by
  // walking out. So the two are separate flags that meet at this one line, which
  // is the only place incoming sound is decided.
  return state.deaf || !up.volume.isRouted(peer.id) ? 0 : volGain(peer.vol);
}

// applyGain writes that one value on both outputs of a pair. The gain node hears
// it exactly; the media element fallback is a browser without Web Audio and can
// not go over unity, so it takes the same number capped.
export function applyGain(peer) {
  if (!peer) return;
  const g = remoteGain(peer);
  if (peer.gain) peer.gain.gain.value = g;
  if (peer.audioEl) peer.audioEl.volume = Math.min(g, 1);
}

// storedVolume reads the kept percent of one peer: from disk under its
// fingerprint once that key is proven, from memory before that.
export function storedVolume(peer) {
  const raw = peer && peer.fp ? load(`vol.fp.${peer.fp}`) : '';
  const n = parseInt(raw || (peer ? volCall.get(peer.id) : ''), 10);
  if (!Number.isFinite(n)) return 100;
  return clamp(n, 0, 200);
}

// saveVolume keeps the percent of one peer: a proven guest by fingerprint on
// the disk, a guest without a key in memory for this call only.
function saveVolume(peer) {
  if (!peer) return;
  volCall.set(peer.id, peer.vol);
  if (peer.fp) store(`vol.fp.${peer.fp}`, peer.vol);
}

// volumePairs is every slider of one peer, on its tile and on its row. Both
// write the one peer.vol, so the two can never disagree.
function volumePairs(peer) {
  const out = [];
  for (const host of [peer.tile, rowOf.get(peer.tile)]) {
    const range = host ? host.querySelector('.vol-range') : null;
    const num = host ? host.querySelector('.vol-num') : null;
    if (range && num) out.push({ range, num });
  }
  return out;
}

// paintVolume draws the percent of one peer on its sliders, its labels and the
// live gain. It runs when a slider moves and when a sealed guest proves the
// fingerprint that its stored volume is kept under.
export function paintVolume(peer) {
  for (const { range, num } of volumePairs(peer)) {
    num.textContent = `${peer.vol}%`;
    range.value = String(peer.vol);
  }
  // The labels are the slider; the sound is the one rule in `applyGain`, the
  // same call the routing and the audio path make.
  applyGain(peer);
}

// wireVolume connects the tile slider and the row slider of one peer to the one
// value. The gain and the labels paint from peer.vol, which the audio path and
// both sliders share.
export function wireVolume(peer) {
  for (const { range } of volumePairs(peer)) {
    range.addEventListener('input', () => {
      const n = parseInt(range.value, 10);
      peer.vol = Number.isFinite(n) ? clamp(n, 0, 200) : 100;
      paintVolume(peer);
      saveVolume(peer);
    });
  }
  paintVolume(peer);
}

// applyFlags shows the mute and camera state of one tile and its row.
export function applyFlags(tile, mic, cam, admin) {
  if (!tile) return;
  // A camera that is off shows the centre name again: the last frame of a
  // disabled track is black, so the tile can not stay in the playing state.
  tile.classList.toggle('camoff', cam === false);
  tile.dataset.mic = mic === false ? 'off' : 'on';
  // The row of this member shows the same two lamps.
  const row = rowOf.get(tile);
  if (row) {
    row.dataset.mic = mic === false ? 'off' : 'on';
    row.classList.toggle('camoff', cam === false);
  }
  // A guest that waits is marked on its tile and its row, and the CSS shows the
  // let in button there. The flag needs the room switch, so a stale held flag
  // can not leave a button behind in a room whose switch is off.
  const who = tile.dataset.peer ? state.peers.get(tile.dataset.peer) : null;
  const waiting = who
    ? !!(who.waiting && state.waitingRoom)
    : !!(tile.dataset.local && state.waiting);
  tile.dataset.waiting = waiting ? 'yes' : '';
  if (row) row.dataset.waiting = waiting ? 'yes' : '';
  const box = tile.querySelector('.flags');
  // A raised hand shows on the tile with its place in the queue, and on the row
  // of the same member, so a small picture still shows it.
  const handOn = who ? !!who.hand : !!(tile.dataset.local && state.hand);
  const place = handOn ? up.volume.handPlace(who ? who.id : state.self) : 0;
  paintRowHand(row, handOn);
  if (!box) return;
  const out = [];
  if (waiting) out.push('waiting');
  if (admin) out.push('host');
  if (mic === false) out.push('muted');
  if (cam === false) out.push('no cam');
  if (handOn) out.push(place ? `hand #${place}` : 'hand');
  box.replaceChildren();
  for (const text of out) {
    const chip = document.createElement('span');
    chip.textContent = text;
    box.appendChild(chip);
  }
  // The camera flag decides the zone of this tile: a picture goes to the large
  // area, a member without one shows as a row in the rail.
  layoutStage();
}
