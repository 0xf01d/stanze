/* The waiting room reaches the data channel, on both ends of it.
 *
 * #189 made the waiting room one guard at the top of the sealed app dispatcher,
 * with a named exception list, so a kind added later is refused to a held peer
 * by default. Position frames never reach that function: `posSend` writes
 * straight onto the pair's data channel and `fileOnFrame` hands what comes back
 * straight to `posOnMessage`. That is the highest-rate channel the client has,
 * and it answered the door on its own.
 *
 * Two things were wrong, and they mean different things:
 *
 *   out of a held guest   the page sealed a frame per pair per tick and sent
 *                         it, thirty a second while walking and one a second
 *                         standing still, on a page that believed it was
 *                         outside. This file sends one and counts what landed
 *                         on the channel: none, and no sequence number spent,
 *                         so the first frame after an admit is still n = 0.
 *   into a held guest     the page took a held peer's frame, opened it, kept
 *                         the place in `remotes` and let `remotePoints` hand
 *                         it to the earshot judge. This file sends one from a
 *                         held peer and reads the answer: null, no place, and
 *                         no counter spent either, so a frame refused at the
 *                         door can not freeze the stream behind it.
 *
 * The pair record already carries `waiting` on both sides, so nothing is added
 * to the wire: the rule asked here is `reachable` in `sealed.ts`, the one the
 * dispatcher reads, and it is asked rather than respelled.
 *
 * The third block is the pair that is not held: an admitted pair must still
 * seal, send and be drawn, or the door would be a wall. The sealed module
 * answers plaintext, because the subject is which pairs a frame travels
 * between, not what the cipher makes of it.
 *
 *   node client/tools/pos-waiting-test.mjs
 *   PAIR_SRC=/path/to/an/older/src node client/tools/pos-waiting-test.mjs
 */
'use strict';

import { answerWith, check, client, pair, report, state, useState } from './pair-harness.mjs';

const { positions } = client;
const { posOnMessage, posReset, posSend, posSeqCounts, remotePart, remotePoints } = positions;

useState();

// A pair as the room leaves it: keys installed, a data channel open, and the
// record saying whether the door has let it in. `sent` is the channel, read
// back frame by frame.
function guest(id, waiting) {
  const peer = pair(id);
  peer.waiting = waiting;
  peer.sent = [];
  peer.dc = { readyState: 'open', send: (raw) => peer.sent.push(JSON.parse(raw)) };
  return peer;
}

// The frame a walking guest sends: a place, a facing, a sheet, no flags.
const frame = (x, y) => ({ x, y, d: 3, a: 1, f: 0, n: 0 });

// posed records the plaintext of every frame the seal is asked for, so the
// counter a frame carries can be read back off the channel rather than guessed.
const sealed = [];
const realSeal = globalThis.stanzePQ.seal;
globalThis.stanzePQ.seal = (json) => {
  const asked = JSON.parse(json);
  sealed.push(JSON.parse(Buffer.from(asked.pt, 'base64').toString('utf8')));
  return realSeal(json);
};

// ------------------------------------------------- 1. out of a held guest
// The walk of a guest the room has not let in is not room news: no frame
// leaves, and no sequence number is spent on the tick that did not send.
{
  posReset();
  sealed.length = 0;
  const held = guest('222222222222', true);
  for (let tick = 0; tick < 30; tick += 1) posSend([held], frame(100 + tick, 200));
  check('a held peer is sent no position frame', held.sent.length === 0, {
    frames: held.sent.length,
  });
  check('and the held tick spends no sequence number', posSeqCounts().out === 0, posSeqCounts());
  check('and nothing is sealed for it at all', sealed.length === 0, { sealed: sealed.length });

  // The admit is the same pair record: the door writes the flag and nothing
  // else, so the next tick is the first tick that may send — from n = 0, which
  // is what a receiver measures a seated pair from.
  held.waiting = false;
  posSend([held], frame(300, 200));
  check('an admitted pair sends a frame', held.sent.length === 1 && held.sent[0].t === 'pos', {
    sent: held.sent.length,
    kind: held.sent[0] && held.sent[0].t,
  });
  check(
    'and its first frame is number zero, not one spent at the door',
    sealed.length === 1 && sealed[0].n === 0,
    {
      counters: sealed.map((body) => body.n),
    },
  );
}

