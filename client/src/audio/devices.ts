/*
 The device pickers of the join card and the toolbar.
*/

import { QUALITY } from '../state/config.js';
import { $ } from '../state/dom.js';
import { up } from '../state/hooks.js';
import { state } from '../state/state.js';

// The state only this module owns: `state` is the page's, and these
// are not shared with any other module.
// zoneHeld is whether a no-audio area is holding the deafen on. Declared up here
// because `setDeaf` reads it, and the two functions that set it live further
// down beside the zone rule.
let zoneHeld = false;

export const own = {
  micBeforeDeaf: false, // the microphone state to restore when deaf mode ends
  camBeforeDeaf: false, // the camera state to restore when deaf mode ends
  devCams: [], // last enumerateDevices() video inputs
  devMics: [], // last enumerateDevices() audio inputs
  camId: '', // deviceId of the chosen camera, '' = the system device
  micId: '', // the same for the microphone
  // The camera track `state.camTrack` held before the last adopt, so a browser
  // test can still name a sender that kept the old picture while an effect
  // restarted. This page reads it for nothing but that readback.
  prevCam: null,
  // The generation of the camera decision: `disableCam` moves it, and an adopt
  // that started before it may not land after it.
  camGen: 0,
  // The same for the microphone: `disableMic` and the audience place move it,
  // and an enable that started on a prompt before it may not land after it.
  micGen: 0,
};
import {
  detachMedia,
  disconnectQuietly,
  isAdmin,
  joinWords,
  say,
  stopQuietly,
} from '../state/util.js';
import { store } from '../state/prefs.js';
import {
  layoutStage,
  makeTile,
  ownTile,
  paintRowDeaf,
  paintStatusFor,
  setLocalTile,
} from '../video/tiles.js';
import { applyFlags, paintVolume } from '../state/volume.js';
import { SPEAK_FFT } from './audio.js';
import { MIC_AUDIO, applyQuality, ask, camVideo, capVideoSender } from './media.js';
import { newAudioCtx, resumeAudio, setNoise } from './audio.js';
import { applyMirror, sendState, updateButtons } from '../ui/flags.js';
import { lookCamera, lookOn, lookRestart, lookStop, own as lookOwn } from '../video/look.js';
import { stopShare, capScreenSenders } from './screen.js';
import { playSfx } from '../state/sfx.js';
import { pairLabel, sealingAvailable } from '../state/sealed.js';
import { paintMenuChoice } from '../ui/menu.js';

// ---------------------------------------------------------------- devices
//
// Pickers share one list and the choice in own.camId and own.micId, so they
// can not disagree. Labels and ids need one permission; a stored id stays in its
// picker as an extra entry until then, so a reload keeps the camera.
const DEVICE_NOUN = { video: 'camera', audio: 'microphone' };

export function devicePickers(kind) {
  return kind === 'video' ? [$('cam-select')] : [$('mic-select')];
}

function deviceList(kind) {
  return kind === 'video' ? own.devCams : own.devMics;
}

function chosenDevice(kind) {
  return (kind === 'video' ? own.camId : own.micId) || '';
}

function setChosenDevice(kind, id) {
  if (kind === 'video') own.camId = id;
  else own.micId = id;
  store(kind === 'video' ? 'camId' : 'micId', id);
}

// paintDeviceSelect rewrites one picker in place. The wanted id keeps its place
// while the browser lists it; a list without labels keeps it as one extra entry,
// a labelled list that lacks it falls back to the system device.
function paintDeviceSelect(select, kind, list, wanted) {
  if (!select) return '';
  const noun = DEVICE_NOUN[kind];
  const seen = new Set();
  const frag = document.createDocumentFragment();
  const auto = document.createElement('option');
  auto.value = '';
  auto.textContent = `system ${noun}`;
  frag.appendChild(auto);
  let count = 0;
  for (const device of list) {
    if (!device.deviceId || seen.has(device.deviceId)) continue;
    seen.add(device.deviceId);
    count++;
    const opt = document.createElement('option');
    // A label needs one permission; without it the picker counts the devices.
    opt.textContent = device.label || `${noun} ${count}`;
    opt.value = device.deviceId;
    frag.appendChild(opt);
  }
  const complete = list.some((device) => !!device.label);
  let value = '';
  if (wanted && seen.has(wanted)) value = wanted;
  else if (wanted && !complete) {
    const opt = document.createElement('option');
    opt.value = wanted;
    opt.textContent = `${noun} (last used)`;
    frag.appendChild(opt);
    value = wanted;
  }
  select.replaceChildren(frag);
  select.value = value;
  return value;
}

// paintDevices fills every picker from the last enumeration. A choice the
// enumeration does not carry is dropped with one line in the status box.
function paintDevices() {
  for (const kind of ['video', 'audio']) {
    const wanted = chosenDevice(kind);
    const list = deviceList(kind);
    let kept = '';
    for (const select of devicePickers(kind)) kept = paintDeviceSelect(select, kind, list, wanted);
    if (wanted && kept !== wanted) {
      setChosenDevice(kind, '');
      say(
        `the ${DEVICE_NOUN[kind]} you chose is gone; the system ${DEVICE_NOUN[kind]} will be used`,
      );
    }
  }
  paintDeviceMenu();
}

// refreshDevices reads the device list and repaints the pickers: at boot, after
// each device request and on every devicechange. Labels need the first permission.
export async function refreshDevices() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  let all;
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return;
  }
  own.devCams = all.filter((device) => device.kind === 'videoinput');
  own.devMics = all.filter((device) => device.kind === 'audioinput');
  paintDevices();
}

