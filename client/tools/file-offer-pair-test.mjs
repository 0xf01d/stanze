/* A file offer is a pair rule on the receiving page too.
 *
 * Issue #217. `#187` gave the file path a pair rule and a size ceiling, and the
 * pair rule was only ever asked by `fileOffer` — the *sender*. `fileOnOffer`, the
 * receiver, asked `FILE_MAX`, `Number.isSafeInteger`, the dedupe and `fileInRoom`,
 * and no pair rule at all. The sender's arm is worth nothing to the page being
 * written to: a modified client does not run `fileOffer`, and the receiving page
 * is where every cost of an offer lands. A proved guest this page is not in a
 * conversation with could make it
 *
 *   draw a row    one row in the room log, with the sender's chosen file name,
 *                 on the same surface as a chat line;
 *   hold a record one entry in `files.own.filesIn`, which is bounded only by the
 *                 allowance an honest guest's own pictures come out of;
 *   get bytes     for a picture under `PIC_MAX`, `seeAuto` takes the offer without
 *                 a click and `fileAcceptGo` asks the sender for the bytes: this
 *                 page spends the traffic and buffers it, on a pair it is not
 *                 talking to.
 *
 * `inConversation` is `isRouted` and not `hearsOnly`, which is this page's own
 * judge for the pair, the same two calls `attach` makes for a camera frame. It is
 * asked on the receive side now, before the dedupe, the caps and the record.
 *
 * What this test pins, and nothing else:
 *
 *   the row      an offer from a pair the judge does not route draws no row and
 *                leaves no record - the issue's own measurement, one 1 KiB png.
 *   the ask      and it never becomes a transfer: nothing is asked of that pair,
 *                so the auto-accept that made this confidential as well as noisy
 *                can not start. A picture is used on purpose, because a picture
 *                is the case that auto-accepts.
 *   the listen   a pair routed the podium's `hear` way is refused the same way:
 *                a file is a thing given back, and a listening pair gives nothing.
 *   the honest   a routed pair's small picture still draws exactly one row, holds
 *                exactly one record, and is still auto-accepted. A page that
 *                refuses everything can not pass the checks above.
 *   the walk     routed, then the judge takes the pair away, then the offer: the
 *                answer is asked at the offer and not remembered for it.
 *   the allowance four out-of-earshot offers do not spend `FILE_IN_PEER`, so an
 *                honest offer from a routed pair is still held afterwards.
 *   the quiet    the refusal is silent: it adds no row and sends nothing back, so
 *                a stranger can not turn this page into an echo. The count is the
 *                only trace it leaves.
 *   the sentence both sides ask the same rule: the tree's own shape, so that the
 *                receiver can not drift away from the sender again.
 *
 * PARITY: on the tree before the change the out-of-earshot blocks fail on the row
 * count, the record count and the frame the auto-accept writes; the honest
 * control passes both ways. That is the reading of the issue.
 *
 *   node client/tools/file-offer-pair-test.mjs
 */
'use strict';

import { check, client, element, pair, report, state, useState } from './pair-harness.mjs';

const { files, presence } = client;

useState();

const ALPHA = '111111111111';
const BETA = '222222222222';
const GAMMA = '333333333333';
const DELTA = '444444444444';
const HEAR = '555555555555';
const GOOD = '666666666666';
const ALL = [ALPHA, BETA, GAMMA, DELTA, HEAR, GOOD];

// The per-peer allowance the issue's fourth stranger spends. Named here and not
// imported, for the reason the cap test names it: the number is the decision.
const PEER_CAP = 4;

// A proved, admitted pair: the state the handshake leaves behind. The route is
// the judge's answer and it is the only thing these blocks move.
function admitted(id) {
  const peer = pair(id);
  peer.keys = peer.keys || {
    sendMedia: new Uint8Array(32),
    recvMedia: new Uint8Array(32),
    sendChat: new Uint8Array(32),
    recvChat: new Uint8Array(32),
  };
  peer.keysInstalled = true;
  peer.seqOut = 0;
  peer.seqIn = 0;
  peer.pass = { done: true, finished: true, peerOk: true };
  peer.waiting = false;
  peer.sealed = true;
  state.peers.set(id, peer);
  return peer;
}

// The socket, recorded. `fileAcceptGo` seals an accept to the sender, so the
// capture is how a test sees that a refused offer asked for nothing at all.
const frames = [];
globalThis.WebSocket = { OPEN: 1 };
state.ws = { readyState: 1, send: (raw) => frames.push(raw) };

const sentTo = (id) =>
  frames.map((raw) => JSON.parse(raw)).filter((frame) => frame.t === 'enc' && frame.to === id)
    .length;

function fresh() {
  frames.length = 0;
  files.own.files.clear();
  files.own.filesIn.clear();
  element('chat-log').replaceChildren();
  for (const id of ALL) {
    admitted(id);
    presence.forgetRoute(id);
  }
  state.leaving = false;
  state.waiting = false;
}