// ------------------------------------------------- 2. into a held guest
// The receiver is the end the room refused, and a place is the one thing #133
// says a script may never be given: it comes from the position frame alone, so
// this frame is where an outside guest learned to walk around the map.
{
  posReset();
  const held = guest('333333333333', true);
  // The sender is honest — it holds real keys and a real seal — which is the
  // case that matters: the frame is legal and the pair is not admitted.
  answerWith({ k: 'pos', x: 700, y: 900, d: 3, a: 0, f: 0, n: 0 });
  const refused = posOnMessage(held, { s: 'c2VhbGVk' });
  check('a frame from a held peer is refused', refused === null, refused);
  check('and it moves nothing on the map', !remotePoints().has(held.id), {
    places: [...remotePoints().keys()],
  });
  check('and it leaves no part behind either', remotePart(held.id) === null, remotePart(held.id));
  check(
    'and it spends no inbound counter, so the stream is not frozen',
    posSeqCounts().in === 0,
    posSeqCounts(),
  );

  // Two frames of the same pair, one admitted and one not: the admitted place
  // stands and the held one can not move it, which is the difference between a
  // dropped frame and a rerouted one.
  held.waiting = false;
  answerWith({ k: 'pos', x: 100, y: 200, d: 3, a: 0, f: 0, n: 0 });
  check('the seated pair is accepted from number zero', !!posOnMessage(held, { s: 'c2VhbGVk' }));
  check(
    'and its place is drawn',
    remotePoints().get(held.id)?.x === 100,
    remotePoints().get(held.id),
  );

  held.waiting = true;
  answerWith({ k: 'pos', x: 4000, y: 5000, d: 3, a: 0, f: 0, n: 1 });
  check(
    'a frame that arrives while the pair is held is refused',
    posOnMessage(held, { s: 'c2VhbGVk' }) === null,
  );
  check(
    'and the place does not move',
    remotePoints().get(held.id)?.x === 100,
    remotePoints().get(held.id),
  );

  // Held again and then let back in: the refused frame spent no number, so the
  // frame the door releases is next and not the one after it. A hold is a gap
  // in the stream, never a wedge in it.
  answerWith({ k: 'pos', x: 300, y: 400, d: 3, a: 0, f: 0, n: 1 });
  held.waiting = false;
  check(
    'the stream resumes on the same number after a hold',
    !!posOnMessage(held, { s: 'c2VhbGVk' }),
  );
  check(
    'and the place follows it',
    remotePoints().get(held.id)?.x === 300,
    remotePoints().get(held.id),
  );
}

// ------------------------------------------------- 3. the admitted room
// The rule is per pair, not per tick: one held peer in a list does not stop the
// frames of the guests the room let in, and their frames are still drawn. This
// is the check that fails a fix which returns early from `posSend`.
{
  posReset();
  sealed.length = 0;
  const held = guest('222222222222', true);
  const inside = guest('444444444444', false);
  posSend([held, inside], frame(500, 600));
  check(
    'one held peer does not silence an admitted one',
    inside.sent.length === 1 && held.sent.length === 0,
    {
      inside: inside.sent.length,
      held: held.sent.length,
    },
  );
  check('and the burst still seals one frame per admitted pair', sealed.length === 1, {
    sealed: sealed.length,
  });
  check(
    'the admitted frame names the place and a counter',
    sealed[0]?.x === 500 && sealed[0]?.n === 0,
    sealed[0],
  );

  answerWith({ k: 'pos', x: 500, y: 600, d: 3, a: 1, f: 0, n: 0 });
  const drawn = posOnMessage(inside, { s: 'c2VhbGVk' });
  check(
    'an admitted pair is still drawn where it walked',
    !!drawn && drawn.x === 500 && drawn.y === 600,
    drawn,
  );
  check(
    'and it holds the place the earshot judge reads',
    remotePoints().get(inside.id)?.x === 500,
    {
      places: [...remotePoints().keys()],
    },
  );
}