// The words of the quality steps, used by both quality lists.
const QUALITY_LABEL = {
  '640x360@30': '360p 30',
  '1280x720@30': '720p 30',
  '1920x1080@30': '1080p 30',
  '1920x1080@60': '1080p 60',
  '2560x1440@30': '1440p 30',
};

// deviceRows lists the system device, every enumerated device and the stored id
// as one extra row when the enumeration does not carry it.
function deviceRows(kind) {
  const noun = DEVICE_NOUN[kind];
  const rows = [{ value: '', label: `system ${noun}` }];
  const seen = new Set();
  let count = 0;
  for (const device of deviceList(kind)) {
    if (!device.deviceId || seen.has(device.deviceId)) continue;
    seen.add(device.deviceId);
    count++;
    rows.push({ value: device.deviceId, label: device.label || `${noun} ${count}` });
  }
  const wanted = chosenDevice(kind);
  if (wanted && !seen.has(wanted)) rows.push({ value: wanted, label: `${noun} (last used)` });
  return rows;
}

function qualityRows() {
  return Object.keys(QUALITY).map((value) => ({ value, label: QUALITY_LABEL[value] || value }));
}

// paintDeviceMenu rebuilds the four lists: microphone, camera, camera quality and
// screen quality, ticked at the choice in force.
export function paintDeviceMenu() {
  paintMenuChoice($('dev-mic-list'), deviceRows('audio'), own.micId, (value) => {
    onDevicePicked('audio', value);
    paintDeviceMenu();
  });
  paintMenuChoice($('dev-cam-list'), deviceRows('video'), own.camId, (value) => {
    onDevicePicked('video', value);
    paintDeviceMenu();
  });
  paintMenuChoice($('dev-camq-list'), qualityRows(), state.quality, (value) => {
    state.quality = value;
    store('quality', value);
    paintDeviceMenu();
    applyQuality();
  });
  paintMenuChoice($('dev-scrq-list'), qualityRows(), state.shareQuality, (value) => {
    state.shareQuality = value;
    store('sharequality', value);
    paintDeviceMenu();
    // A share already in flight follows the new step now, unless the room
    // carries another share, which holds it to the crowded ceiling anyway.
    capScreenSenders();
  });
}

// constraintsFor builds one request: the chosen device when there is one, else the
// plain ideal request. Only that one takes facingMode; a deviceId names the lens.
function constraintsFor(kind, pick) {
  if (kind === 'video') {
    const base = camVideo();
    return pick ? { ...base, deviceId: { exact: pick } } : { ...base, facingMode: 'user' };
  }
  return pick ? { ...MIC_AUDIO, deviceId: { exact: pick } } : { ...MIC_AUDIO };
}

// askKind opens one kind of device. A stored id the browser can not honour falls
// back to the plain request once, so a stale choice never blocks a join.
async function askKind(kind, pick) {
  const want = (id) =>
    kind === 'video'
      ? { video: constraintsFor('video', id) }
      : { audio: constraintsFor('audio', id) };
  const first = await ask(want(pick));
  if (first.stream || !pick) return first;
  if (
    !first.err ||
    ((first.err as Error).name !== 'OverconstrainedError' &&
      (first.err as Error).name !== 'NotFoundError')
  )
    return first;
  if (pick === chosenDevice(kind)) {
    setChosenDevice(kind, '');
    paintDevices();
    say(
      `the ${DEVICE_NOUN[kind]} you chose was not available; the system ${DEVICE_NOUN[kind]} will be used`,
    );
  }
  return ask(want(''));
}

// switchDevice moves one live call to another device: audio rides the mixer the
// peers already receive, video replaces its track on the sender, so no rejoin.
async function switchDevice(kind, id) {
  if (!sealingAvailable()) {
    say('this browser cannot seal media frames, so the device stays off');
    return;
  }
  const got = await askKind(kind, id);
  const track = got.stream
    ? kind === 'video'
      ? got.stream.getVideoTracks()[0]
      : got.stream.getAudioTracks()[0]
    : null;
  if (!track) {
    const refused = got.err && (got.err as Error).name === 'NotAllowedError';
    say(
      refused
        ? `the ${DEVICE_NOUN[kind]} was refused`
        : `that ${DEVICE_NOUN[kind]} is not available`,
    );
    paintDevices();
    return;
  }
  if (kind === 'video') {
    const wasOn = state.cam;
    // No `want` here: a switch keeps the flag, and the guard is what refuses a
    // camera whose disable landed while the prompt was open.
    await adoptCam(track);
    // A switch never changes the on and off choice of the call.
    if (!wasOn) {
      track.enabled = false;
      paintSelfCam(false);
    }
  } else {
    await adoptMic(track);
  }
  refreshSelf();
  sendState();
  refreshDevices();
}

// onDevicePicked stores the choice and, in a call, moves the live device.
export function onDevicePicked(kind, id) {
  setChosenDevice(kind, id || '');
  for (const select of devicePickers(kind)) {
    if (select && select.value !== (id || '')) select.value = id || '';
  }
  if (!state.room || state.leaving) return;
  switchDevice(kind, id || '').catch(() => {});
}

// onDeviceChange reacts to a camera or a microphone that came or went. A live
// track that ended is dropped and the call marks that device off.
let devTimer = null;

export function onDeviceChange() {
  if (state.camTrack && state.camTrack.readyState === 'ended') {
    state.camTrack = null;
    if (state.cam) {
      state.cam = false;
      paintSelfCam(false);
      refreshSelf();
      sendState();
    }
  }
  if (state.micTrack && state.micTrack.readyState === 'ended') {
    state.micTrack = null;
    if (state.mic) {
      state.mic = false;
      refreshSelf();
      sendState();
    }
  }
  // Chrome fires several events for one plug, so the list is read once.
  if (devTimer) clearTimeout(devTimer);
  devTimer = setTimeout(() => {
    devTimer = null;
    refreshDevices();
  }, 250);
}

