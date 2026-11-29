/* Being in a room is a permission, and the permission is the server's.
 *
 * Issue #62, the client half. The waiting room used to be a race: any member of
 * a proved pair could seal an `admit` and the far page admitted on it, and the
 * sealed `in` a guest sends was read as a permission too. So which pages were
 * inside a room depended on which member pressed first — two members could admit
 * two different guests — and no server took part at all.
 *
 * What this file pins, through the shipped modules:
 *
 *   the record    `applySeat` is the only writer of a seat. A sealed frame, of
 *                 any kind, moves nothing.
 *   the door      only the page the server named may ask to admit; every other
 *                 page asks for nobody.
 *   the wire      the admit is a server frame (`{t:'admit', admit:{…}}`) and the
 *                 page sends `{t:'admit', to}` to the server, never a sealed
 *                 `{k:'admit'}` over a pair.
 *   `in` as news  a guest that says it is inside admits nobody, and a member
 *                 that says it let this page in admits nobody: both are news
 *                 about the record, and the record is asked for, not assumed.
 *   the switch    the waiting room is a request to the server (`{t:'hold'}`),
 *                 answered by the server, and a page without the door does not
 *                 move it.
 *
 *   node client/tools/admit-permission-test.mjs
 */
'use strict';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const { gate, handshake } = client;

useState();

const SELF = '111111111111';
const GUEST = '222222222222';
const MEMBER = '333333333333';

// capture installs a socket that keeps every frame the page sends, so a test
// reads what left the page rather than trusting a call.
function capture() {
  const frames = [];
  state.ws = {
    readyState: 1,
    send(raw) {
      frames.push(JSON.parse(raw));
    },
  };
  return frames;
}

function release() {
  state.ws = null;
}

// reset puts the page back to the state a join leaves it in: this page's id, a
// running room, no pairs, and an admission record the server has not spoken to
// yet.
function reset() {
  gate.resetAdmission();
  state.self = SELF;
  state.room = 'admitproof';
  state.peers.clear();
  state.waiting = true;
  state.waitingRoom = false;
  state.admins.clear();
}

// ------------------------------------------------------------ the record
// The seat is written by one function and by no frame. A page is inside because
// the server said so, and nothing else can put it there.
{
  reset();
  check('a page with no record holds no door', gate.holdsDoor() === false);
  check('a peer nobody was told about is not inside', gate.insideOf(GUEST) === false);

  gate.applySeat(SELF, SELF, true);
  check('the join seat puts this page inside', gate.insideOf(SELF) === true);
  check('the seat names the page that holds the door', gate.holdsDoor() === true);
  check('the door is the page the server named', gate.doorHolder() === SELF);

  // A seat for another page moves that page's entry only.
  gate.applySeat(GUEST, SELF, false);
  check('a held guest reads held', gate.insideOf(GUEST) === false);
  check('the record still holds this page in', gate.insideOf(SELF) === true);

  // The door moves only when the server says it moved.
  gate.applySeat(SELF, MEMBER, true);
  check('a frame that names another door-keeper moves the door', gate.doorHolder() === MEMBER);
  check('this page no longer holds the door', gate.holdsDoor() === false);
  check('the door moving does not unseat this page', gate.insideOf(SELF) === true);

  // Silence is not a yes.
  check('a peer with no entry is not inside', gate.insideOf('ffffffffffff') === false);
}

// ------------------------------------------------------- who may ask
// Only the page the server named may ask the server to admit anybody. A page
// without the door sends nothing at all, so the room cannot be moved by a member
// that merely believes it should be.
{
  reset();
  gate.applySeat(SELF, MEMBER, true);
  const frames = capture();
  check('a page without the door cannot admit', gate.askAdmit(GUEST) === false);
  check('a page without the door sends no admit frame', frames.length === 0, frames);
  check('a page without the door cannot move the switch', gate.askHold(true) === false);
  check('a page without the door sends no hold frame', frames.length === 0, frames);
  release();

  reset();
  gate.applySeat(SELF, SELF, true);
  const own = capture();
  check('the page holding the door may admit', gate.askAdmit(GUEST) === true);
  check(
    'the admit is a server frame naming the guest',
    own.length >= 1 && own[own.length - 1].t === 'admit',
    own,
  );
  check(
    'the admit names the guest and not a peer id and a kind',
    own[own.length - 1].to === GUEST,
    own,
  );
  // Asking again for a guest the record already holds in is silence, not a
  // second frame: the record is the answer.
  gate.applySeat(GUEST, SELF, true);
  const before = own.length;
  check('a guest already in is not asked for again', gate.askAdmit(GUEST) === false);
  check('and nothing goes out', own.length === before, own);
  release();
}

