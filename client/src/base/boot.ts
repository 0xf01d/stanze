/*
 The one function that wires the page and runs.
*/

import { LOOKS, PERF, QUALITY, ROOM_RE } from '../state/config.js';
import { counters } from '../state/metrics.js';
import { $ } from '../state/dom.js';
import { paintBuildTag } from '../state/buildtag.js';
import { own as backdropOwn } from '../video/backdrop.js';
import { own as devicesOwn } from '../audio/devices.js';
import { own as handshakeOwn } from '../p2p/handshake.js';
import { own as identityOwn } from '../state/identity.js';
import { own as lookOwn } from '../video/look.js';
import { own as mediaOwn } from '../audio/media.js';
import { own as statsOwn } from '../ui/stats.js';
import { own as statusOwn } from '../state/status.js';
import { state } from '../state/state.js';
import { clamp, isAdmin, newRoomID, say } from '../state/util.js';
import { insideOf, rootFingerprint, setRoot } from '../p2p/gate.js';
import { adoptRoot, ensureIdentity } from '../state/identity.js';
import { load, store } from '../state/prefs.js';
import {
  menuClose,
  normalizeRoom,
  roomFromLink,
  roomLink,
  suggestRoom,
  wireMenuBar,
  wirePicks,
  wireSubmenus,
} from '../ui/menu.js';
import {
  cornerDropAt,
  layoutStage,
  ownTile,
  pairStage,
  paintStatusFor,
  setSpotlight,
  tileId,
  wirePipDrag,
} from '../video/tiles.js';
import { purgeNamedVolume } from '../state/volume.js';
import { closeMenus } from '../room/host.js';
import { paintPerf, setPerf } from '../audio/media.js';
import {
  adoptCam,
  camSource,
  devicePickers,
  disableCam,
  disableMic,
  enableCam,
  enableMic,
  onDeviceChange,
  onDevicePicked,
  paintDeviceMenu,
  refreshDevices,
  setAway,
  setDeaf,
} from '../audio/devices.js';
import { ensurePlayback, paintFilterNote, setNoise } from '../audio/audio.js';
import { applyMirror, sendState, setHand, updateButtons } from '../ui/flags.js';
import {
  lookFrame,
  lookHold,
  lookInit,
  lookOn,
  lookRestart,
  lookTrack,
  maskBoxes,
  maskSet,
  setFreeze,
} from '../video/look.js';
import { screenCeiling, startShare, stopShare } from '../audio/screen.js';
import { backdropSet } from '../video/backdrop.js';
import { enterRoom, leave, roomModeFor, roomsBeen } from '../room/room.js';
import { fileOffer } from '../room/files.js';
import { setSounds, startLost, stopLost } from '../state/sfx.js';
import { setStatsOpen, startStats, statsOpen, stopStats, updateStats } from '../ui/stats.js';
import { win } from '../state/sealed.js';
import {
  deviceNote,
  deviceWord,
  pinPeer,
  pinState,
  renamePin,
  resetDevice,
  storageAudit,
  verifiedPeers,
} from '../state/identity.js';
import { paintGate, passBudgetLoad, setGate } from '../p2p/handshake.js';
import { pqSelfTest, preloadSealed } from '../p2p/wasm.js';
import { asrStats, initAsr } from '../audio/asr.js';
import { initLobbyWindow } from '../ui/lobby.js';
import { renameSelf, sendSealedChat, setWaitingRoom } from '../p2p/gate.js';
import { sealedSend } from '../state/sealed.js';
import {
  sideLeave,
  sideMembers,
  sideOn,
  sideOpen,
  sideOwner,
  sideSend,
  sideSetSealer,
  sideWire,
} from '../ui/whisper.js';
import { runLab } from '../lab.js';
import { water } from '../audio/water.js';
import { wirePage } from './wire.js';
import { applyImmersive, phoneQuery, setChrome } from '../ui/phone.js';
import { isWorld, worldAvatar, worldHook } from '../room/roomworld.js';
import { ROOM_MODE_DEFAULT, requestRoomMode, roomMode } from '../room/roommode.js';
import { isRouted, setStatus, statusRestore } from '../room/presence.js';
import {
  statusAwake,
  statusIdleStart,
  statusLive,
  statusNow,
  statusOf,
  statusWire,
} from '../state/status.js';

import {
  MOVE_AXES,
  MOVE_DEFAULT,
  MOVE_ARROWS,
  formatMoveKeys,
  legalMoveKey,
  moveKeys,
  moveLabel,
  normalizeMoveKey,
  setAvatar,
  setMoveKeys,
} from '../room/world.js';

