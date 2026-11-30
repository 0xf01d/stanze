/*
 `window.e2eApp`: the hook the browser test drives. A person never needs it.
*/

import { LOOKS } from '../state/config.js';
import { counters } from '../state/metrics.js';
import { $ } from '../state/dom.js';
import { own as backdropOwn } from '../video/backdrop.js';
import { own as devicesOwn } from '../audio/devices.js';
import { own as handshakeOwn, passBudgetLoad } from '../p2p/handshake.js';
import { own as identityOwn } from '../state/identity.js';
import { own as lookOwn } from '../video/look.js';
import { own as statusOwn } from '../state/status.js';
import { state } from '../state/state.js';
import { clamp } from '../state/util.js';
import { insideOf } from '../p2p/gate.js';
import { roomLink } from '../ui/menu.js';
import { ownTile } from '../video/tiles.js';
import { adoptCam, camSource } from '../audio/devices.js';
import { screenCeiling } from '../audio/screen.js';
import { backdropSet } from '../video/backdrop.js';
import { leave } from '../room/room.js';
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
import { curtainReady } from '../p2p/curtain.js';
import { pqSelfTest } from '../p2p/wasm.js';
import { asrStats } from '../audio/asr.js';
import { sealedSend } from '../state/sealed.js';
import { sideLeave, sideMembers, sideOn, sideOpen, sideOwner, sideSend } from '../ui/whisper.js';
import { runLab } from '../lab.js';
import { water } from '../audio/water.js';
import { worldHook } from '../room/roomworld.js';
import { ROOM_MODE_DEFAULT, roomMode } from '../room/roommode.js';
import { isRouted, setStatus } from '../room/presence.js';
import { statusAwake, statusIdleStart, statusLive, statusNow, statusOf } from '../state/status.js';
import {
  lookFrame,
  lookOn,
  lookRestart,
  lookTrack,
  maskBoxes,
  maskSet,
  setFreeze,
} from '../video/look.js';
import { store } from '../state/prefs.js';

// senderName names a camera sender's track: a raw camera reads 'camera' even
// after a switch, and 'other' fails a test. The drawing is every canvas track
// this page has drawn with and not stopped, not only the live one: a switch
// builds a new pipeline and `lookOut` points at its track, while the sender can
// still hold the drawing of the pipe that went away until the new one paints.
// An ended track is nothing: the browser drops a stopped one from a sender on
// its own, and a check must not read it as a picture.
function senderName(peer) {
  const tr = peer.tx && peer.tx.video;
  const track = tr && tr.sender ? tr.sender.track : null;
  if (!track) return 'none';
  if ([state.camTrack, devicesOwn.prevCam].includes(track)) return 'camera';
  if (track.readyState !== 'live') return 'none';
  const drawn =
    [state.lookOut, lookOwn.lastDrawn].includes(track) || lookOwn.drawnTracks.has(track);
  return drawn ? 'drawn' : 'other';
}

// mounting the hook installs it on the page. `boot.ts` calls it once.
// The hook is one object, built in the groups the browser suite reads it by.
// The order of the groups is the order the keys always had.

// mounting the hook installs it on the page. `boot.ts` calls it once.
export function installE2EApp() {
  win().e2eApp = {
    ...coreHook(),
    ...identityHook(),
    ...shareHook(),
    ...roomHook(),
    ...cameraHook(),
  };
}

// coreHook is the page state, the transcriber and the pairs.
function coreHook() {
  return {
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
        gain: p.gain
          ? Math.round(p.gain.gain.value * 1000) / 1000
          : p.audioEl
            ? p.audioEl.volume
            : 0,
        routed: isRouted(p.id),
      })),
  };
}

// identityHook is the key, the pins and the passphrase budget.
function identityHook() {
  return {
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
    pins: () =>
      [...identityOwn.pins.values()].map((r) => ({ label: r.label, fp: r.fp, room: r.room })),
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
    // curtainReady is the page's own answer to "can this browser derive the
    // curtain", so a browser test asserts the engine it is driving instead of
    // discovering it as three pages that never pair.
  };
}

// shareHook is the sealed frames, the assembly, the whisper and the availability.
function shareHook() {
  return {
    curtainReady: () => curtainReady(),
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
      peers: [...state.peers.values()].map((p) => ({
        id: p.id,
        name: p.name,
        status: statusOf(p),
      })),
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
  };
}

// roomHook is the room, its kind and its link, and the seats.
function roomHook() {
  return {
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
      frame: lookFrame(), // frames painted and the last one's fingerprint
      loop: !!(state.lookPipe && state.lookPipe.clock),
      swaps: lookOwn.lookSwaps,
      cam: state.camTrack ? state.camTrack.readyState : 'none',
      // The track the device code holds for the picture, and the one replaced.
      live: camSource(),
      // "camera" or "other" is what a test fails on (senderName).
      senders: [...state.peers.values()].map((peer) => senderName(peer)),
    }),
    // wire is what this page sends each pair, per kind: the sender's track, or
    // 'none'. A guest out of earshot reads 'none' for the picture: that is the
    // difference between drawing no frame and sending none.
    wire: () =>
      [...state.peers.values()].map((peer) => {
        const tx = peer.tx || {};
        const track = (kind: string) => {
          const tr = tx[kind];
          return tr && tr.sender && tr.sender.track ? tr.sender.track.readyState : 'none';
        };
        return {
          id: peer.id,
          video: track('video'),
          screen: track('screen'),
          audio: track('audio'),
        };
      }),
    leave: () => leave(''), // the leave button's path, without the armed clicks
    switchCam: (track) => adoptCam(track), // a second camera, the device path
  };
}

// cameraHook is the drawn camera, the switches a test drives and the water meter.
function cameraHook() {
  return {
    setFreeze,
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
}