// requestLocal asks for the camera and the microphone on join, both in one
// prompt. A refusal or a missing device never stops the join, it stays off.
export async function requestLocal() {
  const wantMic = state.mic;
  const wantCam = state.cam;
  state.mic = false;
  state.cam = false;
  if (!wantMic && !wantCam) {
    updateButtons();
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    say('this browser offers no camera and no microphone: you joined to watch and listen');
    updateButtons();
    return;
  }

  const missing = [];
  const refused = [];
  const noteErr = (err, list) => {
    if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) refused.push(list);
    else missing.push(list);
  };

  if (wantMic && wantCam) {
    const both = await ask({
      audio: constraintsFor('audio', own.micId),
      video: constraintsFor('video', own.camId),
    });
    if (both.stream) {
      await adoptMic(both.stream.getAudioTracks()[0]);
      await adoptCam(both.stream.getVideoTracks()[0], true);
    } else if (
      both.err &&
      ((both.err as Error).name === 'NotAllowedError' ||
        (both.err as Error).name === 'SecurityError')
    ) {
      // The visitor said no to the prompt; asking again would not prompt.
      refused.push('camera and microphone');
    } else {
      // One of the two may be missing or busy: ask for each alone, so the other
      // starts. A stored device that is unavailable falls back to the system.
      const parts = await Promise.all([askKind('audio', own.micId), askKind('video', own.camId)]);
      const mic = parts[0].stream ? parts[0].stream.getAudioTracks()[0] : null;
      const cam = parts[1].stream ? parts[1].stream.getVideoTracks()[0] : null;
      await adoptMic(mic);
      await adoptCam(cam, true);
      if (!mic) noteErr(parts[0].err, 'microphone');
      if (!cam) noteErr(parts[1].err, 'camera');
    }
  } else if (wantMic) {
    const mic = await askKind('audio', own.micId);
    const track = mic.stream ? mic.stream.getAudioTracks()[0] : null;
    await adoptMic(track);
    if (!track) noteErr(mic.err, 'microphone');
  } else {
    const cam = await askKind('video', own.camId);
    const track = cam.stream ? cam.stream.getVideoTracks()[0] : null;
    await adoptCam(track, true);
    if (!track) noteErr(cam.err, 'camera');
  }

  state.mic = !!state.micTrack;
  state.cam = !!state.camTrack;
  if (refused.length) {
    say(
      `the ${joinWords(refused)} ${refused.length > 1 ? 'were' : 'was'} refused; you joined without ${refused.length > 1 ? 'them' : 'it'}`,
    );
  } else if (missing.length) {
    say(`no ${joinWords(missing)}; you joined without ${missing.length > 1 ? 'them' : 'it'}`);
  }
  // The first permission is what turns the placeholders into real labels.
  refreshDevices();
  refreshSelf();
  // A tab that joins from the background starts quiet as well: the state is the
  // one the tab change would have set, a moment earlier.
  if (document.hidden) setAway(true);
}

// prepareLocal builds the empty local side: output stream, own tile and buttons.
// requestLocal runs right after it and fills in the devices.
export function prepareLocal() {
  // A call starts with no tab mute behind it: the flag belongs to one stay in
  // one room, and a stale one would unmute a guest who joins muted.
  state.micAway = false;
  state.outStream = new MediaStream();
  // The own tile exists without a camera and a microphone too, so the mirror, the
  // name and the mute flags always have a place.
  const self = makeTile(state.name, state.name, true);
  setLocalTile(self);
  self.dataset['state'] = 'connected';
  self.querySelector('.state').textContent = 'you';
  applyFlags(self, state.mic, state.cam, isAdmin(state.self));
  applyMirror();
  updateButtons();
}

// refreshSelf paints the own tile flags and the buttons from the live state.
export function refreshSelf() {
  const self = ownTile();
  applyFlags(self, state.mic, state.cam, isAdmin(state.self));
  // The availability this guest picked, on its own tile and row. It is the same
  // paint the world tick uses, so a room with a map and a room without one say
  // the same word, and the choice survives a reload through the stored byte.
  paintStatusFor(self, '');
  paintRowDeaf(document.querySelector('.plist-row[data-local="yes"]'), state.deaf);
  updateButtons();
  // The notice of a waiting guest names the real state of both devices.
  if (state.waiting) up.devices.paintWaiting();
}

// setDeaf shuts both directions: devices off, guests turned down, no picture
// drawn, and a share ends. Undeafen gives the devices and every volume back.
export function setDeaf(on) {
  // A no-audio area holds the deafen on, and this is the one gate every path
  // goes through — the button, a keyboard shortcut, a script. Lifting it while
  // the guest stands in the area would mean hearing a room the map says is
  // silent, and the next tick would put it back, so the guest would see a button
  // that does nothing. Refusing here is what makes the button honest.
  if (!on && zoneHeld) return;
  if (state.deaf === on) return;
  state.deaf = on;
  if (on) {
    // An enable that is still out on a device prompt may not land on a page
    // that is deafened: the host's answer is the deafen, and the read below
    // skips `disableMic` when the microphone is not on yet.
    own.micGen++;
    own.micBeforeDeaf = state.mic;
    if (state.mic) disableMic(false);
    own.camBeforeDeaf = state.cam;
    if (state.cam) disableCam(false);
    if (state.screen) stopShare();
  } else {
    // Undeafen gives back only what the deafen took. `camBeforeDeaf` is read
    // as the question "was the camera on when the hammer fell", and a camera
    // the guest had switched off before then is not switched on by coming
    // back: the deafen is about sound, and a picture nobody asked for is a
    // camera light nobody asked for either. The same read guards the mic.
    if (own.micBeforeDeaf) enableMic();
    if (own.camBeforeDeaf && state.cam) enableCam();
  }
  paintRemoteVideo();
  for (const peer of state.peers.values()) paintVolume(peer);
  playSfx(on ? 'hammer' : 'timp');
  refreshSelf();
  sendState();
}