// window.e2eApp is the hook the browser test drives; a person never needs it.
// It exposes the counters of a sealed call from the one client.
win().e2eApp = {
  // The proximity lines in the room log are off for a person; the browser test
  // turns them on here to read why a neighbour is heard or not.
  presenceDebug: false,
  get state() {
    return state;
  },
  get asrStats() {
    return {
      engine: asrStats.engine,
      ready: asrStats.ready,
      initMs: asrStats.initMs,
      segments: asrStats.segments.slice(),
    };
  },
  peers: () =>
    [...state.peers.values()].map((p) => ({
      id: p.id,
      name: p.name,
      sas: p.sas || '',
      fp: p.fp || '',
      pin: pinState(p),
      proven: !!p.proven,
      confirmed: !!p.confirmed,
      ready: p.tile ? p.tile.dataset.e2e || p.ready : p.ready,
      pc: p.pc ? p.pc.connectionState : 'none',
      dc: p.dc ? p.dc.readyState : 'none',
      videoW: p.video ? p.video.videoWidth : 0,
      videoT: p.video ? p.video.currentTime : 0,
      video: p.video,
    })),
  // peerGains is the output level of every pair this page plays, so a test can
  // see that a guest out of the conversation is actually silent and not only
  // absent from a line.
  peerGains: () =>
    [...state.peers.values()].map((p) => ({
      id: p.id,
      gain: p.gain ? Math.round(p.gain.gain.value * 1000) / 1000 : p.audioEl ? p.audioEl.volume : 0,
      routed: isRouted(p.id),
    })),
  identity: () =>
    state.idKey
      ? {
          kind: state.idKey.kind,
          fp: state.idKey.fp,
          device: identityOwn.device,
          note: deviceNote(),
          // The same fact in the few words the stats panel prints: a browser
          // that keeps the key for the page only has to say so next to the
          // fingerprint it will not have after a reload.
          word: deviceWord(),
          sid: state.sid,
        }
      : null,
  pins: () => [...identityOwn.pins.values()].map((r) => ({ label: r.label, fp: r.fp })),
  revoked: () => [...identityOwn.revoked.values()].map((r) => ({ label: r.label, fp: r.fp })),
  pin: (peerId, label) => {
    const peer = state.peers.get(peerId);
    return peer ? pinPeer(peer, label) : 'no peer';
  },
  resetDevice: (peerId, label) => {
    const peer = state.peers.get(peerId);
    return peer ? resetDevice(peer, label) : 'no peer';
  },
  // screens is the share state of this page: how many shares the stage holds,
  // whether this page is sharing, what ceiling its own share is allowed, and
  // what each pair's screen sender actually carries. A browser test reads the
  // ceiling from the state the code works from, not from a bitrate it guesses.
  screens: () => ({
    count:
      (state.screenTile ? 1 : 0) +
      [...state.peers.values()].filter((peer) => peer.screenTile).length,
    share: !!state.screen,
    ceiling: screenCeiling(),
    capped: [...state.peers.values()].map((peer) => {
      const tr = peer.tx && peer.tx.screen;
      if (!tr || !tr.sender) return 0;
      try {
        const enc = tr.sender.getParameters().encodings;
        return enc && enc[0] ? enc[0].maxBitrate || 0 : 0;
      } catch {
        return 0;
      }
    }),
  }),
  rename: (peerId, label) => {
    const peer = state.peers.get(peerId);
    return peer ? renamePin(peer, label) : 'no peer';
  },
  storageAudit,
  // The passphrase attempt budget of this room, and the number of pairs the
  // budget closed. It is what a browser test reads to see that a reload resumed
  // the budget instead of resetting it; the counter itself never leaves the
  // page otherwise.
  passBudget: () => ({ tries: handshakeOwn.passTries, refusals: state.passRefusals }),
  passBudgetLoad: (id: string) => passBudgetLoad(id),
  pinCount: () => ({ verified: verifiedPeers(), total: state.peers.size }),
  pinState: (peerId) => {
    const peer = state.peers.get(peerId);
    return peer ? pinState(peer) : 'no peer';
  },
  counters: () => ({
    encryptFrames: counters.encryptFrames,
    decryptFrames: counters.decryptFrames,
    chatSent: counters.chatSent,
    chatRecv: counters.chatRecv,
    sideSent: counters.sideSent,
    sideRecv: counters.sideRecv,
    oversizeFrames: counters.oversizeFrames,
    fileOffers: counters.fileOffers,
    fileRecv: counters.fileRecv,
    fileChunksSent: counters.fileChunksSent,
    fileChunksRecv: counters.fileChunksRecv,
    fileRefused: counters.fileRefused,
    fileCancelled: counters.fileCancelled,
    replayDrops: counters.replayDrops,
    seqGaps: counters.seqGaps,
    confirmFailures: counters.confirmFailures,
    identityFailures: counters.identityFailures,
    workerErrors: state.workerErrors,
    wireFrames: counters.wireFrames,
    wireLeaks: state.wireLeaks,
    clearSignaling: counters.clearSignaling,
    samples: state.samples,
  }),
  selfTest: pqSelfTest,
  lab: runLab,
  // sealedSize sends one sealed frame of a chosen text size to the first pair
  // and answers what happened: the byte length the relay would see, whether it
  // went, and the pair's counters before and after. A test uses it to prove the
  // page refuses an over-large frame itself instead of spending a sequence
  // number on one the relay is bound to drop.
  sealedSize: (bytes: number) => {
    const peer = [...state.peers.values()].find((one) => one.keys);
    if (!peer) return { error: 'no proved pair' };
    if (counters.oversizeFrames === undefined) counters.oversizeFrames = 0;
    const before = {
      seqOut: peer.seqOut,
      oversize: counters.oversizeFrames,
      sent: counters.wireFrames,
    };
    const text = 'x'.repeat(clamp(bytes, 1, 400 * 1024));
    sealedSend(peer, { k: 'asr', n: 'c', x: text });
    return {
      bytes: text.length,
      refused: counters.oversizeFrames > before.oversize,
      seqOut: peer.seqOut,
      seqBefore: before.seqOut,
    };
  },
  // The whisper: what this page is in, what its panel holds, and the two
  // actions a browser test drives. A person uses the menu and the panel.
  side: () => ({
    on: sideOn(),
    owner: sideOwner(),
    members: sideMembers(),
    note: (document.getElementById('side-empty') || {}).textContent || '',
    lines: [...document.querySelectorAll('#side-log li')].map((li) => li.textContent),
    shown: !!(document.getElementById('side-panel') || {}).hidden === false,
  }),
  sideOpen: (ids: string[]) => sideOpen(ids),
  sideSay: (text: string) => {
    const box = document.getElementById('side-text') as HTMLInputElement | null;
    if (box) box.value = text;
    sideSend();
  },
  sideLeave,
  // The availability word: what this page says about itself, what it picked, and
  // what it reads off each peer, so a browser test can prove the word crosses the
  // pair. `live` is the word with the idle guess applied and `mine` the one the
  // guest picked; `idle` is the window the guess waits, and `setIdle` shortens it
  // so a test does not have to stand still for five minutes.
  status: () => ({
    mine: statusNow(),
    live: statusLive(),
    idle: statusOwn.idleMs,
    awake: statusAwake(),
    peers: [...state.peers.values()].map((p) => ({ id: p.id, name: p.name, status: statusOf(p) })),
    pick: $('status-pick') ? $('status-pick').value : '',
    own: (() => {
      const tile = ownTile();
      const chip = tile && tile.querySelector('.status-word');
      return { tile: tile ? tile.dataset.status || '' : '', chip: chip ? chip.textContent : '' };
    })(),
  }),
  setStatus: (word: string) => {
    setStatus(word);
  },
  // setIdle shortens the idle window and re-arms the clock, which is the one way
  // a browser test can see a five-minute wait without waiting five minutes.
  setIdle: (ms: number) => {
    statusOwn.idleMs = Math.max(0, Number(ms) || 0);
    statusIdleStart();
  },
  // The world of the room: the drawn map, the avatars, and a walk with the
  // same rule a key press follows.
  world: worldHook(),
  // The kind of room this page is in, as the room decided it, plus the default
  // the mode falls back to. A test reads `roomMode()` and checks two guests of
  // one room agree; it never sets it, because a visitor cannot.
  roomMode: () => ({ mode: roomMode(), byDefault: ROOM_MODE_DEFAULT }),
  // The link this room hands out, built by the one builder the copy button uses:
  // the fragment carries the room's own kind, so a test's second page lands in
  // the app the first one is in instead of the default. It reads the room and
  // never a pick, so it cannot ask for one kind and sit in another.
  roomLink: () => roomLink(state.room),
  // e2eInside is this page's own seat off the server's record, as `applySeat`
  // left it: true when the room has let this page in. A test that fills the chat
  // box reads it first, because a guest the waiting room holds has no chat.
  e2eInside: () => insideOf(state.self),
  // The drawn camera is reported by the track each camera sender carries, plus
  // the frame probe, so a test can see what a hidden tab paints and sends
  // without reading a picture.
  effects: () => ({
    look: lookOwn.look,
    masks: lookOwn.masks.slice(),
    mask: lookOwn.masks.join('+') || 'none',
    backdrop: state.backdrop,
    backdropState: backdropOwn.backdropState,
    meshState: lookOwn.meshState,
    maskPlace: lookOwn.maskPlace,
    maskNote: (document.getElementById('mask-note') || {}).textContent || '',
    on: lookOn(),
    drawn: !!lookTrack(),
    // The frame probe: how many frames the clock has painted and the
    // fingerprint of the last one, so a test can see a hidden tab still paint
    // (or hold its last masked frame) without reading a picture.
    frame: lookFrame(),
    loop: !!(state.lookPipe && state.lookPipe.clock),
    swaps: lookOwn.lookSwaps,
    cam: state.camTrack ? state.camTrack.readyState : 'none',
    // The exact track the device code holds for the picture, and the camera it
    // replaced: a switch hands `state.camTrack` over right away, so a sender
    // that was allowed to keep the old picture while an effect restarts is not
    // `state.camTrack` any more and would read "other" without this.
    live: camSource(),
    prevCam: devicesOwn.prevCam,
    // Each camera sender, read against every track this page knows: the raw
    // camera the senders are held to now and the one it replaced, and the drawn
    // track that was last handed out as well as the one being drawn now. A
    // track that matches none of them is "other", which is a failure and never
    // a pass: a test that only asks "not the camera" would let a stale raw
    // track through.
    senders: [...state.peers.values()].map((peer) => {
      const tr = peer.tx && peer.tx.video;
      const track = tr && tr.sender ? tr.sender.track : null;
      if (!track) return 'none';
      if (track === state.camTrack) return 'camera';
      if (track === state.lookOut) return 'drawn';
      if (track === devicesOwn.prevCam) return 'camera';
      if (track === lookOwn.lastDrawn) return 'drawn';
      return 'other';
    }),
    senderSizes: [...state.peers.values()].map((peer) => {
      const tr = peer.tx && peer.tx.video;
      const track = tr && tr.sender ? tr.sender.track : null;
      const s = track && track.getSettings ? track.getSettings() : {};
      return track ? [s.width || 0, s.height || 0] : null;
    }),
  }),
  // wire is what this page is actually sending each pair, per kind: the track
  // on the sender, or 'none' when the sender holds no track. A guest out of
  // earshot must read 'none' for the picture, because that is the difference
  // between drawing no frame and sending none.
  wire: () =>
    [...state.peers.values()].map((peer) => {
      const tx = peer.tx || {};
      const track = (kind: string) => {
        const tr = tx[kind];
        return tr && tr.sender && tr.sender.track ? tr.sender.track.readyState : 'none';
      };
      return { id: peer.id, video: track('video'), screen: track('screen'), audio: track('audio') };
    }),
  // leave is the leave button's own path, so a test can take a guest out of
  // the room and bring it back without the two armed clicks.
  leave: () => leave(''),
  // switchCam hands one camera track in on the device path, as a pick does: a
  // browser test's second camera is a track it opened itself.
  switchCam: (track) => {
    state.cam = true;
    return adoptCam(track);
  },
  setFreeze: (on) => setFreeze(on),
  setLook: (name) => {
    lookOwn.look = Object.prototype.hasOwnProperty.call(LOOKS, name) ? name : 'none';
    store('look', lookOwn.look);
    const pick = $('look-filter');
    if (pick) pick.value = lookOwn.look;
    return lookRestart();
  },
  setBackdrop: (name) => {
    backdropSet(name);
    store('backdrop', state.backdrop);
    const pick = $('backdrop-pick');
    if (pick) pick.value = state.backdrop;
    return lookRestart();
  },
  setLookGrace: async (ms) => {
    lookOwn.lookGraceMs = Math.max(0, Number(ms) || 0);
    lookOwn.lookGrace = 0;
    // While an effect is on there is nothing to restart: the new grace is read
    // when the last one goes off.
    if (!lookOn()) await lookRestart();
  },
  setMask: (names) => {
    lookOwn.masks = maskSet(names);
    store('mask', lookOwn.masks.join('+'));
    for (const box of maskBoxes()) box.checked = lookOwn.masks.includes(box.dataset['mask']);
    return lookRestart();
  },
  // The water meter over the map, at a rate a test can shorten: the reading
  // the tick would paint for a stretch of the call, the press, and the rate in
  // force. A person only ever presses the button.
  water: () => water.state(),
  waterReading: (ms: number) => water.reading(ms),
  waterRate: (mlPerHour: number) => {
    water.setRate(mlPerHour);
    return water.state();
  },
  waterDrink: () => {
    water.drink();
    return water.state();
  },
};

