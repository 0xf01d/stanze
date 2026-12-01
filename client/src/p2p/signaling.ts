/*
 The websocket frames, both directions.
*/

import { state } from '../state/state.js';

// The state only this module owns: `state` is the page's, and these
// are not shared with any other module.
export const own = {
  reconnectTimer: null,
  // gone is the set of ids whose `peer-left` this socket has taken. A frame
  // from one of them is a frame that crossed its own leave on the wire, and
  // the pair it would build is a ghost with no connection and no keys.
  //
  // It is deliberately the *left* set and not a set of ids the server named:
  // the server sends `peer-joined` only for a guest arriving after this page,
  // so a set filled from those frames is empty for the guest who was already
  // in the room — and that is the ordinary case for the second joiner, whose
  // pair starts with an `enc` from somebody it was never introduced to. A
  // first join on a fresh socket has taken no leaves, so it drops nothing.
  //
  // The set is let go with the socket in connectWS: an id a later socket
  // mints is accepted again.
  gone: null,
};
import { say, setAdmins } from '../state/util.js';
import { send, wsURL } from '../ui/menu.js';
import { markAdmins, paintWaiting, updateCount } from '../room/host.js';
import { paintHandQueue } from '../ui/flags.js';
import { sendState } from '../ui/flags.js';
import { dropPeer, ensurePeer, rtcConfig } from './peers.js';
import { leave, roomBeenNote, roomJoinMode, roomMakingDone } from '../room/room.js';
import { playSfx, startLost, stopLost } from '../state/sfx.js';
import { sealedHandleOpaque, sealedRestart, sealedSendPub } from './handshake.js';
import { curtainReady } from './curtain.js';
import { asrProbe, omniProbe } from '../audio/asr.js';
import { auditWire } from './audit.js';
import { applySeat, resetAdmission, resealOnLeave, seatSelf, startAuthSeed } from './gate.js';
import { isWorld, route } from '../room/roomworld.js';
import { adoptRoomMode } from '../room/roommode.js';

// Every failure the server can name has a line, so no code is silence.
const ERROR_LINES: Record<string, string> = {
  'too-big': 'a frame was too large for the relay; that link starts again',
  'relay-off':
    'this server offers no relay; guests that cannot reach each other directly will not connect',
  'relay-exhausted':
    'the relay was already given to this connection; leave and join again for a new one',
  'bad-message': 'the server could not read a frame this page sent; the link may be out of date',
  // The server refuses an `enc` payload that is not a JSON string, which is the
  // sender's bug and not this page's: the receiver never took the frame, so the
  // channel is out of step and one side has to notice. Say so instead of
  // failing in silence.
  'bad-frame': 'a sealed frame arrived malformed and was not delivered; that link starts again',
};

// ---------------------------------------------------------------- signaling
export function dropPeers() {
  for (const id of [...state.peers.keys()]) dropPeer(id);
}

// scheduleReconnect retries the signaling socket with a capped backoff. The
// camera and the microphone stay open across a reconnect, so a short network
// drop does not need a click from the user.
function scheduleReconnect() {
  if (state.leaving || state.fatal || own.reconnectTimer) return;
  const delay = state.reconnectDelay;
  state.reconnectDelay = Math.min(state.reconnectDelay * 2, 10000);
  own.reconnectTimer = setTimeout(() => {
    own.reconnectTimer = null;
    if (!state.leaving && !state.fatal) connectWS();
  }, delay);
}

function clearReconnectTimer() {
  if (own.reconnectTimer) clearTimeout(own.reconnectTimer);
  own.reconnectTimer = null;
}

export function cancelReconnect() {
  clearReconnectTimer();
  state.reconnectDelay = 500;
}

// badFrame is the one error code whose fault is a pair and not the socket. The
// server refuses an `enc` payload that is not a JSON string, and the receiver's
// sequence counter never saw that frame: every later frame of the pair fails
// the counter and the pair is silently dead for the rest of the call. The frame
// names no peer, so this page cannot restart one link; the honest answer is the
// one a gap gets. Every pair that proved the passphrase starts again (new keys
// in the worker, a fresh handshake over the live socket), so a pair out of step
// is built again instead of left silent.
//
// The restart is reported and not repaired blindly. A sender that keeps sending
// malformed frames keeps every pair restarting, which is worse than the one
// dead link, so a second bad-frame inside BAD_FRAME_PROBE_MS is said and not
// acted on: the fault is the sender's, and restarting the room on every frame it
// sends is the outage this handler must not cause. The window is long enough for
// one round of a link to come back and report itself, and short enough that a
// fault that goes away and comes back is handled again.
const BAD_FRAME_PROBE_MS = 20000;
let badFrameAt = 0;

function restartAfterBadFrame() {
  let restarted = 0;
  for (const peer of state.peers.values()) {
    // Only a pair that proved the passphrase has a counter to reset. A pair
    // still in its handshake keeps the exchange it is in: a restart here would
    // throw away a proof that has not finished, which is the passphrase budget
    // spent for nothing.
    if (!peer.pass || !peer.pass.done) continue;
    sealedRestart(peer, true);
    restarted += 1;
  }
  return restarted;
}