// sealOne puts the frame transform on one sender or receiver. It is the only
// install path and never waits for keys; a setter that throws becomes a fault.
function sealOne(peer, side, dir, kind) {
  try {
    side.transform = new RTCRtpScriptTransform(state.worker, {
      // `from` names who sends these frames: the page on send, the peer on receive;
      // the AAD binds it, so a moved or reflected frame can not match.
      pair: pairLabel(peer.id),
      peer: peer.id,
      dir,
      kind,
      from: dir === 'send' ? state.self : peer.id,
    });
  } catch (err) {
    state.workerErrors.push(dir + ' transform: ' + err);
    state.sealFault = 'this browser refused the frame transform, so no media is sent';
    say(state.sealFault);
    return false;
  }
  return true;
}

// liveTrack is the track this page would send for one kind: the camera or the
// microphone from the output stream, or the display track for the screen.
function liveTrack(kind: string) {
  if (kind === 'screen') return (state.screen && state.screen.getVideoTracks()[0]) || null;
  return (state.outStream && state.outStream.getTracks().find((t) => t.kind === kind)) || null;
}

// attach is the one place a track is put on a sender, so the three rules a
// frame has to pass are asked once and no caller can forget them:
//
//   the proof   — nothing is attached to a pair that has not proved the room, so
//                 an unproven peer never gets media, and a prepare held behind
//                 the proof picks its tracks up when the proof lands;
//   the room    — nothing is attached to a pair the waiting room is still
//                 holding, so a guest that has not been let in gets no media;
//   the earshot — every kind, the voice as well as the camera and the screen,
//                 goes only to a guest this page is in a conversation with. A
//                 pair out of earshot is never handed the track at all, so
//                 nothing is encoded, nothing is sealed and nothing crosses the
//                 relay for it. The receiver would still be getting the bytes if
//                 the rule were only a mute, which is what a receiver side gain
//                 is: `remoteGain` silences the playback of a stream the far side
//                 already sent, and a modified client can set it back to 1.
//
// The earshot has a direction. A pair this page opened to *hear* a speaker on a
// podium (`presence.ts` `hearsOnly`) is in the conversation and gives nothing
// back: the audience gains the speaker, and the speaker gains no audience. So the
// picture and the screen are held off that pair exactly as they are held off a
// pair out of earshot, on every path that attaches one — a camera that comes on
// later, a publish, an admission — and not only at the moment the pair was made.
//
// The voice is gated the same way and for the same reason. A gain is a receiver
// side mute, and a modified client sets it back: the only way a pair out of
// earshot carries no voice is the track never reaching its sender. The return
// into earshot re-attaches it in `setRouted`, which does not renegotiate.
//
// The one pair the route closes on this side and the voice still crosses is the
// megaphone: a page standing on a speaker zone is heard by the room and gains no
// listener, so `judge` routes the pair on the audience's page and not on the
// stage's. `reachesVoice` is that outward half, worked out by the same rule on
// the same tick. It opens the microphone and nothing else — no picture, no screen
// — so a talk is heard and still not seen, and the stage still hears nothing back.
//
// `track` set to null takes the track off, which is how a pair that walked out
// of earshot is stopped and how a stopped share leaves the sender.
export function attach(peer, kind: string, track = liveTrack(kind)) {
  if (!peer || !peer.tx) return;
  const tr = peer.tx[kind];
  if (!tr || !tr.sender) return;
  if (track && (peer.sealed === false || peer.waiting)) return;
  if (track && (!peer.pass || !peer.pass.done)) return;
  // The audience's own half: a guest standing in an audience area is listen-only,
  // so its microphone leaves every sender and does not come back until it walks
  // out. The pictures are untouched — this is a talk, not a blindfold.
  if (track && kind === 'audio' && micPlaceHeld) return;
  const out = kind === 'audio' && up.devices.reachesVoice(peer.id);
  if (track && (up.devices.hearsOnly(peer.id) || (!up.devices.isRouted(peer.id) && !out))) return;
  if (track && isAttached(peer, kind, track)) return;
  // Nothing to send, and nothing to take away on a pair that never had it.
  if (!track && !tr.sender.track) return;
  tr.sender.replaceTrack(track).catch(() => {});
  if (track && kind === 'video') capVideoSender(tr.sender);
  // The screen has a ceiling that depends on how many guests share, so the one
  // place a screen track reaches a sender is where it is applied: a pair that
  // walks back into earshot mid-share gets it here, as a new pair does.
  if (kind === 'screen') capScreenSenders();
}

// preparePeer seals one transceiver per kind both ways and attaches the live
// track before the offer leaves. Screen has its own, so a share needs no
// renegotiation.
//
// It is called only on a pair that passed the room proof (handshake.ts
// sealedPassDone, and the description that follows it): nothing here is a
// permission, but a negotiated connection is work the page does, and an
// unproven pair must not make it do that work. A caller that arrives early is
// held, not dropped: the pair is re-prepared at the proof.
export function preparePeer(peer) {
  if (peer.tx) return;
  if (!peer.pass || !peer.pass.done) {
    peer.prepareHeld = true;
    return;
  }
  peer.tx = {};
  peer.sealed = true;
  const used = new Set();
  for (const kind of ['audio', 'video', 'screen']) {
    const media = kind === 'screen' ? 'video' : kind;
    let tr = peer.pc
      .getTransceivers()
      .find((t) => !t.stopped && !used.has(t) && t.receiver.track.kind === media);
    if (!tr) tr = peer.pc.addTransceiver(media, { direction: 'sendrecv' });
    used.add(tr);
    // A transceiver from the remote offer is recvonly until this side says so.
    tr.direction = 'sendrecv';
    peer.tx[kind] = tr;
    const send = sealOne(peer, tr.sender, 'send', kind);
    const recv = sealOne(peer, tr.receiver, 'recv', kind);
    // no transform, no track: a clear frame is worse than a missing one
    if (!send || !recv) {
      peer.sealed = false;
      continue;
    }
    // The proof, the waiting room and the earshot are all in attach.
    attach(peer, kind);
  }
}