// ---------------------------------------------------------------- room root
// adoptThisRoot records this page as the root of a room it just opened itself.
// It is called only when this click chose the name, never when the field held
// a name somebody typed earlier or a link arrived with one: a room a visitor
// merely joined has no root on this page, and its joiners cannot seed step 0.
// The record is read back at the join, before the socket opens.
function adoptThisRoot(room) {
  // The identity may still be loading when the join is clicked; the record is
  // written once it is there, and the join reads it back.
  ensureIdentity()
    .then(() => {
      const key = (state.idKey && state.idKey.fp) || '';
      if (!key) return false;
      return adoptRoot(room, key).then((ok) => {
        if (ok) setRoot(key);
        return ok;
      });
    })
    .catch(() => false);
}

// ---------------------------------------------------------------- boot

// ---------------------------------------------------------------- touch hint
// showTouchHint puts one word over a folded call on a touch screen, the first
// time only. A tap anywhere goes with it, and the storage says it is done.
function showTouchHint() {
  const hint = document.getElementById('touch-hint');
  if (!hint || load('touchhint') === '1') return;
  hint.hidden = false;
  const done = () => {
    hint.hidden = true;
    store('touchhint', 1);
    document.removeEventListener('pointerdown', done, true);
  };
  document.addEventListener('pointerdown', done, true);
}

