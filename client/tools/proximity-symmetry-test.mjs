/* One answer for a pair, whichever end asks it.
 *
 * Issue #180. `judge` reads two guests and returns one word for the pair, and
 * `presence.ts` `isRouted` is one answer per pair — so the two pages of a pair
 * must reach the same word from their own copies of the same place. The tree
 * before this file had two ways to disagree:
 *
 *   1. silence was read in the shared-area loop off **this** page's zones only,
 *      so a `silent` zone on the other guest's side was never consulted, while
 *      `megaphone.ts` `silentPlace` and the file's own header both say silence
 *      is read on both places. A guest that walked into a silent booth drawn
 *      over a meeting room was talked to at any distance by the page that could
 *      not see the booth;
 *   2. with no shared area the reach widened by the other guest's radius only
 *      (`dist2 <= a.proximity * a.proximity` over `them.zones`), while the
 *      shared loop used `Math.max(a.proximity, b.proximity)` — so a 150 px pair
 *      with one 200 px area answered `near` from one end and `far` from the
 *      other. `near` attaches and seals the camera and the microphone; the far
 *      end asked for the same pair and got nothing.
 *
 * What this file proves:
 *
 *   the sweep      `judge(a, b)` deep-equals `judge(b, a)` over every pair of a
 *                  grid of zone kinds, radii, counts, shared ids and `full`
 *                  marks, at every offset across the bubble and an area edge;
 *   the silence    a `silent` zone on **either** side silences the pair, at any
 *                  distance, with or without a `meeting` area over it;
 *   the two cases  the two worked examples in the issue, spelled out, both ends
 *                  asked;
 *   the podium     the megaphone is the one deliberate asymmetry and #183's
 *                  contract is intact: the listener answers `speaker`, the stage
 *                  answers `far` and `speaksTo` is its half, and silence still
 *                  beats the podium on both sides.
 *
 * The rule itself is driven through the shipped modules bundled by esbuild.
 * `PAIR_SRC` points that bundle at another copy of `src/`, which is how this
 * file is shown to fail on the tree before the change.
 *
 *   node client/tools/proximity-symmetry-test.mjs
 *   PAIR_SRC=/path/to/old/src node client/tools/proximity-symmetry-test.mjs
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
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'symmetry-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundleOut = path.join(bundleDir, 'symmetry.mjs');

fs.writeFileSync(
  bundleEntry,
  [
    `export * as proximity from ${JSON.stringify(srcFile('worky/proximity.ts'))};`,
    `export * as megaphone from ${JSON.stringify(srcFile('worky/megaphone.ts'))};`,
  ].join('\n'),
  'utf8',
);

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [bundleEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundleOut],
  { stdio: 'inherit' },
);

const { proximity, megaphone } = await import(bundleOut);

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ------------------------------------------------------------------ the grid
// A zone set is what the loader hands the page for one guest: the areas its
// place is in, with the radius each asks for, and the one area the tick found
// over its capacity. The kinds are the author words a place can carry; `speaker`
// and `audience` are left out here because they are the megaphone, which is
// deliberately one way and is checked on its own below.
const zone = (id, kind, r) => ({ id, kind, proximity: r });

const SETS = [
  { name: 'open ground', zones: [] },
  { name: 'plain 96', zones: [zone('z0', '', 96)] },
  { name: 'plain 48', zones: [zone('z0', '', 48)] },
  { name: 'plain 200', zones: [zone('z0', '', 200)] },
  { name: 'plain 400', zones: [zone('z0', '', 400)] },
  { name: 'plain 0', zones: [zone('z0', '', 0)] },
  { name: 'meeting 96', zones: [zone('z0', 'meeting', 96)] },
  { name: 'silent 96', zones: [zone('z0', 'silent', 96)] },
  { name: 'silent 48', zones: [zone('z0', 'silent', 48)] },
  { name: 'desk 150', zones: [zone('z0', 'desk', 150)] },
  { name: 'plain 96 + plain 200', zones: [zone('z0', '', 96), zone('z1', '', 200)] },
  { name: 'meeting 96 + plain 48', zones: [zone('z0', 'meeting', 96), zone('z1', '', 48)] },
  { name: 'silent 50 + plain 200', zones: [zone('z0', 'silent', 50), zone('z1', '', 200)] },
  { name: 'desk 60 + meeting 300', zones: [zone('z0', 'desk', 60), zone('z1', 'meeting', 300)] },
];

// `full` is the same area the shared test reads, so every set is also asked with
// each of its own areas over capacity for that guest.
const FULLS = (set) => ['', ...set.zones.map((one) => one.id)];

// The offsets straddle the bubble (96) and the radii above, on both axes and on
// a diagonal, so an edge that is tested one way and not the other is caught.
const OFFSETS = [0, 20, 47, 48, 95, 96, 97, 149, 150, 151, 199, 200, 240, 400];
const DIRECTIONS = [
  { name: 'x', dx: 1, dy: 0 },
  { name: 'y', dx: 0, dy: 1 },
  { name: 'diag', dx: 0.7071067811865476, dy: 0.7071067811865476 },
];

// guestOf is the shape the tick builds: the position, the areas, the full one.
function guestOf(zones, full, at) {
  return {
    at: { x: at.x, y: at.y },
    zones: zones.map((one) => ({ id: one.id, kind: one.kind, proximity: one.proximity })),
    full,
  };
}

const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

// ------------------------------------------------------- 1. the sweep, twice
// Every pair of zone sets, every `full` pair, every offset and direction: the
// answer from one end and the answer from the other have to be the same object.
{
  let rows = 0;
  const disagreements = [];
  for (const one of SETS) {
    for (const other of SETS) {
      for (const fullA of FULLS(one)) {
        for (const fullB of FULLS(other)) {
          for (const dir of DIRECTIONS) {
            for (const d of OFFSETS) {
              const atA = { x: 500, y: 500 };
              const atB = { x: 500 + dir.dx * d, y: 500 + dir.dy * d };
              const a = guestOf(one.zones, fullA, atA);
              const b = guestOf(other.zones, fullB, atB);
              rows++;
              const forward = proximity.judge(a, b);
              const backward = proximity.judge(b, a);
              if (!same(forward, backward)) {
                disagreements.push({
                  a: one.name + ' full=' + (fullA || '-'),
                  b: other.name + ' full=' + (fullB || '-'),
                  at: dir.name + ' ' + d,
                  forward,
                  backward,
                });
              }
            }
          }
        }
      }
    }
  }
  check('judge(a, b) deep-equals judge(b, a) over the swept grid', disagreements.length === 0, {
    rows,
    disagreements: disagreements.slice(0, 3),
  });
  check('and the grid is wide enough to be a grid', rows > 5000, { rows });
}

// ------------------------------------------------------- 2. silence, either side
// An author's silent area is one statement about the pair, so a guest standing in
// one is no talk at all: no distance, no meeting room, no area of the other's
// reaches past it — and it is read on both ends.
{
  const quiet = SETS.filter((set) => set.zones.some((one) => one.kind === 'silent'));
  const others = SETS.filter((set) => !set.zones.some((one) => one.kind === 'silent'));
  const wrong = [];
  let rows = 0;
  for (const dir of DIRECTIONS) {
    for (const d of OFFSETS) {
      const atA = { x: 500, y: 500 };
      const atB = { x: 500 + dir.dx * d, y: 500 + dir.dy * d };
      for (const one of quiet) {
        for (const other of others) {
          const a = guestOf(one.zones, '', atA);
          const b = guestOf(other.zones, '', atB);
          rows += 2;
          for (const [say, answer] of [
            ['silent on mine', proximity.judge(a, b)],
            ['silent on them', proximity.judge(b, a)],
          ]) {
            if (answer.on || answer.why !== 'silent') {
              wrong.push({ say, a: one.name, b: other.name, at: dir.name + ' ' + d, answer });
            }
          }
        }
      }
    }
  }
  check('a silent area on either side silences the pair', wrong.length === 0, {
    rows,
    wrong: wrong.slice(0, 3),
  });
}

// The booth drawn over a meeting room, which is closed from both ends: the two
// guests still share the meeting area, and the one in the booth is still quiet.
{
  const meeting = [zone('talk', 'meeting', 96)];
  const booth = [zone('talk', 'meeting', 96), zone('quiet', 'silent', 96)];
  const inRoom = guestOf(meeting, '', { x: 100, y: 100 });
  const inBooth = guestOf(booth, '', { x: 900, y: 900 });
  check(
    'a silent booth over a meeting room is closed where the booth is',
    !proximity.judge(inRoom, inBooth).on,
    {
      answer: proximity.judge(inRoom, inBooth),
    },
  );
  check(
    'and closed from the booth, on the same word',
    proximity.judge(inBooth, inRoom).why === 'silent',
    {
      answer: proximity.judge(inBooth, inRoom),
    },
  );
  check(
    'while the same pair, both outside the booth, still meets',
    proximity.judge(inRoom, guestOf(meeting, '', { x: 4000, y: 4000 })).why === 'meeting',
    { answer: proximity.judge(inRoom, guestOf(meeting, '', { x: 4000, y: 4000 })) },
  );
}

// -------------------------------------------------- 3. the two worked cases
// Case 1 in the issue: `judge({meeting}, {silent+meeting})` sharing the meeting
// zone answered `{on:true, why:'meeting'}` and talked at a silent guest.
{
  const meeting = [zone('talk', 'meeting', 96)];
  const booth = [zone('talk', 'meeting', 96), zone('quiet', 'silent', 96)];
  const plain = guestOf(meeting, '', { x: 0, y: 0 });
  const quiet = guestOf(booth, '', { x: 3000, y: 3000 });
  const forward = proximity.judge(plain, quiet);
  const backward = proximity.judge(quiet, plain);
  check(
    'case 1: the page that could not see the booth no longer talks',
    !forward.on && forward.why === 'silent',
    {
      answer: forward,
    },
  );
  check('case 1: and the two ends agree', same(forward, backward), { forward, backward });
}

// Case 2 in the issue: two guests 150 px apart, only one of them in a plain area
// of radius 200. One end said `near` and sealed the camera and the microphone;
// the other said `far`.
{
  const area = [zone('lobby', '', 200)];
  const inside = guestOf(area, '', { x: 0, y: 0 });
  const outside = guestOf([], '', { x: 150, y: 0 });
  const forward = proximity.judge(inside, outside);
  const backward = proximity.judge(outside, inside);
  check('case 2: the 150 px pair answers the same from both ends', same(forward, backward), {
    forward,
    backward,
  });
  // One area of 200 px is an author saying the room is 200 px wide, and 150 is
  // inside it whichever guest the area belongs to.
  check(
    'case 2: and the answer is the one the area asks for',
    forward.on && forward.why === 'near',
    {
      answer: forward,
    },
  );
  const past = proximity.judge(
    guestOf(area, '', { x: 0, y: 0 }),
    guestOf([], '', { x: 240, y: 0 }),
  );
  check(
    'case 2: past the radius the pair is far, from either end',
    !past.on && past.why === 'far',
    {
      answer: past,
    },
  );
  check(
    'case 2: and equally from the other end',
    same(
      past,
      proximity.judge(guestOf([], '', { x: 240, y: 0 }), guestOf(area, '', { x: 0, y: 0 })),
    ),
    {
      answer: proximity.judge(guestOf([], '', { x: 240, y: 0 }), guestOf(area, '', { x: 0, y: 0 })),
    },
  );
}

// A shared area still bounds the pair the way its author drew it: two guests in
// the same small area are far at the bubble's distance, because the area is the
// answer and the bubble is not read over it.
{
  const desk = [zone('desk', 'desk', 48)];
  const a = guestOf(desk, '', { x: 0, y: 0 });
  const b = guestOf(desk, '', { x: 60, y: 0 });
  check('a shared 48 px area is 48 px wide, not the bubble', proximity.judge(a, b).why === 'far', {
    answer: proximity.judge(a, b),
  });
}

// ------------------------------------------------------- 4. the word, still true
// `why` the presence line prints. The bubble is the answer only on open ground;
// a radius of one guest's area that covers the pair is `near` and so is a shared
// area, and a radius that does not cover them leaves the bubble to answer.
{
  const open = guestOf([], '', { x: 0, y: 0 });
  const near40 = guestOf([], '', { x: 40, y: 0 });
  const wide = guestOf([zone('lobby', '', 200)], '', { x: 0, y: 0 });
  const narrow = guestOf([zone('nook', '', 20)], '', { x: 0, y: 0 });
  check(
    'open ground inside the bubble is the bubble',
    proximity.judge(open, near40).why === 'bubble',
    {
      answer: proximity.judge(open, near40),
    },
  );
  check('and the same from the other end', proximity.judge(near40, open).why === 'bubble');
  check('an area that covers the pair is near', proximity.judge(wide, near40).why === 'near', {
    answer: proximity.judge(wide, near40),
  });
  check(
    'an area too small to cover it leaves the bubble',
    proximity.judge(narrow, near40).why === 'bubble',
    {
      answer: proximity.judge(narrow, near40),
    },
  );
  check(
    'and both ends give that same word',
    same(proximity.judge(narrow, near40), proximity.judge(near40, narrow)),
  );
}

// ----------------------------------------------------------------- the podium
// The one deliberate asymmetry, unchanged from #183: the room hears the stage and
// the stage hears nothing back. `judge` answers the listener; `speaksTo` answers
// the stage, and silence still wins on both sides.
{
  const stage = [zone('stage', 'speaker', 96)];
  const lobby = [zone('lobby', '', 96)];
  const podium = guestOf(stage, '', { x: 0, y: 0 });
  const room = guestOf(lobby, '', { x: 150, y: 0 });
  const hears = proximity.judge(room, podium);
  const hearsBack = proximity.judge(podium, room);
  check('the room answers the stage with the megaphone word', hears.on && hears.why === 'speaker', {
    answer: hears,
  });
  check('and the stage answers the same pair with distance, as it always did', !hearsBack.on, {
    answer: hearsBack,
  });
  check("hearsSpeaker is the listener's half", megaphone.hearsSpeaker(room, podium) === true);
  check("speaksTo is the stage's half", megaphone.speaksTo(podium, room) === true);
  check('and the halves are one way round', megaphone.speaksTo(room, podium) === false);

  const quietStage = guestOf([...stage, zone('quiet', 'silent', 96)], '', { x: 0, y: 0 });
  check(
    'a stage in a silent area is not a megaphone, from the room',
    proximity.judge(room, quietStage).why === 'silent',
    { answer: proximity.judge(room, quietStage) },
  );
  check(
    'a room in a silent area hears no megaphone',
    proximity.judge(guestOf([...lobby, zone('quiet', 'silent', 96)], '', { x: 150, y: 0 }), podium)
      .why === 'silent',
  );
  check(
    "and the stage's own half is silence too",
    megaphone.speaksTo(
      podium,
      guestOf([...lobby, zone('quiet', 'silent', 96)], '', { x: 150, y: 0 }),
    ) === false,
  );
}

report();
