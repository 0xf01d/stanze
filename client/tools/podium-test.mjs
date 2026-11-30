/* A podium has two halves: the room hears the speaker, and the room can see who
 * it is. This pins the second half of issue 24 on the first half of issue 23.
 *
 * #23 made the speaker zone a place: a guest standing in one is heard by the whole
 * room, one way, and `proximity.ts` `judge` is the only thing that says so. What a
 * podium still lacked is the rest of what a stage means:
 *
 *   the direction   a listener gains the speaker and the speaker gains nothing
 *                   back, so the pair the audience opens is a *listening* pair:
 *                   the outputs play and the senders stay empty, on every path
 *                   that would put a track on it;
 *   the gain        routing is not loudness. A listening pair carries the slider
 *                   the listener set, and the deaf toggle and a zero slider still
 *                   silence it, because a gain is never somebody else's place;
 *   silence         a listener in a silent zone hears no podium, a guest in a
 *                   silent zone is no podium, and the deaf toggle holds either
 *                   way — read before the stage, on both sides of the pair;
 *   capacity        a stage for N is a stage for N, so a guest over the cap is
 *                   neither heard nor marked;
 *   the panel       the raised-hands panel names the stage, and the mark on a
 *                   tile and a row is a class the panel and the stylesheet draw
 *                   from the same set the judge produced.
 *
 * Everything below drives the shipped modules. `pair-harness` supplies the DOM and
 * the browser globals the client reads at load; the bundle is its own copy so
 * `presence`, `volume` and `proximity` are one instance rather than two.
 *
 *   node client/tools/podium-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, element, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podium-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundleOut = path.join(bundleDir, 'podium.mjs');

fs.writeFileSync(
  bundleEntry,
  [
    `export * as clientState from ${JSON.stringify(srcFile('state/state.ts'))};`,
    `export * as presence from ${JSON.stringify(srcFile('room/presence.ts'))};`,
    `export * as volume from ${JSON.stringify(srcFile('state/volume.ts'))};`,
    `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
    `export * as megaphone from ${JSON.stringify(srcFile('worky/megaphone.ts'))};`,
    `export * as devices from ${JSON.stringify(srcFile('audio/devices.ts'))};`,
    `export * as zones from ${JSON.stringify(srcFile('worky/zones.ts'))};`,
  `export * as wire from ${JSON.stringify(srcFile('base/wire.ts'))};`,
  ].join('\n'),
  'utf8',
);

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [bundleEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundleOut],
  { stdio: 'inherit' },
);

const api = await import(bundleOut);
const { presence, volume, proximity, megaphone, devices } = api;
const state = api.clientState.state;

// The slots a lower module calls upwards through are filled exactly as the page
// fills them, by the same function. Without this the senders ask a no-op and
// every direction check reads as "nothing was held off".
api.wire.wirePage();

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

const MINE = '111111111111';
const SPEAKER = '222222222222';
const NEIGHBOUR = '333333333333';

// A map corner each: (40,40) and (2400,1900) are as far apart as two parts of one
// long room get, so nothing below passes by being inside a conversation bubble.
const PODIUM = { x: 40, y: 40 };
const FAR = { x: 2400, y: 1900 };
// FLOOR is the front of the room: outside every bubble and inside `megaphone.ts`
// SPEAKER_REACH, which is where a listener to a talk stands (#188). FAR is the far
// corner, beyond that reach, and the case that issue measured.
const FLOOR = { x: 520, y: 40 };
const NEAR = { x: 40, y: 90 };

// ------------------------------------------------------------------ the fixture
// A guest as the tick builds one, the same shape `roomworld.ts` `guestOf` makes
// from `ZoneGrid.at`. It is the whole of what the rule may read.
function guestAt(at, zonesHere = [], full = '') {
  return {
    at: { x: at.x, y: at.y },
    zones: zonesHere.map((zone) => ({ id: zone.id, kind: zone.kind, proximity: zone.proximity })),
    full,
  };
}

const podium = { id: 'podium', kind: 'speaker', proximity: 96 };
const silent = { id: 'quiet', kind: 'silent', proximity: 96 };
const meeting = { id: 'talk', kind: 'meeting', proximity: 96 };
const plain = { id: 'lobby', kind: '', proximity: 96 };

function judgeAll(selfId, guests) {
  const rule = new proximity.Proximity();
  return { ids: rule.build(selfId, guests), reason: (id) => rule.reason(id) };
}

// applyRoute is what `roomworld.ts` `route` runs: every peer the judge routed is
// routed on, every other is off, and a pair the judge called `speaker` is opened
// as a listening pair. Mirrored here because that file carries the world and a
// canvas; the source check at the end pins that it says the same thing.
function applyRoute(peers, nearIds, reason) {
  const on = new Set(nearIds);
  for (const peer of peers) {
    const wanted = on.has(peer.id);
    const dir = wanted && reason(peer.id) === 'speaker' ? 'hear' : 'both';
    if (
      presence.isRouted(peer.id) !== wanted ||
      (wanted && presence.hearsOnly(peer.id) !== (dir === 'hear'))
    )
      presence.setRouted(peer.id, wanted, dir);
  }
}

// A proved pair with its senders built and no track on any of them, which is the
// state `preparePeer` leaves a pair in. `replaceTrack` writes what the gate
// allowed, so a sender with a null track is a sender that was held off.
function wired(id, vol = 100) {
  const peer = {
    id,
    vol,
    pass: { done: true },
    waiting: false,
    sealed: true,
    gain: { gain: { value: -1 }, connect() {}, disconnect() {} },
    audioEl: {
      volume: -1,
      autoplay: false,
      muted: false,
      play: () => Promise.resolve(),
      pause() {},
    },
  };
  peer.tx = {};
  for (const kind of ['audio', 'video', 'screen']) {
    peer.tx[kind] = {
      sender: {
        track: null,
        getParameters: () => ({ encodings: [{ maxBitrate: 0 }] }),
        replaceTrack(t) {
          peer.tx[kind].sender.track = t;
          return Promise.resolve();
        },
      },
    };
  }
  state.peers.set(id, peer);
  return peer;
}

// A live fake track of one kind, the shape the device code hands to `attach`.
function track(kind) {
  return { kind, readyState: 'live', enabled: true, muted: false, stop() {} };
}

const sent = (peer, kind) => {
  const tr = peer.tx[kind];
  return tr && tr.sender && tr.sender.track ? tr.sender.track.kind : 'none';
};

state.self = MINE;
state.name = 'the speaker';
state.deaf = false;

// ------------------------------------------------------- the direction of a pair
// The judge calls a guest on a speaker zone `speaker`; the route that follows is
// a listening pair. The same distance with no podium is an ordinary pair, and two
// neighbours are an ordinary pair: the direction is the judge's answer and not a
// shape of the route.
{
  const them = wired(SPEAKER, 100);
  const guest = wired(NEIGHBOUR, 100);
  const peers = [them, guest];

  const stage = new Map([
    [MINE, guestAt(FLOOR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
    [NEIGHBOUR, guestAt({ x: PODIUM.x + 20, y: PODIUM.y }, [plain])],
  ]);
  const heard = judgeAll(MINE, stage);
  check('the judge calls the podium a speaker pair', heard.reason(SPEAKER) === 'speaker', {
    why: heard.reason(SPEAKER),
  });
  applyRoute(peers, heard.ids, heard.reason);
  check('a pair to a podium is routed', presence.isRouted(SPEAKER));
  check('and it is a listening pair, not a two-way one', presence.hearsOnly(SPEAKER) === true);

  // The neighbour beside the speaker, far from this page, is not: the stage did
  // not turn the room into an open bridge.
  check(
    'a guest beside the speaker but off the podium is not routed',
    presence.isRouted(NEIGHBOUR) === false,
    {
      why: heard.reason(NEIGHBOUR),
    },
  );

  // Two neighbours with no stage at all are an ordinary pair, both ways.
  const near = new Map([
    [MINE, guestAt(NEAR, [plain])],
    [SPEAKER, guestAt({ x: NEAR.x + 20, y: NEAR.y }, [plain])],
  ]);
  const close = judgeAll(MINE, near);
  applyRoute(peers, close.ids, close.reason);
  check("a neighbour at arm's length is still routed", presence.isRouted(SPEAKER));
  check('and that pair is two-way', presence.hearsOnly(SPEAKER) === false, {
    why: close.reason(SPEAKER),
  });
}

// --------------------------------------------- the audience offers nothing back
// The whole point of the direction: the listener gains the speaker, the speaker
// gains no audience. A track that would reach a listening pair is held off, and a
// pair turned into a listening one has its senders emptied. Every path that puts a
// track on a sender goes through `attach`, so the one check there covers the
// camera that comes on later, the publish and the admission alike.
{
  const them = wired(SPEAKER, 100);
  const cam = track('video');
  state.cam = true;
  state.camTrack = cam;
  state.outStream = {
    getTracks: () => [cam],
    getVideoTracks: () => [cam],
    removeTrack: () => {},
    addTrack: () => {},
  };

  // A pair in the conversation, two ways: the camera is attached.
  presence.setRouted(SPEAKER, true, 'both');
  devices.attach(them, 'video', cam);
  check('a two-way pair in the conversation carries the camera', sent(them, 'video') === 'video', {
    sent: sent(them, 'video'),
  });

  // The same pair, turned into a listening one by the judge: the camera is taken
  // off it, and asking again cannot put it back.
  presence.setRouted(SPEAKER, true, 'hear');
  check('the listening pair gives nothing back', presence.hearsOnly(SPEAKER));
  check('and the camera it held was taken off', sent(them, 'video') === 'none', {
    sent: sent(them, 'video'),
  });
  devices.attach(them, 'video', cam);
  check(
    'a camera that comes on later is held off the listening pair',
    sent(them, 'video') === 'none',
    {
      sent: sent(them, 'video'),
    },
  );
  devices.attach(them, 'screen', cam);
  check('and so is a screen', sent(them, 'screen') === 'none', { sent: sent(them, 'screen') });

  // The voice is held off the same way. It used to be the one kind a listening pair
  // carried, on the argument that a receiver side gain is what silences it — but a
  // gain is a mute the far side can set back to 1, so #167 put the microphone on the
  // same sender-side gate as the pictures: a pair that gives nothing back gives
  // nothing back. The audience still hears the speaker; it is the audience's own
  // half that never leaves this page.
  devices.attach(them, 'audio', { kind: 'audio', readyState: 'live', muted: false, stop() {} });
  check('and the voice is held off it too, not silenced later', sent(them, 'audio') === 'none', {
    sent: sent(them, 'audio'),
  });

  // And back the other way: a two-way pair is given its picture again.
  presence.setRouted(SPEAKER, true, 'both');
  check('a two-way pair is given the picture back', sent(them, 'video') === 'video', {
    sent: sent(them, 'video'),
  });

  // Re-asserting the same direction does not churn the senders: the answer was
  // already right, so nothing is replaced.
  presence.setRouted(SPEAKER, true, 'both');
  const before = them.tx.video.sender.track;
  check('re-asserting a direction leaves the sender alone', them.tx.video.sender.track === before);
}

// ---------------------------------------------------- gain follows the listener
// Routing is whether a pair is exchanged; loudness is the listener's. A listening
// pair carries the slider this page set for that speaker, and never a number of
// its own — and the listener's own zero and deaf toggle still silence it, because
// the speaker's place on the map is not a volume.
{
  const them = wired(SPEAKER, 40);
  presence.setRouted(SPEAKER, true, 'hear');
  const want = volume.volGain(40);
  check(
    'a listening pair carries the listener slider',
    Math.abs(volume.remoteGain(them) - want) < 1e-9,
    {
      gain: volume.remoteGain(them),
      want,
    },
  );
  check('and not a number of its own such as unity', Math.abs(volume.remoteGain(them) - 1) > 1e-6, {
    gain: volume.remoteGain(them),
  });
  check('the outputs were written by the same rule', Math.abs(them.gain.gain.value - want) < 1e-9, {
    node: them.gain.gain.value,
  });

  // The listener's own zero on a routed pair: silence, and no re-route needed.
  them.vol = 0;
  presence.setRouted(SPEAKER, false);
  presence.setRouted(SPEAKER, true, 'hear');
  check('a listening pair at a zero slider is silent', volume.remoteGain(them) === 0, {
    gain: volume.remoteGain(them),
  });

  // The deaf toggle: silence on a listening pair, and the same pair back at its
  // slider when the toggle comes off, without being re-routed.
  them.vol = 100;
  state.deaf = true;
  check('a deafened page hears no podium', volume.remoteGain(them) === 0, {
    gain: volume.remoteGain(them),
  });
  state.deaf = false;
  check(
    'and the pair is back at its slider without being re-routed',
    Math.abs(volume.remoteGain(them) - volume.volGain(100)) < 1e-9,
    { gain: volume.remoteGain(them) },
  );

  // A louder slider is the listener's business and reaches the pair: 200 is the
  // top of the travel and about +10 dB, so the pair is louder than unity and the
  // direction did not cap it.
  them.vol = 200;
  presence.setRouted(SPEAKER, false);
  presence.setRouted(SPEAKER, true, 'hear');
  check('the top of the slider is heard on a listening pair', volume.remoteGain(them) > 1, {
    gain: volume.remoteGain(them),
  });
  them.vol = 100;
}

// ------------------------------------------------------------- silence wins
// The author's silent zone is the explicit "no talk here", and it wins over a
// podium however the two rectangles overlap — and the listener's own deaf toggle
// is silence on a pair that is already open.
{
  const them = wired(SPEAKER, 100);

  const listenerQuiet = new Map([
    [MINE, guestAt(FAR, [silent])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const quiet = judgeAll(MINE, listenerQuiet);
  check('a listener in a silent zone hears no podium', !quiet.ids.includes(SPEAKER), {
    heard: quiet.ids,
    why: quiet.reason(SPEAKER),
  });
  applyRoute([them], quiet.ids, quiet.reason);
  check('so no pair is subscribed to the stage', presence.isRouted(SPEAKER) === false);

  const speakerQuiet = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium, silent])],
  ]);
  const shouted = judgeAll(MINE, speakerQuiet);
  check(
    'a guest in a silent zone is no podium, speaker rectangle or not',
    !shouted.ids.includes(SPEAKER),
    {
      heard: shouted.ids,
      why: shouted.reason(SPEAKER),
    },
  );

  const both = new Map([
    [MINE, guestAt(FAR, [silent])],
    [SPEAKER, guestAt(PODIUM, [podium, silent])],
  ]);
  const nothing = judgeAll(MINE, both);
  check('silence is read before the stage on both sides', !nothing.ids.includes(SPEAKER), {
    why: nothing.reason(SPEAKER),
  });
  check('and the word is silence, not a distance', nothing.reason(SPEAKER) === 'silent', {
    why: nothing.reason(SPEAKER),
  });

  // A routed listening pair on a page that deafens is silent at once and needs no
  // re-judgement: the judge never sees the toggle, the gain does.
  const open = new Map([
    [MINE, guestAt(FLOOR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const live = judgeAll(MINE, open);
  applyRoute([them], live.ids, live.reason);
  check('a plain listener routes the stage', presence.hearsOnly(SPEAKER));
  state.deaf = true;
  check('a deafened page is silent on an open stage pair', volume.remoteGain(them) === 0);
  check('and the pair is still routed, so undeafen needs no walk', presence.isRouted(SPEAKER));
  state.deaf = false;
  check('undeafen hears the stage again', volume.remoteGain(them) > 0);
}

// ---------------------------------------------------------------- capacity
// A stage for N is a stage for N: a guest over the cap of the speaker zone is not
// on the podium, so it is neither heard across the room nor marked as a speaker.
{
  const full = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium], 'podium')],
  ]);
  const capped = judgeAll(MINE, full);
  check('a guest over the capacity of the stage is not heard', !capped.ids.includes(SPEAKER), {
    heard: capped.ids,
    why: capped.reason(SPEAKER),
  });
  check(
    'and `onPodium` is false for it, so it is not marked',
    megaphone.onPodium(full.get(SPEAKER)) === false,
  );

  const room = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  check('a guest inside the cap is marked', megaphone.onPodium(room.get(SPEAKER)) === true);
}

// ----------------------------------------------------------------- the panel
// The stage is named where a guest looks for a hand: the raised-hands panel. The
// sentence is a function of names, the panel's rows carry the mark, and the tile
// and its rail row carry a class — all of it derived from the ids the judge gave.
{
  const line = presence.podiumLine;
  check('no stage is no line at all', line([]) === '', { line: line([]) });
  check('one holder is named', line(['ana']) === 'podium: ana', { line: line(['ana']) });
  check('two holders are both named', line(['ana', 'bia']) === 'podium: ana, bia', {
    line: line(['ana', 'bia']),
  });
  check(
    'a crowd is cut to ' + presence.PODIUM_MAX_NAMES + ' names and a count',
    line(['ana', 'bia', 'cida', 'dee']) === 'podium: ana, bia +2',
    { line: line(['ana', 'bia', 'cida', 'dee']) },
  );
  check(
    'a nameless entry is not a name',
    line(['']) === '' && line(['', 'ana']) === 'podium: ana',
    {
      line: line(['', 'ana']),
    },
  );
  check('the maximum is a number the sentence reads', presence.PODIUM_MAX_NAMES >= 1);

  // setPodium takes the ids the judge produced and paints the marks. The DOM here
  // is the harness's: a node per id with a real child list, so the class a page
  // would draw is readable back.
  const them = wired(SPEAKER, 100);
  them.name = 'ana';
  them.tile = element('tile-' + SPEAKER);
  them.tile.className = 'tile';
  presence.setPodium([]);
  check('an empty stage marks nothing', presence.isPodium(SPEAKER) === false);
  presence.setPodium([SPEAKER]);
  check("the judge's answer becomes the marked set", presence.isPodium(SPEAKER) === true);
  check('and the stage names it', presence.podiumIds().join(',') === SPEAKER);
  check('the panel is shown while a stage is named', element('hand-queue').hidden === false);
  presence.setPodium([]);
  check(
    'a guest that leaves the stage is unmarked on the same call',
    presence.isPodium(SPEAKER) === false,
  );

  // The line names a guest by the word the line already has for it, never by its
  // id: the same name the tile and the row carry.
  check('the line names the guest', line([them.name]) === 'podium: ana', {
    line: line([them.name]),
  });
}

// --------------------------------------------- the pair rule still holds without
// The degrade path: a map that names no speaker zone routes exactly as it did,
// and every pair stays two-way. This is the check that the direction added nothing
// to a room without a stage.
{
  const them = wired(SPEAKER, 100);
  const cases = [
    [
      'two guests in one meeting room, far apart',
      [FAR, { x: 1400, y: 900 }],
      [meeting, meeting],
      true,
    ],
    ['two guests in a silent zone', [NEAR, { x: NEAR.x + 10, y: NEAR.y }], [silent, silent], false],
    [
      'two guests inside a shared bubble',
      [NEAR, { x: NEAR.x + 20, y: NEAR.y }],
      [plain, plain],
      true,
    ],
    ['two guests across the map on open ground', [FAR, PODIUM], [plain, plain], false],
  ];
  for (const [what, places, kindsOf, want] of cases) {
    presence.setRouted(SPEAKER, false);
    const guests = new Map([
      [MINE, guestAt(places[0], [kindsOf[0]])],
      [SPEAKER, guestAt(places[1], [kindsOf[1]])],
    ]);
    const answer = judgeAll(MINE, guests);
    applyRoute([them], answer.ids, answer.reason);
    check('without a speaker zone: ' + what, presence.isRouted(SPEAKER) === want, {
      heard: answer.ids,
      why: answer.reason(SPEAKER),
    });
    if (want)
      check('and it is a two-way pair, as it always was', presence.hearsOnly(SPEAKER) === false);
  }
}

// ------------------------------------------------- the shapes that must not rot
// The direction is read in one place and the panel is drawn from one set, and a
// second copy of either is the drift this file exists to catch.
{
  const presenceText = fs.readFileSync(path.join(srcDir, 'room/presence.ts'), 'utf8');
  check(
    'the direction is spelled once, as a type',
    (presenceText.match(/export type RouteDir/g) || []).length === 1,
  );
  check(
    'the one answer the senders ask is `hearsOnly`',
    (presenceText.match(/export function hearsOnly/g) || []).length === 1,
  );
  check('`setRouted` defaults to a two-way pair', /\bdir: RouteDir = 'both'/.test(presenceText));
  check(
    '`isRouted` answers whether, and nothing about direction',
    /export function isRouted\(peerId: string\): boolean \{\s*return routed\.get\(peerId\) === true;/.test(
      presenceText,
    ),
  );

  const volumeText = fs.readFileSync(path.join(srcDir, 'state/volume.ts'), 'utf8');
  check(
    'the gain rule does not read the direction',
    !/hearsOnly|RouteDir|routeDir/.test(volumeText),
  );

  // One earshot rule for every kind, the voice included (#167): no `kind` exception
  // in the condition, or the microphone is back to being silenceable only by gain.
  const devicesText = fs.readFileSync(path.join(srcDir, 'audio/devices.ts'), 'utf8');
  check(
    '`attach` holds every kind off a listening pair',
    /if \(track && \(up\.devices\.hearsOnly\(peer\.id\) \|\| \(!up\.devices\.isRouted\(peer\.id\) && !out\)\)\) return;/.test(
      devicesText,
    ),
  );

  const worldText = fs.readFileSync(path.join(srcDir, 'room/roomworld.ts'), 'utf8');
  check(
    "the route reads the judge's `speaker` word for the direction",
    /reason\(peer\.id\) === 'speaker' \? 'hear' : 'both'/.test(worldText),
  );
  check(
    'and the stage is the same `onPodium` the rule reads',
    /for \(const \[id, guest\] of guests\) if \(onPodium\(guest\)\) stage\.push\(id\);/.test(
      worldText,
    ),
  );
  check(
    'the megaphone module is still the one decider of who hears whom',
    !/hearsSpeaker/.test(presenceText + volumeText),
  );

  const css = fs.readFileSync(path.join(clientDir, '..', 'static', 'style.css'), 'utf8');
  for (const mark of ['.tile.podium', '.hq-podium', '.plist-row.podium']) {
    check('the stylesheet draws ' + mark, css.includes(mark));
  }
}

report();
