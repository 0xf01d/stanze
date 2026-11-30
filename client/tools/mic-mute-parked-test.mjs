/* A microphone that arrives after a mute keeps the microphone off.
 *
 * `enableMic` opens the device on an `await` (`getUserMedia`, which the browser
 * parks on its permission prompt), and when it resumes it sets `state.mic` and
 * the gain to one. A mute can land inside that window: the host sends the
 * sealed `mute` frame (`sealedMute` -> `disableMic`), or the guest turns the
 * microphone off, or a deafen, a tab hide or an audience area does the same.
 * Nothing in `enableMic` then asks whether the page still wants the microphone,
 * so the voice comes back after the host was told it was off.
 *
 * This file drives the page's own `enableMic` -> `openInput` -> `adoptMic` path,
 * and the host's own frame path, with the browser's `getUserMedia` held open by
 * the test, so the interleaving is exact and not a matter of timing. It fails on
 * a tree where an enable that started before a mute still lands.
 *
 *   node client/tools/mic-mute-parked-test.mjs
 */
'use strict';

const noop = () => {};

const HOST = '333333333333';
const GUEST = '444444444444';

// The device path asks the browser for a frame transform before it opens a
// microphone at all (`sealingAvailable`); the harness has none, so it is given.
globalThis.RTCRtpSender = function () {};
globalThis.RTCRtpSender.prototype.transform = null;
globalThis.RTCRtpReceiver = function () {};
globalThis.RTCRtpReceiver.prototype.transform = null;
globalThis.history = globalThis.history || { state: null, replaceState: noop };
// The audio path wraps a track in a stream before it feeds the mixer. The
// harness has no stream class, so a plain list stands in for one.
globalThis.MediaStream = function (list) {
  const tracks = (list || []).slice();
  this.getTracks = () => tracks.slice();
  this.getAudioTracks = () => tracks.filter((t) => t.kind === 'audio');
  this.getVideoTracks = () => tracks.filter((t) => t.kind === 'video');
  this.addTrack = (t) => {
    if (!tracks.includes(t)) tracks.push(t);
  };
  this.removeTrack = (t) => {
    const at = tracks.indexOf(t);
    if (at >= 0) tracks.splice(at, 1);
  };
};

// The harness bundles the page on its first import, so every global the page
// reads at load time is set before that import. A static import would run first.
const { check, client, deliver, pair, report, state, useState } =
  await import('./pair-harness.mjs');

// The denoise node fetches the model and its script. This test is about the
// mute and not the filter, so the two asset reads answer with an empty buffer.
// The harness sets its own `fetch` when it loads, so this one comes after it.
globalThis.fetch = (url) =>
  /gtcrn/.test(String(url))
    ? Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) })
    : Promise.reject(new Error('no network in this test'));
globalThis.AudioWorkletNode = function () {
  this.port = { postMessage: noop, onmessage: null };
  this.connect = noop;
  this.disconnect = noop;
  this.addEventListener = noop;
};

const { devices } = client;

useState();

// The mixer's own track is what the peers receive. The harness gives its
// destination a bare object, so a stream with one track stands in for it.
let mixerTrack = null;
if (state.audioCtx === null) {
  const RealAudioContext = globalThis.AudioContext;
  globalThis.AudioContext = function () {
    const ctx = RealAudioContext();
    // The denoise worklet is not this test's subject: a module that adds a
    // pass-through node keeps the microphone path quiet.
    ctx.audioWorklet = { addModule: () => Promise.resolve() };
    ctx.audioWorkletNode = null;
    ctx.createGainNode = ctx.createGain;
    class PassNode {
      constructor() {
        this.port = { postMessage: noop, onmessage: null };
        this.connect = noop;
        this.disconnect = noop;
        this.channelCount = 1;
        this.channelCountMode = 'explicit';
      }
    }
    ctx._pass = PassNode;
    ctx.createMediaStreamDestination = () => {
      mixerTrack = track('mixer');
      const stream = new globalThis.MediaStream([mixerTrack]);
      return { stream };
    };
    ctx.createAudioWorkletNode = () => new ctx._pass();
    return ctx;
  };
}

function track(label) {
  return {
    label,
    kind: 'audio',
    readyState: 'live',
    enabled: true,
    muted: false,
    getSettings: () => ({}),
    stop() {
      this.readyState = 'ended';
    },
  };
}

