/* How many file offers a peer may leave held on this page, without a browser.
 *
 * Issue #169. `fileOnOffer` bounded every field of an offer and not the number
 * of them: a fresh transfer id on each frame meant the dedupe never fired, so a
 * proved peer in a loop grew `files.own.filesIn` and the room log without bound, and
 * nothing ever cancelled an offer nobody accepted. The attack is availability,
 * not confidentiality, but it is one sealed frame per row and the row stays.
 *
 * What this test pins, and nothing else:
 *
 *   the cap      N+1 offers from one peer leave exactly the per-peer cap held,
 *                whatever N is, and the first N are the ones kept.
 *   the rows     no row was added past the cap: the chat log holds the same
 *                number of file rows after the flood as it did at the cap.
 *   the total    a room of peers can not walk past the page's cap either, and a
 *                fourth peer still gets what is left of it rather than nothing.
 *   the honest   an offer that arrives while the guest already has offers
 *                waiting is drawn, with its accept and refuse.
 *   the room     answering one offer frees its slot, so a refusal costs an
 *                honest sender nothing it can not retry.
 *   the refusal  a refused offer is silent: it adds no row and it is counted,
 *                so a flood of offers can not become a flood of rows.
 *
 * PARITY: with the cap removed every "held" assertion here fails and nothing
 * else does, which is the reading of the tree before the change.
 *
 *   node client/tools/file-offer-cap-test.mjs
 */
'use strict';

import { check, client, element, report, state, useState } from './pair-harness.mjs';

const { files, peers, presence } = client;

useState();

const ALPHA = '111111111111';
const BETA = '222222222222';
const GAMMA = '333333333333';
const DELTA = '444444444444';
const ALL = [ALPHA, BETA, GAMMA, DELTA];

// The caps this file was written against: 4 offers from one peer, 12 for the
// page. They are named here rather than imported, because they are the decision
// the test is checking and a tree without them must fail these checks rather
// than fail to load: `refused` answers 0 for a build that has no counter, which
// is what a build with no cap does - it refuses nothing.
const PEER_CAP = 4;
const ALL_CAP = 12;

const refused = () =>
  typeof files.fileInRefusedCount === 'function' ? files.fileInRefusedCount() : 0;

const log = () => element('chat-log');
const rows = () => log().children.length;
const held = (id) => [...files.own.filesIn.values()].filter((rec) => rec.peerId === id);

// A page with the four guests paired and a log of its own. `filesIn` is the
// page's state, so a test that reads it says where it starts.
//
// These four are in this page's conversation on purpose. The cap is what this
// file is about, and a pair rule now sits in front of it on the receive side
// (#217): an offer from a pair the judge does not route never reaches the cap at
// all, which is pinned in file-offer-pair-test.mjs and not here. The route is set
// for every guest so that a flood this file counts is a flood the page carries.
function fresh() {
  files.own.filesIn.clear();
  log().replaceChildren();
  for (const id of ALL) {
    if (!state.peers.has(id)) peers.ensurePeer(id);
    presence.setRouted(id, true);
  }
}

// offer hands the page one sealed offer frame as the socket would, with a fresh
// transfer id: two calls with the same id are one offer, which is not the attack.
let n = 0;
function offer(id, size = 1024) {
  n += 1;
  const x = 'x' + String(n).padStart(8, '0');
  files.fileOnMessage(state.peers.get(id), {
    k: 'file',
    a: 'offer',
    x,
    n: 'a.png',
    z: size,
    m: 'text/plain',
  });
  return x;
}