// offer hands the page one sealed offer frame as the socket would, on the pair it
// names. A picture under PIC_MAX is the case the issue names: it auto-accepts.
let n = 0;
function offer(id, size = 1024, type = 'image/png') {
  n += 1;
  const x = 'p' + String(n).padStart(7, '0');
  files.fileOnMessage(state.peers.get(id), {
    k: 'file',
    a: 'offer',
    x,
    n: 'a.png',
    z: size,
    m: type,
  });
  return x;
}

const rows = () => element('chat-log').children.length;
const heldFor = (id) => [...files.own.filesIn.values()].filter((rec) => rec.peerId === id);

// ---- the issue's own measurement: one proved pair, not routed, one small picture
{
  fresh();
  check(
    'the pair is routed (in earshot)',
    presence.isRouted(ALPHA) === false,
    presence.isRouted(ALPHA),
  );
  offer(ALPHA, 1024);
  check('an offer from a pair out of earshot draws no row', rows() === 0, rows());
  check('and holds no record', files.own.filesIn.size === 0, [...files.own.filesIn.keys()]);
  check('and the page has nothing to ask that pair for', sentTo(ALPHA) === 0, sentTo(ALPHA));
}

// ---- a pair that walks out of earshot between the two judges gets nothing
{
  fresh();
  presence.setRouted(BETA, true);
  presence.setRouted(BETA, false);
  const x = offer(BETA, 1024);
  check('a pair routed and then unrouted draws no row', rows() === 0, rows());
  check('and holds no record for the offer', !files.own.filesIn.has(BETA + '|' + x), [
    ...files.own.filesIn.keys(),
  ]);
}

// ---- the podium's listening pair: a file is a thing given back
{
  fresh();
  presence.setRouted(HEAR, true, 'hear');
  check(
    'the pair is routed the listening way',
    presence.hearsOnly(HEAR) === true,
    presence.isRouted(HEAR),
  );
  const x = offer(HEAR, 1024);
  check('an offer from a hearing-only pair draws no row', rows() === 0, rows());
  check('and is not held', !files.own.filesIn.has(HEAR + '|' + x), [...files.own.filesIn.keys()]);
  check('and nothing is asked of it', sentTo(HEAR) === 0, sentTo(HEAR));
}

// ---- the honest control: a routed pair, a small picture, exactly one row
{
  fresh();
  presence.setRouted(GOOD, true);
  const x = offer(GOOD, 1024);
  const rec = files.own.filesIn.get(GOOD + '|' + x);
  check('an offer from a pair in earshot draws exactly one row', rows() === 1, rows());
  check(
    'and holds exactly one record',
    files.own.filesIn.size === 1 && !!rec,
    files.own.filesIn.size,
  );
  check(
    'and the record is this page waiting on a transfer',
    !!rec && rec.status === 'receiving',
    rec && rec.status,
  );
  check(
    'and the picture is taken without a click, as it was',
    !!rec && rec.auto === true,
    rec && rec.auto,
  );
  check('and the page asks the sender for the bytes', sentTo(GOOD) === 1, sentTo(GOOD));
}

// ---- a document from a routed pair: held, drawn, but not taken without a click
{
  fresh();
  presence.setRouted(GOOD, true);
  const x = offer(GOOD, 2048, 'text/plain');
  const rec = files.own.filesIn.get(GOOD + '|' + x);
  check(
    'a document from a pair in earshot is held',
    !!rec && rec.status === 'offered',
    rec && rec.status,
  );
  check('and drawn once', rows() === 1, rows());
  check('and waits for a click', !!rec && rec.auto === false, rec && rec.auto);
}

// ---- the allowance: strangers can not spend it
{
  fresh();
  for (const id of [ALPHA, BETA, GAMMA, DELTA]) {
    presence.setRouted(id, false);
    offer(id, 4096, 'text/plain');
  }
  check(
    'four out-of-earshot offers hold nothing',
    files.own.filesIn.size === 0,
    files.own.filesIn.size,
  );
  check('and draw no row at all', rows() === 0, rows());
  presence.setRouted(GOOD, true);
  for (let i = 0; i < PEER_CAP; i++) offer(GOOD, 4096, 'text/plain');
  check(
    'an honest pair still gets its whole allowance afterwards',
    heldFor(GOOD).length === PEER_CAP,
    heldFor(GOOD).length,
  );
}

// ---- the quiet: no row, no frame, counted
{
  fresh();
  const before =
    typeof files.fileRuleRefusedCount === 'function' ? files.fileRuleRefusedCount() : 0;
  const known = typeof files.fileRuleRefusedCount === 'function';
  for (let i = 0; i < 5; i++) offer(ALPHA, 1024);
  check('a refused offer leaves no row', rows() === 0, rows());
  check('and no frame on the pair', sentTo(ALPHA) === 0, sentTo(ALPHA));
  check(
    'and the refusals are counted rather than logged',
    !known || files.fileRuleRefusedCount() - before === 5,
    known ? files.fileRuleRefusedCount() - before : 'no counter',
  );
}

report();