// paintLinkMode is what a join link does to the lobby: the kind it carries is the
// room's, so the pick stops being an offer and becomes a statement. The select is
// disabled and reads the link's word, and the hint says the link decided it — a
// guest who wants the other app needs another link, not a click here.
//
// A page whose link fixes no kind is untouched: no word, no disabled pick, and the
// lobby picks the kind of a room this click makes, which is today's behaviour. The
// hint's own words come from the markup, read once before this first writes over
// them, so the copy lives in `index.html` and nowhere twice.
//
// It reads the link itself rather than an argument, and it is called again on every
// join: a page that has left a room has had its fragment cleared, so the lock ends
// with the link that made it instead of outliving it into the next room.
let modeHintHome = '';
export function paintLinkMode() {
  const pick = $('room-mode');
  const hint = document.getElementById('room-mode-hint');
  if (!pick || !hint) return '';
  if (!modeHintHome) modeHintHome = hint.textContent || '';
  const mode = roomFromLink().mode;
  if (!mode) {
    pick.disabled = false;
    hint.textContent = modeHintHome;
    return '';
  }
  pick.value = mode;
  pick.disabled = true;
  hint.textContent = `this link is a ${mode} room: the kind is the room's, not a choice here`;
  return mode;
}

// restorePrefs the stored choices and the last room come back before any listener is wired.
function restorePrefs() {
  // A volume kept under a guest name is a list of the people who used this
  // machine, so the purge goes before anything else reads it.
  purgeNamedVolume();
  // A link decides the room and, when it carries one, the room's kind: `#call/`
  // asks for a new room of that kind, `#world/<room>` or `#r=<room>` for a world.
  // The kind is taken before the field is filled, so the lobby already shows the
  // answer a guest would otherwise be asked to pick again.
  const link = roomFromLink();
  if (link.mode) requestRoomMode(link.mode);
  paintLinkMode();
  const last = load('room');
  // The first visit leaves the room field empty: an empty field is a new room,
  // and the join names it once and shows the name. A room from a link or the
  // last room comes back as it did before.
  if (link.room) $('room').value = link.room;
  else if (last && ROOM_RE.test(last)) $('room').value = last;
  const lastName = load('name');
  if (lastName) $('name').value = lastName;

  // The last microphone, camera, path and denoise choice comes back, like the
  // name. No stored value means on; a stored off is honoured and not asked for.
  state.mic = load('mic') !== '0';
  state.cam = load('cam') !== '0';
  // The chosen devices come back like the on and off choices. An id is only
  // meaningful inside this browser profile, so a stale one is not found and the
  // system device is used.
  devicesOwn.camId = load('camId').slice(0, 256);
  devicesOwn.micId = load('micId').slice(0, 256);
  const storedPath = load('path');
  if (['auto', 'p2p', 'relay'].includes(storedPath)) {
    state.path = storedPath;
    $('path').value = storedPath;
  }
  // The quality step comes back too, so the first camera request is already the
  // chosen size.
  const storedQuality = load('quality');
  if (Object.hasOwn(QUALITY, storedQuality)) state.quality = storedQuality;
  // The screen has its own step, kept the same way.
  const storedShare = load('sharequality');
  if (Object.hasOwn(QUALITY, storedShare)) state.shareQuality = storedShare;
  paintDeviceMenu();
  // The performance step comes back too. No stored value is full quality; the
  // one paint sets both sliders and their words from that value.
  const storedPerf = parseInt(load('perf'), 10);
  mediaOwn.perf = storedPerf >= 0 && storedPerf < PERF.length ? storedPerf : 0;
  paintPerf();
  // A phone that has never been told that a tap brings the frame back reads
  // the hint once over the folded call.
  showTouchHint();
  state.noiseWanted = load('noise') !== '0';
  $('noise').checked = state.noiseWanted;
  $('noise-live').checked = state.noiseWanted;
  // The model of the outgoing filter is its own choice; no stored value is GTCRN.
  state.noiseEngine = load('noiseengine') === 'fastenhancer' ? 'fastenhancer' : 'gtcrn';
  $('noise-engine').value = state.noiseEngine;
  // The availability a guest picked survives a reload, the way WorkAdventure's
  // does. No stored value is online, which is the empty byte.
  statusRestore();
  const statusPick = $('status-pick');
  if (statusPick) statusPick.value = statusNow();
  // The own picture stays a small preview in the next visit too, if the guest
  // left it that way.
  state.selfPip = load('selfpip') === '1';
  $('pip').checked = state.selfPip;
  // A hidden tab mutes the microphone unless the guest said otherwise, and the
  // answer comes back with the other switches. It is read before any listener
  // is wired, so the first tab change already acts on the stored choice.
  state.muteOnHidden = load('mutehidden') !== '0';
  $('mute-hidden').checked = state.muteOnHidden;
  // A guest without a camera holds a tile by default, so the switch hides those
  // tiles. The older key that stored the opposite meaning is dropped.
  state.voiceTiles = load('hidevoicetiles') !== '1';
  $('voice-tiles').checked = !state.voiceTiles;
  localStorage.removeItem('rooms.voicetiles');

  // The module is warming before the first click, so a failure is visible in
  // the lobby and the join is only a microphone prompt.
  preloadSealed();
}