// publishTrack hands one new track to every connection that has transceivers; a
// connection that is handshaking picks it up in preparePeer.
function publishTrack(track) {
  if (!track) return;
  for (const peer of state.peers.values()) {
    if (peer.pc) attach(peer, track.kind, track);
  }
}

// isAttached answers whether the sender of that kind already carries this exact
// track. A Firefox sender that is given the track it already holds raises a
// rejected replaceTrack instead of doing nothing, and the picture blink it would
// cause is not wanted anyway, so that call is not made.
//
// The track on the sender is the whole answer, and it has to be: a sender whose
// `encodings` is empty has not negotiated yet but it does not hold a track
// either, and nothing re-attaches one after the description. Reading an empty
// encodings list as "already attached" used to hand that belief to every caller
// and would now silently skip the attach this file relies on — a pair prepared
// while out of earshot and routed a tick later would hold no voice for ever.
function isAttached(peer, kind, track) {
  const tr = peer.tx && peer.tx[kind];
  if (!tr) return true;
  return tr.sender.track === track;
}

// adoptMic makes one microphone track the live input: GTCRN and the gain feed the
// mixer that peers receive. A source can not be repointed, so a switch rebuilds it.
async function adoptMic(track) {
  if (!track) return;
  const prev = state.micTrack;
  state.micTrack = track;
  track.enabled = true;
  if (!state.audioCtx) await buildAudio();
  if (state.audioCtx) {
    if (!state.micSource) {
      state.micSource = state.audioCtx.createMediaStreamSource(new MediaStream([track]));
      await setNoise(state.noiseWanted, state.noiseEngine);
    } else if (prev && prev !== track) {
      disconnectQuietly(state.micSource);
      if (state.micAnalyser) {
        disconnectQuietly(state.micAnalyser);
        state.micAnalyser = null;
      }
      state.micSource = state.audioCtx.createMediaStreamSource(new MediaStream([track]));
      await setNoise(state.denoiseOn, state.denoiseEngine);
    }
  }
  startMeter();
  const out = state.mixer && state.mixer.stream.getAudioTracks()[0];
  if (out && state.outStream && !state.outStream.getAudioTracks().includes(out)) {
    state.outStream.addTrack(out);
  }
  publishTrack(out);
  if (prev && prev !== track) stopQuietly(prev);
}

// dropMic takes the live microphone off the page and stops it, so the device
// light goes out. `disableMic` uses it for the guest's mute and for a track an
// enable brought in after the mute.
function dropMic() {
  const track = state.micTrack;
  state.micTrack = null;
  const stream = state.outStream;
  const outs = stream && typeof stream.getAudioTracks === 'function' ? stream.getAudioTracks() : [];
  for (const out of outs) {
    if (out !== track) stream.removeTrack(out);
  }
  if (track) stopQuietly(track);
  if (state.micGain) state.micGain.gain.value = 0;
}

// setVideoTrack reuses the stream when the same track is attached, so a repaint
// does not restart the element.
function setVideoTrack(video, track) {
  const stream = video.srcObject;
  if (
    !stream ||
    typeof stream.getVideoTracks !== 'function' ||
    stream.getVideoTracks()[0] !== track
  ) {
    video.srcObject = new MediaStream([track]);
  }
}

// camSource is the own preview picture: the frozen still while the freeze is on,
// else the one camera picture an effect allows (lookCamera answers the drawn
// track under an effect, the camera otherwise, and nothing when the drawing has
// not painted yet). The raw camera is never a fallback under an effect, not
// even in the preview.
export function camSource() {
  if (state.freeze && lookOwn.freezeTrack && lookOwn.freezeTrack.readyState === 'live')
    return lookOwn.freezeTrack;
  return lookCamera();
}

// paintSelfCam paints the local preview. A disabled track gives black frames, so
// the element is emptied and the tile leaves the playing state for the name.
export function paintSelfCam(on) {
  const self = ownTile();
  if (!self) return;
  const video = self.querySelector('video');
  const track = camSource();
  if (on && track) {
    setVideoTrack(video, track);
    self.classList.add('playing');
    video.play().catch(() => {});
  } else {
    self.classList.remove('playing');
    detachMedia(video);
  }
  up.devices.stageLayoutSoon();
}

// paintPeerVideo shows or hides one guest picture. A deafened guest draws none,
// and a muted track takes it down too, though its last frame would stay.
export function paintPeerVideo(peer) {
  const video = peer.tile && peer.tile.querySelector('video');
  if (!video) return;
  const track = peer.videoTrack;
  // The picture is drawn for a guest in the conversation and for nobody else:
  // the presence line names every guest this page draws.
  const live =
    track &&
    track.readyState === 'live' &&
    !track.muted &&
    peer.cam !== false &&
    up.devices.isRouted(peer.id);
  if (!state.deaf && live) {
    setVideoTrack(video, track);
    peer.tile.classList.add('playing');
    video.play().catch(() => {});
  } else {
    dropPeerCamera(peer);
  }
  up.devices.stageLayoutSoon();
}

