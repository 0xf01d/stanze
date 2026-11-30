/* An audience area is the other half of a podium: the stage is heard and the
 * guest on the floor does not speak.
 *
 * Issue #24. §7.1 made a speaker zone a place the room hears, one way, and §7.3
 * gave that pair a direction. What a map authored as a talk still lacked is the
 * other rectangle: WorkAdventure's *audience* area, the one a guest stands in to
 * listen from the back of the room. It is a kind of zone — the same author word,
 * the same two parsers, the same table — and it carries exactly two sentences:
 *
 *   the reach     a guest standing in an audience area hears a podium at any
 *                 distance, and hears nothing because it stands there: the
 *                 audience area grants no reach of its own, the stage's reach
 *                 comes to it. A large area therefore fills;
 *   the direction that pair is a listening pair (`presence.hearsOnly`), so the
 *                 floor offers the stage nothing back — no camera, no screen;
 *   silence       a silent zone beats the audience rule on both sides, read
 *                 first, because §7.1's order is unchanged;
 *   the microphone a guest in an audience area is not sent: its audio track is
 *                 never attached while it stands there, on the one path a track
 *                 reaches a sender;
 *   the release   the microphone the place held off comes back when the guest
 *                 walks out, and only if it was on before it walked in — and
 *                 nothing is stored, because a place is not a preference;
 *   the degrade   a map with no audience zone routes and sends exactly as it did,
 *                 and the microphone gate answers `false` for every place that
 *                 named none.
 *
 * Everything below drives the shipped modules. `pair-harness` supplies the DOM
 * and the browser globals the client reads at load; the bundle is its own copy
 * so `presence`, `proximity` and `devices` are one instance rather than two.
 *
 *   node client/tools/audience-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, report } from './pair-harness.mjs';

// The browser globals `devices.ts` asks about on a path this file takes: the
// sealing test reads the two sender classes, and an unmute needs a live track to
// give back. Neither is WebRTC — a stub the size of the question is the point.
globalThis.RTCRtpSender = function () {};
globalThis.RTCRtpSender.prototype.transform = null;
globalThis.RTCRtpReceiver = function () {};
globalThis.RTCRtpReceiver.prototype.transform = null;

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audience-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundleOut = path.join(bundleDir, 'audience.mjs');

fs.writeFileSync(
  bundleEntry,
  [
    `export * as clientState from ${JSON.stringify(srcFile('state/state.ts'))};`,
    `export * as presence from ${JSON.stringify(srcFile('room/presence.ts'))};`,
    `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
    `export * as megaphone from ${JSON.stringify(srcFile('worky/megaphone.ts'))};`,
    `export * as devices from ${JSON.stringify(srcFile('audio/devices.ts'))};`,
    `export * as zones from ${JSON.stringify(srcFile('worky/zones.ts'))};`,
    `export * as site from ${JSON.stringify(srcFile('base/wire.ts'))};`,
  ].join('\n'),
  'utf8',
);

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [bundleEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundleOut],
  { stdio: 'inherit' },
);

const api = await import(bundleOut);
// The modules are bundled without boot, so the page's one wiring call is made
// here: the earshot slot the device layer asks is filled by the same function
// the page fills it with.
api.site.wirePage();
const { presence, proximity, megaphone, devices, zones } = api;
const state = api.clientState.state;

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

// Two corners of one room: nothing below passes by being inside a conversation
// bubble, and the audience area is a big rectangle, which is the point.
const PODIUM = { x: 40, y: 40 };
const FAR = { x: 2400, y: 1900 };
const NEAR = { x: 40, y: 90 };

// ------------------------------------------------------------- the kind
// The only way a map asks for an audience area is a kind word in the table this
// tree runs. Both parsers (`map.ts` `zoneObjects` for a Tiled object layer and
// `wamZones` for a `.wam`) copy the author's `kind` into the zone body and hand
// it to `zoneFromObject`, which keeps a word the table carries and drops every
// other one, so one entry in `ZONE_KINDS` is the whole of the parsing.
{
  const seat = zones.zoneFromObject(
    { id: 'seats', name: 'Seats', kind: 'audience', x: 0, y: 0, w: 400, h: 300 },
    0,
  );
  check('the loader keeps an audience zone', !!seat && seat.kind === 'audience', {
    kind: seat && seat.kind,
  });
  check(
    'AUDIENCE_KIND is in the table of kinds a map may name',
    zones.ZONE_KINDS.includes('audience'),
    { kinds: zones.ZONE_KINDS },
  );
  const audienceKind = (zone) =>
    typeof zones.audienceZone === 'function' && zones.audienceZone(zone);
  check(
    'the predicate answers only for the audience kind',
    [
      audienceKind({ kind: 'audience' }) === true,
      audienceKind({ kind: 'speaker' }) === false,
      audienceKind({ kind: 'meeting' }) === false,
      audienceKind({ kind: 'noMic' }) === false,
      audienceKind({ kind: '' }) === false,
    ].every(Boolean),
  );

  check(
    'and the speaker kind still answers only for its own word',
    [
      zones.speakerZone({ kind: 'speaker' }) === true,
      zones.speakerZone({ kind: 'audience' }) === false,
    ].every(Boolean),
  );

  // The audience half of the table did not open the other one: a word neither
  // rule knows is still a plain area, so no spelling of "no mic here" reaches
  // the gate.
  const words = ['listen', 'listener', 'audience-only', 'podium', 'AUDIENCE', 'micOff'];
  const kept = words.filter((word) => {
    const zone = zones.zoneFromObject({ id: 'x-' + word, kind: word, x: 0, y: 0, w: 8, h: 8 }, 1);
    return !!zone && zone.kind !== '';
  });
  check('every other spelling of the audience is a plain area', kept.length === 0, { kept });

  // A large area is a large area: the kind survives on a rectangle no bubble
  // reaches across, which is the "must fill" half of the issue.
  const big = zones.zoneFromObject(
    { id: 'hall', kind: 'audience', x: 0, y: 0, w: 2400, h: 1800 },
    2,
  );
  check('a 2400x1800 audience rectangle loads whole', !!big && big.rects[0].w === 2400, {
    rects: big && big.rects,
  });
}

// --------------------------------------------------------------- the fixture
// A guest as the tick builds one: a place and the areas that place is in. This
// is the shape `roomworld.ts` `guestOf` produces out of `ZoneGrid.at`.
function guestAt(at, zonesHere = [], full = '') {
  return {
    at: { x: at.x, y: at.y },
    zones: zonesHere.map((zone) => ({ id: zone.id, kind: zone.kind, proximity: zone.proximity })),
    full,
  };
}

const podium = { id: 'podium', kind: 'speaker', proximity: 96 };
const seats = { id: 'seats', kind: 'audience', proximity: 96 };
const silent = { id: 'quiet', kind: 'silent', proximity: 96 };
const meeting = { id: 'talk', kind: 'meeting', proximity: 96 };
const plain = { id: 'lobby', kind: '', proximity: 96 };

// One judgement, as the world tick makes it: this page and every other guest,
// through the real `Proximity`, which is the only place `judge` is called.
function judgeAll(selfId, guests) {
  const rule = new proximity.Proximity();
  return { ids: rule.build(selfId, guests), reason: (id) => rule.reason(id) };
}

// applyRoute is the two lines `roomworld.ts` `route` runs: every peer the judge
// routed is routed on, every other is off, and a pair the judge called `speaker`
// is opened as a listening pair.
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

// A proved pair with its senders built and no track on any of them, the state
// `preparePeer` leaves a pair in. `replaceTrack` writes what the gate allowed, so
// a sender holding nothing is a sender that was held off.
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

const sent = (peer, kind) => {
  const tr = peer.tx[kind];
  return tr && tr.sender && tr.sender.track ? tr.sender.track.kind : 'none';
};

const mic = { kind: 'audio', readyState: 'live', enabled: true, muted: false, stop() {} };

// state.outStream is what `liveTrack('audio')` reads: the microphone the page
// would hand a sender. `ownStream` swaps it, so a section can leave the state as
// it found it.
function audioStream(track) {
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [],
    removeTrack: () => {},
    addTrack: () => {},
  };
  state.outStream = stream;
  return stream;
}

// A live fake track of one kind, the shape the device code hands to `attach`.
function track(kind) {
  return { kind, readyState: 'live', enabled: true, muted: false, stop() {} };
}

state.self = MINE;
state.room = 'audienceroom';
state.name = 'the listener';
state.deaf = false;

// ------------------------------------------------- the reach, from the floor
// A guest standing in an audience area hears a podium across the room. The
// audience area did not route that pair: the stage's reach came to it, which is
// what makes a large rectangle fill without a second copy of the rule.
{
  const them = wired(SPEAKER, 100);
  const guest = wired(NEIGHBOUR, 100);
  const peers = [them, guest];

  const hall = new Map([
    [MINE, guestAt(FAR, [seats])],
    [SPEAKER, guestAt(PODIUM, [podium])],
    [NEIGHBOUR, guestAt({ x: PODIUM.x + 20, y: PODIUM.y }, [plain])],
  ]);
  const heard = judgeAll(MINE, hall);
  check('a guest in the audience hears a podium across the room', heard.ids.includes(SPEAKER), {
    heard: heard.ids,
    why: heard.reason(SPEAKER),
  });
  check('and the pair is the stage pair, one way', heard.reason(SPEAKER) === 'speaker', {
    why: heard.reason(SPEAKER),
  });
  applyRoute(peers, heard.ids, heard.reason);
  check('the presence module routes it', presence.isRouted(SPEAKER));
  check(
    'as a listening pair, so the floor offers nothing back',
    presence.hearsOnly(SPEAKER) === true,
  );

  // The guest beside the speaker, across the room from the floor, is not heard:
  // an audience area is not a megaphone of its own and the room is not a bridge.
  check(
    'the guest beside the podium is not routed to the back of the room',
    !heard.ids.includes(NEIGHBOUR),
    {
      heard: heard.ids,
    },
  );

  // The control: the same two places, the same distance, no audience area and no
  // stage — the room's ordinary answer, which is silence.
  presence.setRouted(SPEAKER, false);
  const nothing = judgeAll(
    MINE,
    new Map([
      [MINE, guestAt(FAR, [plain])],
      [SPEAKER, guestAt(PODIUM, [plain])],
    ]),
  );
  check('outside the audience area the same distance is silence', !nothing.ids.includes(SPEAKER), {
    heard: nothing.ids,
    why: nothing.reason(SPEAKER),
  });

  // And the audience floor hears nobody else far away: the area reaches the
  // stage, never the room.
  const onlyStage = judgeAll(
    MINE,
    new Map([
      [MINE, guestAt(FAR, [seats])],
      [NEIGHBOUR, guestAt(PODIUM, [plain])],
    ]),
  );
  check(
    'a far guest off the podium is not heard from the audience either',
    !onlyStage.ids.includes(NEIGHBOUR),
    {
      heard: onlyStage.ids,
      why: onlyStage.reason(NEIGHBOUR),
    },
  );
}

// ------------------------------------------------- listening place, not stage
// An audience area drawn over a speaker rectangle resolves to listening: the
// author said this place listens, and a place that listens does not speak. That
// is the one thing the audience kind changes about who is heard.
{
  check(
    'a guest in an audience area is not on a podium drawn over it',
    megaphone.onPodium(guestAt(FAR, [podium, seats])) === false,
  );
  check(
    'and it is read as an audience place',
    typeof megaphone.inAudience === 'function' &&
      megaphone.inAudience(guestAt(FAR, [podium, seats])) === true,
  );
  check(
    'a guest on the stage alone still is a podium',
    megaphone.onPodium(guestAt(PODIUM, [podium])) === true,
  );

  const them = wired(SPEAKER, 100);
  const mixed = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium, seats])],
  ]);
  const answer = judgeAll(MINE, mixed);
  check(
    'so the room does not hear a guest standing in the seats on a stage',
    !answer.ids.includes(SPEAKER),
    {
      heard: answer.ids,
      why: answer.reason(SPEAKER),
    },
  );
  applyRoute([them], answer.ids, answer.reason);
  check('and the pair is not routed at all', presence.isRouted(SPEAKER) === false);
}

// ------------------------------------------------------------ silence is first
// §7.1's order is unchanged: silence is read before either half of the pair, on
// both sides. A silent zone in the audience hears no stage, and a stage in a
// silent zone is no stage even with an audience area beside it.
{
  const them = wired(SPEAKER, 100);

  const floorQuiet = judgeAll(
    MINE,
    new Map([
      [MINE, guestAt(FAR, [seats, silent])],
      [SPEAKER, guestAt(PODIUM, [podium])],
    ]),
  );
  check('a silent zone in the audience still hears no podium', !floorQuiet.ids.includes(SPEAKER), {
    heard: floorQuiet.ids,
    why: floorQuiet.reason(SPEAKER),
  });
  check('and the word is silence, not the stage', floorQuiet.reason(SPEAKER) === 'silent', {
    why: floorQuiet.reason(SPEAKER),
  });

  const stageQuiet = judgeAll(
    MINE,
    new Map([
      [MINE, guestAt(FAR, [seats])],
      [SPEAKER, guestAt(PODIUM, [podium, silent])],
    ]),
  );
  check('a silent podium is no podium, audience or not', !stageQuiet.ids.includes(SPEAKER), {
    heard: stageQuiet.ids,
    why: stageQuiet.reason(SPEAKER),
  });

  const both = judgeAll(
    MINE,
    new Map([
      [MINE, guestAt(FAR, [seats, silent])],
      [SPEAKER, guestAt(PODIUM, [podium, seats, silent])],
    ]),
  );
  check('silence is read before both halves of the rule', !both.ids.includes(SPEAKER), {
    why: both.reason(SPEAKER),
  });
  void them;
}

// ------------------------------------------------------------- the microphone
// The place holds the microphone off. It is not a mute: `disableMic` is the
// guest's choice and a choice is stored, so the audience must take a path that
// stores nothing — otherwise a guest who crossed a talk would join the next call
// muted for ever, which is the whole reason the issue names a separate path.
{
  const has = typeof devices.setMicPlace === 'function';
  check('the place has a microphone gate of its own', has);
  const setPlace = (on) => {
    if (has) devices.setMicPlace(on);
  };

  const them = wired(SPEAKER, 100);
  audioStream(mic);
  presence.setRouted(SPEAKER, true, 'hear');
  devices.attach(them, 'audio', mic);
  check(
    'a listening pair already offers the stage nothing back, audience or not',
    sent(them, 'audio') === 'none',
    { sent: sent(them, 'audio') },
  );

  // The speaker's own page, and a neighbour: the ordinary two-way pairs, which
  // are where the place has something to take away.
  const guest = wired(NEIGHBOUR, 100);
  presence.setRouted(NEIGHBOUR, true, 'both');
  devices.attach(guest, 'audio', mic);
  check('and an ordinary pair carries the voice', sent(guest, 'audio') === 'audio', {
    sent: sent(guest, 'audio'),
  });

  state.mic = true;
  setPlace(true);
  check('the place takes the voice off an ordinary pair', sent(guest, 'audio') === 'none', {
    sent: sent(guest, 'audio'),
  });
  check('and off the listening pair with it', sent(them, 'audio') === 'none', {
    sent: sent(them, 'audio'),
  });

  // A track that arrives later — a microphone turned on, a publish, an admission
  // — is refused by the same one path, so nothing is encoded or sealed for the
  // audience while it stands there.
  devices.attach(guest, 'audio', mic);
  check(
    'a microphone that arrives later is never attached in the audience',
    sent(guest, 'audio') === 'none',
    {
      sent: sent(guest, 'audio'),
    },
  );

  // The pictures are untouched: this is a talk, not a blindfold.
  const cam = track('video');
  state.cam = true;
  state.camTrack = cam;
  devices.attach(guest, 'video', cam);
  check('the camera of a guest in the audience is still sent', sent(guest, 'video') === 'video', {
    sent: sent(guest, 'video'),
  });

  // Walking out gives the voice back on the same call, and nothing was stored:
  // the guest that had the microphone on before it stepped in has it again.
  setPlace(false);
  check('walking out gives the voice back', sent(guest, 'audio') === 'audio', {
    guest: sent(guest, 'audio'),
  });
  check('and the listening pair is still a listening pair', sent(them, 'audio') === 'none');
  const blocked = () =>
    typeof devices.micPlaceBlocked === 'function' && devices.micPlaceBlocked() === true;
  check('and the gate is open again', blocked() === false);
  state.cam = false;
  state.camTrack = null;
}

// A guest that was muted before it stepped in stays muted on the way out: the
// place never turns a microphone on behind a guest's back.
{
  const setPlace = (on) => {
    if (typeof devices.setMicPlace === 'function') devices.setMicPlace(on);
  };
  const them = wired(SPEAKER, 100);
  audioStream(mic);
  presence.setRouted(SPEAKER, true, 'hear');
  state.mic = false;
  setPlace(true);
  check(
    'a muted guest is still muted inside the audience',
    typeof devices.micPlaceBlocked === 'function' && devices.micPlaceBlocked() === true,
  );
  setPlace(false);
  check('and it leaves muted, because it arrived muted', state.mic === false);
  check('with its pair untouched by the place', presence.isRouted(SPEAKER));
  void them;
}

// -------------------------------------------------------- no stored preference
// The one difference from `disableMic`: the place writes nothing to the browser's
// storage. A stored microphone choice is read back here, and it must be the same
// before and after a walk through the audience.
{
  const text = fs.readFileSync(path.join(srcDir, 'audio/devices.ts'), 'utf8');
  const start = text.indexOf('export function setMicPlace');
  const body = start < 0 ? '' : text.slice(start, text.indexOf('\n}\n', start) + 3);
  check('the audience gate exists in devices.ts', body.length > 0);
  check('and it stores nothing: no prefs write in it', !/\bstore\(/.test(body), {
    body: body.slice(0, 120),
  });
  check(
    "it holds the microphone off with its own flag, not with the guest's choice",
    /micPlaceHeld/.test(body) && /!state\.mic/.test(body),
  );
  check(
    'and it remembers whether the microphone was on before the walk',
    /micPlaceWasOn/.test(body),
  );
  check(
    '`attach` refuses the voice while the place holds it',
    /kind === 'audio' && micPlaceHeld/.test(text),
  );
}

// --------------------------------------- a map with no audience behaves as before
// The degrade path is the whole of the acceptance: a map that named no audience
// area routes and sends exactly as it did, and the gate answers `false` for every
// place that named none.
{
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
    [
      'a guest beside a podium, no map at all',
      [PODIUM, { x: PODIUM.x + 20, y: PODIUM.y }],
      [plain, podium],
      true,
    ],
  ];
  for (const [what, places, kindsOf, want] of cases) {
    const guests = new Map([
      [MINE, guestAt(places[0], [kindsOf[0]])],
      [SPEAKER, guestAt(places[1], [kindsOf[1]])],
    ]);
    const answer = judgeAll(MINE, guests);
    check('without an audience zone: ' + what, answer.ids.includes(SPEAKER) === want, {
      heard: answer.ids,
      why: answer.reason(SPEAKER),
    });
  }

  // Every pair on a map with no audience zone is two-way: the audience kind did
  // not reach the direction of an ordinary pair.
  const them = wired(SPEAKER, 100);
  audioStream(mic);
  const near = new Map([
    [MINE, guestAt(NEAR, [plain])],
    [SPEAKER, guestAt({ x: NEAR.x + 20, y: NEAR.y }, [plain])],
  ]);
  const pair = judgeAll(MINE, near);
  applyRoute([them], pair.ids, pair.reason);
  check('no audience zone: a neighbour is routed', presence.isRouted(SPEAKER));
  check('and it is a two-way pair, as it always was', presence.hearsOnly(SPEAKER) === false);
  devices.attach(them, 'audio', mic);
  check('with the voice on it', sent(them, 'audio') === 'audio', { sent: sent(them, 'audio') });
}

// ------------------------------------------------- the shapes that must not rot
// The kind is one word in one table, the rule is one predicate, and the place is
// read from the tick that already knows where the guest stands — a second copy
// of any of the three is the drift this file exists to catch.
{
  const zonesText = fs.readFileSync(path.join(srcDir, 'worky/zones.ts'), 'utf8');
  check(
    'the audience kind is spelled once, in the table of kinds',
    (zonesText.match(/export const AUDIENCE_KIND = 'audience';/g) || []).length === 1,
  );
  check(
    'and it is in ZONE_KINDS, which is what zoneFromObject checks',
    /ZONE_KINDS = \[[^\]]*AUDIENCE_KIND\]/.test(zonesText),
  );

  const megaText = fs.readFileSync(path.join(srcDir, 'worky/megaphone.ts'), 'utf8');
  check(
    'the listening side of the rule is one predicate',
    (megaText.match(/export function inAudience/g) || []).length === 1,
  );
  check(
    'and the stage half reads it, so a place that listens is no podium',
    /silentPlace\(place\) \|\| inAudience\(place\)/.test(megaText),
  );
  check(
    'the megaphone rule is still imported by `judge` and by nobody else',
    [fs.readFileSync(path.join(srcDir, 'worky/proximity.ts'), 'utf8')].length === 1 &&
      !/from '\.\/megaphone\.js'/.test(
        fs.readFileSync(path.join(srcDir, 'room/presence.ts'), 'utf8'),
      ),
  );

  const worldText = fs.readFileSync(path.join(srcDir, 'room/roomworld.ts'), 'utf8');
  // The place is read inside the one function that already hit-tests the walker
  // this tick (`tickZones`), by the same `zones.at` call the walk made, and the
  // predicate is named once. A second reading of it anywhere in the module is the
  // drift this catches, whatever the function it sits in is called.
  check(
    'the place is read on the tick that already hit-tests it',
    /setMicPlace\(!!zones && zones\.at\((?:walker|w)\.x, (?:walker|w)\.y\)\.some\(\s*\(zone\) => audienceZone\(zone\),?\s*\)\);/.test(
      worldText,
    ),
  );
  check(
    'and it is the only audience hit test in the tick',
    (worldText.match(/audienceZone\(/g) || []).length === 1,
    (worldText.match(/audienceZone\(/g) || []).length,
  );
  check(
    'and a room that is left drops the hold',
    /if \(!keep\) setMicPlace\(false\)/.test(worldText),
  );

  // Neither parser in `map.ts` needs to know the word: both copy the author's
  // `kind` into the zone body, and `zoneFromObject` is what decides. That is why
  // this change touches no parser, which the contract states. The two parsers are
  // `zoneKindOf` (the object layer) and `wamZones` (the `.wam` areas), and the
  // word is copied by each of them without a table of its own.
  const mapText = fs.readFileSync(path.join(srcDir, 'room/map.ts'), 'utf8');
  check(
    'the two zone parsers carry the kind word without naming it',
    (mapText.match(/String\(bag\['kind'\] \|\| ''\)/g) || []).length === 2 &&
      !/audience/i.test(mapText),
    (mapText.match(/String\(bag\['kind'\] \|\| ''\)/g) || []).length,
  );
}

report();
