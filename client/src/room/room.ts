/*
 Create, join, wait, leave and the lobby that drives them.
*/

import { $ } from '../state/dom.js';
import { counters } from '../state/metrics.js';
import { state } from '../state/state.js';

// The state only this module owns: `state` is the page's, and these
// are not shared with any other module.
export const own = {
  entering: false, // a join is loading; a second submit is refused
  warmed: false, // the module is loaded and the room key derived
};
import { up } from '../state/hooks.js';
import { say, setAdmins, stopQuietly, stopTracks } from '../state/util.js';
import { load, store } from '../state/prefs.js';
import { ROOM_RE } from '../state/config.js';
import { menuSet, setHash, suggestRoom } from '../ui/menu.js';
import { setLocalTile } from '../video/tiles.js';
import { callClock } from '../audio/clock.js';
import { paintWaiting } from './host.js';
import { prepareLocal, requestLocal } from '../audio/devices.js';
import {
  ensurePlayback,
  prefetchNoise,
  startSpeaking,
  stopSpeaking,
  own as audioOwn,
} from '../audio/audio.js';
import { paintHandQueue, updateButtons } from '../ui/flags.js';
import { fileClearAll } from './files.js';
import { ensureSfx, preloadSfx, sfxCache, stopLost, own as sfxOwn } from '../state/sfx.js';
import { clearStatsPanel, stopStats } from '../ui/stats.js';
import { b64d, b64e, cleanSealedName, pqModule, sealingAvailable } from '../state/sealed.js';
import { deviceNote, roomRoot, updatePinCount } from '../state/identity.js';
import { banLoad } from '../p2p/bans.js';
import {
  deriveRoomW,
  paintGate,
  passBudgetLoad,
  wipeIdentity,
  own as hsOwn,
} from '../p2p/handshake.js';
import { rootFingerprint, setRoot, own as gateOwn, seatSelf } from '../p2p/gate.js';
import { startSealedWorker } from '../p2p/frame.js';
import { ensureReady } from '../p2p/wasm.js';
import { asrStop, omniStop } from '../audio/asr.js';
import { canary } from '../p2p/audit.js';
import { roomW } from '../p2p/gate.js';
import { applyImmersive } from '../ui/phone.js';
import { setWorldLeave, worldEnter, worldLeave } from './roomworld.js';
import { legalRoomMode, requestRoomMode, roomModeReset, roomModeWanted } from './roommode.js';
import { clearChat, chatRestore } from '../ui/chat.js';

// worldStart is the start area the next join of a room lands on. It comes from
// the link of a door, never from a stored value, so it cannot outlive the step
// that set it. It is written before `enterRoom`'s guard, because the join that
// uses it runs after `leave` has finished and the guard has cleared.
let worldStart = '';

// worldMap is the map this join chose from the room form's map picker, and
// empty when the guest chose none. It rides beside worldStart for the same
// reason: it belongs to one join and is cleared with the room, so a map picked
// once cannot outlive the step that picked it.
let worldMap = '';

// joinedPass is the passphrase of the room this page is in, as `enterRoom` was
// given it. A door that names a room joins it with this one and no other, so two
// guests that walked into the same room from the same call open the same room
// rather than one of them opening an empty key and pairing with nobody.
let joinedPass = '';

// ------------------------------------------------------- a room, or its kind
// Which room field value means "the guest is making a room": an empty field, or
// a name this browser has never been inside. Every other name is a room that
// exists, whose kind was decided when it was made and must not be asked for
// again.
//
// This is issue #160. The client used to ask whether the FIELD was empty, so a
// room named by typing it was treated as a room that already existed, and the
// kind picked in the lobby was dropped on the one path that makes a room by
// hand: the room came up a world whatever the lobby said. The question the kind
// depends on is not "was the field empty" but "is this a room I am making", and
// the two answers disagree exactly where the bug lived.
//
// What the client cannot know is a room somebody else made and this browser has
// never entered: a name typed for one of those reads as new here, and the pick
// travels with the join. That is safe because the server is the authority — a
// join that arrives at a room already in the map is seated whatever its mode
// field said (`hub.joinMode`) — so the only thing this predicate can get wrong
// is a mode sent for a room that ignores it. A room this browser has been in is
// recorded, so the kind of a room that exists is never re-picked from here.