// dropPeerCamera empties the element and lets the tile fall back to its name. The
// receiver track stays, so the same picture comes back with the camera.
export function dropPeerCamera(peer) {
  const video = peer.tile && peer.tile.querySelector('video');
  if (!video) return;
  peer.tile.classList.remove('playing');
  detachMedia(video);
}

// paintRemoteVideo applies the deaf state to every guest in the room.
function paintRemoteVideo() {
  for (const peer of state.peers.values()) {
    paintPeerVideo(peer);
    paintPeerScreen(peer);
  }
}

// makeScreenTile builds the second picture of a guest on its first screen track.
// It has no row of its own, and the node stays for the pair so a share reuses it.
function makeScreenTile(peer) {
  if (peer.screenTile) return peer.screenTile;
  peer.screenTile = makeTile(peer.id, `${peer.name}, screen`, false, true);
  peer.screenTile.dataset.peer = peer.id;
  // A new frame size lays the stage out again.
  peer.screenTile.querySelector('video').addEventListener('resize', () => layoutStage());
  // The camera flag stays out: this tile is the screen, not the face.
  applyFlags(peer.screenTile, peer.mic, true, isAdmin(peer.id));
  return peer.screenTile;
}

// paintPeerScreen shows or hides one guest screen. The tile is built on the first
// live track, so no empty second tile stands in the stage.
export function paintPeerScreen(peer) {
  const track = peer.screenTrack;
  if (!track) return;
  if (
    !state.deaf &&
    up.devices.isRouted(peer.id) &&
    peer.screenShared !== false &&
    track.readyState === 'live' &&
    !track.muted
  ) {
    const tile = makeScreenTile(peer);
    const video = tile.querySelector('video');
    setVideoTrack(video, track);
    tile.classList.add('playing');
    video.play().catch(() => {});
  } else if (peer.screenTile) {
    const video = peer.screenTile.querySelector('video');
    peer.screenTile.classList.remove('playing');
    detachMedia(video);
  }
  up.devices.stageLayoutSoon();
}

// dropPeerScreen removes the tile and its frozen last frame. The receiver track
// stays for the pair, so the next share reuses it.
export function dropPeerScreen(peer) {
  if (!peer.screenTile) return;
  const video = peer.screenTile.querySelector('video');
  peer.screenTile.classList.remove('playing');
  detachMedia(video);
  peer.screenTile.remove();
  peer.screenTile = null;
  up.devices.stageLayoutSoon();
}

// clearFreeze drops the frozen still and unticks its switch, so the live camera
// comes back with no stale picture in front of it. It answers whether there was
// a freeze to end, which is when the senders need the live picture back: a
// frozen track that is stopped would otherwise sit on them.
function clearFreeze() {
  if (!state.freeze) return false;
  if (lookOwn.freezeTrack) stopQuietly(lookOwn.freezeTrack);
  state.freeze = false;
  lookOwn.freezeTrack = null;
  lookOwn.freezeCanvas = null;
  const box = $('freeze');
  if (box) box.checked = false;
  return true;
}

// adoptCam makes one camera track the live video. The picture goes to the camera
// sender, never the share, and a switch needs no renegotiation.
//
// Under an effect the new camera is not the picture that reaches a sender, not
// even for one tick. `lookRestart` below drops the old pipeline (it was drawing
// from the camera that just went away) and starts a new one, and that new
// pipeline publishes the drawn track, or nothing until it has painted a frame.
// So the sender is given nothing here and the old output track is left on it:
// with no earshot engine at all (a call room, a page that never loaded a map,
// a test that never routed the pair) nothing else would ever take the raw
// camera back off a sender that `publishTrack` had just been handed.
//
// The camera may be turned off while an adopt waits on a prompt
// (`switchDevice`, `openInput`). `disableCam` moves `own.camGen`. A track that
// was asked for before that change is not the guest's choice any more: it never
// lands, and the browser's track is stopped before it can be drawn or sent.
export async function adoptCam(track, want = false) {
  if (!track) return;
  const gen = own.camGen;
  // One turn, so a caller that turns the camera off in the same tick wins.
  await new Promise((resolve) => setTimeout(resolve, 0));
  // A track asked for before a disable is not the guest's choice any more.
  //
  // The second half of this test used to read `!state.cam` alone, and
  // `requestLocal` clears `state.cam` before it asks for the device (it must:
  // the join is not held open by a prompt). So the track the boot asked for
  // arrived with `state.cam` false and was stopped on the spot — the camera
  // turned itself off on every join that wanted it. `want` is the caller
  // saying "this track IS the choice", which is the one thing requestLocal
  // knows and the flag does not.
  if (gen !== own.camGen || (!want && !state.camTrack && !state.cam)) {
    stopQuietly(track);
    return;
  }
  const prev = state.camTrack;
  own.prevCam = prev;
  state.camTrack = track;
  // A new camera hands the live picture back: the frozen frame is stale.
  const wasFrozen = clearFreeze();
  track.contentHint = 'motion';
  track.enabled = true;
  paintSelfCam(true);
  if (state.outStream) {
    const drawn = lookOn();
    // The output stream and the camera senders carry the drawn picture while
    // an effect is on, so neither is handed the raw camera here. The old drawn
    // track stays until the new pipeline publishes its own (a sender that has
    // nothing stays with nothing), and `attach` keeps the preview off the raw
    // camera on its own (`camSource`).
    if (!drawn) {
      for (const old of state.outStream.getVideoTracks()) {
        if (old !== track) state.outStream.removeTrack(old);
      }
      if (!state.outStream.getVideoTracks().includes(track)) state.outStream.addTrack(track);
      publishTrack(track);
    } else if (wasFrozen) {
      // The still this track replaced is stopped, so the live picture has to
      // replace it on the senders; `lookCamera` keeps the raw camera off them
      // while an effect is on (null then, until the drawing has painted).
      await up.look.publish(lookCamera());
    }
    // A look or a mask follows the camera it was drawn from.
    await lookRestart();
  }
  if (prev && prev !== track) stopQuietly(prev);
  applyMirror();
}

