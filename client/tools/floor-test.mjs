/* The raised hands in raise order, and the floor the host gives.
 *
 * Issue #25, the raise-hand half. The hand bit and its stamp already travel on
 * the sealed state frame; what this file pins is the ORDER the queue is read in
 * and who holds the floor:
 *
 *   the order     two hands raised out of order hold the queue in raise order,
 *                 because the queue sorts on the stamps a page was told and not
 *                 on the order the frames arrived in
 *   the grant     a grant to the head pops it, and one guest holds the floor
 *   the refusal   a grant from a guest that is not a host changes nothing
 *   the drop      a lowered hand leaves its neighbours in the same order, and a
 *                 guest that leaves the room is removed without reordering
 *
 * The module is pure over ids and numbers, so it is bundled on its own and
 * driven directly: no DOM, no pair, no socket. The structural checks at the end
 * read the source, because a queue that samples a clock is an order two pages
 * can disagree about, which no functional test here would catch.
 *
 *   node client/tools/floor-test.mjs
 */
'use strict';

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, '..');
const srcDir = join(clientDir, 'src');

const { build } = await import('esbuild');
const out = mkdtempSync(join(tmpdir(), 'floor-'));
const bundle = join(out, 'floor.mjs');
await build({
  entryPoints: [join(srcDir, 'ui/floor.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
});

const { createFloor } = await import(bundle);

const SELF = 'aaaaaaaaaaaa';
const ANA = 'bbbbbbbbbbbb';
const BIA = 'cccccccccccc';
const CID = 'dddddddddddd';

// Every block builds its own queue: the module holds no state across one, which
// is what it means to be a plain structure rather than a page-wide singleton.
const page = () => createFloor((id) => id === SELF);

// ---- the order: raised out of order, held in raise order
{
  const q = page();
  // Bia raises second, but her frame is the one that arrives first. The stamps
  // are the raiser's, so both pages read the same queue either way.
  q.raise(BIA, 'bia', 200);
  q.raise(ANA, 'ana', 100);
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [ANA, BIA],
    'the queue is raise order, not arrival order',
  );
  assert.equal(q.head(), ANA);
  assert.equal(q.place(ANA), 1);
  assert.equal(q.place(BIA), 2);
  assert.equal(q.nameOf(ANA), 'ana');

  // A tie on the stamp is broken by the id, so two hands raised in the same
  // millisecond still read the same way on every page.
  const tie = page();
  tie.raise(BIA, 'bia', 500);
  tie.raise(ANA, 'ana', 500);
  assert.deepEqual(
    tie.queue().map((row) => row.id),
    [ANA, BIA],
    'a tie goes to the lower id',
  );

  // A hand with no stamp yet goes last, never first: this page has not been told
  // when it went up, so it can not honestly put it at the head.
  const late = page();
  late.raise(ANA, 'ana', 700);
  late.raise(BIA, 'bia', 0);
  assert.deepEqual(
    late.queue().map((row) => row.id),
    [ANA, BIA],
    'an unstamped hand is last',
  );

  // A repeated raise does not restamp: a state frame that says the hand is
  // still up has not raised it again.
  late.raise(BIA, 'bia', 900);
  assert.equal(late.place(BIA), 2, 'a repeated raise keeps its place');

  // A hand raised in the past of another still sorts under its own stamp, so a
  // forged early stamp is one place, not a rewrite of everybody else's.
  const forged = page();
  forged.raise(ANA, 'ana', 100);
  forged.raise(BIA, 'bia', 200);
  forged.raise(CID, 'cid', 1);
  assert.deepEqual(
    forged.queue().map((row) => row.id),
    [CID, ANA, BIA],
    'a forged early stamp is first, and only first',
  );
  assert.equal(forged.place(ANA), 2, 'the honest hands keep their order behind it');
}

// ---- the grant: the head of the queue pops, and the floor is one guest's
{
  const q = page();
  q.raise(ANA, 'ana', 100);
  q.raise(BIA, 'bia', 200);
  assert.equal(q.holder(), '', 'nobody holds the floor at the start');

  assert.equal(q.grant(SELF, ANA), true, 'the host gives the floor to the head');
  assert.equal(q.holder(), ANA);
  assert.equal(q.holderName(), 'ana');
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [BIA],
    'the granted hand leaves the queue',
  );
  assert.equal(q.head(), BIA, 'and the next hand is at the head');
  // The holder is out of the queue, so it has no place in it: the panel names it
  // as the floor instead of as the head of a queue it has already left.
  assert.equal(q.place(ANA), 0, 'the holder reads no place in the queue');

  // One floor at a time: a second grant replaces the first.
  assert.equal(q.grant(SELF, BIA), true);
  assert.equal(q.holder(), BIA);
  assert.equal(q.holderName(), 'bia');
  assert.equal(q.queue().length, 0);

  // A grant to a guest that is not at the head is refused: the host answers the
  // order, and the order is the room's.
  const second = page();
  second.raise(ANA, 'ana', 100);
  second.raise(BIA, 'bia', 200);
  assert.equal(second.grant(SELF, BIA), false, 'a grant to the middle of the queue is refused');
  assert.equal(second.holder(), '');
  assert.deepEqual(
    second.queue().map((row) => row.id),
    [ANA, BIA],
    'and nothing moved',
  );
}

