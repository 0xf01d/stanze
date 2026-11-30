/* The podium is a place, and the place is a number the sender writes (#188).
 *
 * Two rules met in one wave and contradicted each other. `positions.ts`
 * `posOnMessage` opens a sealed frame and bounds x/y to 65535: the receiver's copy
 * of a peer's place is that peer's word about itself, and nothing compares it to
 * the walker, the collision grid or the map. `megaphone.ts` `hearsSpeaker`
 * answered from the zones of that place alone, and `proximity.ts` `judge` returned
 * `why: 'speaker'` before any distance was computed, so one sealed frame naming a
 * pixel inside a speaker rectangle turned a microphone on across the whole room.
 *
 * This file drives that exact path — a real `posOnMessage`, the real zone loader,
 * the real `Proximity` and the real `roomworld.ts` `route` — and pins the answer:
 *
 *   the lie            a frame claiming a podium from the far corner is `far`, so
 *                      the room is not made to listen and the page is not heard;
 *   the front          the same claim from the front of the room is a `speaker`
 *                      pair, because that is a room and not a map: the bound must
 *                      not turn an honest talk off;
 *   one distance       the same number bounds both halves, so the claimant does
 *                      not reach the far corner either;
 *   the seats          a listener in an `audience` area hears the stage from
 *                      anywhere, and that exemption is a map file's word;
 *   the direction      the bound changes nothing about the route: a `speaker`
 *                      pair is still opened `hear` and an ordinary pair `both`;
 *   no movement budget the bound is not a hop test, so an honest guest that was
 *                      asleep (one frame, far away, no previous frame) is not
 *                      refused and a liar is not caught by arithmetic on frames.
 *
 *   node client/tools/podium-claim-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// PAIR_SRC points the bundle at another copy of the sources, which is how this
// file is run against the tree before the change and shown to fail on it.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'podiumclaim-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundleOut = path.join(bundleDir, 'claim.mjs');

fs.writeFileSync(
  bundleEntry,
  [
    `export * as positions from ${JSON.stringify(srcFile('state/positions.ts'))};`,
    `export * as zones from ${JSON.stringify(srcFile('worky/zones.ts'))};`,
    `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
    `export * as megaphone from ${JSON.stringify(srcFile('worky/megaphone.ts'))};`,
    `export * as presence from ${JSON.stringify(srcFile('room/presence.ts'))};`,
    `export * as roomworld from ${JSON.stringify(srcFile('room/roomworld.ts'))};`,
    `export * as clientState from ${JSON.stringify(srcFile('state/state.ts'))};`,
  ].join('\n'),
  'utf8',
);

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [bundleEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundleOut],
  { stdio: 'inherit' },
);

const api = await import(bundleOut);
const { positions, zones, proximity, megaphone, presence, roomworld } = api;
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
const LIAR = '222222222222';

// The map's own numbers: a 32 px tile, and the corner of a part bigger than either
// shipped map. The two places below are the whole fixture, because the rule is a
// function of two places.
const PODIUM_RECT = { id: 'stage', name: 'Stage', kind: 'speaker', x: 0, y: 0, w: 96, h: 96 };
const SEATS_RECT = { id: 'seats', name: 'Seats', kind: 'audience', x: 0, y: 0, w: 4096, h: 4096 };
const STAGE = { x: 40, y: 40 };
const FRONT = { x: 520, y: 40 };
const CORNER = { x: 3000, y: 2000 };

// The zones as the loader makes them: `zoneFromObject` is what `map.ts` calls, and
// a word it does not know is a plain area. Driving the rule on these and not on a
// hand-written zone is the difference between a test of the rule and a test of a
// fixture.
const grid = (objects) => new zones.ZoneGrid(zones.zoneList(objects));
const podiumMap = grid([PODIUM_RECT]);
const seatsMap = grid([PODIUM_RECT, SEATS_RECT]);
const plainMap = grid([{ id: 'lobby', name: 'Lobby', kind: '', x: 0, y: 0, w: 4096, h: 4096 }]);

// guestOf is `roomworld.ts` `guestOf`, which is not exported: the same four lines,
// fed by the same `ZoneGrid.at` the tick uses. One area is counted as full when a
// capacity is named, so the capped-stage case below is expressed the same way.
function guestOf(at, map, full = '') {
  const list = map
    ? map
        .at(at.x, at.y)
        .map((zone) => ({ id: zone.id, kind: zone.kind, proximity: zone.proximity }))
    : [];
  return { at: { x: at.x, y: at.y }, zones: list, full };
}

// judge is the world tick's call: `Proximity.build` with this page as self, then
// the word for the pair, which is what `roomworld.ts` `route` reads.
function judge(mine, them) {
  const rule = new proximity.Proximity();
  const ids = rule.build(
    MINE,
    new Map([
      [MINE, mine],
      [LIAR, them],
    ]),
  );
  return { on: ids.includes(LIAR), why: rule.reason(LIAR), voice: rule.voiceIds().includes(LIAR) };
}

// ------------------------------------------------------ the frame, and its lie
// The measured path: a sealed frame, opened by the shipping `posOnMessage`, with
// the place the sender wrote. The stub is only the pq bridge (node cannot run
// pq.wasm); the parser, the bounds, the counter and the stored place are the
// shipped code, so a frame that reaches the rule is a frame the page accepted.
{
  let body = null;
  globalThis.stanzePQ = {
    open: () =>
      JSON.stringify({ pt: Buffer.from(JSON.stringify(body), 'utf8').toString('base64') }),
    seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  };
  const peer = {
    id: LIAR,
    keys: { recvChat: 'k', sendChat: 'k' },
    pub: { id: 'peer-key', sid: 'sid-1' },
  };
  positions.posReset();
  state.self = MINE;

  // The frame the issue measured: a place inside the speaker rectangle, sealed by
  // the sender, from wherever the sender actually stands.
  body = { k: 'pos', x: STAGE.x, y: STAGE.y, d: 0, a: 1, f: 0, n: 0 };
  const opened = positions.posOnMessage(peer, { s: 'sealed' });
  check('a sealed frame claiming the podium is a legal frame', !!opened, opened);
  const at = positions.remotePoints().get(LIAR);
  check(
    'and the place it carries is the place the rule will read',
    !!at && at.x === STAGE.x && at.y === STAGE.y,
    at,
  );

  // The point of the file: the place is believed, so the rule must not believe it
  // for more than a room. The listener is at the far corner of the map.
  const room = guestOf(CORNER, plainMap);
  const claim = guestOf({ x: at.x, y: at.y }, podiumMap);
  const far = judge(room, claim);
  check('the claim is not a megaphone from the far corner', !far.on, far);
  check('and the word is a distance, not the podium', far.why === 'far', { why: far.why });

  // A frame is bounded to 65535 and not to the map, which is exactly why the
  // bound is not a bound on the frame: this one is legal and still a lie.
  body = { k: 'pos', x: 65000, y: 65000, d: 0, a: 1, f: 0, n: 1 };
  check(
    'a place outside any map is still a legal frame',
    !!positions.posOnMessage(peer, { s: 'sealed' }),
  );
}

// ------------------------------------------------------ one distance, two ends
// The bound is the pair's, so it is the same number whichever end asks, and the
// claimant cannot reach the far corner either. A rule that bounded only the
// listener would be two rules about one pair.
{
  const podium = guestOf(STAGE, podiumMap);
  const front = guestOf(FRONT, plainMap);
  const corner = guestOf(CORNER, plainMap);

  // The honest talk: the front of the room hears the stage and is heard by it.
  const near = judge(front, podium);
  check('the front of the room hears the stage', near.on && near.why === 'speaker', near);

  // The stage's own page, with a listener at the far corner: no voice crosses.
  const stageAtCorner = judge(podium, corner);
  check('the stage does not reach the far corner', stageAtCorner.voice === false, stageAtCorner);

  // And the same pair from the far corner: still nothing, and still the same word
  // about a distance. `judge` is asked from both ends here, so a bound written
  // into one caller and not the rule shows up as two answers.
  const farAgain = judge(corner, podium);
  check('and the far corner does not hear it either', !farAgain.on, farAgain);
  check(
    'the same number bounds both directions',
    megaphone.speaksTo(podium, corner) === megaphone.hearsSpeaker(corner, podium),
    { heard: megaphone.speaksTo(podium, corner), hears: megaphone.hearsSpeaker(corner, podium) },
  );
}

// ---------------------------------------------------------------- the seats
// A listener in an `audience` area hears the stage from anywhere, because the
// seat is a rectangle an author drew and the listener read its own place off its
// own walker. That is what keeps the bound from being a product decision: a room
// that needs its stage heard at the back draws the floor.
{
  const podium = guestOf(STAGE, podiumMap);
  const seated = guestOf(CORNER, seatsMap);
  check(
    'the seat is a place the loader gave the audience kind',
    seated.zones.some((one) => one.kind === 'audience'),
    {
      zones: seated.zones,
    },
  );
  const heard = judge(seated, podium);
  check(
    'a guest in the seats hears the stage from the far corner',
    heard.on && heard.why === 'speaker',
    heard,
  );

  // The seats are not a stage: a guest sitting in them is no podium, whatever is
  // drawn under the rectangle (the §7.3 rule, read again from the bound's side).
  const sitsOnStage = guestOf(STAGE, seatsMap);
  const fromRoom = judge(guestOf(FRONT, plainMap), sitsOnStage);
  check('a guest in the seats over a speaker rectangle is no podium', !fromRoom.on, fromRoom);
}

// ------------------------------------------------------------- the direction
// `roomworld.ts` `route` turns the judge's word into a route direction. The bound
// adds no arm there: a `speaker` pair is `hear` and everything else is `both`, and
// a pair that is out of the bound is not routed at all.
{
  const peer = { id: LIAR, tx: {}, talks: [] };
  state.peers.set(LIAR, peer);

  presence.setRouted(LIAR, false);
  const farIds = roomworld.route([peer], [], () => 'far');
  check(
    'a pair the rule called far is not routed',
    farIds === false && presence.isRouted(LIAR) === false,
    {
      changed: farIds,
      routed: presence.isRouted(LIAR),
    },
  );

  roomworld.route([peer], [LIAR], () => 'speaker');
  check(
    'a pair the rule called speaker is routed as the audience',
    presence.isRouted(LIAR) && presence.hearsOnly(LIAR) === true,
    {
      routed: presence.isRouted(LIAR),
      hear: presence.hearsOnly(LIAR),
    },
  );

  roomworld.route([peer], [LIAR], () => 'bubble');
  check('and an ordinary pair keeps both directions', presence.hearsOnly(LIAR) === false, {
    hear: presence.hearsOnly(LIAR),
  });
  state.peers.delete(LIAR);
}

// -------------------------------------------------- the bound is not a walk test
// The rejected alternative was a movement budget on the frames: a hop no walk
// could make is a dropped frame. It is rejected because the frame that carries the
// lie is the first one, and a first frame has no predecessor. This block pins that
// the shipped code still accepts it — an honest guest that was asleep sends one
// frame from a place far from any earlier one, and the rule bounds the *reach*
// rather than refusing the frame.
{
  let body = null;
  globalThis.stanzePQ = {
    open: () =>
      JSON.stringify({ pt: Buffer.from(JSON.stringify(body), 'utf8').toString('base64') }),
    seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  };
  const peer = {
    id: LIAR,
    keys: { recvChat: 'k', sendChat: 'k' },
    pub: { id: 'peer-key', sid: 'sid-2' },
  };
  positions.posReset();
  body = { k: 'pos', x: 0, y: 0, d: 0, a: 1, f: 0, n: 0 };
  check('the first frame of a pair is accepted', !!positions.posOnMessage(peer, { s: 'sealed' }));
  body = { k: 'pos', x: CORNER.x, y: CORNER.y, d: 0, a: 1, f: 0, n: 1 };
  check(
    'a frame that jumped 3600 px is still a legal frame, whatever it was doing',
    !!positions.posOnMessage(peer, { s: 'sealed' }),
  );
  // ... and its reach is still the bound, which is the whole of the fix.
  const rewritten = positions.remotePoints().get(LIAR);
  const heard = judge(
    guestOf(STAGE, plainMap),
    guestOf({ x: rewritten.x, y: rewritten.y }, podiumMap),
  );
  check('and a place at the far corner is not a stage this page believes', !heard.on, heard);
}

// -------------------------------------------------- the number is a number
// The bound is one integer, above the conversation bubble (or the bubble would be
// the megaphone's limit and every pair would be a stage pair) and above the
// diagonal of the biggest shipped part, so no honest room is cut in half by it.
{
  const reach = megaphone.SPEAKER_REACH;
  check('the bound is a positive integer', Number.isSafeInteger(reach) && reach > 0, { reach });
  check('and it is wider than a conversation bubble', reach > proximity.BUBBLE, {
    reach,
    bubble: proximity.BUBBLE,
  });

  // The biggest map in the tree, at its own tile size, end to end: the bound has to
  // cover it or the fix would turn a talk off on a real map. Read off disk, so a
  // map added later is measured and not assumed.
  const maps = path.join(clientDir, '..', 'static', 'world', 'maps');
  let widest = 0;
  let which = '';
  for (const name of fs.readdirSync(maps)) {
    if (!/\.tmj$|\.json$/.test(name)) continue;
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(path.join(maps, name), 'utf8'));
    } catch {
      continue;
    }
    if (!doc || !doc.width || !doc.tilewidth) continue;
    const across = Math.hypot(doc.width * doc.tilewidth, doc.height * doc.tileheight);
    if (across > widest) {
      widest = across;
      which = name;
    }
  }
  check(
    'the bound covers the diagonal of every shipped map, so no honest room is cut',
    widest > 0 && reach >= widest,
    { reach, widest: Math.round(widest), map: which },
  );
}

report();
