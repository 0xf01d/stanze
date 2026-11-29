/* A seat the server wrote is a seat every page reads, the flag included.
 *
 * Issue #181. Two predicates answered "is that guest in the room": the server's
 * record (`insideOf`, off `seats`, written only by `applySeat`) and a local flag
 * (`peer.waiting`, seeded at the knock in `peers.ts`). Only `admitPeer(id)` ever
 * cleared the flag, and it was called with `state.self` alone — so a guest the
 * server had let in stayed held on every other page for the whole call: no
 * track, "not in this room" in the presence line, not reachable for sealed news,
 * dropped by a whisper.
 *
 * What this file pins, through the real `ensurePeer`/`applySeat`:
 *
 *   let in       the server's seat for a guest clears the flag beside it, and
 *                the presence line, the count and `reachable` follow
 *   held again   a seat that holds the guest puts the flag back, and the same
 *                three answers follow it back
 *   one direction the flag never seats anybody: a stale held flag leaves the
 *                record alone, and `seats` is written in one place only
 *   own seat     the two `of === state.self` branches are untouched: this page
 *                is held and let in by the same frame it always was
 *
 * Run against the tree before the fix, with PAIR_SRC pointing at a copy of the
 * sources, and the `let in` block fails on the flag.
 *
 *   node client/tools/seat-flag-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, client, element, report, state, useState } from './pair-harness.mjs';

const { gate, peers, presence, pairRules } = client;

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(here, '..', 'src');
const gateSrc = fs.readFileSync(path.join(srcDir, 'gate.ts'), 'utf8');

useState();

const SELF = '111111111111';
const GUEST = '222222222222';
const DOOR = '333333333333';

// reset puts the page back where a join leaves it: this page's id, a running
// room with no record, and no pairs. The switch is the one thing each block sets
// for itself, because that is what seeds the flag under test.
function reset() {
  gate.resetAdmission();
  state.self = SELF;
  state.room = 'seatflag';
  state.peers.clear();
  state.waiting = true;
  state.waitingRoom = false;
  state.admins.clear();
  state.ws = { readyState: 1, send: () => {} };
}

// count is the peer line a person reads beside the title.
function count() {
  const node = element('peer-count');
  return node ? node.textContent : '';
}

// proved finishes the room proof on a pair, the way the handshake leaves it:
// keys installed and the passphrase done. Nothing about admission is written
// here — `waiting` is left exactly as `ensurePeer` seeded it.
function proved(peer) {
  peer.keys = {
    sendMedia: new Uint8Array(32),
    recvMedia: new Uint8Array(32),
    sendChat: new Uint8Array(32),
    recvChat: new Uint8Array(32),
  };
  peer.keysInstalled = true;
  peer.pass = { done: true };
  return peer;
}

// --------------------------------------------------------- the guest is let in
//
// The door is shut and this page let the guest in through the server. The flag
// was seeded held when the pair was made; the seat is what has to clear it, or
// the guest is held for the whole call on every page but its own.
{
  reset();
  state.waiting = false;
  state.waitingRoom = true;
  state.peers.delete(GUEST);
  const guest = proved(peers.ensurePeer(GUEST));
  check('a pair made over a shut door starts held', guest.waiting === true, {
    waiting: guest.waiting,
  });

  // The record says held, and the flag agrees with it.
  gate.applySeat(GUEST, SELF, false);
  check('a seat that holds the guest leaves the flag held', guest.waiting === true);
  check('and the record holds it out', gate.insideOf(GUEST) === false);

  gate.applySeat(GUEST, SELF, true);
  check('a seat that lets the guest in clears the flag', guest.waiting === false, {
    waiting: guest.waiting,
  });
  check('the record holds the guest in', gate.insideOf(GUEST) === true);
  check('so the guest is reachable for sealed news', pairRules.reachable(guest) === true);
  check('and it is eligible for a sealed frame', pairRules.eligible(guest) === true);
  check(
    'and the presence line no longer says it is outside',
    presence.channelOf(GUEST) !== 'not in this room',
    presence.channelOf(GUEST),
  );
  check('and the room no longer counts it as waiting', !count().includes('waiting'), count());
}

// ------------------------------------------------------- and held out again
//
// The switch goes on over a room that has somebody in it. The seat says held and
// everything that reads the flag has to say held with it, in the same frame.
{
  reset();
  state.waiting = false;
  state.waitingRoom = false;
  const guest = peers.ensurePeer(GUEST);
  gate.applySeat(GUEST, SELF, true);
  check(
    'the guest starts inside by the record',
    gate.insideOf(GUEST) === true && guest.waiting === false,
  );

  gate.applySeat(GUEST, SELF, false);
  check('the switch holds the guest by the record', gate.insideOf(GUEST) === false);
  check('and the flag follows the record back', guest.waiting === true, { waiting: guest.waiting });
  check('so it is no longer reachable', pairRules.reachable(guest) === false);
  check(
    'and the presence line says it is not in this room',
    presence.channelOf(GUEST) === 'not in this room',
    presence.channelOf(GUEST),
  );
  check('and the room counts it as waiting', count().includes('waiting'), count());
}

// ------------------------------------------------------- one direction only
//
// The record decides and the flag follows: never the other way. A guest whose
// flag says held is still outside until a seat says otherwise, and `seats` is
// written in `applySeat` and nowhere else, so no frame can put a page inside by
// holding the wrong belief about itself.
{
  reset();
  state.waiting = false;
  const guest = peers.ensurePeer(GUEST);
  guest.waiting = true;
  check('a held flag seats nobody', gate.insideOf(GUEST) === false);
  check(
    'and it puts nobody on the record',
    gate.seats.has(GUEST) === false,
    Array.from(gate.seats),
  );

  gate.applySeat(GUEST, SELF, true);
  check('only the seat seats the guest', gate.insideOf(GUEST) === true);
  check('and the flag is that seat read back', guest.waiting === false);

  const writers = gateSrc.split('seats.set(').length - 1;
  check('the record has one writer', writers === 1, writers);
  const applyAt = gateSrc.indexOf('export function applySeat');
  const setAt = gateSrc.indexOf('seats.set(', applyAt);
  const body = gateSrc.slice(applyAt, gateSrc.indexOf('\nexport function', applyAt));
  check(
    'and that writer is applySeat',
    applyAt > 0 && setAt > applyAt && setAt < applyAt + body.length,
  );
  check(
    'the flag is derived from the seat, not the seat from the flag',
    body.includes('.waiting = !inside'),
    body.length,
  );
  check('the seed in peers.ts is left alone', !gateSrc.includes('waiting = !!state.waitingRoom'));
}

// ------------------------------------------------- this page's own seat
//
// The two `of === state.self` branches answer for more than a flag — the
// waiting banner, the held tracks, the news to every pair — and this change
// leaves them exactly as they were.
{
  reset();
  state.waiting = false;
  gate.applySeat(SELF, DOOR, true);
  check('the server lets this page in', state.waiting === false && gate.insideOf(SELF) === true);
  check(
    'and the seat names the page that may admit',
    gate.doorHolder() === DOOR && gate.holdsDoor() === false,
  );

  gate.applySeat(SELF, DOOR, false);
  check('a seat that holds this page holds it again', state.waiting === true, {
    waiting: state.waiting,
  });
  check('and the record agrees', gate.insideOf(SELF) === false);

  // The door moving is the server's too, and it moves nothing else.
  gate.applySeat(SELF, SELF, true);
  check(
    'a later seat lets this page in again',
    state.waiting === false && gate.holdsDoor() === true,
  );
}

report();