// ---- the refusal: a guest that is not a host grants nothing
{
  const q = page();
  q.raise(ANA, 'ana', 100);
  q.raise(BIA, 'bia', 200);
  assert.equal(q.grant(BIA, ANA), false, 'a guest may not give the floor, even to the head');
  assert.equal(q.holder(), '', 'no floor was taken');
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [ANA, BIA],
    'and the queue is untouched',
  );
  assert.equal(q.head(), ANA);

  // The page's own id is not a host unless the page says it is, so a queue that
  // was never wired up grants nothing at all.
  const bare = createFloor();
  bare.raise(ANA, 'ana', 100);
  assert.equal(bare.grant(SELF, ANA), false, 'a queue with no host wired refuses every grant');
  assert.equal(bare.holder(), '');

  // An empty ask is refused too, rather than granted to nobody or to everybody.
  assert.equal(q.grant(SELF, ''), false);
  assert.equal(q.grant('', ANA), false);
  assert.equal(q.holder(), '');
}

// ---- the drop: a lowered hand leaves its neighbours in order
{
  const q = page();
  q.raise(ANA, 'ana', 100);
  q.raise(BIA, 'bia', 200);
  q.raise(CID, 'cid', 300);
  q.lower(BIA);
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [ANA, CID],
    'the neighbours close up in order',
  );
  assert.equal(q.place(CID), 2, 'a hand behind the dropped one keeps its place');

  // The granted guest that lowers its own hand gives the floor back with it.
  q.grant(SELF, ANA);
  assert.equal(q.holder(), ANA);
  q.lower(ANA);
  assert.equal(q.holder(), '', 'a holder that lowers its hand frees the floor');
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [CID],
  );

  // A hand that was granted is answered, so its own state frame coming back does
  // not put it in the queue again behind the hands it already passed.
  const again = page();
  again.raise(ANA, 'ana', 100);
  again.raise(BIA, 'bia', 200);
  again.grant(SELF, ANA);
  again.raise(ANA, 'ana', 100);
  assert.deepEqual(
    again.queue().map((row) => row.id),
    [BIA],
    'the holder is not re-queued by its own state frame',
  );
  assert.equal(again.head(), BIA, 'and the guest behind it is still next');
}

