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
 * The switch path (`adoptCam` handing a new camera over under an effect) and
 * the browser-side paths — a tab that starts hidden, a peer that joins
 * mid-effect, freeze on/off while hidden, the happy path — are proved on real
 * pages in tools/tabeffects-e2e.js; a camera swap is driven from a device pick,
 * which needs a MediaStream this harness does not have.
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
};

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
  check('and the output stream carries no camera either', state.outStream.getVideoTracks().length === 0, {
    tracks: state.outStream.getVideoTracks().length,
  });
  // The first painted frame is what puts a picture back, and it is the drawn one.
  await client.look.lookPublish(drawn);
  check('the first drawn frame reaches the sender', sent(peer) === drawn);
  anEffect(false);
};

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
  check('un-freezing under an effect with a drawn frame hands back the drawing', sent(peer) === drawn, {
    sent: sent(peer) === cam ? 'camera' : sent(peer) === drawn ? 'drawn' : 'none',
  });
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
  check('the preview has nothing to show while the drawing has not painted', client.devices.camSource() === null, {
    source: client.devices.camSource() === cam ? 'camera' : 'none',
  });
  const drawn = track('video');
  state.lookOut = drawn;
  check('the preview shows the drawing while an effect is on', client.devices.camSource() === drawn);
  state.lookOut = null;
  anEffect(false);
  check('with no effect the preview is the camera', client.devices.camSource() === cam);
} else {
  console.log('INFO  this tree has no camSource seam: the preview is left to the source scan');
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
