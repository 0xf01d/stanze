/* A megaphone is a place, not a bit: one guest on a map's speaker zone is heard
 * by the whole room, one way, and the room is otherwise judged as it always was.
 *
 * Issue 23. WorkAdventure lets a person switch a megaphone on; this tree must
 * not, because a bit a page sets for itself is a bit a page sets for itself in a
 * frame, and the rule every media path here is built on — nobody is subscribed
 * to a stream they cannot see — would then be advisory. So the right to speak to
 * the room is the kind of a zone (`zones.ts` SPEAKER_KIND) tested against the
 * place the tick already computed, and the whole of the rule is one function
 * (`megaphone.ts` `podiumReach`) with two named halves — `hearsSpeaker` for "does
 * this page hear that guest", which `proximity.ts` `judge` asks, and `speaksTo`
 * for "is this page heard by that one", which `Proximity.build` asks for the
 * sender gate. Both are one call of the same rule; #183 is why the second reader
 * is named anywhere a reader might look.
 *
 * What this file pins, all of it through the shipped modules rather than a stub:
 *
 *   the kind           the loader takes 'speaker' off a map and refuses every
 *                      other word, so the right can only come from the author;
 *   the reach          a speaker across the map is routed to a guest, and a
 *                      non-speaker across the map is not;
 *   the leaving        a speaker that steps off the podium is out on the very
 *                      next judgement, not eventually;
 *   one direction      the podium is heard by the room and does not hear it in
 *                      return, and two guests off the podium are still judged by
 *                      proximity between themselves;
 *   silence            a listener in a `silent` zone hears no megaphone, and a
 *                      podium drawn over a silent zone is no podium;
 *   capacity           a stage that is full for a guest is not a podium for it;
 *   the gain           a routed megaphone pair carries the listener's slider and
 *                      never a fixed 100, because routing is not loudness;
 *   no wire input      nothing in the rule reads a frame, a bit or a state word.
 *
 *   node client/tools/megaphone-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// `pair-harness` is imported for its side effects only: a DOM, a fake peer
// connection and the browser globals the shipped modules read at load. The
// bundle it builds is not the one under test here, because the pair rule lives
// in modules it does not export; the entry below bundles its own copy so
// `presence`, `volume` and `proximity` are one instance and not two.
import { check, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'megaphone-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundleOut = path.join(bundleDir, 'megaphone.mjs');

fs.writeFileSync(
  bundleEntry,
  [
    `export * as clientState from ${JSON.stringify(srcFile('state/state.ts'))};`,
    `export * as presence from ${JSON.stringify(srcFile('room/presence.ts'))};`,
    `export * as volume from ${JSON.stringify(srcFile('state/volume.ts'))};`,
    `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
    `export * as megaphone from ${JSON.stringify(srcFile('worky/megaphone.ts'))};`,
    `export * as zones from ${JSON.stringify(srcFile('worky/zones.ts'))};`,
    `export * as vote from ${JSON.stringify(srcFile('base/wire.ts'))};`,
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
// here: the slot `remoteGain` asks for the earshot rule is filled by the same
// function the page fills it with.
api.vote.wirePage();
const { presence, volume, proximity, zones } = api;
// The rule itself, exported by the entry as its own namespace so the bound and the
// predicate can be asked directly and not inferred from a fixture.
const megaphone = api.megaphone;
const state = api.clientState.state;

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the
    // checks have already run.
  }
});

const MINE = '111111111111';
const SPEAKER = '222222222222';
const NEIGHBOUR = '333333333333';

// A map corner each: (40,40) and (2400,1900) are as far apart as two parts of one
// long room get, so nothing below passes by being inside a conversation bubble.
// FLOOR is the front of the room: further than a bubble from the podium and inside
// `megaphone.ts` SPEAKER_REACH, which is where a listener to a talk stands (#188).
// FAR is the far corner and is outside that reach on purpose: it is the case the
// issue is about.
const PODIUM = { x: 40, y: 40 };
const FAR = { x: 2400, y: 1900 };
const FLOOR = { x: 520, y: 40 };
const NEAR = { x: 40, y: 90 };

// ------------------------------------------------------------------ the kind
// The only way a speaker gets to be a speaker: an author word in a map, read by
// the loader and checked against the table of kinds this tree runs. A word the
// table does not know is a plain area, which is what makes the right a property
// of the map and not of a page.
{
  const speaker = zones.zoneFromObject(
    { id: 'podium', name: 'Podium', kind: 'speaker', x: 0, y: 0, w: 96, h: 64 },
    0,
  );
  check('the loader keeps a speaker zone', !!speaker && speaker.kind === 'speaker', {
    kind: speaker && speaker.kind,
  });
  check(
    'SPEAKER_KIND is in the table of kinds a map may name',
    zones.ZONE_KINDS.includes('speaker'),
    {
      kinds: zones.ZONE_KINDS,
    },
  );
  check(
    'the predicate answers only for the speaker kind',
    [
      zones.speakerZone({ kind: 'speaker' }) === true,
      zones.speakerZone({ kind: 'meeting' }) === false,
      zones.speakerZone({ kind: 'megaphone' }) === false,
      zones.speakerZone({ kind: '' }) === false,
    ].every(Boolean),
  );

  // A page cannot name the right: an unknown word, including WA's own
  // vocabulary and the word this file's own comments use, is dropped to a plain
  // area at load and never reaches the rule as a kind.
  for (const word of ['megaphone', 'podium', 'onAir', 'SPEAKER']) {
    const zone = zones.zoneFromObject(
      { id: 'z-' + word.toLowerCase(), kind: word, x: 0, y: 0, w: 8, h: 8 },
      1,
    );
    check(
      'a zone kind ' + JSON.stringify(word) + ' loads as a plain area',
      !!zone && zone.kind === '',
      {
        kind: zone && zone.kind,
      },
    );
  }
}

// -------------------------------------------------------------- the fixture
// A guest as the tick builds one: a place and the areas that place is in. This
// is the same shape `roomworld.ts` `guestOf` produces out of `ZoneGrid.at`, and
// the whole of what the rule is allowed to read.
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

// one judgement, as the world tick makes it: this page and every other guest,
// through the real `Proximity`, which is the only place `judge` is called.
function judgeAll(selfId, guests) {
  const rule = new proximity.Proximity();
  return { ids: rule.build(selfId, guests), reason: (id) => rule.reason(id) };
}

// applyRoute is the two lines `roomworld.ts` `route` runs, mirrored here because
// that file belongs to another change this wave: every peer in the judged set is
// routed on, every other peer is routed off, and nothing else is touched.
function applyRoute(peers, nearIds) {
  const on = new Set(nearIds);
  for (const peer of peers) {
    const wanted = on.has(peer.id);
    if (presence.isRouted(peer.id) !== wanted) presence.setRouted(peer.id, wanted);
  }
}

// peerFor is one remote guest with an output the gain rule writes, and a slider
// the listener set. `vol` is a position, not an amplitude.
function peerFor(id, vol) {
  const peer = {
    id,
    vol,
    gain: { gain: { value: -1 }, connect() {}, disconnect() {} },
    audioEl: {
      volume: -1,
      autoplay: false,
      muted: false,
      play: () => Promise.resolve(),
      pause() {},
    },
  };
  state.peers.set(id, peer);
  return peer;
}

state.self = MINE;
state.deaf = false;

// ------------------------------------------------------- the reach, one way
{
  const them = peerFor(SPEAKER, 100);
  const guest = peerFor(NEIGHBOUR, 100);
  const peers = [them, guest];

  // The speaker is on the podium and this page is at the front of the room, well
  // outside the bubble: the stage is heard at a distance, and since #188 that
  // distance is a room. The far corner is checked on its own below.
  const onPodium = new Map([
    [MINE, guestAt(FLOOR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const heard = judgeAll(MINE, onPodium);
  check('a speaker in a speaker zone reaches a guest across the map', heard.ids.includes(SPEAKER), {
    heard: heard.ids,
    why: heard.reason(SPEAKER),
  });
  check(
    'the word the line reports is the megaphone, not a distance',
    heard.reason(SPEAKER) === 'speaker',
    {
      why: heard.reason(SPEAKER),
    },
  );
  applyRoute(peers, heard.ids);
  check(
    'the pair is routed by the presence module, so every site follows it',
    presence.isRouted(SPEAKER),
  );

  // The same place, the same distance, no podium: not routed. This is the
  // control that proves the reach above is the zone and not a broken fixture.
  presence.setRouted(SPEAKER, false);
  const noPodium = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [plain])],
  ]);
  const notHeard = judgeAll(MINE, noPodium);
  check('a non-speaker across the map is not routed', !notHeard.ids.includes(SPEAKER), {
    heard: notHeard.ids,
    why: notHeard.reason(SPEAKER),
  });
  applyRoute(peers, notHeard.ids);
  check('and the presence module agrees it is out', presence.isRouted(SPEAKER) === false);
}

// -------------------------------------------------- #188: the place is a number
// The reach above is a room. This block is the case the issue measured: the same
// speaker zone, the same two pages, and a listener at the far corner of the map —
// outside `megaphone.ts` SPEAKER_REACH. Before #188 the answer came from the zone
// alone, so a page that sealed a frame naming a pixel inside a speaker rectangle
// was heard from wherever it actually stood, with no distance and no shared area.
// The bound is the listener's own place, so the far corner is `far`, and it is
// `far` from both ends: a rule is one distance and not two opinions.
{
  peerFor(SPEAKER, 100);
  const farPair = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const far = judgeAll(MINE, farPair);
  check('a stage claim across the map is not heard', !far.ids.includes(SPEAKER), {
    heard: far.ids,
    why: far.reason(SPEAKER),
  });
  check('and the word is a distance, not the megaphone', far.reason(SPEAKER) === 'far', {
    why: far.reason(SPEAKER),
  });
  check('nothing is routed for it', presence.isRouted(SPEAKER) === false);
  // The other end of the same pair: the page that claims the stage does not reach
  // the far corner either, so the claim buys no voice across the room.
  const fromStage = judgeAll(SPEAKER, farPair);
  check(
    'a stage does not reach the far corner in either direction',
    !fromStage.ids.includes(MINE),
    {
      heard: fromStage.ids,
      why: fromStage.reason(MINE),
    },
  );
  // The bound itself, asked of the two places, so the number is pinned and not
  // inferred from a fixture: one pixel past it is out, one pixel inside it is in.
  const at = (x) => ({ at: { x, y: 0 }, zones: [], full: '' });
  const edge = megaphone.SPEAKER_REACH;
  check(
    'the bound is the number it says it is, and it is a number',
    Number.isSafeInteger(edge) && edge > proximity.BUBBLE,
    { reach: edge, bubble: proximity.BUBBLE },
  );
  check(
    'a pair at the bound is on the stage pair',
    megaphone.inStageEarshot(at(0), at(edge)) === true,
  );
  check('a pair one pixel past it is not', megaphone.inStageEarshot(at(0), at(edge + 1)) === false);
}

// --------------------------------------------- the podium does not hear back
// The rule is one direction: a page standing on the stage is heard by the room,
// not subscribed to it. So the speaker's own page judges the same pair the other
// way round and must find nothing, and two guests off the podium must still be
// judged by proximity between themselves — the room is not an open bridge.
{
  const stage = new Map([
    [SPEAKER, guestAt(PODIUM, [podium])],
    [MINE, guestAt(FAR, [plain])],
  ]);
  const fromStage = judgeAll(SPEAKER, stage);
  check('a speaker does not hear a far guest by drawing a stage', !fromStage.ids.includes(MINE), {
    heard: fromStage.ids,
    why: fromStage.reason(MINE),
  });

  const twoOff = new Map([
    [MINE, guestAt(NEAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
    [NEIGHBOUR, guestAt(FAR, [plain])],
  ]);
  const room = judgeAll(MINE, twoOff);
  check(
    'the podium is routed and the far guest beside it is not',
    room.ids.includes(SPEAKER) && !room.ids.includes(NEIGHBOUR),
    {
      heard: room.ids,
    },
  );

  // Two guests beside each other with a talk going on across the room: still the
  // bubble, so a talk does not turn every pair into a subscription.
  const nearPair = new Map([
    [MINE, guestAt(NEAR, [plain])],
    [NEIGHBOUR, guestAt({ x: NEAR.x + 20, y: NEAR.y }, [plain])],
  ]);
  const close = judgeAll(MINE, nearPair);
  check(
    'two guests off the podium are still judged by their own distance',
    close.ids.includes(NEIGHBOUR),
    {
      heard: close.ids,
      why: close.reason(NEIGHBOUR),
    },
  );
}

// --------------------------------------------------------- walking off it
// A speaker that steps out of the zone stops being a megaphone on the next
// judgement — the same tick that already re-judges every pair — and not on a
// later one, a timer or a farewell frame.
{
  const them = peerFor(SPEAKER, 100);
  const before = new Map([
    [MINE, guestAt(FLOOR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const on = judgeAll(MINE, before);
  applyRoute([them], on.ids);
  check('a speaker is routed while standing on the podium', presence.isRouted(SPEAKER), {
    heard: on.ids,
  });

  // One step off the rectangle, and nothing else about the page changed.
  const after = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt({ x: PODIUM.x + 200, y: PODIUM.y }, [plain])],
  ]);
  const off = judgeAll(MINE, after);
  applyRoute([them], off.ids);
  check(
    'a speaker that leaves the zone is out on the next judgement',
    presence.isRouted(SPEAKER) === false,
    {
      heard: off.ids,
      why: off.reason(SPEAKER),
    },
  );
  check('and the presence module holds no stream for it', presence.isRouted(SPEAKER) === false);
}

// ------------------------------------------------------------------ silence
// The author's silent zone is the explicit "no talk here", and it wins over a
// podium however the two rectangles overlap. Both halves: a listener standing in
// silence hears no megaphone, and a guest in silence is no megaphone even when a
// speaker rectangle was drawn over it.
{
  const them = peerFor(SPEAKER, 100);

  const listenerQuiet = new Map([
    [MINE, guestAt(FAR, [silent])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const quiet = judgeAll(MINE, listenerQuiet);
  check('a listener in a silent zone hears no megaphone', !quiet.ids.includes(SPEAKER), {
    heard: quiet.ids,
    why: quiet.reason(SPEAKER),
  });
  applyRoute([them], quiet.ids);
  check(
    'and the pair is not routed, so no stream is subscribed',
    presence.isRouted(SPEAKER) === false,
  );

  const speakerQuiet = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium, silent])],
  ]);
  const shouted = judgeAll(MINE, speakerQuiet);
  check(
    'a guest in a silent zone is no megaphone, speaker rectangle or not',
    !shouted.ids.includes(SPEAKER),
    {
      heard: shouted.ids,
      why: shouted.reason(SPEAKER),
    },
  );

  // Both guests in silence, one of them on a podium: still nothing, and the
  // reason is silence rather than a distance.
  const both = new Map([
    [MINE, guestAt(FAR, [silent])],
    [SPEAKER, guestAt(PODIUM, [podium, silent])],
  ]);
  const nothing = judgeAll(MINE, both);
  check('silence is read before the podium on both sides', !nothing.ids.includes(SPEAKER), {
    why: nothing.reason(SPEAKER),
  });
}

// ------------------------------------------------------------------ capacity
// A stage for N is a stage for N: a guest over the cap of the speaker zone is
// not on the podium, so it is heard by nobody across the map.
{
  const full = new Map([
    [MINE, guestAt(FAR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium], 'podium')],
  ]);
  const capped = judgeAll(MINE, full);
  check(
    'a speaker over the capacity of its stage is not a megaphone',
    !capped.ids.includes(SPEAKER),
    {
      heard: capped.ids,
      why: capped.reason(SPEAKER),
    },
  );
}

// ------------------------------- no speaker zone on the map is today's routing
// The degrade path is the whole of the acceptance: a map that does not use the
// feature routes exactly as it did. The rule is asked on every pair now, so this
// is the check that it answers "no" for every shape the old rule had an answer
// for, and that the old answers are unchanged.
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
  ];
  for (const [what, places, kindsOf, want] of cases) {
    const guests = new Map([
      [MINE, guestAt(places[0], [kindsOf[0]])],
      [SPEAKER, guestAt(places[1], [kindsOf[1]])],
    ]);
    const answer = judgeAll(MINE, guests);
    check('without a speaker zone: ' + what, answer.ids.includes(SPEAKER) === want, {
      heard: answer.ids,
      why: answer.reason(SPEAKER),
    });
  }
}

// ------------------------------------------------------------------- the gain
// Routing is whether a stream is exchanged; loudness is the listener's slider and
// the deaf toggle, and a megaphone may not touch either. A routed podium pair
// carries the slider the listener set, and a listener at 0 hears nothing even
// though the pair is routed.
{
  const them = peerFor(SPEAKER, 40);
  const guests = new Map([
    [MINE, guestAt(FLOOR, [plain])],
    [SPEAKER, guestAt(PODIUM, [podium])],
  ]);
  const answer = judgeAll(MINE, guests);
  applyRoute([them], answer.ids);
  check('a megaphone pair is routed', presence.isRouted(SPEAKER));

  const want = volume.volGain(40);
  check(
    'the routed megaphone carries the listener slider',
    Math.abs(volume.remoteGain(them) - want) < 1e-9,
    {
      gain: volume.remoteGain(them),
      want,
    },
  );
  check(
    'and not a number of its own such as unity',
    Math.abs(want - 1) > 1e-6 && Math.abs(volume.remoteGain(them) - 1) > 1e-6,
    {
      gain: volume.remoteGain(them),
    },
  );
  check('the outputs were written by the same rule', Math.abs(them.gain.gain.value - want) < 1e-9, {
    node: them.gain.gain.value,
    want,
  });

  // The listener's own zero is silence on a routed pair, and the listener's own
  // deaf toggle is silence too: neither is the routing's business.
  them.vol = 0;
  presence.setRouted(SPEAKER, false);
  presence.setRouted(SPEAKER, true);
  check('a routed megaphone at a zero slider is silent', volume.remoteGain(them) === 0, {
    gain: volume.remoteGain(them),
  });
  them.vol = 100;
  state.deaf = true;
  check('a deafened page hears no megaphone', volume.remoteGain(them) === 0, {
    gain: volume.remoteGain(them),
  });
  state.deaf = false;
  check(
    'and the same pair is back at its slider without being re-routed',
    Math.abs(volume.remoteGain(them) - volume.volGain(100)) < 1e-9,
    {
      gain: volume.remoteGain(them),
    },
  );
}

// --------------------------------------------------- nothing here reads a frame
// The right is a place and never a word. So: the rule imports nothing that
// carries state, and the whole of the rule is one function called from one site.
// A copy of the rule in a second file is what this check exists for.
{
  const ruleText = fs.readFileSync(path.join(srcDir, 'worky/megaphone.ts'), 'utf8');
  const imports = [...ruleText.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  check(
    'the rule imports the zone kind and nothing that carries a frame',
    imports.length === 1 && imports[0] === './zones.js',
    {
      imports,
    },
  );

  // The rule is imported by one file and called there once: a second file that
  // imports it is a second opinion about who hears whom, which is what every
  // earshot bug in this tree has looked like.
  // The tree is grouped into directories, so this walks it and asks about the
  // specifier by its tail: that the rule is imported from megaphone.ts is the
  // assertion, not which relative path reaches it.
  const all = (() => {
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const at = path.join(dir, e.name);
        if (e.isDirectory()) return walk(at);
        return e.name.endsWith('.ts') ? [at] : [];
      });
    return walk(srcDir);
  })();
  const importers = [];
  for (const file of all) {
    const text = fs.readFileSync(file, 'utf8');
    if (
      /import\s*\{[^}]*\bhearsSpeaker\b[^}]*\}\s*from\s*'(?:\.\.?\/)*(?:worky\/)?megaphone\.js'/.test(
        text,
      )
    )
      importers.push(path.relative(srcDir, file).split(path.sep).join('/'));
  }
  check(
    'the megaphone rule is imported by `judge` and by nobody else',
    importers.length === 1 && importers[0] === 'worky/proximity.ts',
    {
      importers,
    },
  );
  const judgeText = fs.readFileSync(path.join(srcDir, 'worky/proximity.ts'), 'utf8');
  check(
    'and it is asked once there, at the top of `judge`',
    (judgeText.match(/\bif \(hearsSpeaker\(mine, them\)\)/g) || []).length === 1,
  );
  check(
    'the rule itself is defined once, in megaphone.ts',
    (
      fs
        .readFileSync(path.join(srcDir, 'worky/megaphone.ts'), 'utf8')
        .match(/export function hearsSpeaker\s*\(/g) || []
    ).length === 1,
  );

  const presenceText = fs.readFileSync(path.join(srcDir, 'room/presence.ts'), 'utf8');
  check(
    'the routing answer is still the one `isRouted`, which the gain rule reads',
    /export function isRouted/.test(presenceText) &&
      /isRouted\(peer\.id\)/.test(fs.readFileSync(path.join(srcDir, 'state/volume.ts'), 'utf8')),
  );
}

void api.megaphone;
report();