// openInput asks for one input and adopts the track, so both buttons share one
// path. It answers false when nothing opened; the reason is already on screen.
async function openInput(kind, want = false) {
  const got = await askKind(kind, kind === 'video' ? own.camId : own.micId);
  const track = got.stream ? got.stream.getTracks()[0] : null;
  if (!track) {
    say(
      got.err && (got.err as Error).name === 'NotAllowedError'
        ? `the ${DEVICE_NOUN[kind]} was refused`
        : `the ${DEVICE_NOUN[kind]} is not available`,
    );
    return false;
  }
  await (kind === 'video' ? adoptCam(track, want) : adoptMic(track));
  refreshDevices();
  return true;
}

// The audience's place rule lives in `devices.ts` because the microphone is the
// one path it touches. `micPlaceHeld` is the place's answer, never the guest's:
// it is set and read here, and it is what `attach` refuses the voice for.
const AUDIENCE_NOTICE = 'microphone off while you stand in the audience: this area listens';
let micPlaceHeld = false;
let micPlaceWasOn = false;

export async function enableMic(away = false) {
  if (!sealingAvailable()) {
    // No transform, no frame: the microphone stays off and says why.
    say('this browser cannot seal media frames, so the microphone stays off');
    return;
  }
  // The place the guest stands in outranks the button: an audience area is
  // listen-only, so a press inside it says why and leaves the microphone off
  // rather than turning it on for the rest of one tick.
  if (micPlaceHeld) {
    say(AUDIENCE_NOTICE);
    return;
  }
  // An enable that waits on a device prompt is not the guest's choice any more
  // when a mute lands while it waits: a host mute, the guest's own button, a
  // deafen, a tab hide or an audience area. `openInput` hands the track to the
  // page on its way back, so the generation is read before the request goes out.
  const gen = own.micGen;
  if (!state.micTrack && !(await openInput('audio'))) return;
  if (gen !== own.micGen) {
    // The mute landed on a page with no microphone, so the track the prompt
    // just opened is not on the page's account: take it off and stop it.
    dropMic();
    return;
  }
  state.mic = true;
  // A tab coming back is not the guest unmuting: no cue, and the stored choice
  // is the one they left, not the one the tab gave back. Any other unmute ends a
  // tab mute, so the flag never waits for a return that has already happened.
  if (!away) {
    state.micAway = false;
    store('mic', 1);
    playSfx('unmuted');
  }
  if (state.micGain) state.micGain.gain.value = 1;
  if (state.micTrack) state.micTrack.enabled = true;
  updateButtons();
  sendState();
}

// disableMic mutes the microphone. A mute the guest chose is remembered, a mute
// the host forced is not, or the guest joins muted for ever after one request.
export function disableMic(persist = true, away = false) {
  // The tab mute is undone by setAway, and any other mute cancels that restore.
  state.micAway = state.micAway && away;
  if (!away) playSfx('muted');
  // An enable that is still out on a device prompt is answered by this line: it
  // may not land after the mute, and the track it opens is stopped below.
  own.micGen++;
  state.mic = false;
  if (persist) store('mic', 0);
  // A mute stops the live track as well as the gain: a disabled track keeps the
  // device open and its light on. An enable that opened the device while this
  // page was muted hands the track to the page before it reads the generation,
  // so the track is taken off here and the enable stops at its check.
  dropMic();
  updateButtons();
  sendState();
}

// setMicPlace holds the microphone off while the guest stands in an audience
// area of the map, and gives it back the moment it walks out.
//
// It is not a mute. `disableMic` is the guest's own choice and a choice is
// remembered, so a zone that is a *place* must not use it: a guest who walked
// across an audience rectangle would join the next call muted for ever. So this
// path never stores anything, it keeps its own flag beside the choice, and it
// remembers whether the microphone was live when the guest stepped in. A guest
// that walks in muted stays muted on the way out; a guest that had the
// microphone on gets it back on the tick it leaves, and a guest that pressed the
// button while inside has made a choice the place may not overrule, so leaving
// does not turn the microphone on behind their back.
//
// The track is not merely silenced: `attach` reads `micPlaceHeld` and refuses
// the microphone on every sender while it is set, so nothing is encoded, sealed
// or relayed for the audience, and the receivers have no audio to drop. It is
// the same gate the earshot is, one sentence further up the same function.
export function setMicPlace(inArea: boolean) {
  if (inArea) {
    const first = !micPlaceHeld;
    if (first) {
      micPlaceHeld = true;
      micPlaceWasOn = !!state.mic;
      // An enable that is still out on a device prompt may not land in the
      // audience area either.
      own.micGen++;
      $('mic-btn').title = AUDIENCE_NOTICE;
      say(AUDIENCE_NOTICE);
    }
    // The first tick takes the voice off the senders, and a later one undoes a
    // press the guest made in the meantime; a tick that finds both already right
    // costs one comparison and nothing else.
    if (!state.mic && !first) return;
    if (state.mic) disableMic(false);
    for (const peer of state.peers.values()) attach(peer, 'audio', null);
    return;
  }
  if (!micPlaceHeld) return;
  micPlaceHeld = false;
  if (state.notice === AUDIENCE_NOTICE) say('');
  $('mic-btn').title = state.micAway ? 'microphone off while the tab is hidden' : '';
  // Only a guest that was speaking before it stepped in is given the
  // microphone back, and only if it still has a live device to give it to.
  if (micPlaceWasOn && !state.mic) enableMic(true);
  micPlaceWasOn = false;
  for (const peer of state.peers.values()) attach(peer, 'audio');
}