// BEEN_MAX is how many rooms this browser remembers entering. It is a list of
// ids, and an id is not a secret, but it is also not worth keeping forever: the
// kind of a room nobody has visited in forty rooms' time is the server's answer
// anyway.
const BEEN_MAX = 40;

/**
 * roomMadeNow answers whether this submit is making the room. An empty field is
 * a room this click names; a typed name is one unless this browser has been
 * inside it before. False means the kind picked in the lobby is not sent: a room
 * that exists keeps the kind it was made with.
 *
 * The one case this reads wrong is a room the server has since dropped for being
 * idle: the id is still on the list, so the join sends no kind and the server
 * makes the room again as the default, which is the world it would have made for
 * a name nobody had ever entered. The record is gone with the room, so there is
 * no kind to keep, and the alternative — trusting a kind this browser stored —
 * is the per-visitor switch issue #52 removed.
 */
export function roomMadeNow(typed: string, been: readonly string[]): boolean {
  if (!typed) return true;
  return !been.includes(typed);
}

/**
 * roomModeFor is the kind the join frame asks for: the lobby's pick when this
 * page is making the room, and nothing at all when it is stepping into a room
 * that exists. A pick that is not one of the two words asks for nothing either,
 * which is what an empty `<select>` value would be.
 */
export function roomModeFor(typed: string, pick: string, been: readonly string[]): string {
  if (!roomMadeNow(typed, been)) return '';
  return legalRoomMode(pick) ? pick : '';
}

// been is the rooms this browser has entered, most recent first, read from the
// one stored list. A storage that throws, or holds something that is not a list
// of room ids, is an empty list: a guest who has been nowhere reads every name
// as new, which is the behaviour this file had before the list existed.
function beenRead(): string[] {
  const raw = load('been');
  if (!raw) return [];
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list.filter((id) => typeof id === 'string' && ROOM_RE.test(id)).slice(0, BEEN_MAX);
  } catch {
    return [];
  }
}

/** roomsBeen is the rooms this browser has entered, most recent first. */
export function roomsBeen(): string[] {
  return beenRead();
}

/**
 * roomBeenNote records that this browser is inside `room`. It is written on the
 * `joined` frame and not on the submit, so a join the server refused is not a
 * room this browser has been in: a guest who mistypes and retries still makes
 * the room and still gets the kind they picked.
 */
export function roomBeenNote(room: string) {
  const id = String(room || '');
  if (!ROOM_RE.test(id)) return;
  const list = [id, ...beenRead().filter((one) => one !== id)].slice(0, BEEN_MAX);
  store('been', JSON.stringify(list));
}

// making is the room this page is making, '' when this join is a join of a room
// that already exists. The join frame reads it through `roomJoinMode`.
let making = '';

/**
 * noteRoomMaking is enterRoom's record of the room it is about to make. An empty
 * mode is a join of a room that exists, and it records nothing: only a page
 * about to make a room has a lobby pick to pass.
 */
export function noteRoomMaking(room: string, mode: string) {
  making = mode ? String(room || '') : '';
}

/** roomMakingDone is the `joined` frame's note: the room is seated, not made. */
export function roomMakingDone() {
  making = '';
}

/**
 * roomJoinMode is what the join frame carries as the room's kind: the lobby's
 * pick while this page is making the room, and nothing at all for a join of a
 * room that exists. An empty string is the server's "no mode asked for", which
 * `modeOrDefault` answers with the default, and `hub.joinMode` ignores outright
 * for a room already in the map.
 */
export function roomJoinMode(): string {
  return making ? roomModeWanted() : '';
}