// ---- sync: the list is derived from the facts, so it can not drift
{
  const q = page();
  // The facts a page holds after two hands went up, in arrival order.
  q.sync([
    { id: BIA, name: 'bia', ts: 200 },
    { id: ANA, name: 'ana', ts: 100 },
  ]);
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [ANA, BIA],
    'sync keeps raise order whatever the arrival order',
  );

  // The same facts delivered the other way round read exactly the same: this is
  // the property a repaint over a derived list has, and an accumulated one has
  // not. It is also why a reload of the panel can not reorder anything.
  const again = page();
  again.sync([
    { id: ANA, name: 'ana', ts: 100 },
    { id: BIA, name: 'bia', ts: 200 },
  ]);
  assert.deepEqual(again.queue(), q.queue(), 'the two arrival orders agree');

  // A hand that is no longer in the facts leaves the queue; the rest do not move.
  q.sync([{ id: BIA, name: 'bia', ts: 200 }]);
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [BIA],
    'a hand gone from the facts is gone from the queue',
  );

  // A hand raised out of order after a sync still lands by its stamp.
  q.sync([
    { id: BIA, name: 'bia', ts: 200 },
    { id: CID, name: 'cid', ts: 50 },
  ]);
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [CID, BIA],
    'a later fact sorts by its own stamp',
  );

  // The floor survives a sync that still names its holder, and goes with a
  // holder the facts have dropped: the floor is given, never inherited.
  const held = page();
  held.sync([{ id: ANA, name: 'ana', ts: 100 }]);
  held.grant(SELF, ANA);
  assert.equal(held.holder(), ANA);
  held.sync([{ id: ANA, name: 'ana', ts: 100 }]);
  assert.equal(held.holder(), ANA, 'the floor stays with the holder the facts still name');
  assert.deepEqual(held.queue(), [], 'and the holder is still not in the queue');
  held.sync([]);
  assert.equal(held.holder(), '', 'a holder gone from the facts frees the floor');
}

// ---- the leave: a guest that goes is removed without reordering the rest
{
  const q = page();
  q.raise(ANA, 'ana', 100);
  q.raise(BIA, 'bia', 200);
  q.raise(CID, 'cid', 300);
  q.drop(ANA);
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [BIA, CID],
    'the rest keep their order',
  );
  assert.equal(q.head(), BIA);

  // A holder that leaves takes the floor with it, and nobody inherits it.
  q.grant(SELF, BIA);
  q.drop(BIA);
  assert.equal(q.holder(), '', 'a holder that leaves frees the floor');
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [CID],
  );
  assert.equal(q.place(CID), 1, 'and the next hand is at the head');

  // Dropping a guest that never raised a hand is a no-op.
  q.drop('eeeeeeeeeeee');
  assert.deepEqual(
    q.queue().map((row) => row.id),
    [CID],
  );

  // reset is a leave of the room itself: no hand survives it.
  q.reset();
  assert.deepEqual(q.queue(), []);
  assert.equal(q.holder(), '');
  assert.equal(q.head(), '');
}

// ---- the source: the order is a counter, and this module reads no clock
{
  const src = readFileSync(join(srcDir, 'ui/floor.ts'), 'utf8');
  assert.ok(!/Date\.now\s*\(/.test(src), 'floor.ts must not sample the wall clock');
  assert.ok(
    !/performance\.now\s*\(/.test(src),
    'floor.ts must not sample a monotonic clock either',
  );
  assert.ok(!/from '\.\/audio\.js'/.test(src), 'floor.ts does not reach into audio.ts');
  assert.ok(!/from '\.\/peers\.js'/.test(src), 'floor.ts does not reach into peers.ts');
  assert.ok(!/from '\.\/gate\.js'/.test(src), 'floor.ts does not reach into the sealed channel');
}

// ---- the stylesheet: the mark on the floor holder is painted
//
// `paintFloor` writes the `hq-floor` class on the holder's row. The stylesheet
// must draw that class, or the mark paints nothing. A rule with any property
// passes, because one property paints the mark.
//
// The check reads the file text. Run this test from a directory without the
// worktree to prove the old stylesheet is red: `cd / && node
// <tree>/client/tools/floor-test.mjs`.
const cssFile = join(clientDir, '..', 'static', 'style.css');
const cssText = readFileSync(cssFile, 'utf8');
assert.ok(cssText.includes('.hq-row.hq-floor'), 'the stylesheet must draw .hq-row.hq-floor');

console.log('all floor checks passed');