// The browser's microphone: one request is opened and held until the test lets
// it go. `held` is how many requests are waiting.
let hold = null;
let held = 0;
const media = {
  enumerateDevices: async () => [{ kind: 'audioinput', deviceId: 'mic-2', label: 'mic-2' }],
  getUserMedia: (want) => {
    // A video request is not this test's: it is refused, so the camera paths
    // that `refreshDevices` and the audio context touch stay idle.
    if (want && want.video) return Promise.reject(new Error('no camera in this test'));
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
  const out = {
    getTracks: () => list.slice(),
    getVideoTracks: () => list.filter((t) => t.kind === 'video'),
    getAudioTracks: () => list.filter((t) => t.kind === 'audio'),
    addTrack(t) {
      if (!list.includes(t)) list.push(t);
    },
    removeTrack(t) {
      const at = list.indexOf(t);
      if (at >= 0) list.splice(at, 1);
    },
  };
  return out;
}

// Two unrelated pairs, so the audio context the page builds for the microphone
// has something to feed: one pair proves the room, so `attach` lets the voice
// through to it.
function wired(id) {
  const peer = pair(id);
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen'])
    peer.tx[kind] = {
      sender: {
        track: null,
        getParameters: () => ({ encodings: [{}] }),
        replaceTrack(t) {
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
// The audio context is built on the first microphone, and the enable waits for
// it; two turns are enough for this stub context.
const build = async () => {
  for (let n = 0; n < 6; n++) await settle();
};

// fresh puts the page back where an enable starts: no microphone, no camera, no
// gain, and no pair from the block before.
function fresh() {
  state.mic = false;
  state.cam = false;
  state.micTrack = null;
  state.micGain = null;
  state.micSource = null;
  state.micAway = false;
  state.deaf = false;
  // A guest the room holds hears no room content: the host's mute is one.
  state.waiting = false;
  state.camTrack = null;
  state.outStream = null;
  state.peers.clear();
  state.admins = new Set();
  state.mixer = null;
  state.audioCtx = null;
  state.micAnalyser = null;
  hold = null;
  held = 0;
}

// parked opens the microphone from the page's button path and holds the
// browser's answer, so the test can land the mute in between. It answers the
// enable's own promise in `enabling`, which settles only after the browser
// answers.
let enabling = null;

async function parked() {
  const before = held;
  enabling = devices.enableMic();
  for (let n = 0; n < 4 && held === before; n++) await settle();
}

const gainOf = () => (state.micGain ? state.micGain.gain.value : null);

// ---- the host mute: the frame lands while the prompt is open
{
  fresh();
  const mic = track('micA');
  const peer = wired(GUEST);
  state.peers.set(GUEST, peer);
  client.presence.setRouted(GUEST, true);

  await parked();
  const done = enabling;
  check('the button opened one microphone and waits on it', held >= 1, { held });

  // The host sends the sealed mute. This is the page's own frame path: a
  // proved pair that holds keys, from a page on the role list.
  const host = wired(HOST);
  state.peers.set(HOST, host);
  state.admins = new Set([HOST]);
  deliver(HOST, 1, { k: 'mute' });
  check('the host mute turns the microphone off', !state.mic, { mic: state.mic });

  // The browser answers. The enable that started before the mute resumes.
  hold({ ...stream([mic]) });
  await done;
  await build();

  check('a microphone that arrives after the host mute stays off', !state.mic, {
    mic: state.mic,
  });
  check('and the gain stays at zero', gainOf() === 0, { gain: gainOf() });
  check('and the microphone the browser opened is stopped', mic.readyState === 'ended', {
    ready: mic.readyState,
  });
  check('and the microphone is not made the page track', state.micTrack !== mic, {
    micTrack: state.micTrack && state.micTrack.label,
  });
}

// ---- the same window, the guest's own button
{
  fresh();
  const mic = track('micB');
  const peer = wired(GUEST);
  state.peers.set(GUEST, peer);
  client.presence.setRouted(GUEST, true);

  await parked();
  const done = enabling;
  devices.disableMic();
  hold({ ...stream([mic]) });
  await done;
  await build();

  check('a microphone that arrives after the guest mute stays off', !state.mic, {
    mic: state.mic,
  });
  check('and the gain stays at zero', gainOf() === 0, { gain: gainOf() });
  check('and the microphone the browser opened is stopped', mic.readyState === 'ended', {
    ready: mic.readyState,
  });
}

// ---- a deafen: the same window, no frame and no button
{
  fresh();
  const mic = track('micD');
  const peer = wired(GUEST);
  state.peers.set(GUEST, peer);
  client.presence.setRouted(GUEST, true);

  const done = await parked();
  devices.setDeaf(true);
  check('the deafen turns the microphone off', !state.mic, { mic: state.mic });
  hold({ ...stream([mic]) });
  await done;
  await build();

  check('a microphone that arrives after a deafen stays off', !state.mic, {
    mic: state.mic,
  });
  check('and the microphone the browser opened is stopped', mic.readyState === 'ended', {
    ready: mic.readyState,
  });
  devices.setDeaf(false);
}

// ---- a tab that goes to the back: the same window, no frame and no button
{
  fresh();
  state.room = 'pairproof';
  state.leaving = false;
  const mic = track('micE');
  const peer = wired(GUEST);
  state.peers.set(GUEST, peer);
  client.presence.setRouted(GUEST, true);

  const done = await parked();
  devices.setAway(true);
  check('the hidden tab leaves the microphone off', !state.mic, { mic: state.mic });
  hold({ ...stream([mic]) });
  await done;
  await build();

  check('a microphone that arrives after the tab hides stays off', !state.mic, {
    mic: state.mic,
  });
  check('and the microphone the browser opened is stopped', mic.readyState === 'ended', {
    ready: mic.readyState,
  });
  state.mic = false;
  state.micAway = false;
}

// ---- the control: no mute in flight, the same enable lands
{
  fresh();
  const mic = track('micC');
  const peer = wired(GUEST);
  state.peers.set(GUEST, peer);
  client.presence.setRouted(GUEST, true);

  await parked();
  const done = enabling;
  hold({ ...stream([mic]) });
  await done;
  await build();

  check('an enable with no mute in flight turns the microphone on', state.mic, {
    mic: state.mic,
  });
  check('and the gain is one', gainOf() === 1, { gain: gainOf() });
  check('and the microphone is the page track', state.micTrack === mic, {
    micTrack: state.micTrack && state.micTrack.label,
  });
  fresh();
}

report();