function badFrame() {
  const now = Date.now();
  const first = now - badFrameAt > BAD_FRAME_PROBE_MS;
  badFrameAt = now;
  const restarted = first ? restartAfterBadFrame() : 0;
  let line = ERROR_LINES['bad-frame'];
  if (restarted) line += ' (' + restarted + (restarted === 1 ? ' link' : ' links') + ')';
  else if (!first)
    line += '; it arrived again before the last restart settled, so the links were left alone';
  say(line);
  return { restarted, first };
}

export function connectWS() {
  clearReconnectTimer();
  // Every id the last socket had is finished before the join goes out.
  own.gone = new Set();
  if (state.ws) {
    const old = state.ws;
    state.ws = null;
    old.onclose = null;
    try {
      old.close();
    } catch {
      /* already gone */
    }
  }

  let ws;
  try {
    ws = new WebSocket(wsURL());
  } catch {
    scheduleReconnect();
    return;
  }
  state.ws = ws;

  ws.onopen = () => {
    if (state.ws !== ws || state.leaving) return;
    state.reconnectDelay = 500;
    stopLost();
    // The join carries no name and no passphrase: the server announces every
    // peer as its placeholder, and the real name travels sealed once the keys
    // exist. A wrong passphrase fails the sealed exchange, never a server check.
    //
    // It does carry the room's kind, and only when this page is making the room:
    // the lobby's pick for a name this browser has never been in, and nothing at
    // all for a join of a room that exists. An empty mode is the server's "no
    // kind asked for", which `hub.joinMode` answers with the default for a room
    // it makes and ignores outright for a room already in the map, so a later
    // join of an existing room cannot flip it (issue #160).
    send({ t: 'join', room: state.room, mode: roomJoinMode() });
  };

  ws.onmessage = (event) => {
    if (state.ws !== ws || state.leaving) return;
    auditWire('in', event.data);
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    handle(msg);
  };

  ws.onclose = () => {
    if (state.ws !== ws) return;
    state.ws = null;
    if (state.leaving) return;
    // The old peer id dies with the old socket, so the remote connections go
    // with it; the join after the reconnect rebuilds them.
    dropPeers();
    if (state.fatal) {
      leave(state.fatal);
      return;
    }
    say('connection lost, reconnecting');
    startLost();
    scheduleReconnect();
  };

  ws.onerror = () => {
    // A close event follows and does the bookkeeping.
  };
}

