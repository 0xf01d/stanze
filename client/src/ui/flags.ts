/*
 The flags of a call and the toolbar that shows them.

 A guest's microphone, camera, hand and screen state is one small thing: a set of
 booleans, a sealed frame that carries them to every pair, and the buttons and the
 hand queue the page draws from them. None of it decodes audio, holds a track or
 touches a worklet, so it does not belong in `audio.ts` and never did — it lived
 there because the microphone and the flags that describe it arrived in the same
 commit.

 The split is a tail cut, not a rewrite: every function below is byte for byte
 what it was, moved into a module whose name says what it is about. `audio.ts`
 keeps the graph, the worklets and the talking light.
*/

import { $ } from '../state/dom.js';
import { state } from '../state/state.js';
import { up } from '../state/hooks.js';
import { forEachReachable, reachable } from '../state/sealed.js';
import { isAdmin } from '../state/util.js';
import { statusLive } from '../state/status.js';
import { ownTile, layoutStage } from '../video/tiles.js';
import { applyFlags } from '../state/volume.js';
import { handFloor, paintFloor } from './floor.js';

// sendState tells the room that the microphone, the camera, the hand or the
// share changed. Every guest gets its own sealed copy, and the own tile is
// painted here, because no server echoes the flags back.
export function sendState() {
  up.audio.refreshSelf();
  if (!state.self || state.leaving) return;
  forEachReachable(state.peers, (peer) => up.audio.sealedSend(peer, stateFrame(peer)));
}

// sealedSendState hands the current flags to one pair that has just proved the
// passphrase, so a guest that joins later still learns the toggles. A pair the
// room holds out waits for admitPeer's sendState instead.
export function sealedSendState(peer) {
  if (!reachable(peer)) return;
  up.audio.sealedSend(peer, stateFrame(peer));
}

// setHand raises or lowers the own hand and tells the room. The raise time is
// the queue order and every guest reads it, so no server numbers the hands.
export function setHand(on) {
  if (state.waiting || state.hand === on) return;
  state.hand = on;
  state.handTs = on ? Date.now() : 0;
  const self = ownTile();
  if (self) applyFlags(self, state.mic, state.cam, isAdmin(state.self));
  updateButtons();
  sendState();
  paintHandQueue();
}

// handRows lists the raised hands in the order every guest agrees on: sender
// time, ties by peer id. A hand with no time yet goes last, never first.
function handRows() {
  const rows = [];
  for (const peer of state.peers.values()) {
    if (peer.hand)
      rows.push({ id: String(peer.id), ts: peer.handTs || 0, name: peer.name, self: false });
  }
  if (state.hand)
    rows.push({
      id: String(state.self),
      ts: state.handTs || 0,
      name: state.name || 'you',
      self: true,
    });
  rows.sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return rows;
}

// handPlace is the 1 based place of one guest in the raised hand queue, or 0
// while that hand is down.
export function handPlace(id) {
  const at = handRows().findIndex((row) => row.id === String(id));
  return at < 0 ? 0 : at + 1;
}

// paintHandQueue draws the raised hands in that order: the first row holds the
// hand that the room answers next. An admin gets a button on every row that
// takes that hand down.
export function paintHandQueue() {
  const rows = handRows();
  handFloor.sync(rows);
  const panel = document.getElementById('hand-queue');
  const list = document.getElementById('hand-queue-list');
  if (!panel || !list) return;
  panel.hidden = rows.length === 0;
  list.replaceChildren();
  for (const row of rows) {
    const li = document.createElement('li');
    li.dataset['peer'] = row.id;
    li.className = 'hq-row';
    const name = document.createElement('span');
    name.className = 'hq-name';
    name.textContent = row.self ? `${row.name} (you)` : row.name;
    li.appendChild(name);
    if (isAdmin(state.self) && !row.self) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'hq-lower';
      b.textContent = 'lower';
      b.setAttribute('aria-label', `take the hand of ${row.name} down`);
      b.addEventListener('click', () => askLower(row.id));
      li.appendChild(b);
    }
    list.appendChild(li);
  }
  paintFloor();
}

// askLower asks one guest to take its own hand down. The request travels
// sealed to that guest, which lowers the hand and tells the room, so an admin
// can still clear a queue that nobody follows.
function askLower(id) {
  const peer = state.peers.get(id);
  if (peer) up.audio.sealedSend(peer, { k: 'lower' });
}

// setCtrl writes the label of one toolbar button and its pressed state. The
// drawing sits in its own place left of the label, so only the label text and
// the pressed state change here.
function setCtrl(id, text, on) {
  const btn = $(id);
  const label = btn.querySelector('span');
  if (label) label.textContent = text;
  else btn.textContent = text;
  btn.setAttribute('aria-pressed', String(!!on));
}

export function updateButtons() {
  setCtrl('mic-btn', state.mic ? 'mic on' : 'mic off', state.mic);
  setCtrl('cam-btn', state.cam ? 'camera on' : 'camera off', state.cam);
  // Deafen is a device switch: it turns the microphone and the camera off and
  // is meant to keep them off. The two buttons stay visible, because the flag
  // beside them is what says why they do nothing, but they are disabled so a
  // press cannot reopen a device the deafen just closed. Undeafening is the
  // only way back, and it restores whatever was on when the hammer fell.
  for (const id of ['mic-btn', 'cam-btn']) {
    const el = $(id);
    if (el) el.disabled = !!state.deaf;
  }
  // A no-audio zone shows on the same button as a deafen, because it is the
  // same question to the guest — "am I hearing this room?" — but it says where
  // the silence comes from and it is not pressable: the map owns it, not the
  // guest, and a press must not claim to lift a rule the guest is standing in.
  if (state.deaf) setCtrl('deaf-btn', 'undeafen', true);
  else if (state.quietPlace) setCtrl('deaf-btn', 'deafened (no-audio area)', true);
  else setCtrl('deaf-btn', 'deafen', false);
  const deafBtn = $('deaf-btn');
  if (deafBtn) deafBtn.classList.toggle('from-place', !state.deaf && !!state.quietPlace);
  setCtrl('share-btn', state.screen ? 'stop share' : 'share screen', !!state.screen);
  setCtrl('hand-btn', state.hand ? 'lower hand' : 'raise hand', state.hand);
  $('mirror').checked = state.mirror;
  $('pip').checked = state.selfPip;
  $('voice-tiles').checked = !state.voiceTiles;
  // Without a microphone the switch still shows what the next microphone will
  // get, which is the stored choice. The model row follows that choice.
  $('noise-live').checked = state.micSource ? state.denoiseOn : state.noiseWanted;
  $('noise-engine').value = state.noiseEngine;
}

export function applyMirror() {
  const tile = ownTile();
  if (!tile) return;
  tile.classList.toggle('mirrored', state.mirror);
  layoutStage();
}

// stateFrame is the sealed frame that carries these flags to one pair.
export function stateFrame(peer) {
  return {
    k: 'state',
    mic: state.mic,
    cam: state.cam,
    deaf: state.deaf,
    screen: !!state.screen,
    hand: state.hand,
    ts: state.handTs,
    // The availability word this page says about itself, with the idle guess
    // applied: the position frame carries only the frozen bits the guest picked,
    // so a guest that walked away from the page is news that has to travel here.
    status: statusLive(),
    // This build reads padded frames, so a peer may round its frame sizes up.
    pad: 1,
    outFilter: state.denoiseOn ? state.denoiseEngine : 'off',
    inFilter: peer && peer.inNoise ? peer.inEngine : 'off',
  };
}