// wireJoinCard the join card and the chat form, with the file button and the drop zone.
function wireJoinCard() {
  $('newid-btn').addEventListener('click', (event) => {
    event.preventDefault();
    suggestRoom();
  });

  $('join-form').addEventListener('submit', (event) => {
    event.preventDefault();
    // Chrome ties the audio context to the click that created it. Create the
    // playback context here, before the first await, or the join starts with a
    // suspended context and the room stays silent while the video plays.
    ensurePlayback();
    const box = $('room');
    // The kind this click sends is the link's when the link fixed one, and the
    // lobby's pick otherwise. A link's word is not a suggestion: it is the room
    // the invitation names, so it is taken again here — the fragment is rewritten
    // by every join and a page that left one room arrives at the next with none.
    const pinned = paintLinkMode();
    if (pinned) requestRoomMode(pinned);
    // An empty field is a room this click names. A typed name is a room this
    // page is making too, unless this browser has been inside it already: that
    // is the test, and not whether the field was empty (issue #160).
    const named = normalizeRoom(box.value);
    const been = roomsBeen();
    const room = named || suggestRoom() || newRoomID();
    if (!ROOM_RE.test(room)) {
      say('room names use a-z 0-9 . _ - (1 to 64 characters)');
      return;
    }
    box.value = room;
    // The kind is chosen where the room is made, and only there. A room this
    // click makes — an empty field, or a name typed here for the first time —
    // gets the pick in the lobby. A room this browser has been inside keeps the
    // kind it was made with: no kind is sent for it at all, and the `joined`
    // frame says what the room is. A name typed here for a room somebody else
    // made reads as new on this page, and that is safe: the pick travels, and
    // the server seats the guest in the room it already has, whatever the field
    // said (`hub.joinMode`).
    const mode = roomModeFor(named, $('room-mode').value, been);
    enterRoom(room, $('pass').value || '', '', mode);
    // The page that opens a room is its root, and a rooted id already says so.
    // Only the empty field records it here: a name typed into the field may name
    // a room somebody else made, and this browser is nobody's root for a room it
    // did not make. That is the rule this line has always had, and nothing about
    // the kind changes it.
    if (!named && !rootFingerprint(room)) adoptThisRoot(room);
  });

  $('chat-form').addEventListener('submit', (event) => {
    event.preventDefault();
    sendSealedChat();
  });

  // The whisper panel and the sealed send it writes through. The panel is wired
  // once for the page; it shows itself only while a conversation is on, so a
  // room that never opens one looks exactly as it did.
  sideSetSealer((peer, obj) => sealedSend(peer, obj));
  sideWire();

  // A file goes into the chat either way: the button opens the picker and a
  // drop on the chat panel does the same without the picker.
  const input = $('file-input');
  $('file-btn').addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const list = Array.from(input.files || []);
    input.value = '';
    for (const file of list) fileOffer(file);
  });
  const panel = $('chat-panel');
  panel.addEventListener('dragover', (event) => {
    event.preventDefault();
    panel.classList.add('drop');
  });
  panel.addEventListener('dragleave', () => panel.classList.remove('drop'));
  // A paste of a picture is the same offer, wherever the caret is: the
  // clipboard hands over files and the sealed path carries them. A paste with
  // no file in it is left alone, because the field in the form takes the text.
  document.addEventListener('paste', (event) => {
    const paste = event as ClipboardEvent;
    const list = Array.from(paste.clipboardData?.files || []);
    if (!list.length) return;
    paste.preventDefault();
    for (const file of list) fileOffer(file);
  });
  panel.addEventListener('drop', (event) => {
    const drop = event as DragEvent;
    drop.preventDefault();
    panel.classList.remove('drop');
    for (const file of drop.dataTransfer?.files || []) fileOffer(file);
  });
}

// paintMoveKeys writes the binding in force into the menu and into the label of
// the map. The rows are the only place a guest reads its keys, so a stale row
// would be a wrong instruction.
function paintMoveKeys() {
  const keys = moveKeys();
  for (const axis of MOVE_AXES) {
    const note = document.getElementById('move-' + axis + '-key');
    if (note) note.textContent = keyWord(keys[axis]);
  }
  const canvas = document.getElementById('world-canvas');
  if (canvas) canvas.setAttribute('aria-label', moveLabel());
}

// keyWord is how a bound key reads in the menu: an arrow keeps its glyph, a
// space is named, and anything else is the character itself.
function keyWord(key: string): string {
  if (key === ' ') return 'space';
  const arrow = MOVE_AXES.findIndex((axis) => MOVE_ARROWS[axis] === key);
  if (arrow >= 0) return ['\u2191', '\u2190', '\u2193', '\u2192'][arrow];
  return key;
}

