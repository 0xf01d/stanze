/* A processed camera track never opens a second way to a sender, and the earshot
 * gate holds for it exactly as it holds for the raw camera.
 *
 * Issue 33 puts a segmenter on the frame path: the person is cut out of the
 * picture and the room behind them is blurred or filled. That is one more draw
 * step in the drawn camera, so the track it produces is `state.lookOut` and the
 * only way it reaches a peer is `devices.attach` — the call that asks the proof,
 * the waiting room and the earshot rule for every picture. This file proves that
 * and nothing else:
 *
 *   - a background on starts the drawn pipeline (`lookOn`), so the feature is
 *     not silently inert;
 *   - the processed track is stopped for a pair out of earshot and handed to a
 *     pair in it, through `attach`, with no other route in the source;
 *   - going out of earshot while a background is drawn takes the picture off the
 *     sender that already had it — the case a second path would get wrong;
 *   - a hidden tab parks the pipeline and sends the raw camera, and a background
 *     does not turn that into a frame that keeps going (the park is what makes
 *     the raw track reach the sender, and the earshot rule still applies);
 *   - nothing about the choice is on the wire: the state frame carries no
 *     backdrop key, so no server and no guest learns it.
 *
 *   node client/tools/backdrop-gate-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { devices } = client;

useState();

const OTHER = '222222222222';
const MINE = '111111111111';

const here = path.dirname(fileURLToPath(import.meta.url));
const srcOf = (name) => path.join(here, '..', 'src', name);

// A live fake track of one kind, the shape the device code passes around.
function track(kind) {
  return { kind, readyState: 'live', enabled: true, muted: false, stop() {} };
}

// routed sets what the presence layer believes about one pair. It is the module
// the senders ask, so the answer is the real one and not a stub of the call.
function routed(id, on) {
  client.presence.setRouted(id, on);
}

// sender is one RTCRtpSender as the code under test reads it.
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

// wired is a proved pair with its senders built and no track on any of them.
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
  return tr && tr.sender && tr.sender.track ? tr.sender.track : null;
};

// ---- a background on is a drawn step, so the pipeline exists to attach
{
  state.backdrop = 'none';
  check('no background, no drawn step', client.look.lookOn() === false);
  client.backdrop.backdropSet('blur');
  check('a background on starts the drawn pipeline', client.look.lookOn() === true);
  check('backdropSet keeps the choice', state.backdrop === 'blur', { backdrop: state.backdrop });
  client.backdrop.backdropSet('nonsense');
  check('a name this page does not know is dropped', state.backdrop === 'none', {
    backdrop: state.backdrop,
  });
}

// ---- the processed track goes out on the same one attach path
{
  // This is the track lookStart hands the senders: a canvas capture, which the
  // code calls state.lookOut and nothing else publishes.
  const drawn = track('video');
  state.lookOut = drawn;
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [drawn],
    getVideoTracks: () => [drawn],
    removeTrack: () => {},
    addTrack: () => {},
  };

  const peer = wired(OTHER);
  routed(OTHER, false);
  // The real path: lookPublish swaps the drawn track in, and every sender is
  // asked through attach.
  await client.look.lookPublish(drawn);
  check('a processed track out of earshot is not sent', sent(peer, 'video') === null, {
    sent: sent(peer, 'video') && sent(peer, 'video').kind,
  });

  routed(OTHER, true);
  await client.look.lookPublish(drawn);
  check('the same processed track reaches a pair in earshot', sent(peer, 'video') === drawn, {
    sent: sent(peer, 'video') && sent(peer, 'video').kind,
  });
}

// ---- a pair that walks out of earshot loses a picture it already had
{
  const drawn = track('video');
  state.lookOut = drawn;
  state.camTrack = track('video');
  state.outStream = {
    getTracks: () => [drawn],
    getVideoTracks: () => [drawn],
    removeTrack: () => {},
    addTrack: () => {},
  };
  const peer = wired(OTHER);
  routed(OTHER, true);
  await client.look.lookPublish(drawn);
  check('the processed picture is on the sender while in earshot', sent(peer, 'video') === drawn);

  // setRouted is what the presence tick calls when the pair leaves the bubble.
  routed(OTHER, false);
  client.presence.setRouted(OTHER, false);
  check(
    'leaving earshot takes the processed picture off the sender',
    sent(peer, 'video') === null,
    {
      sent: sent(peer, 'video') && sent(peer, 'video').kind,
    },
  );
}

// ---- a parked tab sends the raw camera, and the rule still applies
{
  const drawn = track('video');
  const raw = track('video');
  state.lookOut = drawn;
  state.camTrack = raw;
  state.outStream = {
    getTracks: () => [raw],
    getVideoTracks: () => [raw],
    removeTrack: () => {},
    addTrack: () => {},
  };
  const peer = wired(OTHER);
  routed(OTHER, true);
  await client.look.lookPublish(drawn);

  // lookPark(true) needs a pipeline to park; the park is what makes a hidden tab
  // send the camera instead of the drawing.
  state.lookPipe = { clock: { terminate() {} }, video: { play: () => Promise.resolve() } };
  state.lookParked = false;
  routed(OTHER, false);
  await client.look.lookPark(true);
  check(
    'a parked tab sends the raw camera to a pair out of earshot: nothing',
    sent(peer, 'video') === null,
    {
      sent: sent(peer, 'video') && sent(peer, 'video').kind,
    },
  );
  routed(OTHER, true);
  await client.look.lookPublish(raw);
  check('a parked tab hands the raw camera back to a pair in earshot', sent(peer, 'video') === raw);
  state.lookPipe = null;
  state.lookParked = false;
}

// ---- one publication path in the source, and no second one for a background
{
  const files = [
    'video/backdrop.ts',
    'video/look.ts',
    'audio/devices.ts',
    'room/presence.ts',
    'audio/screen.ts',
  ];
  const sources = new Map(
    files.map((name) => {
      try {
        return [name, fs.readFileSync(srcOf(name), 'utf8')];
      } catch {
        return [name, ''];
      }
    }),
  );
  // replaceTrack is the only call that puts a track on a sender, and it lives in
  // attach. A second one anywhere in these files is a second publication path.
  const calls = [];
  for (const [name, text] of sources) {
    for (const line of text.split('\n')) {
      if (!line.includes('replaceTrack')) continue;
      // The comment that names the Firefox behaviour is prose, not a call.
      if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue;
      calls.push(name + ': ' + line.trim());
    }
  }
  check(
    'the only sender track swap is in attach',
    calls.length === 1 && calls[0].startsWith('audio/devices.ts'),
    { calls },
  );
  // A comment that names a sender is prose; the scan reads code only, so a
  // `replaceTrack`/`send(` in a comment can not be mistaken for a call site.
  const code = (text) =>
    text
      .split('\n')
      .map((line) => {
        const at = line.indexOf('//');
        return at >= 0 ? line.slice(0, at) : line;
      })
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '');
  check(
    'the compositor never touches a sender or a peer connection',
    !/replaceTrack|peer\.pc|sender\s*\./.test(code(sources.get('video/backdrop.ts'))) &&
      !/\bsend\s*\(/.test(code(sources.get('video/backdrop.ts'))),
    null,
  );
  check(
    'the compositor builds no track of its own',
    !/captureStream|\.getVideoTracks\(\)\[0\]/.test(code(sources.get('video/backdrop.ts'))),
    null,
  );
}

// ---- the choice is this page's alone: it never reaches the wire
{
  // stateFrame is what sendState seals to every pair. A backdrop key in it would
  // be a guest setting on the wire, which the issue says it must not be.
  const audio = fs.readFileSync(srcOf('ui/flags.ts'), 'utf8');
  const start = audio.indexOf('function stateFrame(peer)');
  const end = audio.indexOf('\n}', start);
  const frame = start >= 0 ? audio.slice(start, end) : '';
  check('the state frame carries no background', frame.length > 0 && !/backdrop/i.test(frame), {
    found: /backdrop/i.test(frame),
  });
  // And no other module puts it in a sealed frame.
  const leaks = [];
  for (const name of fs.readdirSync(path.join(here, '..', 'src'))) {
    if (!name.endsWith('.ts')) continue;
    const text = fs.readFileSync(srcOf(name), 'utf8');
    for (const line of text.split('\n')) {
      if (!/backdrop/i.test(line)) continue;
      if (name === 'video/backdrop.ts') continue;
      // state.ts, look.ts, boot.ts, dom.ts and index.html own the setting. A
      // frame builder that names it is the one thing not allowed.
      if (/sealedSend|padPayload|encOpaque|frame\s*[:=(]/.test(line))
        leaks.push(name + ': ' + line.trim());
    }
  }
  check('no sealed frame names the background', leaks.length === 0, { leaks });
}

void MINE;
void devices;

// ---- the segmenter opens under the page's own Trusted Types rule
//
// A background is drawn by the segmenter, and the segmenter is a MediaPipe task
// like the face landmarker: it starts its wasm loader as a `<script>` element
// and assigns it a plain string. A page served with
// `require-trusted-types-for 'script'` refuses that at the sink, so the load has
// to run inside `withScriptSink` — the wrapper `look.ts` already uses for the
// landmarker. Without it the segmenter never opens, `backdropState` sits at
// "no model" for ever, and the menu blames the build for a call site that
// forgot the wrapper. Measured in a real Chromium against a real server: the
// page logged "This document requires 'TrustedScriptURL' assignment. The action
// has been blocked." and a blur choice stayed "no model".
{
  const text = fs.readFileSync(srcOf('video/backdrop.ts'), 'utf8');
  // The one load of the segmenter task. It is the block that names the model and
  // the browser bundle, so it is the block that has to be wrapped.
  const open = text.slice(text.indexOf('function segOpen()'), text.indexOf('function segModel()'));
  check(
    'the segmenter imports the sink wrapper',
    // The specifier is relative to the module's group now, so the path is not
    // the assertion: that it comes from trust.ts and nowhere else is.
    /import\s*\{[^}]*withScriptSink[^}]*\}\s*from\s*'(?:\.\.\/)*state\/trust\.js'/.test(text),
    {
      imported: /withScriptSink/.test(text),
    },
  );
  check(
    'and runs its load inside it, the way the landmarker does',
    /segTask\s*=\s*withScriptSink\(/.test(open),
    { wrapped: /withScriptSink\(/.test(open) },
  );
  // The same wrapper in the other file, so a reader can see the two agree.
  const lookText = fs.readFileSync(srcOf('video/look.ts'), 'utf8');
  check(
    'the landmarker is still wrapped, which is what this copies',
    /meshOpenTask\s*=\s*withScriptSink\(/.test(lookText),
    { wrapped: /meshOpenTask\s*=\s*withScriptSink\(/.test(lookText) },
  );
}

report();
