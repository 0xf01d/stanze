/* Availability: the word a guest puts about itself beside its name.
 *
 * Issue 31 asks for a manual busy/away. There is no new wire field for it: the
 * position frame has carried a status byte since the contract was written
 * (`docs/WORLD_CONTRACT.md` section 1, bits 0x01 dnd and 0x02 back-soon), and
 * nothing had ever set one of those bits.
 *
 * The rule this test pins, which is the opsec half of the feature: the byte is
 * the sender's own word and a receiver reads it to DRAW and for nothing else.
 * No route, no pair and no right follows from it, so a page that lies in it
 * gains a word beside its name and never a listener.
 *
 * The frame path is driven through the real `posOnMessage`, sealed stub and all,
 * so a field that never left the sender is a failed check here.
 *
 *   node client/tools/status-test.mjs
 */
'use strict';

import { answerWith, check, client, pair, report, state, useState } from './pair-harness.mjs';

const { positions, presence, tiles } = client;

// Every block starts from an empty receiver table: the position counters are
// per pair and outlive a `pair()` of the same id, so a block that reused one
// would be refused as a replay rather than read.
const fresh = () => positions.posReset();

const OTHER = '222222222222';
const MINE = '111111111111';

useState();

// A legal frame, as the sender's own word: the numbers only vary per check.
function frame(over) {
  return { k: 'pos', x: 10, y: 20, d: 0, a: 1, f: 0, n: 0, ...over };
}

// ---- the byte is on the frame, and it is bounded on the way out
{
  const plain = positions.posFrame(10, 20, 0, 1, 0x03);
  check('the frame carries the status byte the sender chose', plain.f === 0x03, { f: plain.f });
  const over = positions.posFrame(10, 20, 0, 1, 0x1ff);
  check('a byte wider than one byte is clamped to 0xff', over.f === 0xff, { f: over.f });
  const junk = positions.posFrame(10, 20, 0, 1, -5);
  check('a negative status reads as zero and not as all bits', junk.f === 0, { f: junk.f });
}

// ---- the words the byte says, and which one wins
{
  check('bit 0x01 reads busy', positions.statusWord(0x01) === 'busy');
  check('bit 0x02 reads away', positions.statusWord(0x02) === 'away');
  check('both bits read busy: the stronger word wins', positions.statusWord(0x03) === 'busy');
  check(
    'a bit this tree does not draw reads as nothing',
    positions.statusWord(0x04) === '' && positions.statusWord(0) === '',
  );
  check('the two bits are the contract numbers', positions.FLAG_DND === 1 && positions.FLAG_BACK_SOON === 2);
}

// ---- a frame from a peer lands the word, and only the two bits are read
{
  fresh();
  const peer = pair(OTHER);
  answerWith(frame({ f: 0x02, n: 0 }));
  const got = positions.posOnMessage(peer, { s: 'sealed' });
  check('an away frame is accepted', !!got && got.f === 0x02, got && { f: got.f });
  check('the receiver reads the sender’s away', positions.remoteStatus(peer.id) === 'away');
  answerWith(frame({ f: 0x01, n: 1 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check('a later busy frame replaces it', positions.remoteStatus(peer.id) === 'busy');
  answerWith(frame({ f: 0x04, n: 2 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'a silent-mic bit is not an availability word',
    positions.remoteStatus(peer.id) === '',
    { word: positions.remoteStatus(peer.id) },
  );
  // A hostile page can put anything in the field. 999 is not a byte and is not
  // a right: it is dropped to zero and the guest simply has no word.
  answerWith(frame({ f: 999, n: 3 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check('an out of range status is dropped and not trusted', positions.remoteStatus(peer.id) === '');
  // ... and nothing about routing followed from any of it.
  check('a declared status routes nothing', presence.isRouted(peer.id) === false);
  positions.posForget(peer.id);
}

// ---- the guest's own word: masked, stored, and only three values
{
  state.status = 0;
  check('the choice sets the busy bit', presence.setStatus('busy') === 'busy' && state.status === 0x01, {
    status: state.status,
  });
  check('the choice sets the away bit', presence.setStatus('away') === 'away' && state.status === 0x02);
  check('online clears the byte', presence.setStatus('online') === 'online' && state.status === 0);
  check(
    'a word this tree does not know is online and not a free byte',
    presence.setStatus('megaphone') === 'online' && state.status === 0,
    { status: state.status },
  );
  presence.setStatus('busy');
  // A stored number never travels raw: the byte the frame carries is masked to
  // the two bits this tree sets, so a bit another build owns is not stolen.
  state.status = 0xff;
  check('only the two availability bits are ever set', positions.statusFlags() === 0x03, {
    flags: positions.statusFlags(),
  });
  state.status = 0;
  // A paint with no tile is the shape of a room whose stage does not exist yet:
  // the pick is wired before any call, so this must not throw.
  tiles.paintStatusFor(null, '');
  check('painting a mark with no tile is a no-op', true);
}

// ---- the presence line adds the same word the tile draws
{
  fresh();
  const peer = pair(OTHER);
  answerWith(frame({ x: 10, y: 20, f: 0x01, n: 0 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check('a busy guest reads busy on the line', presence.statusLine(peer.id) === 'busy');
  answerWith(frame({ x: 10, y: 20, f: 0, n: 1 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check('a guest that declared nothing reads nothing on the line', presence.statusLine(peer.id) === '');
  positions.posForget(peer.id);
}

check('the page this test runs as is the one the harness made', state.self === MINE);

report();
