/* A remote guest is exactly as loud as the conversation says, and no site that
 * writes that loudness may answer the question its own way.
 *
 * Issue 121. The rule — zero unless this page is listening and the pair is in
 * this page's conversation, the guest's own slider otherwise — had four
 * spellings: `applyGain` in presence.ts, the element half in audio.ts, the node
 * half a few lines below it, and `paintVolume` in volume.ts.
 *
 * What the four actually did before this change, measured and not assumed: they
 * AGREED. Every site produced the number `isRouted` called for, in both states,
 * at a slider of 175 and of 0. So this is not a live leak being closed; it is
 * four copies of one rule that happen to still say the same thing, on a path the
 * earshot gate was built to keep quiet. The drift is one edit away, and the
 * direction it drifts in is a peer audible while out of earshot.
 *
 * The one asymmetry worth naming: the element branch of `routeAudio` writes the
 * element and nothing else, so it inherits a correct gain node from `setRouted`
 * instead of computing one. It is correct by the order it is called in, not by
 * its own content, and the last block here pins the property that removes the
 * dependence.
 *
 * `PAIR_SRC` runs these same assertions against a copy of the sources from
 * before the change: the only check that fails there is the structural one, which
 * is the honest result and the reason the rest of the file exists.
 *
 *   node client/tools/gains-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/gains-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { audio, presence, volume } = client;

useState();

const OTHER = '222222222222';

// The two browser constructors `routeAudio` builds by name. Node has neither, and
// they are not what this test is about: the element and the stream are carriers,
// and the level the rule writes is the subject.
if (typeof globalThis.MediaStream === 'undefined') {
  globalThis.MediaStream = class MediaStream {
    constructor(tracks) {
      this.tracks = tracks || [];
    }
    getTracks() {
      return this.tracks;
    }
  };
}
if (typeof globalThis.Audio === 'undefined') {
  globalThis.Audio = function Audio() {
    return {
      autoplay: false,
      volume: 1,
      srcObject: null,
      muted: false,
      paused: true,
      play() {
        return Promise.resolve();
      },
      pause() {},
      addEventListener() {},
    };
  };
}

// A gain node as routeAudio builds one, and the media element as the fallback
// builds one. They are the two outputs the rule writes.
const node = () => ({ gain: { value: -1 }, connect() {}, disconnect() {} });

function element() {
  return {
    autoplay: false,
    volume: -1,
    srcObject: null,
    muted: false,
    paused: false,
    play: () => Promise.resolve(),
    pause() {},
    addEventListener() {},
  };
}

// peerFor is one pair of the real shape, holding the two outputs and nothing
// else this test reads. `vol` is the slider position, which is what the rule
// turns into a number.
function peerFor(id, vol) {
  const peer = pair(id);
  peer.vol = vol;
  peer.gain = node();
  peer.audioEl = element();
  return peer;
}

// heard is what each output of a peer actually carries. A peer with neither
// output built reads as -1, so a site that wrote nothing is visibly different
// from a site that wrote zero.
const gainOf = (peer) => (peer.gain ? peer.gain.gain.value : -1);
const elOf = (peer) => (peer.audioEl ? peer.audioEl.volume : -1);

// The exact talk gain of a slider position: the rule's own arithmetic, written
// once more here on purpose, because a test that asked `volGain` for the answer
// would agree with a broken `volGain`.
const talk = (vol) => Math.pow(Math.min(Number(vol), 200) / 100, 5 / 3);

// `check` and `report` are the fixture's, so a failure here counts the same way
// it does in every other pair proof and the suite exits non-zero on one.
const must = check;

// ---------------------------------------------------------------- the two halves
// `remoteGain` is the number the rule decides. Pin the three answers it has to
// give before anything is written to an output, so a broken rule is visible in
// its own terms and not only through a site.
{
  const routed = peerFor(OTHER, 175);
  presence.setRouted(OTHER, true);
  state.deaf = false;
  must('a routed peer gets the talking gain', remoteGainOf(routed) === talk(175), {
    got: remoteGainOf(routed),
    want: talk(175),
  });

  const away = peerFor(OTHER, 175);
  presence.setRouted(OTHER, false);
  must('an un-routed peer is silent whatever its slider says', remoteGainOf(away) === 0, {
    got: remoteGainOf(away),
  });

  // A zero slider is silence too, so the two reasons for zero are not confused
  // with a rule that is stuck at zero: the routed case above is the control.
  const zero = peerFor(OTHER, 0);
  presence.setRouted(OTHER, true);
  must('a routed peer at zero percent is silent', remoteGainOf(zero) === 0, {
    got: remoteGainOf(zero),
  });

  presence.setRouted(OTHER, true);
  state.deaf = true;
  must('a deafened page hears nothing', remoteGainOf(routed) === 0, {
    got: remoteGainOf(routed),
  });
  state.deaf = false;
}

// `remoteGain` may not exist before the change; the test asks for it only where
// it is the subject. Every site below is judged on the outputs, which all four
// spellings wrote before the change. The fallback drives `paintVolume`, the one
// site that exists on both sides of the change, so a check here measures the
// rule and not whether a new name is exported yet.
function remoteGainOf(peer) {
  if (volume.remoteGain) return volume.remoteGain(peer);
  if (volume.paintVolume) {
    volume.paintVolume(peer);
    return gainOf(peer);
  }
  return applyGainOf(peer);
}
function applyGainOf(peer) {
  if (volume.applyGain) volume.applyGain(peer);
  else if (presence.applyGain) presence.applyGain(peer);
  return gainOf(peer);
}

// ------------------------------------------------------------------- the sites
// Each block builds a fresh pair in one state, drives one real entry point, and
// then asks whether that site's answer equals `isRouted` for the same peer in the
// same state. That last comparison is the whole point of the test.
const SITES = [];

function site(name, drive) {
  SITES.push({ name, drive });
}

// paintVolume: the slider path, and the only site that also paints the labels.
site('paintVolume', (peer) => volume.paintVolume(peer));

// routeAudio on the Web Audio path: the node the page really plays through.
site('routeAudio (gain node)', (peer) => {
  state.playCtx = null;
  audio.routeAudio(peer, { kind: 'audio', readyState: 'live', muted: false, stop() {} });
});

// routeAudio on the element fallback: the branch a browser without Web Audio
// takes, which is the one place the element volume had its own rule.
site('routeAudio (element)', (peer) => {
  const ctx = state.playCtx;
  state.playCtx = null;
  // A browser with no AudioContext at all is the only way into this branch.
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = undefined;
  try {
    audio.routeAudio(peer, { kind: 'audio', readyState: 'live', muted: false, stop() {} });
  } finally {
    globalThis.AudioContext = saved;
    state.playCtx = ctx;
  }
});

// setRouted: the presence path, which is what a guest walking in or out of
// earshot actually calls.
site('setRouted', (peer, on) => presence.setRouted(peer.id, on));

// routeNow: the path a track takes right after it arrives.
site('routeNow', (peer) => presence.routeNow(peer));

for (const { name, drive } of SITES) {
  for (const on of [true, false]) {
    for (const vol of [175, 0]) {
      const peer = peerFor(OTHER, vol);
      // `setRouted` returns early when the flag is already what it was asked
      // for, so it is primed to the opposite and the call under test does its
      // work. Every other site is measured against a state that already holds,
      // so the routing is set to the state the site is being judged in.
      presence.setRouted(OTHER, name === 'setRouted' ? !on : on);
      state.deaf = false;
      // Every output starts at a value no rule produces, so a site that wrote
      // nothing reads as -1 and not as a pass.
      if (peer.gain) peer.gain.gain.value = -1;
      if (peer.audioEl) peer.audioEl.volume = -1;
      drive(peer, on);

      const want = on ? talk(vol) : 0;
      const gain = name === 'routeAudio (element)' ? elOf(peer) : gainOf(peer);
      // The element can not go over unity: that cap is the element's own, so
      // the wanted number is capped the same way before it is compared.
      const capped = name === 'routeAudio (element)' ? Math.min(want, 1) : want;

      must(
        name + ': ' + (on ? 'routed' : 'out of earshot') + ' at ' + vol + '%',
        Math.abs(gain - capped) < 1e-9,
        { gain, want: capped, routed: presence.isRouted(peer.id) },
      );

      // The whole point: the number this site wrote is the number `isRouted`
      // says it should be, for the same peer in the same state. The oracle is
      // rebuilt here from `isRouted` alone, so a site that ignores the routing
      // fails even when its own arithmetic is right.
      const oracle = presence.isRouted(peer.id)
        ? name === 'routeAudio (element)'
          ? Math.min(talk(vol), 1)
          : talk(vol)
        : 0;
      must(
        name + ': agrees with isRouted at ' + vol + '%',
        Math.abs(gain - oracle) < 1e-9 && presence.isRouted(peer.id) === on,
        { gain, oracle, routed: presence.isRouted(peer.id), wanted: on },
      );
      // A guest out of earshot is not merely quiet: nothing above zero may be
      // left on either output. This is the security half, spelled as its own
      // check so it can not be lost in an arithmetic tolerance.
      must(
        name + ': out of earshot leaves no sound above zero at ' + vol + '%',
        presence.isRouted(peer.id) || (gainOf(peer) <= 0 && elOf(peer) <= 0),
        { gainNode: gainOf(peer), element: elOf(peer), routed: presence.isRouted(peer.id) },
      );
    }
  }
}

// --------------------------------------------- both outputs follow the one answer
// The element branch of `routeAudio` writes the element and, before this change,
// nothing else. That is not audible today only because the one path that changes
// the routing, `setRouted`, already zeroed the gain node; the element branch
// inherits a correct answer rather than computing one. This block holds the
// property that makes the inheritance unnecessary: after a walk out of earshot
// on the element path, both outputs read the same number, so a future caller that
// reaches the branch with routing already set can not leave a loud node behind.
{
  const peer = peerFor(OTHER, 175);
  presence.setRouted(OTHER, true);
  state.deaf = false;
  // A gain node carrying the routed level, as routeAudio leaves one.
  peer.gain.gain.value = talk(175);
  peer.audioEl.volume = 1;
  // The guest walks out of earshot while the page is on the element path.
  presence.setRouted(OTHER, false);
  const ctx = state.playCtx;
  state.playCtx = null;
  const saved = globalThis.AudioContext;
  globalThis.AudioContext = undefined;
  try {
    audio.routeAudio(peer, { kind: 'audio', readyState: 'live', muted: false, stop() {} });
  } finally {
    globalThis.AudioContext = saved;
    state.playCtx = ctx;
  }
  must(
    'a pair out of earshot is silent on the gain node too, not only on the element',
    gainOf(peer) === 0 && elOf(peer) === 0 && presence.isRouted(peer.id) === false,
    { gainNode: gainOf(peer), element: elOf(peer) },
  );
}

// ------------------------------------------------------- the slider and the flush
// The slider writes peer.vol and then paints: a pair that walks out of earshot
// while the slider is open must go silent on the same call, and a pair that is
// turned up must be heard at the new number. This is the drift the issue names:
// the label moves and the sound does not, or the other way round.
{
  const peer = peerFor(OTHER, 100);
  presence.setRouted(OTHER, true);
  peer.vol = 175;
  volume.paintVolume(peer);
  must(
    'a slider moved on a routed pair is heard at the new number',
    Math.abs(gainOf(peer) - talk(175)) < 1e-9,
    {
      gain: gainOf(peer),
      want: talk(175),
    },
  );
  must('the element carries the same number, capped', Math.abs(elOf(peer) - 1) < 1e-9, {
    el: elOf(peer),
  });

  presence.setRouted(OTHER, false);
  volume.paintVolume(peer);
  must(
    'the same slider on a pair out of earshot is silent on both outputs',
    gainOf(peer) === 0 && elOf(peer) === 0,
    {
      gain: gainOf(peer),
      el: elOf(peer),
      routed: presence.isRouted(peer.id),
    },
  );
}

// One peer of the two, in both states, so the rule is a function of the state
// and not of the order the sites were called in.
{
  const peer = peerFor(OTHER, 175);
  presence.setRouted(OTHER, true);
  volume.paintVolume(peer);
  const loud = gainOf(peer);
  presence.setRouted(OTHER, false);
  volume.paintVolume(peer);
  const quiet = gainOf(peer);
  presence.setRouted(OTHER, true);
  volume.paintVolume(peer);
  must(
    'the same peer is loud, silent and loud again through the slider path',
    loud > 0 && quiet === 0 && gainOf(peer) === loud,
    {
      loud,
      quiet,
      back: gainOf(peer),
    },
  );
}

// ------------------------------------------- routing is not loudness, on the wire
// Issue 167 added the voice to the senders' earshot gate, which is the one place
// this file and `earshot-gate-test.mjs` meet. The separation has to hold in both
// directions, or the gate has merely moved the rule into the mixer:
//
//   a routed pair at a zero slider   routing is on and the sender carries the
//                                    track; the listener's own slider is what
//                                    makes it inaudible. Loudness may never take
//                                    a stream off the wire;
//   an un-routed pair at 175%        the sender carries no track at all, so no
//                                    slider position can bring the bytes back.
//                                    This is the finding: a receiver side gain is
//                                    a number the receiver can set.
{
  const senderOf = (peer, kind) => ({
    track: null,
    encodings: [{ maxBitrate: 0 }],
    getParameters() {
      return { encodings: this.encodings.map((one) => ({ ...one })) };
    },
    setParameters: () => Promise.resolve(),
    replaceTrack(t) {
      peer.tx[kind].sender.track = t;
      return Promise.resolve();
    },
  });
  const wiredFor = (vol) => {
    const peer = peerFor(OTHER, vol);
    peer.tx = {};
    for (const kind of ['audio', 'video', 'screen'])
      peer.tx[kind] = { sender: senderOf(peer, kind) };
    peer.pass = { done: true, finished: true, peerOk: true };
    peer.waiting = false;
    peer.sealed = true;
    state.peers.set(OTHER, peer);
    return peer;
  };
  const voice = { kind: 'audio', readyState: 'live', enabled: true, muted: false, stop() {} };

  // Routing on, slider at zero: the bytes cross, the listener hears nothing.
  const quiet = wiredFor(0);
  state.micTrack = voice;
  state.outStream = { getTracks: () => [voice], getVideoTracks: () => [] };
  presence.setRouted(OTHER, false);
  presence.setRouted(OTHER, true);
  must(
    'a routed pair at a zero slider still carries its voice on the sender',
    quiet.tx.audio.sender.track === voice,
    {
      track: quiet.tx.audio.sender.track && quiet.tx.audio.sender.track.kind,
      routed: presence.isRouted(OTHER),
    },
  );
  must(
    "and it is inaudible for the listener's own reason",
    gainOf(quiet) === 0 && elOf(quiet) === 0,
    {
      gain: gainOf(quiet),
      el: elOf(quiet),
    },
  );

  // Routing off, slider at 175: the slider can not put a stream back on the wire,
  // and nothing else may leave one there. The pair is routed first and given its
  // voice the one way it ever gets it — so the state below is not "never
  // attached", it is "attached and then out of earshot".
  const loud = wiredFor(175);
  state.micTrack = voice;
  state.outStream = { getTracks: () => [voice], getVideoTracks: () => [] };
  presence.setRouted(OTHER, true);
  client.devices.attach(loud, 'audio');
  must(
    'a routed pair carries its voice, which is the state the walk starts in',
    loud.tx.audio.sender.track === voice,
    {
      track: loud.tx.audio.sender.track && loud.tx.audio.sender.track.kind,
    },
  );
  presence.setRouted(OTHER, false);
  must(
    'an un-routed pair at 175% has no voice on its sender',
    loud.tx.audio.sender.track === null,
    {
      track: loud.tx.audio.sender.track && loud.tx.audio.sender.track.kind,
      routed: presence.isRouted(OTHER),
    },
  );
  must('and the slider is not what silenced it', loud.vol === 175 && gainOf(loud) === 0, {
    vol: loud.vol,
    gain: gainOf(loud),
  });

  // The same pair back in the conversation, without a new negotiation.
  presence.setRouted(OTHER, true);
  must(
    'walking back into earshot puts the voice back on the same sender',
    loud.tx.audio.sender.track === voice && gainOf(loud) === talk(175),
    {
      track: loud.tx.audio.sender.track && loud.tx.audio.sender.track.kind,
      gain: gainOf(loud),
    },
  );
}

// ------------------------------------------------------------- one implementation
// The rule may be spelled once in src/. A second copy is what this issue is
// about, and it is invisible at runtime until the copies drift, so it is read
// out of the sources. `state.deaf || !isRouted(...)` is the shape of the rule —
// called through the wired slot as `up.volume.isRouted`, which is the same one
// call — and `volGain(...)` alone, or `isRouted` alone, is a half of it.
{
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const srcDir = process.env.PAIR_SRC
    ? path.resolve(process.env.PAIR_SRC)
    : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const copies = [];
  // The source is grouped into directories now, so the scan walks the tree. A
  // test that read only src/*.ts would find no copy of the rule and pass on an
  // empty set, which is the one way this check can lie.
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) return walk(at);
      return e.name.endsWith('.ts') ? [at] : [];
    });
  for (const file of walk(srcDir)) {
    const text = fs.readFileSync(file, 'utf8');
    const hits = text.match(/state\.deaf\s*\|\|\s*!\s*(?:up\.volume\.)?isRouted/g) || [];
    copies.push(...hits.map(() => file));
  }
  must('the rule is spelled once in src/', copies.length === 1, { copies });
}

report();