export function handle(msg) {
  // Kick, mute and role change travel sealed, so the only clear frames with a
  // meaning of their own are a terminal join error and a leave.
  if (msg.t === 'error') {
    if (msg.code === 'unavailable') {
      // No passphrase check reaches the server, so this code means a malformed
      // id or a full room.
      state.fatal = 'room unavailable or full';
      leave(state.fatal);
    } else if (msg.code === 'sealed-only') {
      // Only a page from before the sealed handshake still asks for a clear
      // relay; a reload is the whole fix.
      state.fatal = 'this page is out of date; reload it to join';
      leave(state.fatal);
    } else if (msg.code === 'bad-frame') {
      // A malformed sealed frame is a pair's problem, not the socket's: the
      // handler restarts the pairs that proved the passphrase and says so.
      badFrame();
    } else if (ERROR_LINES[msg.code]) say(ERROR_LINES[msg.code]);
    return;
  }
  switch (msg.t) {
    case 'ice':
      // The relay list rides its own frame: a failed pair gathers again with it.
      state.ice = msg.ice || [];
      for (const one of state.peers.values()) {
        try {
          one.pc?.setConfiguration(rtcConfig());
          one.pc?.restartIce();
        } catch {
          /* closed pair */
        }
      }
      break;
    case 'joined': {
      state.self = msg.self;
      state.ice = msg.ice || [];
      // The room says what it is before anything is drawn: a world loads its map
      // and a call room never asks for one. This is the room's answer and the
      // only thing that sets the mode, so the reconnect path lands in the same
      // app the first join did.
      adoptRoomMode(msg.mode);
      // A new socket is a new peer id, so the admission record of the last join
      // says nothing about this one. The clear, and the held default beside it,
      // are the state BEFORE this frame and never the answer to it: they are
      // written here, in that order, so the frame below has the last word.
      resetAdmission();
      seatSelf(true);
      // And then the frame answers, once. The seat it carries is the server's
      // record of this page and the only writer of it: `in: true` is the room
      // inside now, and `in: false` — or no seat at all, which leaves the two
      // statements above standing — is held. The door inside that same seat is
      // kept even when the page is held, because `doorId` is what lets a held
      // page knock instead of waiting for a member to notice it (issue #182).
      if (msg.admit) applySeat(msg.admit.of, msg.admit.right, msg.admit.in);
      // The room is seated, so this page is no longer making one: a reconnect
      // asks for no kind at all. And this browser has now been inside it, which
      // is the record that keeps a later join of the same name from asking for a
      // different kind (issue #160).
      roomMakingDone();
      roomBeenNote(state.room);
      // No relay ask here. A credential is minted for one named pair, so the
      // page asks once a pair has proved itself (handshake.ts sealedProved),
      // and a join with nobody in the room has no pair to name. The mark is the
      // socket's: a new socket is a new connection, and the server counts one
      // credential per connection.
      state.iceAsked = false;
      // Only the reconnect notice ends here. A device or sealing notice that
      // the join itself wrote stays up until the guest has read it.
      if (state.notice === 'connection lost, reconnecting') say('');
      // Every join is a new socket and a new peer id, so the role and the
      // switch start from nothing here: both are sealed commits that arrive
      // over the pairs. This page's own seat is not one of them, and it was
      // written above from the frame itself.
      state.auth = { n: -1, admins: [], by: '', sig: '' };
      setAdmins([]);
      asrProbe();
      omniProbe();
      // Discovery is the room's own and never the server's: one broadcast
      // bundle, and every member answers with its own. There is deliberately no
      // roster branch here. A `peers` array on this frame would be an unproven
      // list handed out by the relay, and the page would answer it by sending
      // its key bundle to ids nobody confirmed. The field is gone from
      // `serverMsg` for the same reason: a one-line change must not be able to
      // bring the trust back.
      //
      // The bundle no longer carries an identity (issue #226), so this is a
      // knock and not a claim: it says "here are my per-call halves", the pair
      // then trades identities sealed under the curtain between those halves,
      // and only a hello whose signature checks proves who anybody is. `pub` is
      // answered by `sealedOnPub` for the members that were already here, and it
      // answers for itself in the same place, so a join needs no second frame
      // and no ordering.
      //
      // A page that cannot derive the curtain does not join. The no-X25519
      // fallback published the long-term key in the clear to keep such a page in
      // the room, and it could not pair with a page that can derive — so it was
      // a room split in two, silently. WebCrypto X25519 shipped in Chrome 133,
      // Firefox 132 and Safari 17.4; a browser older than that is told so
      // instead of being handed a weaker call.
      const joinedSocket = state.ws;
      const joinedSelf = state.self;
      curtainReady().then((can) => {
        if (state.leaving || state.ws !== joinedSocket || state.self !== joinedSelf) return;
        if (can) sealedSendPub(null).catch(() => {});
        else {
          state.fatal = 'this browser cannot seal a call (it has no X25519); update it to join';
          leave(state.fatal);
        }
      });
      startAuthSeed();
      markAdmins();
      paintWaiting();
      // Tell the room the microphone and camera state; only the flags travel.
      sendState();
      updateCount();
      break;
    }
    case 'peer-joined': {
      if (!msg.peer || !msg.peer.id) break;
      // The server sends this for a guest in the room, and it is the only thing
      // that makes a later frame from that guest a frame this page takes.
      own.gone.delete(msg.peer.id);
      // A knock: an opaque id and nothing else. Whether this guest waits is
      // our own sealed switch, not a server flag.
      const peer = ensurePeer(msg.peer.id);
      markAdmins();
      paintWaiting();
      paintHandQueue();
      sealedSendPub(peer).catch(() => {});
      // No map up yet: every pair is in the conversation, so this guest is heard.
      if (!isWorld()) route([...state.peers.values()]);
      playSfx('joined');
      break;
    }
    case 'peer-left': {
      own.gone.add(msg.from);
      dropPeer(msg.from);
      state.admins.delete(msg.from);
      resealOnLeave(msg.from);
      markAdmins();
      paintWaiting();
      playSfx('left');
      break;
    }
    case 'admit': {
      // The admission record, from the server that keeps it. Every decision is
      // one frame about one guest, and the page applies it as a permission: the
      // seat it reads here is the only thing that decides whether that guest may
      // speak. No sealed message can reach this path.
      if (!msg.admit) break;
      applySeat(msg.admit.of, msg.admit.right, msg.admit.in);
      break;
    }
    case 'enc': {
      // A frame from an id whose `peer-left` this socket already took is a
      // frame that crossed its own leave on the wire. `sealedHandleOpaque`
      // builds a pair for an id it does not know, so without this test the
      // guest comes back as a ghost with no connection and no keys, and
      // nothing names it again.
      //
      // The test is against the ids that LEFT, not against ids the server
      // announced: `peer-joined` reaches this page only for a guest arriving
      // after it, so a whitelist built from those frames rejects the guest
      // who was already in the room — the second joiner's ordinary case, and
      // the bug that made every pair fail to form in one direction.
      if (own.gone.has(msg.from)) break;
      if (typeof msg.b === 'string') sealedHandleOpaque(msg.from, msg.b);
      break;
    }
  }
  // A clear description, a candidate, a toggle, a role, a kick and a waiting
  // flag all have no case here on purpose: every one arrives sealed, so the
  // server can not send one and hope this page acts on it.
}
