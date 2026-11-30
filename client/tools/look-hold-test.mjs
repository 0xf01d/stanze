/* The camera picture a sender may carry, one path at a time.
 *
 * While any effect is on (`lookOn()`: a look, a mask or a background) the drawn
 * track is the only camera track that may reach a camera sender, on every path
 * and in every state. When no drawn frame exists yet the senders carry nothing
 * (or keep the last drawn track they had): the raw camera is never published,
 * and it is never the fallback of a `||`.
 *
 * The paths this file drives, against the client's own modules:
 *
 *   - the pipeline publishing nothing while it has not painted: `lookPublish`
 *     with null takes the picture off every sender, and none gets the camera;
 *   - freeze off under an effect with no drawn frame (`setFreeze(false)`): the
 *     senders carry nothing, never the camera;
 *   - the same with a drawn frame: the drawn track goes back, not the camera;
 *   - the preview under an effect with no drawn frame (`camSource`): empty,
 *     never the camera, and the camera again once the effect is off;
 *   - the rule itself, read off the source: no `lookPublish` call carries the
 *     camera, in any spelling, and no camera track read in the video path is a
 *     `||` fallback to `state.camTrack`.
 *
 *   - a camera switch under an effect (`adoptCam` over a pipeline that was
 *     drawing from the old camera): no sender may read the camera at any point
 *     of the awaited switch, and the one place a sender is given a track
 *     (`lookPublish`) refuses a raw camera outright while an effect is on.
 *
 * The browser-side paths — a tab that is hidden, a peer that joins mid-effect,
 * freeze on/off while hidden, the happy path — are proved on real pages in
 * tools/tabeffects-e2e.js; a camera swap from a real device is proved there
 * too, and the switch's own decision is what this file drives.
 *
 *   node client/tools/look-hold-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// The scan reads the same tree the bundle was built from, so PAIR_SRC runs this
// file against a tree before the change and shows it red there too.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(here, '..', 'src');
const src = (name) => fs.readFileSync(path.join(srcDir, name), 'utf8');

// A tree before this change has no drawn-frame seam of its own (lookPublish
// took the drawn track, but nothing handed out "the picture now"). The checks
// below split on it: what the seam itself has to answer is checked only where
// it exists, and every path a sender takes is checked on both trees.
const SEAM = typeof client.look.lookCamera === 'function';

useState();

const OTHER = '222222222222';

const noop = () => {};

function track(kind) {
  return {
    kind,
    readyState: 'live',
    enabled: true,
    muted: false,
    contentHint: 'motion',
    getSettings: () => ({ width: 1280, height: 720 }),
    stop() {
      this.readyState = 'ended';
    },
  };
}

// stream is the page's output stream, with the shape lookPublish uses: tracks,
// remove and add.
function stream(initial = []) {
  const tracks = initial.slice();
  return {
    tracks,
    getTracks: () => tracks.slice(),
    getVideoTracks: () => tracks.filter((t) => t.kind === 'video'),
    addTrack: (t) => {
      if (!tracks.includes(t)) tracks.push(t);
    },
    removeTrack: (t) => {
      const at = tracks.indexOf(t);
      if (at >= 0) tracks.splice(at, 1);
    },
  };
}

function sender(peer, kind) {
  return {
    track: null,
    getParameters: () => ({ encodings: [{}] }),
    replaceTrack(t) {
      // A sender no longer carries a track that was stopped under it: the
      // browser drops it too, and a check must not read a dead track as live.
      peer.tx[kind].sender.track = t && t.readyState === 'live' ? t : null;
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

const sent = (peer) => peer.tx.video.sender.track;

// anEffect turns a mask on, which is the cheapest drawn step that needs no
// model: lookOn() answers true and the pipeline is what draws.
function anEffect(on) {
  client.look.own.masks = on ? ['shades'] : [];
  client.look.own.look = 'none';
  client.backdrop.backdropSet('none');
  if (!on) {
    state.lookPipe = null;
    state.lookOut = null;
    client.look.own.lastDrawn = null;
  }
}

// ---- a pipeline that has not painted publishes nothing, never the camera
if (SEAM) {
  anEffect(true);
  const cam = track('video');
  const peer = wired(OTHER);
  state.camTrack = cam;
  state.outStream = stream([cam]);
  client.presence.setRouted(OTHER, true);
  // The sender a join left with the raw camera on it: lookStart's armed path
  // is exactly the path that must take it off.
  peer.tx.video.sender.track = cam;
  const drawn = track('video');
  state.lookPipe = { src: cam, track: drawn, painted: 0, armApply: true };
  state.lookOut = drawn;
  check('an armed pipeline has no drawn frame to hand out', client.look.lookTrack() === drawn);
  await client.look.lookPublish(null);
  check('an armed publish takes the camera off the sender', sent(peer) === null, {
    sent: sent(peer) === cam ? 'camera' : sent(peer) ? 'drawn' : 'none',
  });
  check(
    'and the output stream carries no camera either',
    state.outStream.getVideoTracks().length === 0,
    {
      tracks: state.outStream.getVideoTracks().length,
    },
  );
  // The first painted frame is what puts a picture back, and it is the drawn one.
  await client.look.lookPublish(drawn);
  check('the first drawn frame reaches the sender', sent(peer) === drawn);
  anEffect(false);
}

// ---- freeze off under an effect hands back the drawing or nothing, never the camera
{
  anEffect(true);
  const cam = track('video');
  const drawn = track('video');
  const peer = wired(OTHER);
  state.camTrack = cam;
  state.lookOut = drawn;
  state.outStream = stream([drawn]);
  client.presence.setRouted(OTHER, true);
  const still = track('video');
  state.freeze = true;
  client.look.own.freezeTrack = still;
  peer.tx.video.sender.track = still;
  await client.look.setFreeze(false);
  check(
    'un-freezing under an effect with a drawn frame hands back the drawing',
    sent(peer) === drawn,
    {
      sent: sent(peer) === cam ? 'camera' : sent(peer) === drawn ? 'drawn' : 'none',
    },
  );
  // The same with no drawn track (a pipeline mid-restart): the senders hold
  // nothing. A `|| state.camTrack` would put the camera here, and this is the
  // case the design says must never happen. Only the tree under test has the
  // seam that answers null; the tree before it never did, and a check that
  // would pass there would be a check that can not see the defect.
  if (SEAM) {
    state.freeze = true;
    client.look.own.freezeTrack = track('video');
    state.lookOut = null;
    peer.tx.video.sender.track = client.look.own.freezeTrack;
    await client.look.setFreeze(false);
    check(
      'un-freezing under an effect with no drawn frame sends nothing, not the camera (the seam publishes nothing)',
      sent(peer) === null,
      { sent: sent(peer) === cam ? 'camera' : sent(peer) ? 'drawn' : 'none' },
    );
  }
  anEffect(false);
}

// ---- the preview never falls back to the camera under an effect
//
// camSource is module-local in the tree before this change and read through
// paintSelfCam, the one caller: the element the preview is given, or none.
if (typeof client.devices.camSource === 'function') {
  anEffect(true);
  const cam = track('video');
  state.camTrack = cam;
  state.lookOut = null;
  state.freeze = false;
  check(
    'the preview has nothing to show while the drawing has not painted',
    client.devices.camSource() === null,
    {
      source: client.devices.camSource() === cam ? 'camera' : 'none',
    },
  );
  const drawn = track('video');
  state.lookOut = drawn;
  check(
    'the preview shows the drawing while an effect is on',
    client.devices.camSource() === drawn,
  );
  state.lookOut = null;
  anEffect(false);
  check('with no effect the preview is the camera', client.devices.camSource() === cam);
} else {
  console.log('INFO  this tree has no camSource seam: the preview is left to the source scan');
}

// ---- a camera switch under an effect never puts the new camera on a sender
//
// The switch is the path the review found the leak on: `adoptCam` hands the new
// camera over, `lookRestart` drops the pipeline drawing from the old one and
// starts a new one from the new one, and the new one publishes when it has
// painted. A sender must read the drawing or nothing for the whole awaited
// switch, and no sample in between may be the camera.
//
// The harness has no canvas a pipeline could be built on (`getContext` answers
// null), so the pipeline is the one a hidden tab has at rest: painted, and the
// sender already carrying its drawing. The switch walks the page's own
// `adoptCam`, which is the code under test.
if (typeof client.devices.adoptCam === 'function' && SEAM) {
  // The pipeline's first act is a MediaStream around the camera; the harness
  // has no WebRTC, so the one constructor the start touches is given here.
  globalThis.MediaStream = class MediaStream {
    constructor(list = []) {
      this.list = list.slice();
    }
    getTracks() {
      return this.list.slice();
    }
    getVideoTracks() {
      return this.list.filter((t) => t.kind === 'video');
    }
  };
  anEffect(true);
  const camA = track('video');
  const camB = track('video');
  state.camTrack = camA;
  const drawn = track('video');
  state.lookOut = drawn;
  state.lookPipe = {
    src: camA,
    track: drawn,
    painted: 40,
    armApply: false,
    video: { play: () => Promise.resolve(), pause: noop, srcObject: null },
    canvas: { width: 1280, height: 720 },
    stream: { getTracks: () => [drawn] },
    clock: { terminate: noop },
  };
  client.look.own.lookSrc = camA;
  const peer = wired(OTHER);
  state.outStream = stream([drawn]);
  client.presence.setRouted(OTHER, true);
  peer.tx.video.sender.track = drawn;
  // Every send the pipe makes is recorded, so the switch is read tick by tick
  // and not only at its end: the leak was a moment, not a state.
  const samples = [];
  const record = () => samples.push(sent(peer));
  record();
  const realPublish = client.look.lookPublish;
  const switching = client.devices.adoptCam(camB);
  record();
  await switching;
  record();
  check(
    'a camera switch under an effect hands the camera to no sender, at any point',
    samples.every((t) => t !== camA && t !== camB),
    {
      samples: samples.map((t) =>
        t === camA ? 'camera(A)' : t === camB ? 'camera(B)' : t ? 'drawn' : 'none',
      ),
    },
  );
  // The new pipeline has nothing to draw with here, so the end state is the
  // drawing or nothing; what it must never be is the new camera.
  const ended = sent(peer);
  check(
    'and the switch ends with the drawing or nothing, never the new camera',
    ended !== camB && ended !== camA,
    {
      ended: ended === camB ? 'camera(B)' : ended === camA ? 'camera(A)' : ended ? 'drawn' : 'none',
    },
  );
  // And the rule holds even when a caller hands the camera straight in: the one
  // place a sender is given a track refuses it while an effect is on. The switch
  // stopped the drawing above, so the page is a running one again with a fresh
  // live drawing, as a pipeline that has painted has.
  anEffect(true);
  const again = track('video');
  state.lookOut = again;
  state.lookPipe = { src: camB, track: again, painted: 40, armApply: false };
  client.look.own.lookSrc = camB;
  state.outStream = stream([again]);
  peer.tx.video.sender.track = again;
  await realPublish(camB);
  check(
    'a raw camera handed to the publication under an effect is answered the drawing',
    sent(peer) === again,
    { sent: sent(peer) === camB ? 'camera' : sent(peer) === again ? 'drawn' : 'none' },
  );
  anEffect(false);
}

// ---- the rule, read off the source: no camera in a publication, no `||` fallback
{
  const strip = (text) =>
    text
      .split('\n')
      .map((line) => {
        const at = line.indexOf('//');
        return at >= 0 ? line.slice(0, at) : line;
      })
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '');
  const FILES = ['video/look.ts', 'audio/devices.ts', 'base/boot.ts'];
  const publishes = [];
  const fallbacks = [];
  for (const name of FILES) {
    const text = strip(src(name));
    for (const m of text.matchAll(/lookPublish\s*\((?<arg>[^)]*(?:\([^)]*\)[^)]*)*)\)/g)) {
      publishes.push({ where: name, arg: m.groups.arg.trim() });
    }
    // A camera read that is a fallback of a `||`, in any spelling: `a || state.camTrack`,
    // `lookTrack() || state.camTrack`, `x || own.prevCam`. A guard (`!p || !state.camTrack`)
    // is not a fallback: it reads the camera to test it, and it appears before the bar.
    for (const line of text.split('\n')) {
      if (/(?:\bcamTrack\b|\bprevCam\b)[^;\n]*\|\|/.test(line)) {
        fallbacks.push(name + ': ' + line.trim());
      }
    }
  }
  // Every call is a drawn track, a held one, or an explicit null: `lookCamera()`
  // gated on the effect, `pipe.armApply ? null : track`, `p.track`, `track`.
  // The published `src` (the camera the pipeline draws from) is not on the list,
  // and neither is any `||` fallback to the camera.
  const ALLOWED = [
    /^pipe\.armApply \? null : track$/,
    /^p\.track$/,
    /^track$/,
    /^lookCamera\($/, // `()` is outside the match: the parentheses close the call
    /^lookCamera\(\)$/,
    // The drawing of the pipe that just went away, put back for the frames a
    // new camera's pipeline has not painted yet (own.lastDrawn, never a camera).
    /^held$/,
  ];
  const bad = publishes.filter((one) => !ALLOWED.some((ok) => ok.test(one.arg)));
  const named = (one) => one.where + ': ' + one.arg;
  check(
    'no lookPublish call can receive a camera track',
    publishes.length > 0 && bad.length === 0,
    { calls: publishes.map(named), bad: bad.map(named) },
  );
  check(
    'the armed first frame is published as nothing, not as the camera',
    publishes.some((one) => one.arg === 'pipe.armApply ? null : track'),
    { calls: publishes.map(named) },
  );
  check('no camera track read is a `||` fallback', fallbacks.length === 0, { found: fallbacks });
}

report();
