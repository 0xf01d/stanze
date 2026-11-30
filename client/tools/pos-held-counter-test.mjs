/* A held frame must not spend the receiver's counter.
 *
 * Wave one stopped a held guest from sending. This file covers the other end
 * of the channel: the page that holds a peer. `posOnMessage` refused a held
 * peer's frame only after `openBody`, and `openBody` tries the next number,
 * then the last, then zero. A held peer's frames come off the data channel at
 * its own cadence, so the guesses name the wrong numbers while the door is
 * shut. The refusal still answered null, but it had already run the cipher and
 * read the frame. The test shows the door is asked first: a held frame spends
 * no counter, no seal slot and no place.
 *
 * The peer can not send, so the test hands `posOnMessage` the frame directly.
 * The seal is stubbed, and the test counts the slots the receiver asks it to
 * open.
 *
 *   node client/tools/pos-held-counter-test.mjs
 *   PAIR_SRC=/path/to/an/older/src node client/tools/pos-held-counter-test.mjs
 */
'use strict';

import { answerWith, check, client, pair, report, state, useState } from './pair-harness.mjs';

// The seal path encodes the associated data with `btoa`, which a browser has and
// a bare node does not. Without it every open throws, and a test would read that
// as a failed guess.
globalThis.btoa ??= (raw) => Buffer.from(raw, 'latin1').toString('base64');
globalThis.atob ??= (text) => Buffer.from(text, 'base64').toString('latin1');

const { positions } = client;
const { posOnMessage, posReset, posSeqCounts, remotePart, remotePoints } = positions;
const { posDrops } = positions;

useState();

// The seal slot opens are counted here. The stub answers `answerWith`, and this
// wrapper is the one place a test sees that the cipher was asked. It answers a
// frame only when the counter in the associated data is the counter in the
// plaintext, as the real seal does, so a guess that names the wrong number
// opens nothing.
let opened = 0;
// The frame the pair is told to answer: a place and its counter. `answerWith`
// hands the same frame to the harness's own stub, which other checks read.
let answer = null;
function sure(obj) {
  answer = obj;
  answerWith(obj);
}
const b64e = client.sealed.b64e;
const b64d = client.sealed.b64d;
const utf8 = new TextEncoder();
globalThis.stanzePQ.open = (json) => {
  opened += 1;
  const { aad } = JSON.parse(json);
  const named = String(new TextDecoder().decode(b64d(aad)).split(' ').pop());
  if (!answer || String(answer.n) !== named) return JSON.stringify({ error: 'aad' });
  return JSON.stringify({ pt: b64e(utf8.encode(JSON.stringify(answer))) });
};

function guest(id, waiting) {
  const peer = pair(id);
  peer.waiting = waiting;
  return peer;
}

const wire = (x, y, n) => ({ k: 'pos', x, y, d: 3, a: 0, f: 0, n });

// ------------------------------------------------- 1. a frame while held
// A pair that is held is refused at the door, and the receiver does nothing
// else: no counter, no cipher, no place, and the held reason is raised once.
{
  posReset();
  positions.posDropReset();
  opened = 0;
  const held = guest('222222222222', true);
  sure(wire(700, 900, 0));
  const refused = posOnMessage(held, { s: 'c2VhbGVk' });
  check('a held peer frame is refused', refused === null, refused);
  check('and it raises the held reason once', posDrops.held === 1, { ...posDrops });
  check('and it spends no inbound counter', posSeqCounts().in === 0, posSeqCounts());
  check('and it asks the seal to open nothing', opened === 0, { opened });
  check('and it leaves no place', !remotePoints().has(held.id), [...remotePoints().keys()]);
  check('and it leaves no part behind', remotePart(held.id) === null, remotePart(held.id));

  // The frame now that the door is open. It names a part, so this check reads
  // the table as well as the place: a held frame must not write one.
  held.waiting = false;
  sure({ ...wire(300, 400, 0), p: 'conference' });
  const drawn = posOnMessage(held, { s: 'c2VhbGVk' });
  check('the admitted frame is accepted', !!drawn && drawn.p === 'conference', drawn);

  // Held again after one accepted frame: the held frame is refused, and the
  // last good part stays where the sender put it.
  held.waiting = true;
  opened = 0;
  sure({ ...wire(10, 20, 1), p: 'hall' });
  check(
    'a frame that arrives while the pair is held is refused',
    posOnMessage(held, { s: 'c2VhbGVk' }) === null,
  );
  check('and the held frame opens nothing', opened === 0, { opened });
  check(
    'and the place does not move',
    remotePoints().get(held.id)?.x === 300,
    remotePoints().get(held.id),
  );
  check('and it leaves no part behind', remotePart(held.id) === 'conference', remotePart(held.id));
  check(
    'and the last accepted counter is still the one it took',
    posSeqCounts().in === 1,
    posSeqCounts(),
  );
}

// ------------------------------------------------- 2. no keys while held
// The held check comes first, so a held pair with no keys counts as held and
// the cipher is never asked. A pair that is not held still counts noKeys, which
// is the reason a frame can not open.
{
  posReset();
  positions.posDropReset();
  opened = 0;
  const bare = pair('333333333333');
  bare.keys = null;
  sure(wire(1, 2, 0));
  posOnMessage(bare, { s: 'c2VhbGVk' });
  check('a pair that is not held and has no keys counts as noKeys', posDrops.noKeys === 1, {
    ...posDrops,
  });

  bare.waiting = true;
  opened = 0;
  posOnMessage(bare, { s: 'c2VhbGVk' });
  check('a held pair with no keys counts as held', posDrops.held === 1, { ...posDrops });
  check('and the held frame asks the seal nothing', opened === 0, { opened });
}

state.peers.clear();
report();
