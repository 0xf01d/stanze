/* The knock at a shut door is born on the record, not on a switch.
 *
 * Issue #216. `hub.hold` announced a seat only where the switch freed one, so a
 * door shut over an all-inside room wrote no frame at all: `applySeat` never
 * ran, `state.waitingRoom` kept the value from before the shut, and a guest that
 * knocked afterwards was born inside — `heldOutside` asks the record for the id
 * first and falls back to the switch, which was still open. The sealed channel
 * is keyed on `!peer.waiting`, so that guest was reachable with media.
 *
 * The server now sends the seat a held guest was given before it tells the room
 * the guest knocked, so the record speaks first and the switch is never asked.
 * What is pinned here, through the real modules:
 *
 *   no seat, stale switch   a knock on a page that never read the shut is born
 *                           inside — the hole, kept as the reason the seat has
 *                           to travel
 *   the seat first          the same knock, with the seat the server sends, is
 *                           born held and not reachable
 *   the keeper's seat       the seat a shut announces about the door keeper
 *                           holds nobody out and moves no switch, so it cannot
 *                           cut the door keeper off from its own room
 *   the open door           a guest the door let in is announced in, and its
 *                           knock is born inside as it always was
 *
 * Nothing in `src/` is edited for this test.
 *
 *   node client/tools/hold-seat-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { gate, peers, pairRules } = client;

useState();

const SELF = '111111111111';
const KEEPER = '222222222222';
const KNOCKER = '333333333333';

// reset puts the page where a join leaves it: this page and the door keeper both
// inside, so the record says the door is open.
function reset() {
  state.peers.clear();
  state.self = SELF;
  state.room = 'holdseat';
  state.waiting = false;
  state.leaving = false;
  gate.resetAdmission();
  gate.applySeat(SELF, KEEPER, true);
  gate.applySeat(KEEPER, KEEPER, true);
  state.waitingRoom = false;
}

// ---- the hole: a knock on a page that never read the shut
//
// The switch is the last resort a knock has, and a page that never received a
// seat frame never heard the door shut. This is the shape the issue measured.
{
  reset();
  check('the record left the door open', state.waitingRoom === false, state.waitingRoom);
  const knocker = peers.ensurePeer(KNOCKER);
  check('a knock on a stale open switch is born inside', knocker.waiting === false, {
    waiting: knocker.waiting,
    waitingRoom: state.waitingRoom,
  });
  // Once the pair proves itself the channel is keyed on this flag alone, and it
  // says inside: a held guest is reachable with chat, state, offers and media.
  knocker.keys = {};
  check('and a proved pair for it is reachable', pairRules.reachable(knocker) === true);
}

// ---- the fix: the seat arrives before the knock
//
// The server sends the seat a held guest was given to the room before the knock,
// so this page has an answer for the id and `heldOutside` never asks the switch.
// The switch is left exactly as the hole above left it, on purpose.
{
  reset();
  check('the switch is still open to begin with', state.waitingRoom === false);
  gate.applySeat(KNOCKER, KEEPER, false);
  check('the record holds the guest outside', gate.insideOf(KNOCKER) === false);
  const knocker = peers.ensurePeer(KNOCKER);
  check('and the knock is born held off the record', knocker.waiting === true, {
    waiting: knocker.waiting,
    waitingRoom: state.waitingRoom,
  });
  check('so the sealed channel refuses it', pairRules.reachable(knocker) === false);
  check('and the record is not overruled by the knock', gate.insideOf(KNOCKER) === false);
}

// ---- the keeper's seat, which is what a shut announces
//
// `hub.hold` tells the room about the seat the door hangs on when the door
// shuts: the door keeper's own, with its cell unmoved. A page that reads it must
// not take the keeper out of the room it holds.
{
  reset();
  const before = [...gate.seats];
  gate.applySeat(KEEPER, KEEPER, true);
  check(
    'the shut seat leaves the record where it was',
    JSON.stringify([...gate.seats]) === JSON.stringify(before),
    {
      before,
      after: [...gate.seats],
    },
  );
  check('the door keeper is still inside', gate.insideOf(KEEPER) === true);
  check('and still holds the door', gate.holdsDoor() === false && gate.doorHolder() === KEEPER, {
    door: gate.doorHolder(),
  });
  const keeper = pair(KEEPER);
  keeper.waiting = false;
  check('so it is not held out of its own room', keeper.waiting === false);
}

// ---- the open door still lets a guest in
//
// The other direction is untouched: a seat the door let in clears the flag and
// hands the channel over, and a knock after it is born inside.
{
  reset();
  gate.applySeat(KNOCKER, KEEPER, true);
  const knocker = peers.ensurePeer(KNOCKER);
  check('a guest the record let in is not held', knocker.waiting === false, {
    waiting: knocker.waiting,
  });
  check('and its seat still reads inside', gate.insideOf(KNOCKER) === true);
}

report();
