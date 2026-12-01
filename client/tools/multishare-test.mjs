/* Several guests sharing a screen at once cost the room one uplink, not one each.
 *
 * Issue 34. The mesh already carries a share per pair in each direction —
 * `preparePeer` builds a `screen` transceiver beside the camera on every pair —
 * so two guests sharing at once works and neither share replaces the other. What
 * nothing bounded is the cost: `capCameraSenders` skips every sender whose track
 * is not the camera by design, so two shares in one room were two 3 Mbit/s
 * uplinks with nothing in the tree saying otherwise.
 *
 * Issue 221 changed what the count is. It used to be the sealed `screen` bit of
 * each pair, which is a number the peer writes: one frame with `screen:true` and
 * no media behind it halved this page's own share, and a flip loop bought one
 * encoder reconfiguration per frame. The count is now the received screen tracks
 * the media path actually delivered — `screenLive`, live and unmuted — so the
 * bound is something this page can see, and the sealed bit is news for the stage
 * only.
 *
 * What this test pins, and nothing else:
 *
 *   the count     how many guests are sharing, worked out from the live screen
 *                 track of each pair plus this page's own share. A sealed
 *                 `screen:true` with no track behind it is not a share. No
 *                 count and no index is on the wire.
 *   the ceiling   one share gets the chosen step; two or more step down one
 *                 quality level and never sit above 1280x720. A chosen step
 *                 already under 1280x720 is never raised.
 *   the sender    `capScreenSenders` puts that ceiling on the screen sender of
 *                 every pair as `maxBitrate`, and skips a sender with no
 *                 encodings yet, which the connect asks again for.
 *   the capture   untouched: the request still asks for the chosen share step,
 *                 so a 1080p display stays 1080p and is only encoded smaller.
 *   the release   a share that ends puts the ones left back on their full step,
 *                 driven through the real dispatcher and not by a direct call.
 *   the liar      a `screen:true` frame with no track moves nothing, and a flip
 *                 loop of the bit buys no setParameters call at all; a flip of
 *                 the real track's mute buys one pass per frame, not per flip.
 *   the camera    the default path still takes the quality and the performance
 *                 steps, so this change cannot have moved the camera's ceiling.
 *
 * PARITY: the ceiling assertions in the first block are the ones an
 * implementation without the step-down fails, and they are why the file exists.
 * Everything else holds either way.
 *
 *   node client/tools/multishare-test.mjs
 */
'use strict';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const { media } = client;
// A build before this change has no `screenCeiling` and no `capScreenSenders` at
// all. They are reached through this shim so PAIR_SRC runs to the end and
// reports the failures instead of dying on the first one — which is the honest
// reading of the old tree: there is no ceiling to read, not a wrong one.
const screen = {
  screenCeiling: (...args) =>
    typeof client.screen.screenCeiling === 'function' ? client.screen.screenCeiling(...args) : 0,
  capScreenSenders: (...args) =>
    typeof client.screen.capScreenSenders === 'function'
      ? client.screen.capScreenSenders(...args)
      : undefined,
  capScreenSoon: (...args) =>
    typeof client.screen.capScreenSoon === 'function'
      ? client.screen.capScreenSoon(...args)
      : undefined,
};

useState();

const OTHER = '222222222222';
const THIRD = '333333333333';

const CHOSEN = 3000000; // 1920x1080@30, the default share step
const STEPPED = 1500000; // 1280x720@30, the crowded ceiling

// A tick, because the ceiling reaches the sender through one awaited
// setParameters: nothing below reads a sender before that has run.
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

// A display track: what this page shares. It is the capture, so nothing here may
// resize or stop it.
function displayTrack() {
  return { kind: 'video', readyState: 'live', enabled: true, muted: false, stop() {} };
}

