/* The room switch has one owner: the record, not a sealed frame.
 *
 * Issue #184. `sealedOnWait` applied an admin's sealed `wait` frame to
 * `state.waitingRoom` itself, so the field had two writers: the frame and
 * `applySeat`, which derives the same field off the seats the server sent. The
 * record cannot win that race — `applySeat` only recomputes the switch when it
 * is handed a seat and only writes it when the derived value differs, and
 * `sealedPassDone` re-sends `{ k: 'wait' }` on every proof (handshake.ts:753),
 * so one stale value in that frame re-shuts the door on every page it reaches.
 *
 * `state.waitingRoom` is not cosmetic: it seeds `peer.waiting` on every new
 * knocker, it decides whether a held guest is marked waiting on its tile, and
 * it steers `admitAllHeld`. A page whose switch says shut while the record says
 * open creates every guest that knocks there as held.
 *
 * What is pinned, through the real dispatcher and the real gate module:
 *
 *   the frame lands    an admin's `wait` frame still moves the counter and the
 *                      value the page re-sends, which is its ordering job
 *   the record wins    the same frame does not move `state.waitingRoom`, which
 *                      the record left open
 *   a knock after it   a guest that knocks on this page is not born held, which
 *                      is the consequence the issue names
 *   still the record   the next seat off the record still moves the switch, in
 *                      both directions, so removing the assignment did not
 *                      remove the one writer
 *
 * Run against the tree before the fix
 *   PAIR_SRC=<a copy of client/src from before the change> \
 *     node client/tools/wait-record-test.mjs
 * and the second block fails: the stale frame moves the switch.
 *
 *   node client/tools/wait-record-test.mjs
 */
'use strict';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const SELF = '111111111111';
const ADMIN = '222222222222';
const KNOCKER = '444444444444';

useState();

const gate = client.gate;

state.ws = { readyState: 1, send: () => {} };

// reset puts the page in the state a join leaves it in: this page's id, a room,
// and an admission record the server has written but not contradicted.
function reset() {
  state.peers.clear();
  state.self = SELF;
  state.room = 'waitrecord';
  state.waiting = false;
  state.leaving = false;
  state.admins = new Set([SELF, ADMIN]);
  state.auth = { n: 0, admins: [SELF, ADMIN], by: SELF, sig: 'c2ln' };
  gate.resetAdmission();
  gate.applySeat(SELF, SELF, true);
  // The record as this page last read it: the admin is inside, so the door is
  // open and the switch is off.
  gate.applySeat(ADMIN, SELF, true);
  state.waitingRoom = false;
  state.wait = { on: false, n: 0 };
}

// proven builds a pair that has finished the room proof, which is the state a
// sealed admin frame arrives in.
function proven(id) {
  const peer = pair(id);
  peer.pass = { done: true };
  return peer;
}

// ---- the frame lands on the counter and not on the switch
//
// A stale admin page re-sends `{ on: true }` on every proof. The value and its
// counter arrive, because that is the ordering job the frame keeps; the switch
// does not move, because the record says the door is open.
{
  reset();
  const admin = proven(ADMIN);
  deliver(ADMIN, 1, { k: 'wait', on: true, n: 1 });

  check(
    'the stale switch value still lands, with its counter',
    state.wait.on === true && state.wait.n === 1,
    {
      wait: state.wait,
    },
  );
  check('and it does not move the room switch the record owns', state.waitingRoom === false, {
    waitingRoom: state.waitingRoom,
    seats: [...gate.seats],
  });
  check('the admin pair is still proved and inside', !!admin.keys && admin.waiting !== true, {
    keys: !!admin.keys,
    waiting: admin.waiting,
  });

  // The consequence the issue names: a guest that knocks here is created held
  // only when the switch is on, and this page's switch is the record's.
  const knocker = client.peers.ensurePeer(KNOCKER);
  check('a guest that knocks after the stale frame is not born held', knocker.waiting === false, {
    waiting: knocker.waiting,
  });
}

// ---- the record is still the one writer of the switch
//
// The same page, told by the record that a guest is held outside, shuts the
// switch; and told the room is inside again, opens it. That is `applySeat`
// alone, and it must survive removing the sealed frame's assignment.
{
  reset();
  proven(ADMIN);
  deliver(ADMIN, 1, { k: 'wait', on: true, n: 1 });
  check('the record left the switch open', state.waitingRoom === false, state.waitingRoom);

  // The server says this guest is now held outside the room.
  gate.applySeat(KNOCKER, SELF, false);
  check('a seat the record holds shuts the switch', state.waitingRoom === true, {
    waitingRoom: state.waitingRoom,
    seats: [...gate.seats],
  });

  const counted = state.wait.n;
  gate.applySeat(KNOCKER, SELF, true);
  check('and the record letting it in opens it again', state.waitingRoom === false, {
    waitingRoom: state.waitingRoom,
    seats: [...gate.seats],
  });
  check('the record moves the counter when it moves the switch', state.wait.n === counted + 1, {
    before: counted,
    after: state.wait.n,
  });
}

// ---- a lower counter is still refused
//
// The ordering rule the frame keeps: an older value never overwrites a newer
// one, so a page that reconnects cannot drag the room back to a stale counter.
{
  reset();
  proven(ADMIN);
  deliver(ADMIN, 1, { k: 'wait', on: true, n: 2 });
  deliver(ADMIN, 2, { k: 'wait', on: false, n: 1 });
  check('an older counter is refused', state.wait.on === true && state.wait.n === 2, state.wait);
  check('and it moves nothing on the switch', state.waitingRoom === false, state.waitingRoom);
}

report();
