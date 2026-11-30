/* A double-click on share starts one capture, not two.
 *
 * Race 4 F3. `startShare` marks a capture pending before it awaits the display
 * picker, so a second click in the same turn finds the flag and returns. A build
 * without that guard runs a second `getDisplayMedia` beside the first, and the
 * share that loses the race leaves a capture running with no handle to stop it.
 *
 * What this test pins, and nothing else:
 *
 *   the start     two synchronous `startShare` calls ask the browser for one
 *                 display. The second call finds the pending capture.
 *   the handle    one capture leaves one stream on `state.screen`, so `stopShare`
 *                 reaches it.
 *   the stop      `stopShare` stops that stream once and leaves no share behind.
 *   the reopen    a share that stopped leaves the guard clear, so the guest can
 *                 share a second time.
 *
 * PARITY: the "one request" check is the one an implementation without the
 * guard fails, and it is why the file exists.
 *
 *   node client/tools/share-start-test.mjs
 */
'use strict';

import { check, client, report, state, useState } from './pair-harness.mjs';

// The sealing gate reads three constructor prototypes. `sealed.ts` is bundled
// before this file runs, so the stubs land on the globals it reads at call time.
globalThis.RTCRtpSender = function () {};
globalThis.RTCRtpSender.prototype.transform = null;
globalThis.RTCRtpReceiver = function () {};
globalThis.RTCRtpReceiver.prototype.transform = null;

useState();

// A display track: what the picker returns. `stop` counts the stops.
function displayTrack() {
  const handlers = new Map();
  return {
    kind: 'video',
    readyState: 'live',
    enabled: true,
    muted: false,
    stops: 0,
    addEventListener(name, fn) {
      if (!handlers.has(name)) handlers.set(name, []);
      handlers.get(name).push(fn);
    },
    removeEventListener(name) {
      handlers.delete(name);
    },
    stop() {
      this.stops += 1;
    },
  };
}

// One stream per request, so two requests are two distinct streams.
function displayStream() {
  const video = displayTrack();
  return {
    video,
    getTracks: () => [video],
    getVideoTracks: () => [video],
    getAudioTracks: () => [],
  };
}

const asked = [];
navigator.mediaDevices = {
  getDisplayMedia: () => {
    const stream = displayStream();
    asked.push(stream);
    return Promise.resolve(stream);
  },
};

// A tick, because the capture returns through three awaits.
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function run() {
  state.peers.clear();

  // Two clicks in one turn: the second runs before the first capture returns.
  const first = client.screen.startShare();
  const second = client.screen.startShare();
  await Promise.all([first, second]);
  await settled();

  check('two clicks ask the browser for one display', asked.length === 1, { asked: asked.length });
  check('one capture is on the page, so it has a stop handle', state.screen === asked[0], {
    screen: state.screen === asked[0],
  });

  // The handle stops the capture. A click that lost the race would have left a
  // second stream running here.
  const held = state.screen;
  await client.screen.stopShare();
  await settled();
  check('stopShare stops the one capture', held.video.stops === 1, { stops: held.video.stops });
  check('stopShare leaves no share behind', state.screen === null, { screen: state.screen });
  check('no second capture was left running', asked.length === 1, { asked: asked.length });

  // A stopped share leaves the guard clear: the next click captures again.
  const third = client.screen.startShare();
  await third;
  await settled();
  check('a share after a stop starts again', asked.length === 2, { asked: asked.length });
  check('the second share is the one on the page', state.screen === asked[1]);
  await client.screen.stopShare();
}

await run();
report();