// A received screen track: what the media path delivered from a peer. `mute`
// carries the real event listeners the code under test attaches, so a test can
// fire a share stopping and starting again the way a browser does.
function remoteTrack(live = true, muted = false) {
  const handlers = new Map();
  return {
    kind: 'video',
    readyState: live ? 'live' : 'ended',
    muted,
    addEventListener(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    removeEventListener() {},
    fire(name) {
      for (const fn of handlers.get(name) || []) fn();
    },
  };
}

// sender is one RTCRtpSender as the code under test reads it. An empty
// `encodings` is the state before the pair has negotiated, and `set` keeps the
// last parameters it was given, which is what the checks read back.
function sender(encodings = [{ maxBitrate: 0 }]) {
  return {
    track: null,
    calls: 0,
    encodings,
    getParameters() {
      return { encodings: this.encodings.map((enc) => ({ ...enc })) };
    },
    setParameters(params) {
      this.calls += 1;
      this.encodings = params.encodings.map((enc) => ({ ...enc }));
      return Promise.resolve();
    },
    replaceTrack(t) {
      this.track = t;
      return Promise.resolve();
    },
  };
}

// wired is a proved pair with its three senders built, the screen one carrying a
// share this page sends to that pair.
function wired(id) {
  state.peers.delete(id);
  const peer = pair(id);
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen']) peer.tx[kind] = { sender: sender() };
  peer.tx.screen.sender.track = displayTrack();
  peer.pass = { done: true, finished: true, peerOk: true };
  peer.waiting = false;
  peer.sealed = true;
  state.peers.set(id, peer);
  return peer;
}

const bitrate = (peer, kind) => {
  const enc = peer.tx[kind].sender.encodings;
  return enc && enc[0] ? enc[0].maxBitrate || 0 : 0;
};

// share puts this page into a share, and clear takes it out. Every block starts
// from a known count, so one block cannot lend another a flag.
function share(on) {
  state.screen = on ? { getVideoTracks: () => [displayTrack()] } : null;
}

// sharing gives one peer a received screen track through the real media path:
// `connectPeer` installed an ontrack handler, and this is the event a browser
// fires when a screen arrives on the pair's second video transceiver. Nothing
// here reaches into the peer's fields, so the count is read from what the path
// actually did.
function sharing(peer, track = remoteTrack()) {
  peer.pc.ontrack({ track, transceiver: peer.tx.screen });
  return track;
}

function reset() {
  share(false);
  state.shareQuality = '1920x1080@30';
  state.quality = '1920x1080@30';
  // perf index 0 is the cheapest step now (the slider's leftmost stop), so a
  // fixture that wants a full-size picture sets the top step.
  media.own.perf = 3;
  for (const id of [OTHER, THIRD]) state.peers.delete(id);
}

// ---- the count, and the ceiling that follows from it
{
  reset();
  check(
    'no share on this page has no ceiling',
    screen.screenCeiling() === 0,
    screen.screenCeiling(),
  );

  share(true);
  check(
    'one share gets the chosen step',
    screen.screenCeiling() === CHOSEN,
    screen.screenCeiling(),
  );

  // A second guest's share arrives as a received screen track, which is what the
  // media path delivers. The sealed bit alone, below, is not a share.
  const peer = wired(OTHER);
  sharing(peer);
  check(
    'two shares step down one quality level',
    screen.screenCeiling() === STEPPED,
    screen.screenCeiling(),
  );

  // A third sharer does not step down again: the ceiling is a floor for the
  // whole room, not a ladder that reaches zero as a talk grows.
  const third = wired(THIRD);
  sharing(third);
  check(
    'three shares sit at the same crowded ceiling',
    screen.screenCeiling() === STEPPED,
    screen.screenCeiling(),
  );

  // The count is a set of tracks, so the same two shares in the other order give
  // the same number. Two sharers have nothing to agree on and no order.
  peer.screenTrack = null;
  const one = screen.screenCeiling();
  sharing(peer);
  third.screenTrack = null;
  const other = screen.screenCeiling();
  sharing(third);
  check('the ceiling does not depend on the order the tracks arrived in', one === other, {
    one,
    other,
  });
  state.peers.delete(THIRD);

  // A chosen step under the crowded ceiling is never raised: the step down is a
  // cap, not a promotion.
  state.shareQuality = '640x360@30';
  check(
    'a step already below the ceiling is kept, not raised',
    screen.screenCeiling() === 400000,
    screen.screenCeiling(),
  );

  // A chosen step far above it is held to the 1280x720 ceiling and no higher.
  state.shareQuality = '2560x1440@30';
  check(
    'two shares never sit above 1280x720',
    screen.screenCeiling() === STEPPED,
    screen.screenCeiling(),
  );
  state.shareQuality = '1920x1080@30';

  // One guest stops sharing: its track mutes and the share that is left is the
  // first one again. The track stays on the pair, exactly as a real stop leaves
  // it, so the ceiling follows the picture and not the object.
  peer.screenTrack.muted = true;
  check(
    'a share that ends puts the ones left on their full step',
    screen.screenCeiling() === CHOSEN,
    screen.screenCeiling(),
  );

  // A track that ends is ended, not muted: the other ending a real share has.
  peer.screenTrack.muted = false;
  check(
    'an unmuted track is a share again',
    screen.screenCeiling() === STEPPED,
    screen.screenCeiling(),
  );
  peer.screenTrack.readyState = 'ended';
  check(
    'a track that has ended is not a share',
    screen.screenCeiling() === CHOSEN,
    screen.screenCeiling(),
  );
}

// ---- the ceiling reaches the sender, and the capture is not touched
{
  reset();
  const peer = wired(OTHER);
  const captured = peer.tx.screen.sender.track;

  screen.capScreenSenders();
  await settled();
  check(
    'with no share this page caps nothing',
    bitrate(peer, 'screen') === 0,
    bitrate(peer, 'screen'),
  );

  share(true);
  screen.capScreenSenders();
  await settled();
  check(
    'one share caps the sender at the chosen step',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );
  check('the capture is the same track it was', peer.tx.screen.sender.track === captured);
  check(
    'the capture still asks for the chosen step, so a 1080p display stays 1080p',
    media.shareVideo().width.ideal === 1920 && media.shareVideo().height.ideal === 1080,
    media.shareVideo(),
  );

  // A second share in the room: the sender drops to 1.5 Mbit/s and the camera
  // sender is not touched by any of it.
  sharing(peer);
  screen.capScreenSenders();
  await settled();
  check(
    'a second share steps this sender down to 1.5 Mbit/s',
    bitrate(peer, 'screen') === STEPPED,
    bitrate(peer, 'screen'),
  );
  check('the camera sender is left alone', bitrate(peer, 'video') === 0, bitrate(peer, 'video'));

  // A repaint that changes nothing costs no setParameters call: this runs on
  // every pair's paint, at every walk and every mute.
  const calls = peer.tx.screen.sender.calls;
  screen.capScreenSenders();
  screen.capScreenSenders();
  await settled();
  check('a repaint at the same ceiling makes no new call', peer.tx.screen.sender.calls === calls, {
    calls,
    now: peer.tx.screen.sender.calls,
  });

  peer.screenTrack.muted = true;
  screen.capScreenSenders();
  await settled();
  check(
    'the share that is left goes back to its full step',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );
}

// ---- a pair that had not negotiated is capped when it does
{
  reset();
  share(true);
  const peer = wired(OTHER);
  // Before the description: a sender with no encodings has nothing to cap.
  peer.tx.screen.sender.encodings = [];
  screen.capScreenSenders();
  await settled();
  check(
    'a sender with no encodings is skipped',
    peer.tx.screen.sender.calls === 0,
    peer.tx.screen.sender.calls,
  );

  // The description lands; the connect asks again and the ceiling applies.
  peer.tx.screen.sender.encodings = [{ maxBitrate: 0 }];
  screen.capScreenSenders();
  await settled();
  check(
    'a sender that has just negotiated takes the ceiling',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );
}

// ---- the sealed flag is news and not a bound (issue 221)
{
  reset();
  const peer = wired(OTHER);
  share(true);
  screen.capScreenSenders();
  await settled();
  check(
    'this page starts on its full step',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );

  // The sealed bit arrives through the real dispatcher with no track behind it.
  // It is a number a peer wrote, so it must not move this page's own encoder.
  deliver(peer.id, 1, { k: 'state', screen: true });
  await settled();
  check(
    'a sealed screen:true with no track behind it does not move the ceiling',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );
  check('the flag still paints the stage', peer.screenShared === true, peer.screenShared);

  // The same frame once the media path has delivered a real screen track: now it
  // is a share this page can see, and the ceiling follows the picture.
  const track = sharing(peer);
  screen.capScreenSoon();
  await settled();
  check(
    'a received screen track steps this one down',
    bitrate(peer, 'screen') === STEPPED,
    bitrate(peer, 'screen'),
  );

  // The share stops and the same track mutes, which is what a browser does. The
  // track stays on the pair, so the count has to read it, not the object.
  track.muted = true;
  screen.capScreenSoon();
  await settled();
  check(
    'a muted track puts this page back on its full step',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );

  // And unmuting the same track is a share again.
  track.muted = false;
  screen.capScreenSoon();
  await settled();
  check(
    'an unmuted track steps this one down again',
    bitrate(peer, 'screen') === STEPPED,
    bitrate(peer, 'screen'),
  );
}

// ---- a flip loop costs one reconfiguration per frame, not one per flip
{
  reset();
  const peer = wired(OTHER);
  share(true);
  screen.capScreenSenders();
  await settled();
  const before = peer.tx.screen.sender.calls;

  // 60 frames that each carry the bit: on the old tree that was 60
  // setParameters calls on a sender that never had a share behind it.
  for (let i = 0; i < 60; i += 1) deliver(peer.id, 1 + i, { k: 'state', screen: i % 2 === 0 });
  await settled();
  check(
    'a sealed flip loop buys no setParameters call at all',
    peer.tx.screen.sender.calls === before,
    { before, after: peer.tx.screen.sender.calls },
  );

  // The same loop on the real track's mute: 60 events in one turn, and the
  // coalesced ask is one pass, so the whole loop costs one call and not 60. The
  // loop ends with the track muted, so the single pass has a real change to make.
  const track = sharing(peer);
  screen.capScreenSoon();
  await settled();
  const start = peer.tx.screen.sender.calls;
  for (let i = 0; i < 60; i += 1) {
    track.muted = i % 2 === 1;
    track.fire('mute');
    track.fire('unmute');
  }
  await settled();
  check(
    '60 track mute flips cost one reconfiguration, not one per flip',
    peer.tx.screen.sender.calls - start === 1,
    { calls: peer.tx.screen.sender.calls - start },
  );
}

// ---- a sharer that leaves without a stop flag
{
  reset();
  const peer = wired(OTHER);
  const gone = wired(THIRD);
  sharing(gone);
  share(true);
  screen.capScreenSenders();
  await settled();
  check(
    'a neighbour share holds this one down',
    bitrate(peer, 'screen') === STEPPED,
    bitrate(peer, 'screen'),
  );

  // A guest that closes its tab sends no stop flag: the pair is dropped instead,
  // and the drop is where this page learns the share is over.
  client.peers.dropPeer(THIRD);
  await settled();
  check(
    'a sharer that leaves takes its share off the count',
    bitrate(peer, 'screen') === CHOSEN,
    bitrate(peer, 'screen'),
  );
}

// ---- the state frame carries the bit and no count
{
  reset();
  wired(OTHER);
  share(true);
  // sendState is the one place the flags go out. The sealing stub is wrapped for
  // one call so the plaintext can be read: what leaves is a boolean, and no key
  // of it is a count or an index.
  const seen = [];
  const real = globalThis.stanzePQ.seal;
  globalThis.stanzePQ.seal = (json) => {
    const input = JSON.parse(json);
    seen.push(JSON.parse(Buffer.from(input.pt, 'base64').toString('utf8')));
    return real(json);
  };
  state.ws = { readyState: 1, send() {} };
  client.flags.sendState();
  globalThis.stanzePQ.seal = real;
  state.ws = null;

  const frame = seen[0] || {};
  check('the state frame reaches every pair', seen.length === state.peers.size && seen.length > 0, {
    sent: seen.length,
    peers: state.peers.size,
  });
  check('the flag on the wire is a boolean', frame.screen === true, { screen: frame.screen });
  const named = Object.keys(frame).filter((key) => /count|screen|index|share/i.test(key));
  check(
    'no key of the frame names a count, an index or a second share',
    named.length === 1 && named[0] === 'screen',
    { keys: Object.keys(frame) },
  );
}

// ---- the camera path is unchanged
{
  const one = sender();
  state.quality = '1280x720@30';
  media.own.perf = 1; // light in slider order: 0.5 of the step, 20 fps, 0.35 of the bits
  await media.capVideoSender(one);
  check(
    'the camera takes the quality and performance steps',
    one.encodings[0].maxBitrate === 525000,
    one.encodings[0],
  );
  check('the camera keeps its frame cap', one.encodings[0].maxFramerate === 20, one.encodings[0]);

  // The same performance step still in force: a named ceiling is the whole
  // answer, so it neither scales the step nor keeps the frame cap.
  await media.capVideoSender(one, STEPPED);
  const named = one.encodings[0];
  check('a named ceiling is the whole answer', named.maxBitrate === STEPPED, named);
  check('a named ceiling carries no frame cap', named.maxFramerate === undefined, named);
  media.own.perf = 3;
}

report();
