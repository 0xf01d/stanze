/* The megaphone rule has two readers in `proximity.ts`, and this file pins that
 * they read one rule and not two opinions about the same pair.
 *
 * Issue #183. The rule — a guest on a speaker zone is heard by the room, one way
 * — was asked twice: `judge` asks "does this page hear that guest" (reported as
 * `why: 'speaker'`) and `Proximity.build` asks the same pair from the other end,
 * "is this page heard by that one", because `attach` in `devices.ts` needs the
 * stage's own half to put a track on the wire at all. Both are needed and neither
 * can be deleted: `judge` calls the pair `far` on the stage's own page, so the
 * route alone leaves a talk silent, and the sender gate cannot tell a talk from
 * an ordinary near pair without the second question. What was wrong was the text:
 * three contract sentences said the rule had one call site, so a reader could
 * change the rule at the place the text named and leave the echoed call stale.
 *
 * The shape now: `megaphone.ts` `podiumReach(mine, them)` is the whole rule and
 * answers both questions in one call; `hearsSpeaker` and `speaksTo` are its two
 * named halves, each one field of that call. Two readers, two names, one rule.
 *
 * What this file proves, by driving `judge` and `Proximity.build` over every
 * ordered pair of a podium / audience / plain / silent / meeting / full grid:
 *
 *   the listener    `why: 'speaker'` is exactly `hearsSpeaker`, and it routes;
 *   the stage       the far half is exactly `speaksTo` on an unrouted pair, and
 *                   never on a routed one;
 *   the talk        a pair `judge` calls `speaker` has audio on the sender gate
 *                   of the page standing on the podium — the failure mode #183
 *                   describes is a talk that is silent while `why` reads
 *                   `speaker`, so this is the sentence that has to hold;
 *   the vice versa  the far half is only ever added for a pair `judge` calls
 *                   `speaker`, so it cannot invent a reach the rule does not.
 *
 * `--grid` prints the whole table as JSON instead of checking it, which is how
 * the change was shown not to alter behaviour: PAIR_SRC at the old tree and at
 * the new one print the same rows.
 *
 * Everything is driven through the shipped modules bundled by esbuild, with
 * `pair-harness` supplying the DOM and the browser globals. The source is read
 * only for the sentences a reader trusts.
 *
 *   node client/tools/megaphone-callsite-test.mjs
 *   node client/tools/megaphone-callsite-test.mjs --grid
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
// file is run against the tree before a change and shown to give the same table.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'callsite-'));
const bundleEntry = path.join(bundleDir, 'entry.ts');
const bundleOut = path.join(bundleDir, 'callsite.mjs');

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

const api = await import(bundleOut);
const { proximity, megaphone } = api;

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

// ------------------------------------------------------------------ the fixture
// Five places far enough apart that no two of them are in a conversation bubble
// with each other: only the rule can shorten these distances. Each one carries
// the areas a hit test would find there, and `full` is the area the tick found
// over its capacity for that guest, which is how a capped stage is expressed.
const speaker = { id: 'stage', kind: 'speaker', proximity: 96 };
const audience = { id: 'room', kind: 'audience', proximity: 96 };
const silent = { id: 'quiet', kind: 'silent', proximity: 96 };
const meeting = { id: 'talk', kind: 'meeting', proximity: 96 };
const plain = { id: 'lobby', kind: '', proximity: 96 };

const PLACES = [
  { name: 'podium', at: { x: 40, y: 40 }, zones: [speaker], full: '' },
  { name: 'podium-full', at: { x: 40, y: 40 }, zones: [speaker], full: 'stage' },
  { name: 'podium-over-silent', at: { x: 2600, y: 40 }, zones: [speaker, silent], full: '' },
  { name: 'podium-over-audience', at: { x: 2600, y: 1900 }, zones: [speaker, audience], full: '' },
  { name: 'audience', at: { x: 1400, y: 1400 }, zones: [audience], full: '' },
  { name: 'silent', at: { x: 2600, y: 40 }, zones: [silent], full: '' },
  { name: 'meeting', at: { x: 40, y: 1400 }, zones: [meeting], full: '' },
  { name: 'plain-floor', at: { x: 2600, y: 470 }, zones: [plain], full: '' },
  { name: 'plain-far', at: { x: 1400, y: 2600 }, zones: [plain], full: '' },
  { name: 'nowhere', at: { x: 40, y: 2600 }, zones: [], full: '' },
  // The front of the room, inside `megaphone.ts` SPEAKER_REACH (1600) of the
  // podium at (40,40) and outside every bubble: the place a listener to a talk
  // stands, and the only plain place a stage is heard from since #188. Every other
  // plain place above is further away than the bound allows, which is what keeps
  // the grid honest about the reach being a room.
  { name: 'plain-near', at: { x: 520, y: 40 }, zones: [plain], full: '' },
];

// A guest as the tick builds one: the same shape `roomworld.ts` `guestOf` makes,
// and the whole of what the rule may read.
function guestOf(place) {
  return {
    at: { x: place.at.x, y: place.at.y },
    zones: place.zones.map((zone) => ({ id: zone.id, kind: zone.kind, proximity: zone.proximity })),
    full: place.full,
  };
}

// A page: its own place and one other guest's, asked the way `roomworld.ts`
// `step` asks it — `build` with the page as self, then `reason` and `voiceIds`.
function page(selfPlace, otherPlace) {
  const rule = new proximity.Proximity();
  const ids = rule.build(
    'self',
    new Map([
      ['self', guestOf(selfPlace)],
      ['other', guestOf(otherPlace)],
    ]),
  );
  return {
    hears: ids.includes('other'),
    why: rule.reason('other'),
    voice: rule.voiceIds().includes('other'),
  };
}

// The rule's own two answers, with a fallback for a tree before `podiumReach`
// existed: there the two questions were asked separately and the far half was
// `hearsSpeaker` with the pair the other way round, which is the same predicate.
// That is what makes `--grid` comparable across the change.
const reachOf = (mine, them) => {
  if (typeof megaphone.podiumReach === 'function') return megaphone.podiumReach(mine, them);
  return { hears: megaphone.hearsSpeaker(mine, them), heard: megaphone.hearsSpeaker(them, mine) };
};

// The grid, one row per ordered pair: the page standing at `a` with `b` as its
// other, and the page standing at `b` with `a` as its other. Both pages of a pair
// are always built, so a rule read from the wrong end shows up as a row that
// disagrees with itself rather than as a case nobody thought to write.
const rows = [];
for (const a of PLACES) {
  for (const b of PLACES) {
    if (a === b) continue;
    const listener = page(a, b);
    const stage = page(b, a);
    const reach = reachOf(guestOf(a), guestOf(b));
    const back = reachOf(guestOf(b), guestOf(a));
    rows.push({
      pair: `${a.name}->${b.name}`,
      speaker: listener.why === 'speaker',
      routed: listener.hears,
      why: listener.why,
      listenerVoice: listener.voice,
      stageRouted: stage.hears,
      stageVoice: stage.voice,
      hears: reach.hears,
      heard: reach.heard,
      backHeard: back.heard,
    });
  }
}

if (process.argv.includes('--grid')) {
  console.log(JSON.stringify(rows, null, 1));
  process.exit(0);
}

const fail = (what, row) =>
  `${row.pair}: ${what} (why=${row.why}, routed=${row.routed}, voice=${row.stageVoice})`;
const problems = [];

for (const row of rows) {
  // The listener's half: `judge` reports `speaker` exactly when the rule's
  // `hears` is true, and it routes the pair exactly then.
  if (row.speaker !== row.hears)
    problems.push(
      fail(`judge says speaker=${row.speaker} but the rule says hears=${row.hears}`, row),
    );
  if (row.speaker !== row.routed)
    problems.push(fail(`speaker=${row.speaker} but routed=${row.routed}`, row));

  // The stage's half: the far end is opened exactly on an unrouted pair where the
  // rule's `heard` is true, and never anywhere else. `voice` is asked only for a
  // pair `judge` did not route, which is why both terms are here.
  const shouldSpeak = !row.stageRouted && row.backHeard;
  if (row.stageVoice !== shouldSpeak)
    problems.push(
      fail(
        `stage voice=${row.stageVoice} but the rule says heard=${row.backHeard} on an unrouted pair`,
        row,
      ),
    );
  if (row.stageVoice && row.listenerVoice)
    problems.push(fail('both ends carry the far half of one pair', row));

  // The sentence #183 is about: a talk `judge` calls `speaker` has a track on the
  // sender gate of the page standing on the podium — the route on one page and
  // the voice on the other, never neither. A silent talk is the bug.
  if (row.speaker && !(row.stageRouted || row.stageVoice))
    problems.push(fail('a talk with no track on the sender gate', row));

  // And the vice versa: the far half is only ever added for a talk, so it cannot
  // invent a reach the rule never answered.
  if (row.stageVoice && !row.speaker) problems.push(fail('a track with no talk behind it', row));
}

const talks = rows.filter((row) => row.speaker).length;
check(
  `the two readers agree on every one of ${rows.length} ordered pairs, and all ${talks} talks have a track on the sender gate`,
  problems.length === 0,
  { count: problems.length, problems: problems.slice(0, 10), talks, pairs: rows.length },
);

// ------------------------------------------------------ both halves are still read
// The agreement above would also hold if nobody asked the rule at all, so the two
// readers are named here: the room hears a podium across the room, and the stage's
// own page carries the voice on that same pair without routing it. The listener is
// the front of the room (`plain-near`) and not the far corner, because since #188
// the reach is a room: the far corner is the case the issue measured and it is
// pinned as `far` in the block after this one.
{
  const room = PLACES.find((place) => place.name === 'plain-near');
  const stage = PLACES.find((place) => place.name === 'podium');
  const listener = page(room, stage);
  const fromStage = page(stage, room);
  check('the room hears the podium across the room', listener.hears && listener.why === 'speaker', {
    why: listener.why,
  });
  check('the stage routes nothing back: it gains no listener', fromStage.hears === false, {
    why: fromStage.why,
  });
  check(
    'and the stage still carries the voice, which is the half #183 is about',
    fromStage.voice === true,
  );
  check('the room itself carries no voice: it is not the one speaking', listener.voice === false);
}

// ------------------------------------------------- #188: the reach is a room
// The far corner, both ends: the stage is not heard from there and the stage does
// not reach there, so a sealed frame that claims a pixel inside the speaker
// rectangle buys the front of the room and not the map.
{
  const far = PLACES.find((place) => place.name === 'plain-far');
  const stage = PLACES.find((place) => place.name === 'podium');
  const listener = page(far, stage);
  const fromStage = page(stage, far);
  check('the far corner does not hear the podium', !listener.hears, { why: listener.why });
  check('and the stage does not reach the far corner', fromStage.voice === false);
  check(
    'so neither reader says `speaker` across the map',
    listener.why !== 'speaker' && fromStage.why !== 'speaker',
    {
      listener: listener.why,
      stage: fromStage.why,
    },
  );
  // The seats are the exemption and it is the author's: a guest in an audience
  // area at the far corner still hears the stage, which is what §7.3 draws a
  // rectangle for and why the bound does not need to be a bigger number.
  const seats = page(
    PLACES.find((place) => place.name === 'audience'),
    stage,
  );
  check('a guest in the seats hears the stage from anywhere, and that is a map word', seats.hears, {
    why: seats.why,
  });
}

// A silent place on either end stops both halves, because silence is read first.
{
  const quiet = PLACES.find((place) => place.name === 'silent');
  const stage = PLACES.find((place) => place.name === 'podium');
  check(
    'a listener in a silent zone hears no podium and carries no voice',
    !page(quiet, stage).hears && !page(quiet, stage).voice,
  );
  check(
    "a silent listener is not heard on the stage's page either",
    page(stage, quiet).voice === false,
  );
}

// A capped stage is no podium for the guest over the cap, from either end.
{
  const overCap = PLACES.find((place) => place.name === 'podium-full');
  const room = PLACES.find((place) => place.name === 'plain-far');
  check(
    'a stage full for this guest calls the pair far, from both ends',
    !page(room, overCap).hears && !page(overCap, room).voice,
  );
}

// The reach is one way, and that is what makes two questions necessary: a rule
// that answered both ends the same would need only one, and this is the measuring
// half of the argument.
{
  const stage = guestOf(PLACES.find((place) => place.name === 'podium'));
  const room = guestOf(PLACES.find((place) => place.name === 'plain-near'));
  const forward = reachOf(room, stage);
  const backward = reachOf(stage, room);
  check(
    'the two questions disagree on a podium pair, so one answer cannot serve both readers',
    forward.hears === true &&
      forward.heard === false &&
      backward.hears === false &&
      backward.heard === true,
    { forward, backward },
  );
}

// ------------------------------------------------------- the rule is asked twice
// The text the issue names: the sentences a reader trusts must describe two
// readers and two named halves, and no other module may ask the pair rule.
{
  const megaText = fs.readFileSync(path.join(srcDir, 'worky/megaphone.ts'), 'utf8');
  const proxText = fs.readFileSync(path.join(srcDir, 'worky/proximity.ts'), 'utf8');
  const contract = fs.readFileSync(path.join(clientDir, '..', 'docs', 'WORLD_CONTRACT.md'), 'utf8');

  check(
    'megaphone.ts is the rule, and `podiumReach` answers both questions in one call',
    /export function podiumReach\s*\(/.test(megaText) &&
      /hears:\s*there\s*&&/.test(megaText) &&
      /heard:\s*here\s*&&/.test(megaText),
    {
      hears: (megaText.match(/hears:.*/) || [''])[0].trim(),
      heard: (megaText.match(/heard:.*/) || [''])[0].trim(),
    },
  );
  check(
    'the two halves are named and neither re-implements the rule',
    /export function hearsSpeaker[\s\S]*?\.hears;/.test(megaText) &&
      /export function speaksTo[\s\S]*?\.heard;/.test(megaText),
  );
  const single = /exactly one place|single call site|one call site|and only here/i;
  check('megaphone.ts does not claim a single call site', !single.test(megaText));
  check('proximity.ts does not claim a single call site', !single.test(proxText));
  check(
    'proximity.ts names both readers, so a reader of `judge` finds the other call',
    /hearsSpeaker\(mine, them\)/.test(proxText) &&
      /speaksTo\(mine, them\)/.test(proxText) &&
      /podiumReach/.test(proxText),
  );
  check(
    'the contract names two readers and the two halves',
    /two readers/i.test(contract) &&
      /podiumReach/.test(contract) &&
      /speaksTo/.test(contract) &&
      !/one call site/i.test(contract),
  );

  // The pair rule is imported by `proximity.ts` alone. `roomworld.ts` reads
  // `onPodium` for the stage display, which is a fact about one guest and not a
  // second opinion about a pair, so the names that decide a pair are what is
  // counted here.
  // The tree is grouped into directories, so this walks it: a flat readdir would
  // find no asker at all and the check would pass on an empty list.
  const all = (() => {
    const walk = (dir) =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const at = path.join(dir, e.name);
        if (e.isDirectory()) return walk(at);
        return e.name.endsWith('.ts') ? [path.relative(srcDir, at).split(path.sep).join('/')] : [];
      });
    return walk(srcDir);
  })();
  const askers = all.filter((name) =>
    /\b(podiumReach|hearsSpeaker|speaksTo)\b/.test(
      fs.readFileSync(path.join(srcDir, name), 'utf8'),
    ),
  );
  const importsRule = askers.filter((name) => {
    const text = fs.readFileSync(path.join(srcDir, name), 'utf8');
    // The specifier is relative to the group now; that it is megaphone.ts is
    // the assertion, not which relative path reaches it.
    return /import\s*\{[^}]*\b(podiumReach|hearsSpeaker|speaksTo)\b[^}]*\}\s*from\s*'(?:\.\.?\/)*(?:worky\/)?megaphone\.js'/.test(
      text,
    );
  });
  check(
    'and the pair rule has two readers and no third: only proximity.ts imports it',
    importsRule.length === 1 && importsRule[0] === 'worky/proximity.ts',
    {
      importsRule,
    },
  );
}

report();
