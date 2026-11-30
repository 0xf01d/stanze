/* A camera that arrives after the guest turned the camera off stays off.
 *
 * `switchDevice` opens the new camera on an `await` (`getUserMedia`, which the
 * browser parks on its device prompt), and `adoptCam` writes the track it is
 * given into the page when it resumes. `disableCam` can land inside that
 * window: the guest presses the camera button, or a host sends the mute, while
 * the picker's request is still out. Nothing in `adoptCam` then asks whether
 * the page still wants a camera, so the new track lands on `state.camTrack`,
 * on `state.outStream` and on every camera sender — after `disableCam` took
 * the old one off. The tile reads off and the peer receives a live picture.
 *
 * This file drives the page's own `onDevicePicked` -> `switchDevice` ->
 * `adoptCam` path, with the browser's `getUserMedia` held open by the test, so
 * the interleaving is exact and not a matter of timing. It fails on a tree
 * where an adopt that started before the disable still lands.
 *
 *   node client/tools/adopt-cam-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { devices } = client;

useState();

const OTHER = '222222222222';
const noop = () => {};

// The device path asks the browser for a frame transform before it opens a
// camera at all (`sealingAvailable`); the harness has none, so it is given.
globalThis.RTCRtpSender = function () {};
globalThis.RTCRtpSender.prototype.transform = null;
globalThis.RTCRtpReceiver = function () {};
globalThis.RTCRtpReceiver.prototype.transform = null;
globalThis.history = globalThis.history || { state: null, replaceState: noop };

function track(label) {
  return {
    label,
    kind: 'video',
    readyState: 'live',
    enabled: true,
    muted: false,
    contentHint: '',
    getSettings: () => ({ width: 1280, height: 720 }),
    stop() {
      this.readyState = 'ended';
    },
  };
}

// The browser's camera: one request is opened and held until the test lets it
// go. `held` is how many requests are waiting, which is what a test needs to
// know before it presses the button.
let hold = null;
let held = 0;
const media = {
  enumerateDevices: async () => [{ kind: 'videoinput', deviceId: 'dev-2', label: 'dev-2' }],
  getUserMedia: () => {
    held++;
    return new Promise((resolve) => {
      hold = resolve;
    });
  },
};
try {
  Object.defineProperty(globalThis, 'navigator', {
    value: { mediaDevices: media },
    configurable: true,
  });
} catch {
  Object.defineProperty(globalThis.navigator, 'mediaDevices', { value: media, configurable: true });
}

function stream(list) {
  return {
    getTracks: () => list.slice(),
    getVideoTracks: () => list.filter((t) => t.kind === 'video'),
    getAudioTracks: () => list.filter((t) => t.kind === 'audio'),
    addTrack: noop,
    removeTrack: noop,
  };
}

// wired is one proved pair in earshot, with its three senders built and the
// page's own output stream beside it. A track handed to it is recorded, so the
// journal reads what a sender was given and when.
function wired(id) {
  const peer = pair(id);
  peer.journal = [];
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen'])
    peer.tx[kind] = {
      sender: {
        track: null,
        getParameters: () => ({ encodings: [{}] }),
        replaceTrack(t) {
          peer.journal.push(t ? t.label + ':' + t.readyState : null);
          peer.tx[kind].sender.track = t;
          return Promise.resolve();
        },
      },
    };
  peer.pass = { done: true, finished: true, peerOk: true };
  peer.waiting = false;
  peer.sealed = true;
  return peer;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const sent = (peer) => peer.tx.video.sender.track;

// ---- the switch: the guest picks a second camera, then turns the camera off
{
  const camA = track('camA');
  const camB = track('camB');
  const peer = wired(OTHER);
  const out = stream([camA]);
  state.cam = true;
  state.camTrack = camA;
  state.outStream = out;
  state.peers.set(OTHER, peer);
  client.presence.setRouted(OTHER, true);
  peer.tx.video.sender.track = camA;

  // The picker's path: the request goes out and the browser holds it open.
  devices.onDevicePicked('video', 'dev-2');
  await settle();
  check('the picker opened one camera and waits on it', held === 1, { held });

  // The guest presses the camera button while the prompt is open.
  devices.disableCam(false);
  peer.journal.push('disabled');
  check('the camera is off and no sender carries it', sent(peer) === null && !state.cam, {
    sent: sent(peer) && sent(peer).label,
    cam: state.cam,
  });

  // The browser answers. The adopt that started before the disable resumes.
  hold({ ...stream([camB]) });
  await settle();
  await settle();

  check('a camera that arrives after the camera was turned off does not go live', !state.cam, {
    cam: state.cam,
  });
  check('and is not the page camera track', state.camTrack !== camB, {
    camTrack: state.camTrack && state.camTrack.label,
  });
  check('and is not on the output stream', !out.getVideoTracks().includes(camB), {
    tracks: out.getVideoTracks().map((t) => t.label),
  });
  check('and is not handed to a sender after the disable', sent(peer) !== camB, {
    journal: peer.journal,
    sent: sent(peer) && sent(peer).label,
  });
  check('and the camera the browser opened is stopped', camB.readyState === 'ended', {
    ready: camB.readyState,
  });
  state.peers.delete(OTHER);
}

// ---- the control: with no disable in flight, the same switch lands
{
  const camA = track('camA');
  const camB = track('camB');
  const peer = wired(OTHER);
  state.cam = true;
  state.camTrack = camA;
  state.outStream = stream([camA]);
  state.peers.set(OTHER, peer);
  client.presence.setRouted(OTHER, true);
  peer.tx.video.sender.track = camA;

  devices.onDevicePicked('video', 'dev-2');
  await settle();
  hold({ ...stream([camB]) });
  await settle();
  await settle();

  check('a switch with no disable in flight becomes the page camera', state.camTrack === camB, {
    camTrack: state.camTrack && state.camTrack.label,
  });
  check('and reaches the sender', sent(peer) === camB, {
    journal: peer.journal,
    sent: sent(peer) && sent(peer).label,
  });
  check('and the camera before it is stopped', camA.readyState === 'ended', {
    ready: camA.readyState,
  });
  state.peers.delete(OTHER);
  state.cam = false;
  state.camTrack = null;
}

report();