// A page with no self never sends, however reachable its peers are: that is the
// unchanged half of the guard, kept here so the new one is read beside it.
{
  posReset();
  const inside = guest('555555555555', false);
  const self = state.self;
  state.self = '';
  posSend([inside], frame(10, 20));
  check('a page with no id of its own sends nothing', inside.sent.length === 0, {
    frames: inside.sent.length,
  });
  state.self = self;
}

// ------------------------------------------------- 4. every drop has a reason
// A frame that is refused is a guest this page can not draw, and until
// `posDrops` existed each way of losing one was silent: `worldStats.recv`
// counts only the frames that were accepted. Each reason is raised at the first
// test that refused the frame, so one frame raises exactly one counter.
{
  posReset();
  positions.posDropReset();
  const drops = () => ({ ...positions.posDrops });
  const at = (before) => ({
    held: positions.posDrops.held - before.held,
    noKeys: positions.posDrops.noKeys - before.noKeys,
    open: positions.posDrops.open - before.open,
    malformed: positions.posDrops.malformed - before.malformed,
    illegal: positions.posDrops.illegal - before.illegal,
    replay: positions.posDrops.replay - before.replay,
  });

  // held: a pair the room has at the door.
  const held = guest('666666666666', true);
  answerWith({ k: 'pos', x: 100, y: 200, d: 0, a: 0, f: 0, n: 0 });
  let before = drops();
  posOnMessage(held, { s: 'c2VhbGVk' });
  check('a frame from a held peer counts as held', at(before).held === 1, at(before));

  // noKeys: a pair that has not been given keys, so nothing could be sealed.
  const fresh = pair('777777777777');
  fresh.keys = null;
  before = drops();
  posOnMessage(fresh, { s: 'c2VhbGVk' });
  check('a frame from a pair with no keys counts as noKeys', at(before).noKeys === 1, at(before));

  // open: the seal refuses every counter this page can try.
  const quiet = guest('888888888888', false);
  const realOpen = globalThis.stanzePQ.open;
  globalThis.stanzePQ.open = () => JSON.stringify({ error: 'bad tag' });
  before = drops();
  posOnMessage(quiet, { s: 'c2VhbGVk' });
  check('a frame the seal will not open counts as open', at(before).open === 1, at(before));
  globalThis.stanzePQ.open = realOpen;

  // malformed: it opened, and it is not a position frame.
  answerWith({ k: 'file', x: 1, y: 2 });
  before = drops();
  posOnMessage(quiet, { s: 'c2VhbGVk' });
  check(
    'a frame that is not a position counts as malformed',
    at(before).malformed === 1,
    at(before),
  );

  // illegal: a place outside the map.
  answerWith({ k: 'pos', x: -1, y: 2, d: 0, a: 0, f: 0, n: 0 });
  before = drops();
  posOnMessage(quiet, { s: 'c2VhbGVk' });
  check('a frame off the map counts as illegal', at(before).illegal === 1, at(before));

  // replay: a counter the session already took.
  answerWith({ k: 'pos', x: 10, y: 20, d: 0, a: 0, f: 0, n: 0 });
  check(
    'a legal first frame is accepted and counted nowhere',
    !!posOnMessage(quiet, { s: 'c2VhbGVk' }),
  );
  before = drops();
  posOnMessage(quiet, { s: 'c2VhbGVk' });
  check('the same counter again counts as a replay', at(before).replay === 1, at(before));

  // One frame, one reason: the accepted frame raised none of the six.
  const total = positions.posDrops;
  check(
    'the counters are rising numbers and only the refused frames raised one',
    total.held === 1 &&
      total.noKeys === 1 &&
      total.open === 1 &&
      total.malformed === 1 &&
      total.illegal === 1 &&
      total.replay === 1,
    total,
  );
  positions.posDropReset();
  check('a reset starts a new count', positions.posDrops.held === 0, positions.posDrops);
}

report();
