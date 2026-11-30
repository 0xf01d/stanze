/* No track reaches a pair this page is not in a conversation with — the voice
 * included, and that is the case this file was written for.
 *
 * The rule is the opsec one: a guest out of earshot must not be able to receive
 * this page's voice, camera or screen at all, so no frame is ever encoded for
 * it, sealed for it, or handed to the relay on its behalf. Gating it at the
 * receiver only would be a mute, not a rule — the bytes would still arrive, and
 * `remoteGain` in `volume.ts` is a receiver side number a modified client can
 * set back to 1. Audio being exempt from this gate was issue 167: the one kind
 * where the bytes are the product.
 *
 * `sendGate` keeps the rule when the conversation changes, but the track is
 * attached from four other places: the admission of a held guest, a camera or
 * screen device that comes on later, the publish of a new track, and the look
 * that hands the camera back. Each is driven here on a proved pair that is out
 * of earshot, and each has to leave the sender with no track.
 *
 * The three audio blocks are the finding, the trap and the return path:
 *
 *   no track     an out of earshot pair has NO audio on its sender, not a zero
 *                gain. This is the difference between routing and loudness and
 *                it failed on the code before the change;
 *   prepared     a pair prepared while un-routed and routed a tick later ends
 *                with a live audio track. It failed when only the earshot arm
 *                was changed, because `isAttached` called an un-negotiated
 *                sender attached and nothing re-attached after the description;
 *   the return   a routed pair that walks out and back gets the track again, on
 *                the same transceiver and with no new negotiation;
 *   the podium   the megaphone routes a whole pair, and now the voice follows
 *                that route exactly as the pictures always did: a pair the stage
 *                turns on carries voice and camera, a pair it leaves off carries
 *                neither. Routing was already pair-level, so a podium sounds the
 *                same as before; audio simply stops being the one kind that
 *                skipped the sender-side rule.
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
// that changes the track. `encodings` empty is the sender of a pair that has not
// negotiated yet — the shape `preparePeer` leaves behind, and the one the
// `isAttached` hole was about.
function sender(peer, kind, encodings = [{ maxBitrate: 0 }]) {
  return {
    track: null,
    encodings,
    getParameters() {
      return { encodings: this.encodings.map((enc) => ({ ...enc })) };
    },
    setParameters(params) {
      this.encodings = params.encodings.map((enc) => ({ ...enc }));
      return Promise.resolve();
    },
    replaceTrack(t) {
      peer.tx[kind].sender.track = t;
      return Promise.resolve();
    },
  };
}

function wired(id, encodings) {
  const peer = pair(id);
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen'])
    peer.tx[kind] = { sender: sender(peer, kind, encodings) };
  peer.pass = { done: true, finished: true, peerOk: true };
  peer.waiting = false;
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

// routeBy walks every pair through the real routing rule — `proximity.ts`
// `judge`, the one decider — and then asks `setRouted` the way `roomworld.ts`
// `route` does. It is here for the podium block: the megaphone must reach the
// senders through the same two calls as an ordinary near pair.
function routeBy(selfId, guests, peers) {
  const rule = new client.proximity.Proximity();
  const heard = new Set(rule.build(selfId, guests));
  for (const peer of peers) {
    if (client.presence.isRouted(peer.id) !== heard.has(peer.id))
      client.presence.setRouted(peer.id, heard.has(peer.id));
  }
  // The stage's outward half, on the same judgement. `roomworld.ts` `step` makes
  // these two calls in this order, so a test that only made the first would be
  // measuring a page that does not exist. The guard is for a run against the tree
  // before this change, where the answer does not exist yet: the podium checks
  // below then fail on their own terms instead of crashing on a missing name.
  if (typeof rule.voiceIds === 'function' && client.presence.setVoiceReach)
    client.presence.setVoiceReach(rule.voiceIds());
  return heard;
}

const guestAt = (at, zonesHere) => ({
  at: { x: at.x, y: at.y },
  zones: zonesHere.map((z) => ({ id: z.id, kind: z.kind, proximity: z.proximity })),
  full: '',
});
const stage = { id: 'stage', kind: 'speaker', proximity: 96 };
const lobby = { id: 'lobby', kind: '', proximity: 96 };
const yard = { id: 'yard', kind: '', proximity: 96 };
const PODIUM = { x: 40, y: 40 };
const ACROSS = { x: 2400, y: 1900 };
const ELSEWHERE = { x: 2400, y: 40 };
// AUDIENCE_FLOOR is the middle of the room: further than any bubble from the
// stage, and inside `megaphone.ts` SPEAKER_REACH (1600), so the pair is a stage
// pair and not a neighbour pair. It is where a listener sits for a talk (#188).
const AUDIENCE_FLOOR = { x: 520, y: 40 };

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
  check(
    'a video track attached to a pair out of earshot is not sent',
    sent(peer, 'video') === 'none',
    {
      sent: sent(peer, 'video'),
    },
  );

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

// ---- the finding: a pair out of earshot has no voice on its sender
// Not a zero gain. `remoteGain` is a receiver side number; a modified client can
// set it back to 1, and then it hears the voice of a guest the map moved it away
// from. The sender is where the bytes are decided, so that is what is read.
{
  const peer = wired(OTHER);
  routed(OTHER, false);
  state.mic = true;
  state.micTrack = track('audio');
  state.outStream = { getTracks: () => [state.micTrack], getVideoTracks: () => [] };
  devices.attach(peer, 'audio');
  check(
    'a voice attached to a pair out of earshot leaves no track on the sender',
    peer.tx.audio.sender.track === null,
    { track: peer.tx.audio.sender.track && peer.tx.audio.sender.track.kind },
  );

  // The control: the same track, the same pair, in the conversation.
  routed(OTHER, true);
  devices.attach(peer, 'audio');
  check('the same voice reaches a pair in earshot', sent(peer, 'audio') === 'audio', {
    sent: sent(peer, 'audio'),
  });
}

// ---- the trap: prepared while un-routed, routed on a later tick
// This is the real path: `preparePeer` builds the three transceivers on a pair
// the proof has just released, and the route tick may only reach it afterwards.
// The senders of a fresh transceiver have no encodings yet, so `isAttached` must
// not read that as "already holds the track": nothing re-attaches after the
// description, and a pair that joined this way would hold video and no voice for
// ever. `setRouted` is what gives it the voice, and it is the same call that
// gives it the picture.
{
  const peer = pair(OTHER);
  routed(OTHER, false);
  peer.pass = { done: true, finished: true, peerOk: true };
  peer.waiting = false;
  state.micTrack = track('audio');
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [state.micTrack, state.camTrack],
    getVideoTracks: () => [state.camTrack],
  };
  // The fake connection's senders do not hold what they are given, so they are
  // made to store it here; that is the one thing this block adds to the fixture.
  devices.preparePeer(peer);
  for (const kind of ['audio', 'video', 'screen']) {
    const send = peer.tx[kind].sender;
    send.track = null;
    send.encodings = [];
    send.replaceTrack = (t) => {
      send.track = t;
      return Promise.resolve();
    };
  }
  check(
    'a pair prepared while un-routed is built with no voice on its senders',
    peer.tx.audio.sender.track === null && peer.tx.video.sender.track === null,
    { audio: peer.tx.audio.sender.track, video: peer.tx.video.sender.track },
  );

  // The tick that discovers the pair is inside: no renegotiation, no new
  // transceiver, just the one path every other attach site uses.
  const transceiver = peer.tx.audio;
  const added = peer.pc.added;
  routed(OTHER, true);
  await settle();
  check(
    'a pair prepared un-routed and then routed ends with a live voice track',
    sent(peer, 'audio') === 'audio',
    { sent: sent(peer, 'audio'), encodings: peer.tx.audio.sender.encodings.length },
  );
  check(
    'and it is the transceiver the prepare built, with no new negotiation',
    peer.tx.audio === transceiver && peer.pc.added === added,
    { same: peer.tx.audio === transceiver, added: peer.pc.added, before: added },
  );
}

// ---- the return path: out of earshot and back, without a renegotiation
{
  const peer = wired(OTHER);
  state.micTrack = track('audio');
  state.outStream = { getTracks: () => [state.micTrack], getVideoTracks: () => [] };
  const transceiver = peer.tx.audio;
  routed(OTHER, true);
  devices.attach(peer, 'audio');
  check('a routed pair carries the voice', sent(peer, 'audio') === 'audio', {
    sent: sent(peer, 'audio'),
  });

  routed(OTHER, false);
  check(
    'walking out of earshot takes the voice off the sender',
    peer.tx.audio.sender.track === null,
    {
      track: peer.tx.audio.sender.track,
    },
  );

  routed(OTHER, true);
  await settle();
  check('walking back into earshot puts the same voice back', sent(peer, 'audio') === 'audio', {
    sent: sent(peer, 'audio'),
  });
  check(
    'the return costs no new transceiver and no new negotiation',
    peer.tx.audio === transceiver && peer.tx.audio.sender.track === state.micTrack,
    { same: peer.tx.audio === transceiver, track: sent(peer, 'audio') },
  );
}

// ---- the podium: the megaphone routes a pair, and voice follows that route
// `megaphone.ts` puts a `speaker` zone into `judge` as a fifth input to the one
// rule, so a pair the stage turns on is routed exactly as a near pair is. What
// this block pins is that the voice is now on that route and not beside it: a
// guest heard from the stage gets the voice and the camera on its senders, and
// a guest the stage does not reach gets neither — the same answer for all three
// kinds, which is what audio was missing. The asymmetry the megaphone header
// admits is untouched: a route is a property of a pair, so the page on the stage
// offers its camera on that pair too, as it always has.
{
  const peer = wired(OTHER);
  state.micTrack = track('audio');
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [state.micTrack, state.camTrack],
    getVideoTracks: () => [state.camTrack],
  };
  const guests = new Map([
    [OTHER, guestAt(PODIUM, [stage])],
    // The listener is across the room, inside `SPEAKER_REACH` and outside any
    // bubble: a stage is heard at a distance, and since #188 that distance is one
    // room rather than the map. (1200,900) is the far corner and is a separate
    // block below, which is the case the issue is about.
    [MINE, guestAt(AUDIENCE_FLOOR, [lobby])],
  ]);
  // The block starts from a pair nobody has routed, so the only thing that can
  // put a track on it is the route below.
  client.presence.setRouted(OTHER, false);
  const heard = routeBy(MINE, guests, [peer]);
  check(
    'the stage routes the pair, as the megaphone rule says',
    heard.has(OTHER) && client.presence.isRouted(OTHER),
    { heard: heard.has(OTHER), routed: client.presence.isRouted(OTHER) },
  );
  await settle();
  check(
    'a guest heard from the podium gets the voice and the camera on its senders',
    sent(peer, 'audio') === 'audio' && sent(peer, 'video') === 'video',
    { audio: sent(peer, 'audio'), video: sent(peer, 'video') },
  );

  // The speaker steps off the stage and walks to the far corner: the pair is
  // judged again as two neighbours, and every kind leaves together. Had audio
  // kept its exemption it would still be crossing here.
  guests.set(OTHER, guestAt(ELSEWHERE, [yard]));
  const after = routeBy(MINE, guests, [peer]);
  await settle();
  check(
    'the same guest off the stage carries no kind at all',
    !after.has(OTHER) && sent(peer, 'audio') === 'none' && sent(peer, 'video') === 'none',
    {
      audio: sent(peer, 'audio'),
      video: sent(peer, 'video'),
      routed: client.presence.isRouted(OTHER),
    },
  );
}

// ---- the podium from the stage's own side: the voice crosses, nothing else
// This is the half the block above does not reach. `hearsSpeaker` reads `them`
// only, so the page standing on the stage judges the same pair 'far' and routes
// nothing — the reach goes outward from the stage and the stage gains no
// audience. Gating the voice on `isRouted` alone therefore left the talk with no
// track on the far end, which is a worse bug than the one this file was written
// for: a talk nobody can hear. The stage's outward half is `voiceIds`, and what
// this block pins is that it opens the microphone and nothing else, so a talk is
// heard and still not seen and the stage still hears nothing back.
{
  const peer = wired(OTHER);
  state.micTrack = track('audio');
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [state.micTrack, state.camTrack],
    getVideoTracks: () => [state.camTrack],
  };
  // This page is on the stage; the guest is a listener across the room, inside
  // `SPEAKER_REACH` and outside any bubble (#188: the reach is a room, not a map).
  const guests = new Map([
    [MINE, guestAt(PODIUM, [stage])],
    [OTHER, guestAt(AUDIENCE_FLOOR, [lobby])],
  ]);
  client.presence.setRouted(OTHER, false);
  const heard = routeBy(MINE, guests, [peer]);
  await settle();
  check(
    'the stage itself routes nothing: the audience is what hears it',
    !heard.has(OTHER) && client.presence.isRouted(OTHER) === false,
    { heard: heard.has(OTHER), routed: client.presence.isRouted(OTHER) },
  );
  check(
    'and the talk still carries the voice, so the audience has something to play',
    sent(peer, 'audio') === 'audio',
    { audio: sent(peer, 'audio') },
  );
  check(
    'the stage offers no picture and no screen on that pair',
    sent(peer, 'video') === 'none' && sent(peer, 'screen') === 'none',
    { video: sent(peer, 'video'), screen: sent(peer, 'screen') },
  );

  // A guest this page is not on a stage for gets nothing at all: the outward
  // half is the stage, not a second route for everybody.
  const away = wired('333333333333');
  state.peers.set('333333333333', away);
  const off = routeBy(
    MINE,
    new Map([
      [MINE, guestAt(PODIUM, [lobby])],
      ['333333333333', guestAt(ACROSS, [yard])],
    ]),
    [away],
  );
  await settle();
  check(
    'off the stage the same page carries no voice to a stranger',
    !off.has('333333333333') && sent(away, 'audio') === 'none',
    { routed: client.presence.isRouted('333333333333'), audio: sent(away, 'audio') },
  );
}

// ---- #188: the podium is a place, and the place is a number the sender writes
// The half above is the honest room. This block is the same page, the same track
// and the same stage, with the listener at the far corner of the map: outside
// `megaphone.ts` SPEAKER_REACH. Before #188 the reach came from the zone alone, so
// a peer that sealed a frame naming a pixel inside a speaker rectangle was heard
// from wherever it actually stood. The bound is the listener's own place, so the
// far corner is silence — and the voice never reaches a sender, which is the
// track and not a gain.
{
  const peer = wired(OTHER);
  state.micTrack = track('audio');
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [state.micTrack, state.camTrack],
    getVideoTracks: () => [state.camTrack],
  };
  client.presence.setRouted(OTHER, false);
  // The stage's own page, with a listener at the far corner: nothing crosses.
  const fromStage = routeBy(
    MINE,
    new Map([
      [MINE, guestAt(PODIUM, [stage])],
      [OTHER, guestAt(ACROSS, [lobby])],
    ]),
    [peer],
  );
  await settle();
  check(
    'a listener across the map is not on the stage pair (#188)',
    !fromStage.has(OTHER) && sent(peer, 'audio') === 'none',
    { routed: client.presence.isRouted(OTHER), audio: sent(peer, 'audio') },
  );
  // And the listener's own page, hearing a stage that claims a place across the
  // map: a claim of a far stage is a claim this page bounds, so the pair is not
  // routed and the microphone of the claimant does not cross.
  const claim = wired('444444444444');
  state.peers.set('444444444444', claim);
  const heard = routeBy(
    MINE,
    new Map([
      [MINE, guestAt(ACROSS, [lobby])],
      ['444444444444', guestAt(PODIUM, [stage])],
    ]),
    [claim],
  );
  await settle();
  check(
    'a stage claim across the map is not heard (#188)',
    !heard.has('444444444444') && client.presence.isRouted('444444444444') === false,
    { routed: client.presence.isRouted('444444444444') },
  );
}

// ---- the reach after the route: a microphone the route did not write
// The two calls `roomworld.ts` makes per tick arrive in that order, and the
// reach is written second. It is the page's own half of a talk: it opens the
// microphone on a pair the route leaves closed, because the far end judges the
// same pair from its own place (#188). On an ordinary pair the route holds open,
// both calls write the same live track, and the order hides which one wrote it.
//
// The pair here is routed `both` and its sender is empty when the reach is
// written. That is the state a device event leaves behind: the microphone comes
// back through a publish, an admission or a camera, and the reach, the route and
// the device path all answer for the same sender. The reach may only open a pair
// the route leaves closed, so on a routed pair it must not write a live track.
// The old code called `attach` with `undefined` for that case, and `undefined`
// is the live microphone of `outStream`, so the reach wrote one.
{
  // The module memory holds the pair id from the blocks above, so it is dropped
  // first: `forgetRoute` is the one call that does it.
  client.presence.forgetRoute(OTHER);
  client.presence.setVoiceReach([]);
  const peer = wired(OTHER);
  state.peers.set(OTHER, peer);
  state.mic = true;
  state.micTrack = track('audio');
  state.outStream = { getTracks: () => [state.micTrack], getVideoTracks: () => [] };
  // The route opened this pair, and the sender is empty. The device event is
  // where the track comes back, so the block starts from the state that event
  // leaves and not from the one the route leaves: the route's own write is put
  // back below, and the check after it is the control.
  client.presence.setRouted(OTHER, true);
  await settle();
  devices.attach(peer, 'audio', null);
  await settle();
  check(
    'the route holds the pair open and its sender starts empty',
    client.presence.isRouted(OTHER) === true && sent(peer, 'audio') === 'none',
    { routed: client.presence.isRouted(OTHER), audio: sent(peer, 'audio') },
  );
  // The device event: the track comes back, and the reach is written on the
  // same tick.
  client.presence.setVoiceReach([OTHER]);
  await settle();
  check(
    'the reach names the pair',
    client.presence.reachesVoice(OTHER) === true,
    { reaches: client.presence.reachesVoice(OTHER) },
  );
  check(
    'and it writes no microphone on a pair the route holds open',
    sent(peer, 'audio') === 'none',
    { audio: sent(peer, 'audio') },
  );
  // The route is the one writer of that pair, and it still puts the voice on.
  routed(OTHER, false);
  routed(OTHER, true);
  await settle();
  check(
    'the route still puts the voice on a pair it opens',
    sent(peer, 'audio') === 'audio',
    { audio: sent(peer, 'audio') },
  );
  // A page that steps off the stage: the reach is handed the empty list. The
  // pair stays routed and its voice stays, because the route owns it.
  client.presence.setVoiceReach([]);
  await settle();
  check(
    'stepping off the stage leaves the voice on a pair the route holds open',
    client.presence.isRouted(OTHER) === true && sent(peer, 'audio') === 'audio',
    { routed: client.presence.isRouted(OTHER), audio: sent(peer, 'audio') },
  );
  client.presence.setRouted(OTHER, false);
}
void element;
report();