// ---------------------------------------------------------------- room flow
// enterRoom joins a room. `mode` is what the lobby picked for a room this page
// is about to make, and it is empty for a join of a room that already exists (a
// link, the last room, a door): a room's kind is decided once, by whoever made
// it, and every later join is told it on the `joined` frame instead.
export async function enterRoom(room, pass, start?: string, mode?: string, map?: string) {
  // The start area is recorded before the guard below, because a door joins the
  // room after `leave` has finished: a join refused while another was loading
  // must still leave the next one the place to land. `leave` clears it with the
  // room, so it can not outlive the step that set it.
  worldStart = start || '';
  worldMap = String(map || '');
  // The passphrase this page joined with, kept here because nothing else holds
  // it: the field in the lobby is one join's, and a door opens the room it names
  // with the passphrase of the room it leaves, which is this one. It is not
  // `state`'s, because it is not part of the call's sealed state and nothing a
  // page announces may read it. Written before the guard for the same reason the
  // start area is: the join a door makes runs after `leave` has finished.
  joinedPass = String(pass || '');
  // A second submit while the first join is still loading would start the room
  // twice and leave the first pass holding a worker nobody owns any more.
  if (own.entering || state.ws) return;
  own.entering = true;
  try {
    // The kind of the room this page is leaving goes with it, and the kind of
    // this one is asked for here and answered by the server. Nothing about a
    // room's kind is stored, so a second room cannot inherit the first one's.
    roomModeReset();
    requestRoomMode(mode);
    // A join that carries a kind is a page making the room; a join without one
    // is a page stepping into a room that exists, and the join frame it sends
    // says nothing about what that room is.
    noteRoomMaking(room, mode);
    ensureSfx();
    preloadSfx();
    // The backoff is not reset here. `connectWS` below stops the retry timer,
    // and the timer calls `connectWS` again on every retry. A reset on a join
    // also reset the wait of the ladder, so the wait was a constant 500 ms.
    // `leave` resets the wait, and that is the one place a new room needs it.
    // The lobby that asked for this room may still sit in the reconnect tail
    // of the previous socket, whose pad keeps ticking.
    stopLost();
    state.fatal = '';
    state.room = room;
    state.name = cleanSealedName($('name').value) || 'guest';
    state.path = $('path').value;
    state.noiseWanted = $('noise').checked;
    state.mirror = true;
    state.leaving = false;
    // The call starts with what the visitor chose last time.
    state.mic = load('mic') !== '0';
    state.cam = load('cam') !== '0';
    store('name', state.name);
    store('room', state.room);
    store('path', state.path);
    store('noise', state.noiseWanted ? 1 : 0);

    // The post-quantum module loads before the stage appears, so a browser that
    // cannot seal stays in the lobby with a reason.
    // The join click is the gesture the audio output needs.
    ensurePlayback();
    $('enter-btn').disabled = true;
    $('sealed-note').hidden = false;
    $('sealed-note').textContent = 'loading the post-quantum module';
    try {
      try {
        await ensureReady();
        $('sealed-note').textContent = 'pq-e2e ready, ' + deviceNote();
      } catch (err) {
        const why = err && (err as Error).message ? (err as Error).message : String(err);
        $('sealed-note').textContent = 'the sealed client did not start: ' + why;
        // No silent fallback to an unsealed room: the lobby says what failed.
        state.room = '';
        say('cannot open a sealed room: ' + why);
        return;
      }

      // The passphrase becomes the SPAKE2 scalar before the socket opens; the
      // join frame carries the room id and no secret. The typed value never goes
      // to the server, and the derivation runs off this thread (see deriveRoomW).
      // The join is a new room word, so it moves the generation: a derivation a
      // gate change started before the join fails its guard and installs nothing.
      canary(pass);
      hsOwn.wGen++;
      state.w = '';
      try {
        const derived = await deriveRoomW(pass, room);
        state.w = typeof derived === 'string' ? derived : '';
      } catch {
        state.w = roomW(pass, room);
      }
      // The typed passphrase is the first gate value; an admin change comes
      // sealed down the pair.
      state.gate = { v: pass, n: 0 };
      paintGate();
      // The module is warm by now, so the pacing of the passphrase exchanges has
      // a real clock to answer: see deriveRoomW and handshake.ts.
      own.warmed = true;
      // A room with no root in its id may have one recorded by the page that
      // opened it (boot.ts adoptThisRoot). Read it before the socket opens, so
      // the claim rule of step 0 already knows whose room this is.
      if (!rootFingerprint(room)) {
        try {
          const fp = await roomRoot(room);
          if (fp) setRoot(fp);
        } catch {
          /* no record here: an unrooted room */
        }
      }
      // The bans this browser holds are read before the socket opens, so the
      // first knock of a banned pair already meets the list. The read is local
      // and small; a browser that refuses the database leaves the list empty and
      // the call goes on as it did before this file existed.
      await banLoad();
      // The passphrase tries this browser has already spent in this room are
      // read before the socket opens too: the budget of a reload continues the
      // one the previous load ended with instead of starting again at zero.
      await passBudgetLoad(room);
      startSealedWorker();
      const made = JSON.parse(pqModule().gen());
      // The secret halves stay Uint8Arrays, so leave can zero them.
      state.identity = { xpub: made.xpub, ek: made.ek, xsk: b64d(made.xsk), dk: b64d(made.dk) };
      state.sid = b64e(crypto.getRandomValues(new Uint8Array(16)));
      canary(state.name);
      if (!sealingAvailable()) {
        state.sealFault = 'this browser cannot seal media frames, so no media is sent';
        state.mic = false;
        state.cam = false;
      }

      $('lobby').hidden = true;
      $('stage').hidden = false;
      // A phone folds the call to the picture; a tap brings the frame back.
      $('stage').classList.remove('chrome');
      applyImmersive();
      document.title = 'stanze - ' + room;
      $('chat-note').hidden = false;
      // The log this browser kept for this room comes back into the box, bounded
      // on the way in, and it is the one read of a stored log in a call.
      chatRestore();
      updatePinCount();
      setHash(room);
      callClock.begin();
      startSpeaking();

      prepareLocal();
      // The optional FastEnhancer model is fetched now, while the devices and the
      // socket come up, so picking that model later does not wait on it.
      prefetchNoise();
      if (sealingAvailable()) {
        // Devices are asked for before the signaling socket opens, so the first
        // offer already carries both tracks.
        try {
          await requestLocal();
        } catch {
          // Devices are optional; joining the room is not.
        }
      } else {
        updateButtons();
        say(state.sealFault + '; you joined without microphone and camera');
      }
      up.signaling.connectWS();
      // The world loads beside the mesh: it is a map over HTTP, and a room
      // without one keeps the call grid. A door that named a start area lands
      // the guest there instead of on the map's own spawn. This is the join of the
      // call, which is the one mount that may roll the character: a move inside a
      // room does not come through here at all (`roomworld.ts` `movePart`), and a
      // move between rooms is this page's next join of a browser that already has
      // its character stored, so the roll is spent once per browser and not once
      // per door.
      worldEnter(room, worldStart, worldMap, true).catch(() => {});
    } catch (err) {
      leave('');
      state.leaving = false;
      say(
        'cannot open a sealed room: ' +
          (err && (err as Error).message ? (err as Error).message : String(err)),
      );
    } finally {
      own.entering = false;
      const button = $('enter-btn');
      if (button) button.disabled = false;
    }
  } catch (err) {
    // The guard clears on every way out of the outer try.
    own.entering = false;
    throw err;
  }
}