// wireMoveKeys gives the four walk rows of the you menu a rebound key. A click
// puts one row in capture and the next key pressed becomes the binding, so
// nothing is stored that the guest did not press; Escape, the same row again,
// or a key that can not walk leaves the old binding alone. The arrows always
// walk and Shift always runs, so a guest can never lock itself out of the map.
function wireMoveKeys() {
  let waiting: string | null = null;

  const note = (text: string) => {
    const line = $('move-note');
    if (line) line.textContent = text;
  };

  const stop = () => {
    if (!waiting) return;
    const row = document.getElementById('move-' + waiting);
    if (row) row.setAttribute('aria-pressed', 'false');
    waiting = null;
    window.removeEventListener('keydown', capture, true);
  };

  const capture = (event: KeyboardEvent) => {
    if (!waiting) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') {
      stop();
      note('left as it was. the arrows always walk, and shift runs.');
      return;
    }
    const key = normalizeMoveKey(event.key);
    if (!legalMoveKey(key)) {
      note('that key can not walk. the arrows always do.');
      return;
    }
    const axis = waiting;
    stop();
    // A duplicate is resolved by setMoveKeys, not refused: a guest that presses
    // the same letter twice still walks every direction.
    setMoveKeys({ ...moveKeys(), [axis]: key });
    paintMoveKeys();
    note('kept. the arrows always walk, and shift runs.');
  };

  for (const axis of MOVE_AXES) {
    const row = document.getElementById('move-' + axis);
    if (!row) continue;
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      const again = waiting === axis;
      stop();
      if (again) return;
      waiting = axis;
      row.setAttribute('aria-pressed', 'true');
      note('press the key that walks ' + axis + '.');
      window.addEventListener('keydown', capture, true);
    });
  }

  const reset = document.getElementById('move-reset');
  if (reset) {
    reset.addEventListener('click', (event) => {
      event.stopPropagation();
      stop();
      setMoveKeys(MOVE_DEFAULT);
      paintMoveKeys();
      note('default keys: ' + formatMoveKeys(MOVE_DEFAULT) + '.');
    });
  }

  paintMoveKeys();
}

// wireSwitches the switches under the form that keep their choice.
function wireSwitches() {
  const noise = $('noise-live');
  noise.addEventListener('change', async () => {
    const on = noise.checked;
    state.noiseWanted = on;
    store('noise', on ? 1 : 0);
    $('noise').checked = on;
    const applied = await setNoise(on);
    if (applied !== on) say('noise suppression is not available');
    updateButtons();
  });

  // The model row belongs to the outgoing filter alone. A filter that is on is
  // rebuilt on the other engine; an off one keeps the choice for the next on.
  const engine = $('noise-engine');
  engine.addEventListener('change', async () => {
    const model = engine.value === 'fastenhancer' ? 'fastenhancer' : 'gtcrn';
    state.noiseEngine = model;
    store('noiseengine', model);
    if (state.denoiseOn && !(await setNoise(true, model)))
      say('noise suppression is not available');
    updateButtons();
  });

  const mirror = $('mirror');
  mirror.addEventListener('change', () => {
    state.mirror = mirror.checked;
    applyMirror();
  });

  // A frozen camera keeps sending the frame it held.
  const freeze = $('freeze');
  freeze.addEventListener('change', async () => {
    const ok = await setFreeze(freeze.checked);
    if (!ok) freeze.checked = !!state.freeze;
  });

  // The own picture leaves the large area and becomes a small preview in the
  // corner of the stage. The choice is kept, like the other switches.
  const pip = $('pip');
  pip.addEventListener('change', () => {
    state.selfPip = pip.checked;
    store('selfpip', state.selfPip ? 1 : 0);
    layoutStage();
  });

  // A guest without a camera can put its own tile away and leave only the rail
  // row. The choice is kept, like the other switches.
  const voice = $('voice-tiles');
  voice.addEventListener('change', () => {
    const hide = voice.checked;
    state.voiceTiles = !hide;
    store('hidevoicetiles', hide ? 1 : 0);
    layoutStage();
  });

  // A hidden tab mutes the microphone, which is on by default: a tab nobody is
  // looking at is not a listener. Turning it off is the guest's call, and the
  // switch only writes that; the next tab change acts on it.
  const muteHidden = $('mute-hidden');
  muteHidden.addEventListener('change', () => {
    state.muteOnHidden = muteHidden.checked;
    store('mutehidden', muteHidden.checked ? 1 : 0);
  });
}

// wirePanels the panels, the pickers, the menu bar and the gate button.
function wirePanels() {
  initLobbyWindow();
  initAsr();
  lookInit();

  // One stored value per guest, written by both sliders. Both run from the
  // minimum on the left to the full quality on the right, and the one step is
  // turned round for them in one place. A step that the camera refuses leaves
  // the old size in effect and says so.
  for (const id of ['perf', 'perf-live']) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (!el) continue;
    el.addEventListener('input', () => {
      setPerf(parseInt(el.value, 10));
    });
  }

  $('path').addEventListener('change', () => {
    state.path = $('path').value;
    store('path', state.path);
  });

  // Both pickers of a kind read the same list and write the same choice, so a
  // change in the toolbar and a change in the form can not disagree.
  for (const kind of ['video', 'audio']) {
    for (const select of devicePickers(kind)) {
      if (!select) continue;
      select.addEventListener('change', () => onDevicePicked(kind, select.value));
    }
  }
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', onDeviceChange);
  }

  // The sound switch: on by default, one stored choice for the guest.
  setSounds(load('sounds') !== '0');
  const soundBox = $('sounds');
  if (soundBox) {
    soundBox.addEventListener('change', () => {
      const on = (soundBox as HTMLInputElement).checked;
      store('sounds', on ? 1 : 0);
      setSounds(on);
    });
  }

  // The stats setting reads its rates in bytes. One stored choice for the
  // guest, and an open panel redraws at once instead of waiting for a tick.
  statsOwn.statsBytes = load('statsbytes') === '1';
  const bytesBox = $('stats-bytes');
  if (bytesBox) {
    bytesBox.checked = statsOwn.statsBytes;
    bytesBox.addEventListener('change', () => {
      statsOwn.statsBytes = bytesBox.checked;
      store('statsbytes', statsOwn.statsBytes ? 1 : 0);
      if (statsOpen()) updateStats();
    });
  }

  // The waiting room switch is for the admin; the commit is sealed, so no page
  // obeys a sender that holds no role and the server sees nothing. The box
  // follows the room, so it goes back if another admin changed it first.
  const waitBox = $('waiting-room');
  if (waitBox) {
    waitBox.addEventListener('change', () => {
      setWaitingRoom((waitBox as HTMLInputElement).checked);
    });
  }

  wireMenuBar();
  wirePipDrag();
  wireSubmenus();
  wirePicks();
  // The room passphrase can be set or changed during the call. The new value
  // goes sealed to every pair, and a guest that joins later must know it.
  const gateBtn = document.getElementById('gate-pick');
  if (gateBtn) {
    gateBtn.addEventListener('click', () => {
      if (!isAdmin(state.self) || state.waiting) return;
      const next = window.prompt('room passphrase (leave empty for an open room)', '');
      if (next === null) return;
      setGate(next.trim().slice(0, 256));
    });
  }
  // The name can change after the join: the new one is kept and goes sealed to
  // every pair that already proved its keys.
  const renameBtn = document.getElementById('rename-pick');
  if (renameBtn) {
    renameBtn.addEventListener('click', () => {
      const next = window.prompt('your name in this room', state.name || '');
      if (next === null) return;
      renameSelf(next);
    });
  }
  paintGate();
  $('stats-btn').addEventListener('click', () => setStatsOpen(!statsOpen()));
  $('stats-close').addEventListener('click', () => setStatsOpen(false));
  paintFilterNote();
}

