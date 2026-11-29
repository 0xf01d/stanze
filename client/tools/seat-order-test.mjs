/* A pair and its seat are one answer, in both orders they can arrive in.
 *
 * Issue #186, the half that survived #181. `applySeat` derives `peer.waiting`
 * from the server record now, so a guest whose pair already existed is moved by
 * the frame that names it. Two shapes were left:
 *
 *   the knock off the switch   `peers.ts` seeded every new pair
 *                              `waiting: !!state.waitingRoom && !state.waiting`,
 *                              and nothing asked the record first. `applySeat`
 *                              writes `state.waitingRoom` itself, so a page that
 *                              has read a held seat opens every later knock held
 *                              — whether the server seated that guest in or not.
 *   the seat before the pair   the server fans a decision out to the whole room,
 *                              so the frame can arrive before the knock that
 *                              makes the pair. With no pair, `applySeat` has
 *                              nothing to write, and the knock then read the
 *                              switch alone: `heldOutside` asks the record first,
 *                              so the pair is born on the answer the page already
 *                              has and `reachable` cannot disagree with
 *                              `insideOf` for the rest of the call.
 *   the media hand-over        a pair prepared while held had every sender
 *                              emptied by `attach` (it refuses a held pair), and
 *                              clearing the flag alone never put them back. The
 *                              seat that lets a remote guest in calls
 *                              `admitPeer(id)` for it, so the track follows the
 *                              flag in the same frame.
 *
 * Everything here drives the real modules: the real `ensurePeer`, the real
 * `applySeat`, the real `attach` under `admitPeer`. Nothing in `src/` is edited
 * for the test.
 *
 * Run against the tree before the change, with PAIR_SRC pointing at a copy of
 * `client/src`:
 *
 *   PAIR_SRC=/path/to/old/client/src node client/tools/seat-order-test.mjs
 *
 * and the first two blocks fail: a knock over a shut door is born held, and the
 * guest seated in stays held and unreachable.
 *
 *   node client/tools/seat-order-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { devices, gate, presence, pairRules } = client;

useState();

const SELF = '111111111111';
const GUEST = '222222222222';
const OTHER = '333333333333';

// reset puts the page where a join leaves it: this page inside, a running room,
// and no record beyond the seat that let this page in.
function reset() {
  gate.resetAdmission();
  state.self = SELF;
  state.room = 'seatorder';
  state.peers.clear();
  state.waiting = false;
  state.waitingRoom = false;
  state.leaving = false;
  state.admins = new Set();
  state.ws = { readyState: 1, send: () => {} };
  presence.setRouted(GUEST, false);
  presence.setRouted(OTHER, false);
}

// track is a live fake track of one kind, the shape the device code passes on.
function track(kind) {
  return { kind, readyState: 'live', enabled: true, muted: false, stop() {} };
}

// sender is one RTCRtpSender as `attach` reads it: the track it carries and the
// one call that changes it. An empty encodings list is a sender that has not
// negotiated yet — the state a pair is prepared in.
function sender(peer, kind) {
  return {
    track: null,
    encodings: [],
    getParameters() {
      return { encodings: [] };
    },
    setParameters() {
      return Promise.resolve();
    },
    replaceTrack(t) {
      peer.tx[kind].sender.track = t;
      return Promise.resolve();
    },
  };
}

// proved leaves one pair exactly as the handshake does: keys installed, the room
// proof done, a connection with one sender per kind and no track on any of them.
// `waiting` is untouched, which is the point — it is whatever the knock decided.
function proved(id) {
  const peer = pair(id);
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen']) peer.tx[kind] = { sender: sender(peer, kind) };
  peer.sealed = true;
  return peer;
}

const sent = (peer, kind) => {
  const tr = peer.tx[kind];
  return tr && tr.sender && tr.sender.track ? tr.sender.track.kind : 'none';
};

// settle lets one attachment land: `attach` calls `replaceTrack` and does not
// wait for it, so a check reads the sender one turn later.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// ------------------------------------------------- a knock over a shut door
//
// The room shuts its door while this page is inside. The record is what shuts it
// — `applySeat` derives the switch from a held seat — so the page has read the
// record before the knock arrives, which is the order the issue names.
{
  reset();
  const held = proved(OTHER);
  gate.applySeat(OTHER, SELF, false);
  check('a held seat shuts the switch', state.waitingRoom === true, {
    waitingRoom: state.waitingRoom,
  });
  check('and the pair it names reads held', held.waiting === true);

  // A guest knocks. The record has already seated it in — the server let it in
  // before the page's pair for it existed — and the knock must not overrule it.
  gate.applySeat(GUEST, SELF, true);
  const guest = proved(GUEST);
  check('the record already holds the guest inside', gate.insideOf(GUEST) === true);
  check(
    'a pair made after its seat is born on the record, not the switch',
    guest.waiting === false,
    { waiting: guest.waiting, waitingRoom: state.waitingRoom },
  );
  check('so the two answers agree', pairRules.reachable(guest) === gate.insideOf(GUEST));

  // And the other order still holds: no seat, switch shut, born held.
  gate.resetAdmission();
  state.peers.delete(OTHER);
  const held2 = proved(OTHER);
  check('with no seat and the switch shut the pair is born held', held2.waiting === true, {
    waiting: held2.waiting,
    waitingRoom: state.waitingRoom,
  });
}

// ------------------------------------------- the flag clears, the track follows
//
// A pair prepared while the room holds it is left with every sender empty: the
// flag is a rule `attach` reads, not a mute, so no track was ever put on. The
// seat that lets the guest in has to hand them over, or the guest is reachable
// for sealed news and still silent and dark for the whole call.
{
  reset();
  state.waitingRoom = true;
  state.outStream = {
    getTracks: () => [state.micTrack, state.camTrack],
    getVideoTracks: () => [state.camTrack],
  };
  state.micTrack = track('audio');
  state.camTrack = track('video');
  const guest = proved(GUEST);
  guest.pass = { done: true, finished: true, peerOk: true };
  guest.waiting = true;
  presence.setRouted(GUEST, true);
  for (const kind of ['audio', 'video']) devices.attach(guest, kind);
  check(
    'a held pair carries no track at all',
    sent(guest, 'audio') === 'none' && sent(guest, 'video') === 'none',
    {
      audio: sent(guest, 'audio'),
      video: sent(guest, 'video'),
    },
  );

  gate.applySeat(GUEST, SELF, true);
  check('the seat clears the flag', guest.waiting === false);
  check('and the record holds the guest in', gate.insideOf(GUEST) === true);
  await settle();
  check('a guest let in is handed this page voice', sent(guest, 'audio') === 'audio', {
    audio: sent(guest, 'audio'),
  });
  check('and its picture', sent(guest, 'video') === 'video', { video: sent(guest, 'video') });

  // The control: `attach` on its own puts nothing back, because nothing calls it
  // — a cleared flag with no hand-over leaves the pair exactly as empty as the
  // room held it, which is the frame the fix adds.
  state.peers.delete(OTHER);
  const quiet = proved(OTHER);
  quiet.pass = { done: true, finished: true, peerOk: true };
  quiet.waiting = true;
  presence.setRouted(OTHER, true);
  for (const kind of ['audio', 'video']) devices.attach(quiet, kind);
  quiet.waiting = false;
  await settle();
  check('a cleared flag alone puts no track back', sent(quiet, 'audio') === 'none', {
    audio: sent(quiet, 'audio'),
  });
}

// ----------------------------------------- the media follows one frame, not two
//
// A seat that holds a pair keeps the flag and the tracks off it, and a second
// seat that lets it in is the only thing that changes either. Nothing is handed
// to a guest on a frame that does not name it.
{
  reset();
  state.outStream = {
    getTracks: () => [state.micTrack],
    getVideoTracks: () => [],
  };
  state.micTrack = track('audio');
  const guest = proved(GUEST);
  guest.pass = { done: true, finished: true, peerOk: true };
  gate.applySeat(GUEST, SELF, false);
  presence.setRouted(GUEST, true);
  devices.attach(guest, 'audio');
  check('a seat that holds the guest keeps the voice off it', sent(guest, 'audio') === 'none', {
    audio: sent(guest, 'audio'),
  });
  check('and the flag is the seat it was read from', guest.waiting === true);

  gate.applySeat(OTHER, SELF, true);
  await settle();
  check('a seat for another page hands this page nothing', sent(guest, 'audio') === 'none', {
    audio: sent(guest, 'audio'),
  });

  gate.applySeat(GUEST, SELF, true);
  await settle();
  check(
    'the seat with the guest named is what hands the voice over',
    sent(guest, 'audio') === 'audio',
  );
}

report();