// setQuietPlace is the no-audio zone: while the guest stands in one it is
// deafened, by the same deafen the button uses.
//
// It is the SAME state, not a second one beside it, because the guest only ever
// sees one answer to "am I hearing this room?" — and two flags meant the button
// could say one thing while the ears did another.
//
// Entering deafens and remembers whether the guest was already deaf, so leaving
// gives back exactly what was there: a guest who was deaf before the zone stays
// deaf after it, and a guest who was not is undeafened. The memory is the zone's
// own (`zoneDeafWas`), cleared the moment the zone is left, so it cannot outlive
// the stay and turn a later deafen into an undeafen.
let zoneDeafWas = false;

export function setQuietPlace(inPlace: boolean) {
  if (inPlace === zoneHeld) return;
  zoneHeld = inPlace;
  state.quietHeld = inPlace;
  // The button is painted from `updateButtons`, which reads `state.quietHeld`,
  // so it is repainted here: entering or leaving the area is the only thing that
  // changes whether the deafen can be lifted.
  updateButtons();
  if (inPlace) {
    // Read before the deafen, because `setDeaf` is what the memory is about.
    zoneDeafWas = !!state.deaf;
    if (!state.deaf) setDeaf(true);
    return;
  }
  // Leaving gives back the prior state and never more: a guest who walked in
  // deaf stays deaf, and only the deafen this place made is lifted.
  if (!zoneDeafWas && state.deaf) setDeaf(false);
  zoneDeafWas = false;
}

// micPlaceBlocked answers whether a place is holding the microphone off, so a
// caller can say why instead of turning it on and being turned off again on the
// next tick.
export function micPlaceBlocked(): boolean {
  return micPlaceHeld;
}

// setAway mutes the microphone while the tab is out of front and gives the prior
// state back on the return: a hidden tab is not a listener, and the room would
// hear the desk. The device stays open and the button says off, so the page
// never claims to be heard while it sends silence. A guest who muted by hand is
// silent already, so nothing is unmuted behind their back.
export function setAway(hidden) {
  // Outside a call there is nothing to mute and no return would undo a flag set
  // here, so a flag can not be carried into the next room.
  const inCall = !!state.room && !state.leaving;
  if (!inCall) state.micAway = false;
  else if (hidden && state.muteOnHidden) {
    // A tab that goes to the back is a mute for a prompt that is still open:
    // the enable below the button may not land after it.
    own.micGen++;
    if (state.mic) {
      state.micAway = true;
      disableMic(false, true);
    }
  } else if (!hidden && state.micAway) {
    state.micAway = false;
    if (state.micTrack && state.micTrack.readyState === 'live') enableMic(true);
  }
  // The button carries the reason, so the word off is not read as a fault.
  $('mic-btn').title = state.micAway ? 'microphone off while the tab is hidden' : '';
}

export async function enableCam() {
  if (!sealingAvailable()) {
    say('this browser cannot seal media frames, so the camera stays off');
    return;
  }
  // The same rule as `enableMic`: a camera request parks on a prompt, and a
  // mute that lands while it waits is newer than this press. `disableCam`
  // moves `own.camGen`, so a press that comes back after it opens nothing.
  const gen = own.camGen;
  if (!state.camTrack && !(await openInput('video', true))) return;
  if (gen !== own.camGen) return;
  state.cam = true;
  store('cam', 1);
  if (state.camTrack) state.camTrack.enabled = true;
  paintSelfCam(true);
  updateButtons();
  sendState();
}

export function disableCam(persist = true) {
  state.cam = false;
  // An adopt that is still out on a prompt is answered by this line.
  own.camGen++;
  if (persist) store('cam', 0);
  // A disabled track keeps the device open and its light on. Stop and drop it;
  // enableCam asks again and adoptCam hands the new track to the sender.
  const track = state.camTrack;
  state.camTrack = null;
  // The pipeline is torn down BEFORE the device is stopped, and that order is
  // the whole of this function. `lookStop` and the sender teardown read
  // `state.camTrack` to find what to detach; stopping the track first leaves the
  // canvas pipeline drawing from a stopped source, and the next `openInput`
  // hands `adoptCam` a track while that stale pipeline is still the object the
  // senders hold. That is the camera whose button says on, whose light comes on
  // and goes straight back off, and which never reaches a peer: the track is
  // live for a moment, the old drawing replaces it, and nothing re-publishes.
  clearFreeze();
  lookStop();
  if (track) stopQuietly(track);
  paintSelfCam(false);
  updateButtons();
  sendState();
}

// buildAudio wires mic -> GTCRN -> gain -> mixer, and the mixer track is what the
// peers receive. The mixer exists without a microphone so screen audio fits later.
async function buildAudio() {
  state.audioCtx = newAudioCtx({ sampleRate: 48000, latencyHint: 'interactive' });
  if (!state.audioCtx) return;
  state.mixer = state.audioCtx.createMediaStreamDestination();
  state.micGain = state.audioCtx.createGain();
  state.micGain.connect(state.mixer);
  if (state.micTrack && !state.micSource) {
    state.micSource = state.audioCtx.createMediaStreamSource(new MediaStream([state.micTrack]));
    await setNoise(state.noiseWanted, state.noiseEngine);
  }
  startMeter();
  resumeAudio();
}

// startMeter taps the microphone before the gain on a second branch, so the stats
// show a live device while the local mute is on. speakTick reads that tap.
function startMeter() {
  if (!state.audioCtx || !state.micSource || state.micAnalyser) return;
  state.micAnalyser = state.audioCtx.createAnalyser();
  state.micAnalyser.fftSize = SPEAK_FFT;
  state.micSource.connect(state.micAnalyser);
}