// ---- one peer in a loop
{
  fresh();
  const before = refused();
  const N = 200;
  for (let i = 0; i < N; i++) offer(ALPHA);
  const mine = held(ALPHA);
  check(
    'N offers from one peer leave the per-peer cap held',
    mine.length === PEER_CAP,
    mine.length,
  );
  check(
    'the offers kept are the first ones, not the newest',
    mine.length === PEER_CAP && mine.every((rec) => rec.x <= 'x00000004'),
    mine.length > 8 ? mine.length + ' held' : mine.map((rec) => rec.x),
  );
  check(
    'the page holds no more than the cap in total',
    files.own.filesIn.size === PEER_CAP,
    files.own.filesIn.size,
  );
  check('no row was added past the cap', rows() === PEER_CAP, {
    rows: rows(),
    held: files.own.filesIn.size,
  });
  check(
    'the refusals are counted and the count is the rest of the flood',
    refused() - before === N - PEER_CAP,
    refused() - before,
  );
  check(
    'a refused offer leaves no trace in the log',
    rows() === PEER_CAP && log().children.every((li) => li.className === 'chat-file'),
  );
}

// ---- the honest case: an offer that arrives with offers already waiting shows
{
  fresh();
  const before = rows();
  const first = offer(BETA);
  const x = offer(GAMMA);
  check('an offer with one other waiting is drawn', rows() === before + 2, rows() - before);
  const rec = files.own.filesIn.get(GAMMA + '|' + x);
  check('and it keeps its record', !!rec && rec.status === 'offered', rec && rec.status);
  check(
    'and it keeps accept and refuse, so the guest can answer it',
    !!rec && !!rec.el && rec.el.acts.children.length === 2,
    rec && rec.el && rec.el.acts.children.length,
  );
  check(
    'the first offer is still the one that was kept first',
    files.own.filesIn.has(BETA + '|' + first),
  );
}

// ---- many peers: the page cap, not the per-peer cap times the room
{
  fresh();
  for (let i = 0; i < 20; i++) offer(ALPHA);
  for (let i = 0; i < 20; i++) offer(BETA);
  for (let i = 0; i < 20; i++) offer(GAMMA);
  const total = files.own.filesIn.size;
  check('three peers in a loop do not walk past the page cap', total === ALL_CAP, total);
  check(
    'and each of them is held to its own share',
    held(ALPHA).length === PEER_CAP,
    held(ALPHA).length,
  );
  check('the log carries one row per held offer and no more', rows() === ALL_CAP, rows());

  // The fourth peer is not starved by the three: the page cap is the page's, so
  // nothing is left - and that is the refusal, not a lost record.
  const before = refused();
  offer(DELTA);
  check(
    'a peer arriving at a full page is refused and counted',
    files.own.filesIn.size === ALL_CAP && refused() > before,
    { held: files.own.filesIn.size, refused: refused() - before },
  );
}

// ---- an offer that ends frees its slot
{
  fresh();
  for (let i = 0; i < PEER_CAP + 1; i++) offer(ALPHA);
  check('the page is at the cap', files.own.filesIn.size === PEER_CAP, files.own.filesIn.size);
  const rec = held(ALPHA)[0];
  files.fileOnMessage(state.peers.get(ALPHA), { k: 'file', a: 'cancel', x: rec.x });
  check(
    'an offer the sender takes back is not held',
    files.own.filesIn.size === PEER_CAP - 1,
    files.own.filesIn.size,
  );
  const before = refused();
  const x = offer(ALPHA);
  check(
    'and the slot is taken by the next offer from the same peer',
    files.own.filesIn.has(ALPHA + '|' + x) && refused() === before,
    { held: files.own.filesIn.size, refused: refused() - before },
  );
}

// ---- a peer that leaves takes its offers with it, and the rows stay readable
{
  fresh();
  for (let i = 0; i < PEER_CAP; i++) offer(BETA);
  files.fileDropPeer(state.peers.get(BETA));
  const left = files.own.filesIn.size;
  check('offers of a peer that leaves are not held any more', left === 0, left);
  const before = refused();
  offer(GAMMA);
  check(
    'and the room it took is offered to the guests still here',
    files.own.filesIn.size === 1 && refused() === before,
    { held: files.own.filesIn.size, refused: refused() - before },
  );
}

report();
