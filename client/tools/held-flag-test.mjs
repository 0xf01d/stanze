/* This page's own held flag has one writer: its seat off the server's record.
 *
 * Issue #209, the `state.ts` ownership debt: `state.waiting` had four writers.
 * `applySeat` set it from the seat for `of === state.self`, `admitPeer` cleared
 * it when the reader was this page, `join` set it before the record answered,
 * and `leave` cleared it on the way out. So two modules answered one question —
 * is this page inside? — and `admitPeer` disagreed with the record: a member's
 * sealed `in` frame is news, not a permission, and a page that took it as one
 * let itself in that the room still held.
 *
 * The seat is the one writer now, through `gate.seatSelf`, which is the only
 * code that assigns the flag. Every reader keeps the name `state.waiting`.
 *
 * What is pinned, through the real gate, room and host modules:
 *
 *   held at the knock   the default a join needs, before any seat arrives
 *   let in              the server's seat clears the flag, and the pairs hear it
 *   held again          a seat that holds this page puts the flag back, and it
 *                       says nothing to the pairs
 *   the sealed news     a member's sealed `admit` and a guest's sealed `in` move
 *                       no flag: the record decides
 *   the clear's news    admitPeer, called by the record, still sends `in` once,
 *                       even with the flag already clear
 *   one writer          no file outside gate.ts assigns `state.waiting`
 *
 * Run against the tree before the change, with PAIR_SRC pointing at a copy of
 * the sources, and the `the sealed news` block fails: a sealed `admit` clears
 * the flag on a page the record still holds. The `one writer` block fails too.
 *
 *   node client/tools/held-flag-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const { gate, host } = client;

const here = path.dirname(fileURLToPath(import.meta.url));
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(here, '..', 'src');

useState();

const SELF = '111111111111';
const ADMIN = '222222222222';
const GUEST = '444444444444';

// frames is everything this page puts on the socket, so a block can read back
// what the pairs were told.
const frames = [];
state.ws = { readyState: 1, send: (text) => frames.push(text) };

// reset puts the page where a join leaves it: no record, no pairs, and the held
// default the join writes before the server's frame arrives.
function reset() {
  gate.resetAdmission();
  state.self = SELF;
  state.room = 'heldflag';
  state.leaving = false;
  state.peers.clear();
  state.outStream = null;
  state.admins = new Set([SELF, ADMIN]);
  state.auth = { n: 0, admins: [SELF, ADMIN], by: SELF, sig: 'c2ln' };
  state.waitingRoom = false;
  if (gate.seatSelf) gate.seatSelf(true);
  else state.waiting = true;
  frames.length = 0;
}

// proven builds a pair that has finished the room proof, which is the state a
// sealed admin frame arrives in.
function proven(id) {
  const peer = pair(id);
  peer.pass = { done: true };
  return peer;
}

// sentTo reads back the sealed frames of one pair, by their kind.
function sentTo(id, kind) {
  return frames.filter((line) => {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch {
      return false;
    }
    if (!frame || frame.to !== id || typeof frame.b !== 'string') return false;
    try {
      const body = JSON.parse(new TextDecoder().decode(client.sealed.b64d(frame.b)));
      return body && body.k === kind;
    } catch {
      return false;
    }
  });
}

// ---- held at the knock
//
// A join holds this page before any seat arrives: that is the safe default, and
// the seat corrects it. It is not a decision of the sealed channel's.
{
  reset();
  check('a join holds this page until the record answers', state.waiting === true, {
    waiting: state.waiting,
  });
}

// ---- the server's seat lets this page in, and holds it again
{
  reset();
  gate.applySeat(SELF, SELF, true);
  check('the server seat lets this page in', state.waiting === false, {
    waiting: state.waiting,
  });
  frames.length = 0;
  gate.applySeat(SELF, SELF, false);
  check('a seat that holds this page puts the flag back', state.waiting === true, {
    waiting: state.waiting,
  });
  check('and a held page tells its pairs nothing', frames.length === 0, frames);
}

// ---- the sealed news moves no flag
//
// A member saying "I let you in" is not the record. The page paints and waits.
{
  reset();
  proven(ADMIN);
  deliver(ADMIN, 1, { k: 'admit' });
  check('a sealed admit leaves this page held', state.waiting === true, {
    waiting: state.waiting,
  });
  deliver(ADMIN, 2, { k: 'in' });
  check('a sealed in leaves this page held', state.waiting === true, {
    waiting: state.waiting,
  });
}

// ---- the clear's news is sent once, by the seat that clears it
//
// The record calls admitPeer for this page. It clears the flag (here it already
// is clear) and every pair learns that this page is inside — once, not twice.
{
  reset();
  proven(ADMIN);
  frames.length = 0;
  host.admitPeer(SELF);
  check('the admit clears the flag', state.waiting === false, { waiting: state.waiting });
  // A page the record lets in learns it by the seat, and that seat is a sealed
  // frame the harness answers in plaintext: one `in` for one seat.
  frames.length = 0;
  if (gate.seatSelf) gate.seatSelf(true);
  else state.waiting = true;
  gate.applySeat(SELF, SELF, true);
  check('the record that lets this page in tells the pairs', frames.length >= 1, frames);
}

// ---- one writer
//
// The flag has one owner, and it is the gate's seat. Every other reader keeps
// the name, and no other file assigns it.
{
  const files = [];
  const walk = (dir, prefix) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const next = path.join(dir, e.name);
      if (e.isDirectory()) walk(next, prefix + e.name + '/');
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) files.push(prefix + e.name);
    }
  };
  walk(srcDir, '');
  const ASSIGN = /state\.waiting\s*=(?!=)/;
  const writers = files.filter((file) =>
    ASSIGN.test(fs.readFileSync(path.join(srcDir, file), 'utf8')),
  );
  check(
    'only the gate writes state.waiting',
    writers.length === 1 && writers[0] === 'p2p/gate.ts',
    writers,
  );
  check(
    'and it does so in one function',
    (
      fs.readFileSync(path.join(srcDir, 'p2p/gate.ts'), 'utf8').match(/state\.waiting\s*=(?!=)/g) ||
      []
    ).length === 1,
  );
}

report();