// leaveFor is what a door that names a room calls. It leaves this room with no
// message and then joins the room the door named, landing on the start area the
// door named so the guest arrives in the doorway that led there rather than on
// the map's own spawn. The passphrase of the room being left opens the room being
// entered; nothing else about the room being left travels with the guest.
//
// The second join runs after `leave` finishes and this page holds no socket, so
// it does not meet the guard that stops a double submit.
function leaveFor(room: string, start: string) {
  if (state.leaving) return;
  const was = state.name;
  // The room being entered is opened by the passphrase this page joined the room
  // it is leaving with. It is read before `leave`, because the page has left the
  // room with that line and there is nothing left to read it from. The map of the
  // room being entered says where a guest lands, and the door's start area is
  // that place when it named one.
  const pass = joinedPass;
  leave('');
  if (was) $('name').value = was;
  enterRoom(room, pass, start || '');
}

setWorldLeave(leaveFor);

export function leave(message) {
  state.leaving = true;
  // The passphrase this call was opened with goes with the call. A door has read
  // it already (`leaveFor`, which runs before this function) and hands the next
  // join its own copy, so the room after this one is never opened with the key of
  // the room before it. It is cleared before the teardown, because a door that
  // joins the next room starts while that teardown is still running.
  joinedPass = '';
  up.signaling.cancelReconnect();
  if (state.ws) {
    const ws = state.ws;
    state.ws = null;
    ws.onclose = null;
    try {
      ws.close();
    } catch {
      /* already gone */
    }
  }
  if (state.screen) {
    stopTracks(state.screen);
    state.screen = null;
    if (state.screenTile) {
      state.screenTile.remove();
      state.screenTile = null;
    }
  }
  up.signaling.dropPeers();
  // The worker holds the pair keys and dies with the call; the wasm and the
  // long-term identity stay, only the per-call secrets are zeroed.
  if (state.worker) {
    state.worker.terminate();
    state.worker = null;
  }
  wipeIdentity();
  state.w = '';
  own.warmed = false;
  state.root = '';
  // passTries is not cleared here: the tries are this browser's in this room and
  // they outlive the call, so a leave and a rejoin of the same room continue the
  // budget rather than reset it. Only a proof the room accepted resets it.
  state.passRefusals = 0;
  counters.seqGaps = 0;
  state.gate = { v: null, n: 0 };
  state.auth = { n: -1, admins: [], by: '', sig: '' };
  if (gateOwn.authTimer) clearTimeout(gateOwn.authTimer);
  gateOwn.authTimer = null;
  state.wait = { on: false, n: 0 };
  state.kickedFps = new Set();
  // state.banned is not cleared here: that is the whole point of it. The rows
  // were written to this browser's database by a page that held the role to
  // remove a guest, and the next join of this room reads them back in banLoad.
  state.sid = '';
  counters.identityFailures = 0;
  state.keyWait.clear();
  state.frames = {};
  counters.encryptFrames = 0;
  counters.decryptFrames = 0;
  counters.chatSent = 0;
  counters.chatRecv = 0;
  counters.sideSent = 0;
  counters.sideRecv = 0;
  counters.oversizeFrames = 0;
  counters.replayDrops = 0;
  fileClearAll();
  counters.confirmFailures = 0;
  state.workerErrors = [];
  state.sealFault = '';
  counters.wireFrames = 0;
  state.wireLeaks = [];
  counters.clearSignaling = 0;
  state.canaries = new Set();
  state.samples = [];
  asrStop();
  omniStop();
  seatSelf(false);
  state.waitingRoom = false;
  state.hand = false;
  state.handTs = 0;
  state.insideFps.clear();
  paintWaiting();
  paintHandQueue();
  updatePinCount();
  $('chat-note').hidden = true;
  if (state.micTrack) stopQuietly(state.micTrack);
  if (state.camTrack) stopQuietly(state.camTrack);
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {});
    state.audioCtx = null;
  }
  if (state.playCtx) {
    state.playCtx.close().catch(() => {});
    state.playCtx = null;
  }
  stopLost();
  if (sfxOwn.sfxCtx) {
    sfxOwn.sfxCtx.close().catch(() => {});
    sfxOwn.sfxCtx = null;
  }
  sfxCache.clear();
  sfxOwn.sfxSource = null;
  state.mixer = null;
  state.micGain = null;
  state.micSource = null;
  audioOwn.denoise = null;
  state.denoiseOn = false;
  state.denoiseEngine = 'off';
  state.micAnalyser = null;
  state.meterPeak = 0;
  stopSpeaking();
  state.outStream = null;
  state.camTrack = null;
  state.micTrack = null;
  stopStats();
  clearStatsPanel();
  $('stats-panel').hidden = true;
  $('stats-btn').setAttribute('aria-pressed', 'false');
  state.spotlight = '';
  setLocalTile(null);
  worldLeave();
  $('stage-main').replaceChildren();
  $('self-pip').replaceChildren();
  $('self-pip').hidden = true;
  $('stage-rail').replaceChildren();
  $('stage-rail').hidden = false;
  callClock.end();
  menuSet(false);
  $('stage').hidden = true;
  $('lobby').hidden = false;
  applyImmersive();
  document.title = 'stanze';
  state.room = '';
  state.self = null;
  state.ice = [];
  state.iceAsked = false;
  state.fatal = '';
  state.reconnectDelay = 500;
  state.mic = false;
  state.cam = false;
  setAdmins([]);
  state.peers.clear();
  if ($('chat-log')) clearChat();
  setHash('');
  worldStart = '';
  worldMap = '';
  // The kind goes with the room. `enterRoom` asks again for the room it is about
  // to join, so a page that leaves a call and joins a world is a world from the
  // first frame of the wait, and a page that is back in the lobby is holding no
  // room's answer at all.
  roomModeReset();
  // Nor is the page making anything any more: the next join is what says so.
  noteRoomMaking('', '');
  // The room field keeps the last room, so another try needs no retyping.
  const was = state.room;
  if (was) $('room').value = was;
  else suggestRoom();
  if (message) {
    say(message);
    // The chat log goes with the call, so the lobby says why this page is back in it.
    const note = $('sealed-note');
    if (note) {
      note.hidden = false;
      note.textContent = message;
    }
  }
}
