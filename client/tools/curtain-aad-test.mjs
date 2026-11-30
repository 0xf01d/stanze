/* Issue #241: the curtain's AAD is built from the sealed channel's pairLabel.
 *
 * `curtainAAD` derived `[state.self, peer.id].sort().join('|')` inline, one word
 * away from `pairLabel` in sealed.ts, which every other AAD of the client
 * already calls. Re-deriving it there was a second copy of the rule that decides
 * the byte string the curtain frame is sealed against - and that frame carries
 * every guest's long-term identity, so a copy that drifts refuses every open
 * pair without a word.
 *
 * What this pins, on the shipped modules:
 *
 *   mirrored  two pages of one pair build the same AAD string from their own
 *             point of view: (a, b) and (b, a) agree, on both the pair half and
 *             the ordered session ids.
 *   the bytes the string is unchanged from the shape the sealed channel's AAD
 *             has always used, spelled out here as a literal rather than
 *             recomputed by the code under test.
 *   the pair  the pair half is `pairLabel` itself, not a second copy of it.
 *   the source the module imports it and does not spell the sort out again, so
 *             a copy cannot come back and pass on behaviour alone.
 *
 *   node client/tools/curtain-aad-test.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, client, report, state } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// PAIR_SRC is the harness's way of pointing at another copy of the sources, and
// it is how this file is shown to fail on the tree before the change: the
// source checks read that same tree, not this one.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');

const { curtain, sealed } = client;

const A = 'aaaaaaaaaaaa';
const B = 'bbbbbbbbbbbb';
const SID_A = 'sid-of-a';
const SID_B = 'sid-of-b';

// one page: its own id, its own session id, and the peer's bundle naming the
// other session id. `curtainAAD` reads exactly these four values.
function page(self, sid, peerId, peerSid) {
  state.self = self;
  state.sid = sid;
  return curtain.curtainAAD({ id: peerId, pub: { sid: peerSid } });
}

const fromA = page(A, SID_A, B, SID_B);
const fromB = page(B, SID_B, A, SID_A);

check('the two ends of a mirrored pair build the same curtain AAD', fromA === fromB, {
  fromA,
  fromB,
});

// The literal is the shape from before this change, written out by hand: the
// AAD is what an open pair is sealed against, so it must not move.
const expect =
  'stanze curtain v1 id ' + [A, B].sort().join('|') + ' ' + [SID_A, SID_B].sort().join(' ');

check('the AAD bytes are the ones the frame was always sealed with', fromA === expect, {
  fromA,
  expect,
});

// And the pair half really is the helper the sealed channel uses, so the two
// cannot drift apart again. pairLabel reads `state.self`, so the page is put
// back in A's shoes first.
state.self = A;
check('the pair half is sealed.pairLabel', fromA.split(' ')[4] === sealed.pairLabel(B), {
  half: fromA.split(' ')[4],
  pairLabel: sealed.pairLabel(B),
});

// A peer that never sent a bundle and a page with no session id yet are both
// shapes `curtainAAD` must survive: it is called before the hello.
state.self = A;
state.sid = '';
const bare = curtain.curtainAAD({ id: B });
check(
  'a missing session id and a missing bundle still build a string',
  typeof bare === 'string' && bare.startsWith('stanze curtain v1 id '),
  { bare },
);

// The behaviour above holds for a copy of the rule as well as for the rule, so
// the sentence that stops the copy coming back is read off the source: the
// module must import pairLabel, and must not spell the sort out again.
const text = fs.readFileSync(path.join(srcDir, 'p2p/curtain.ts'), 'utf8');

check(
  'curtain.ts imports pairLabel from sealed.js',
  // sealed.ts is in state/ now, so the specifier is relative to the group.
  /import\s*\{[^}]*\bpairLabel\b[^}]*\}\s*from\s*'(?:\.\.?\/)*state\/sealed\.js'/.test(text),
  { imports: (text.match(/^import .*$/m) || [])[0] },
);

check(
  'curtain.ts does not derive the pair label a second time',
  !/sort\(\)\s*\.join\('\|'\)/.test(text),
  { copy: (text.match(/.*sort\(\).*join\('\|'\).*/) || [])[0] || '' },
);

report();
