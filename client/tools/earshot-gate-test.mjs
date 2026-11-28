/* No picture reaches a pair this page is not in a conversation with.
 *
 * The rule is the opsec one: a guest out of earshot must not be able to receive
 * this page's camera or screen at all, so no frame is ever encoded for it,
 * sealed for it, or handed to the relay on its behalf. Gating it at the
 * receiver only would be a mute, not a rule — the bytes would still arrive.
 *
 * `sendGate` keeps the rule when the conversation changes, but the track is
 * attached from four other places: the admission of a held guest, a camera or
 * screen device that comes on later, the publish of a new track, and the look
 * that hands the camera back. Each is driven here on a proved pair that is out
 * of earshot, and each has to leave the sender with no track.
 *
 *   node client/tools/earshot-gate-test.mjs
 */
'use strict';

import { check, client, element, pair, report, state, useState } from './pair-harness.mjs';

const { devices } = client;

useState();

const OTHER = '222222222222';
const MINE = '111111111111';

// A live fake track of one kind, the shape the device code passes around.
function track(kind) {
  return { kind, readyState: 'live', enabled: true, muted: false, stop() {} };
}

// routed sets what the presence layer believes about one pair. It is the module
// the senders ask, so the answer is the real one and not a stub of the call.
function routed(id, on) {
  const { presence } = client;
  presence.setRouted(id, on);
}

// wired is a proved pair with its senders built and no track on any of them,
// which is the state preparePeer leaves a pair in when it is out of earshot.
// sender is one RTCRtpSender as the code under test reads it: the track it
// carries, the parameters that say whether it has negotiated, and the one call
// that changes the track.
function sender(peer, kind) {
  return {
    track: null,
    getParameters: () => ({ encodings: [{ maxBitrate: 0 }] }),
    replaceTrack(t) {
      peer.tx[kind].sender.track = t;
      return Promise.resolve();
    },
  };
}

function wired(id) {
  const peer = pair(id);
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen']) peer.tx[kind] = { sender: sender(peer, kind) };
  peer.pass = { done: true, finished: true, peerOk: true };
  peer.waiting = false;
  peer.sealed = true;
  return peer;
}

const sent = (peer, kind) => {
  const tr = peer.tx[kind];
  return tr && tr.sender && tr.sender.track ? tr.sender.track.kind : 'none';
};

// ---- a camera that comes on while the pair is out of earshot
{
  const peer = wired(OTHER);
  routed(OTHER, false);
  state.self = MINE;
  state.cam = true;
  state.camTrack = track('video');
  state.outStream = { getTracks: () => [state.camTrack], getVideoTracks: () => [state.camTrack] };
  // The real path a newly attached camera takes: adoptCam publishes it.
  devices.attach(peer, 'video');
  check('a video track attached to a pair out of earshot is not sent', sent(peer, 'video') === 'none', {
    sent: sent(peer, 'video'),
  });

  // The same track, the same pair, now in the conversation: the gate is what
  // makes the difference, so this is the control that proves the check above
  // measured the rule and not a broken fixture.
  routed(OTHER, true);
  devices.attach(peer, 'video');
  check('the same track reaches a pair in earshot', sent(peer, 'video') === 'video', {
    sent: sent(peer, 'video'),
  });
}

// ---- a guest admitted while out of earshot
{
  const peer = wired(OTHER);
  routed(OTHER, false);
  peer.waiting = true;
  state.outStream = { getTracks: () => [track('audio'), track('video')], getVideoTracks: () => [] };
  state.peers.set(OTHER, peer);
  client.host.admitPeer(OTHER);
  check('an admitted guest out of earshot gets no picture', sent(peer, 'video') === 'none', {
    sent: sent(peer, 'video'),
  });
}

// ---- a screen share started while out of earshot
{
  const peer = wired(OTHER);
  routed(OTHER, false);
  state.screen = { getVideoTracks: () => [track('video')] };
  devices.attach(peer, 'screen');
  check('a screen share started out of earshot is not attached', sent(peer, 'screen') === 'none', {
    sent: sent(peer, 'screen'),
  });
}

// ---- the look handing the camera back
{
  const peer = wired(OTHER);
  routed(OTHER, false);
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [state.camTrack],
    getVideoTracks: () => [state.camTrack],
    removeTrack: () => {},
    addTrack: () => {},
  };
  client.look.lookStop(true);
  check('the camera handed back out of earshot is not attached', sent(peer, 'video') === 'none', {
    sent: sent(peer, 'video'),
  });
}

void element;
report();