// wireStage the stage: spotlight, the phone chrome, the rail list and the key handler.
function wireStage() {
  // A click on a tile is a spotlight: that guest takes the large area and the
  // others become rail rows. The same click, a click on the empty stage or Esc
  // gives the normal layout back, and a click on a control stays with it.
  // A touch screen has no hover, so the first tap opens the controls and a
  // second tap, or the enlarge button, enlarges. Controls close after 5 s.
  const touch = window.matchMedia ? window.matchMedia('(hover: none)') : { matches: false };
  $('grid').addEventListener('click', (event) => {
    // The click that ends a drag of the small tile is not a zoom.
    if (Date.now() - cornerDropAt < 300) return;
    const target = event.target as Element;
    // A click on the small preview puts the own picture back in the grid.
    if (target.closest('#self-pip')) {
      state.selfPip = false;
      store('selfpip', 0);
      updateButtons();
      layoutStage();
      return;
    }
    const tile = target.closest('.tile');
    if (!tile) {
      setSpotlight('');
      return;
    }
    if (target.closest('.vol, .dots, .menu, .sas, .pin, .admit')) return;
    // Two pictures and no spotlight: a click on either tile trades the small
    // own preview for the two pictures side by side, and the other way back.
    // It is the same switch as the menu item, so one state feeds both.
    if (pairStage()) {
      state.selfPip = !state.selfPip;
      store('selfpip', state.selfPip ? 1 : 0);
      updateButtons();
      layoutStage();
      return;
    }
    const el = tile as HTMLElement;
    const id = tileId(el);
    if (!id) return;
    if (
      touch.matches &&
      !target.closest('.zoom') &&
      el.parentElement === $('stage-main') &&
      !el.classList.contains('ctl')
    ) {
      for (const open of document.querySelectorAll('.tile.ctl')) open.classList.remove('ctl');
      el.classList.add('ctl');
      clearTimeout((el as any).ctlTimer);
      (el as any).ctlTimer = setTimeout(() => el.classList.remove('ctl'), 5000);
      return;
    }
    setSpotlight(id);
  });
  // A tap on the picture folds the app frame away on a phone and the next tap
  // brings it back; a tap on the frame itself never folds it, or no button of
  // the frame could be used while it is open. A desktop has no immersive class.
  $('stage').addEventListener('click', (event) => {
    if (Date.now() - cornerDropAt < 300) return;
    if (!$('stage').classList.contains('immersive')) return;
    const target = event.target as Element;
    if (target.closest('.titlebar, .menubar, .statusline, .side, .stats, .chrome-handle')) return;
    setChrome(!$('stage').classList.contains('chrome'));
  });
  $('chrome-btn').addEventListener('click', () => setChrome(true));
  if (phoneQuery) phoneQuery.addEventListener('change', applyImmersive);
  // The list of members sits outside the frame of the grid, so it carries its
  // own listener: a click on a row enlarges that member, the way a click on a
  // tile does.
  const railEl = $('stage-rail');
  if (railEl) {
    railEl.addEventListener('click', (event) => {
      const target = event.target as Element;
      if (target.closest('.vol-range, .vol-num, .dots, .menu, .sas, .admit')) return;
      const row = target.closest('.plist-row');
      if (!row) return;
      const id = tileId(row as HTMLElement);
      if (id) setSpotlight(id);
    });
  }
  // The world and the call grid are the room's, not the visitor's: the room was
  // made as one or the other and the switch only reports which. It stays in the
  // bar, disabled, with the room's kind on it, so a guest reads the answer where
  // the choice used to be instead of hunting for a control that half the rooms
  // do not have. It is painted from the room's mode and never from a click.
  const worldBtn = document.getElementById('world-btn') as HTMLButtonElement | null;
  const paintWorld = () => {
    if (!worldBtn) return;
    const on = isWorld();
    worldBtn.setAttribute('aria-pressed', String(on));
    // A disabled control, so the word is the state and not an offer.
    worldBtn.disabled = true;
    worldBtn.querySelector('span').textContent = on ? 'world' : 'call grid';
    const why = on
      ? 'this room is a world: a walkable map'
      : 'this room is a call: the grid of tiles';
    worldBtn.setAttribute('aria-label', why);
    worldBtn.title = why;
  };
  if (worldBtn) {
    paintWorld();
    // The room answers a moment after the join, and `worldSet` paints the view
    // it just put in front: that event is when the label is written again, so
    // there is one signal for both the switch and the stage.
    document.addEventListener('worldview', paintWorld);
  }
  // The avatar is a pick, not a custom face: the list of sheets ships with the
  // world, and the choice is kept and drawn on the next frame.
  const avatarPick = document.getElementById('avatar-pick') as HTMLSelectElement | null;
  if (avatarPick) {
    avatarPick.addEventListener('change', () => {
      setAvatar(parseInt(avatarPick.value, 10) || 0);
      worldAvatar();
    });
  }
  wireMoveKeys();
  // The availability a guest picks about itself. It is the guest's own word and
  // it rides the position frame that already travels, so this wiring does one
  // thing: hand the word to the presence layer, which stores it and paints it.
  const statusPick = $('status-pick');
  if (statusPick) {
    statusPick.value = statusNow();
    statusPick.addEventListener('change', () => {
      setStatus(statusPick.value);
      // The pick reads back from the byte, so a word this tree does not know
      // falls back to online instead of staying on a row that does nothing.
      statusPick.value = statusNow();
    });
  }
  // The one path from a word to the room: the guest's pick, and the page noticing
  // a still guest, both end here, so a derived `away` travels the same sealed
  // state frame a chosen one does and no surface has to be told twice.
  statusWire(() => {
    paintStatusFor(ownTile(), '');
    sendState();
  });
  // The idle clock of this page. It is armed once, whatever the call does, and
  // it is what turns a guest that walked away into a word the room can read.
  statusIdleStart();
  document.addEventListener('click', closeMenus);
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (menuClose()) return;
    closeMenus();
    if (state.spotlight) setSpotlight('');
  });

  // A hidden tab has no one to read the numbers, so the polling sleeps until
  // it comes back. The drawn camera does not: its frame clock is a worker
  // timer, so it keeps painting while the tab is hidden, and the senders keep
  // the drawn track in both directions. lookHold only asks the camera element
  // to play again and paints a frame if it has not painted yet, because a
  // browser may stall the element on hide. The raw camera is never put back
  // while an effect is on.
  //
  // The microphone is the one thing that does go quiet: a tab nobody looks at
  // is not a listener, so the gain is dropped while it is hidden.
  document.addEventListener('visibilitychange', () => {
    const hidden = document.hidden;
    setAway(hidden);
    if (hidden) stopStats();
    else if (statsOpen()) startStats();
    lookHold();
  });
}