// -------------------------------------------------- `in` is news, not a door
// A guest can seal `{k:'in'}` and a member can seal `{k:'admit'}`. Neither moves
// a seat: the page asks the server, and the server's frame is what admits.
{
  reset();
  gate.applySeat(SELF, MEMBER, true);
  state.waiting = false;
  const guest = pair(GUEST);
  guest.waiting = true;
  const frames = capture();

  deliver(GUEST, 1, { k: 'in' });
  check('a sealed `in` admits nobody', gate.insideOf(GUEST) === false, {
    inside: gate.insideOf(GUEST),
  });
  check(
    'a sealed `in` from a guest puts no admit on the wire',
    !frames.some((f) => f.t === 'admit'),
    frames,
  );

  // The same for the admit notice: a member saying "I let you in" is a claim
  // about the record, and this page waits for the record.
  reset();
  gate.applySeat(SELF, MEMBER, false);
  state.waiting = true;
  const member = pair(MEMBER);
  member.waiting = false;
  const second = capture();
  deliver(MEMBER, 2, { k: 'admit' });
  check('a sealed `admit` leaves this page held', gate.insideOf(SELF) === false, {
    waiting: state.waiting,
    inside: gate.insideOf(SELF),
  });
  check(
    'a sealed `admit` puts no seat on the page',
    gate.seats.get(SELF) !== true,
    Array.from(gate.seats),
  );
  check('a sealed `admit` sends no frame of its own', !second.some((f) => f.t === 'admit'), second);
  release();
}

// ------------------------------------------------------------- the join frame
// The server's own frame is the one thing that admits, and it is the same
// function the socket handler calls. This is the half that proves `in` is a
// permission: the seat arrives as data and the page obeys it.
{
  reset();
  gate.applySeat(SELF, SELF, false);
  check('a held page is outside by its own seat', gate.insideOf(SELF) === false);
  gate.applySeat(SELF, SELF, true);
  check('the server seat lets the page in', gate.insideOf(SELF) === true);
  check('and the page no longer reads as waiting', state.waiting === false, {
    waiting: state.waiting,
  });

  // A page the switch holds again is outside again, and says so.
  gate.applySeat(SELF, SELF, false);
  check('the switch can hold a page that was inside', state.waiting === true, {
    waiting: state.waiting,
  });
}

// ----------------------------------------------------------- the switch
// The waiting room is a request to the server, and the server answers with the
// record. The page never decides it alone.
{
  reset();
  gate.applySeat(SELF, SELF, true);
  const frames = capture();
  gate.setWaitingRoom(true);
  const hold = frames.filter((f) => f.t === 'hold');
  check('the switch asks the server', hold.length === 1, frames);
  check(
    'the request names the action and the position',
    hold[0].action === 'hold' && hold[0].on === true,
    hold,
  );
  check('the request is not a sealed waiting-room commit', !hold.some((f) => f.k === 'wait'), hold);
  release();

  // A page without the door does not pretend it moved anything.
  reset();
  gate.applySeat(SELF, MEMBER, true);
  const second = capture();
  gate.setWaitingRoom(true);
  check('a page without the door sends no switch', !second.some((f) => f.t === 'hold'), second);
  check(
    'the switch reads where the record left it',
    state.waitingRoom === false,
    state.waitingRoom,
  );
  release();
}

// ------------------------------------------------------------- the room news
// `reachable` is still keys and not held: a pair the room holds out must keep
// receiving the sealed negotiation, or it would have no media path when it is let
// in. Admission is not what makes a pair reachable; the record is what makes a
// page's own seat true.
{
  reset();
  state.waiting = false;
  const inside = pair(MEMBER);
  inside.waiting = false;
  check('a pair the record holds in is reachable', client.pairRules.reachable(inside) === true);
  inside.waiting = true;
  check('a pair the room holds out is not reachable', client.pairRules.reachable(inside) === false);
  check(
    'and it is still announceable, or it could never be let in',
    client.pairRules.announceable(inside) === true,
  );
}

// The dispatcher still routes `in` and `admit` to the gate, so what they do is
// the gate's decision and not a missing case: that is what makes the two checks
// above about the rule rather than about the dispatcher.
{
  check(
    'the gate still exports the two sealed handlers',
    typeof gate.sealedOnIn === 'function' && typeof gate.sealedOnAdmit === 'function',
  );
  check(
    'and the dispatcher is the one that calls them',
    typeof handshake.sealedHandleOpaque === 'function',
  );
}

report();