// armLeave goes back to the unarmed label. It drops no timer because the arm
// has none: a button stays armed until it is clicked again or the call leaves.
function armLeave(btn: HTMLElement, label: HTMLElement | null) {
  btn.classList.remove('armed');
  if (label) label.textContent = 'leave';
  btn.removeAttribute('aria-label');
}

// wireCallBar the buttons of the call toolbar.
function wireCallBar() {
  // The leave button asks once: a first click arms it, a second one leaves the
  // call. The arm holds until that second click, because a timer that disarms it
  // would need a page-wide lifetime this button does not have. A native dialog
  // would block the page, so the button carries the question itself.
  const leaveBtn = $('leave-btn');
  const leaveLabel = leaveBtn.querySelector('span') as HTMLElement | null;
  $('share-btn').addEventListener('click', () => {
    if (state.screen) stopShare();
    else startShare();
  });

  $('mic-btn').addEventListener('click', () => {
    if (state.mic) disableMic();
    else enableMic();
  });

  $('cam-btn').addEventListener('click', () => {
    if (state.cam) disableCam();
    else enableCam();
  });

  $('deaf-btn').addEventListener('click', () => setDeaf(!state.deaf));

  $('hand-btn').addEventListener('click', () => setHand(!state.hand));

  $('leave-btn').addEventListener('click', (event) => {
    // A click on "leave?" never reads the armed word as the word to bring
    // back, so the label is set here and never read. A trusted click is a
    // person on the page: it arms the button and stops there.
    if (!leaveBtn.classList.contains('armed')) {
      leaveBtn.classList.add('armed');
      leaveLabel.textContent = 'leave?';
      leaveBtn.setAttribute('aria-label', 'click again to leave the call');
      // A page driven by a script cannot arm and wait, so its click leaves at
      // once. A test rig clicks second in any case and sees the same exit.
      if (!event.isTrusted) leaveBtn.click();
      return;
    }
    // Leaving takes the armed word with it, or the next call shows "leave?".
    armLeave(leaveBtn, leaveLabel);
    leave('');
  });

  $('copy-btn').addEventListener('click', async () => {
    // The link carries the room's own kind, so whoever opens it lands in the app
    // this room has instead of the default. `roomLink` is the one builder of it,
    // and it reads the room and not a pick.
    const link = location.origin + '/' + roomLink(state.room);
    const status = document.getElementById('copy-status');
    const tell = (text: string) => {
      if (status) status.textContent = text;
    };
    try {
      await navigator.clipboard.writeText(link);
      $('copy-btn').textContent = 'copied';
      tell('the link to this room is copied');
      setTimeout(() => {
        $('copy-btn').textContent = 'copy link';
      }, 1500);
    } catch {
      // A browser without the clipboard permission never hides the link: it
      // stands in the field of the dialog, ready to copy by hand.
      tell('the clipboard is not available; the link is in the dialog');
      window.prompt('copy this link', link);
    }
  });

  // The form shows a picker before the first permission: the labels are hidden,
  // so the options are numbered until a request has succeeded once.
  refreshDevices();

  // The commit this bundle came from, so a deploy can be checked at a glance.
  paintBuildTag();
}

function init() {
  // The one place the modules are joined, before anything else runs.
  wirePage();
  restorePrefs();
  wireJoinCard();
  wireSwitches();
  wirePanels();
  wireStage();
  wireCallBar();
  water.wire();

  // The form shows a picker before the first permission: the labels are hidden,
  // so the options are numbered until a request has succeeded once.
  refreshDevices();
}

init();

// The bundle closes over its top level names, and the browser tests read a few
// of them from the page, so the same names are put back here. The page itself
// never reads them.
Object.assign(globalThis, {
  state,
  disableCam,
  enableMic,
  disableMic,
  startLost,
  stopLost,
  leave,
});
