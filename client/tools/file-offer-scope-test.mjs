/* A file offer is a pair rule and a size ceiling, on both sides of the boundary.
 *
 * Issue #187. Files travel over the data channel, which is not a media track, so
 * the sender gate in `devices.ts` `attach` never sees them: `fileOffer` sealed an
 * offer to *every* proved, admitted pair, in earshot or not and hearing-only or
 * not, and it carried `z: file.size` with no ceiling anywhere in the tree. Two
 * mechanical consequences, both of them the issue's:
 *
 *   no arm       a guest out of earshot, or the podium's listening pair, was
 *                handed an offer, a row appeared on this page and a record sat in
 *                `files.own.filesIn`. A file is a picture or a document given back, so
 *                it is the same rule as a camera frame, and the rule is the judge's
 *                answer for the pair — asked, not remembered.
 *   no ceiling   an offer may name any safe integer. `fileOnOffer` booked
 *                `rec.size`, and on accept the bytes were retained in
 *                `rec.chunks` wherever `showSaveFilePicker` is missing. One
 *                frame is all it took to make this page carry a declared 40 GB.
 *
 * What this test pins, and nothing else:
 *
 *   the socket   `fileOffer` writes nothing for a pair `isRouted` says no to, and
 *                the captured socket is the reader: the frames are counted by the
 *                pair they are addressed to, at the one place the page writes.
 *   the arm      a pair that walks out of earshot, a pair routed the podium's
 *                `hear` way, and a page in no conversation at all each get no
 *                `file/offer`. The routed control is beside them, so a socket that
 *                records nothing can not pass this by being broken.
 *   the sender   a file over the ceiling is refused before the id, the row or the
 *                offer exists: no frame, no `files.own.files` entry, no log row.
 *   the receiver an oversize offer that arrives anyway — a modified client sends
 *                it — leaves no record and no row, because the ceiling is asked
 *                beside the `Number.isSafeInteger(size)` test and not on accept.
 *   the edge     exactly FILE_MAX is still carried, so the ceiling is a bound and
 *                not a blanket.
 *
 * PARITY: on the tree before the change the receiver keeps the oversize record and
 * `fileOffer` writes every frame, so the ceiling and arm blocks fail: the sender
 * ceiling fails on the frame count and `files.own.files`, the receiver on
 * `files.own.filesIn`. Nothing else here moves.
 *
 *   node client/tools/file-offer-scope-test.mjs
 */
'use strict';

import { check, client, element, pair, report, state, useState } from './pair-harness.mjs';

const { files, presence } = client;

useState();

const ALPHA = '111111111111';
const BETA = '222222222222';
const GAMMA = '333333333333';
const DELTA = '444444444444';
const ALL = [ALPHA, BETA, GAMMA, DELTA];

// The ceiling this file was written against. It is named here and not imported,
// because it is the decision under test: a tree with no FILE_MAX must fail the
// checks below rather than fail to load.
const CEILING = 100 * 1024 * 1024; // 100 MiB

// OVER is the size the issue's own attack names, in a form no honest chat carries:
// two gibibytes. It is deliberately far over any ceiling a reviewer would pick, so
// the assertion is "unbounded is refused" and not "one particular number wins".
const OVER = 2 * 1024 * 1024 * 1024;

// The socket, recorded. `send` is the one place a frame leaves the page
// (`menu.ts`), and every frame is JSON, so the capture reads what the relay would.
const frames = [];
const sent = () => frames.map((raw) => JSON.parse(raw));

// Node has a WebSocket class of its own and its OPEN is read only, so the capture
// puts a stub of its own there with the one number the page compares against.
globalThis.WebSocket = { OPEN: 1 };
state.ws = { readyState: 1, send: (raw) => frames.push(raw) };

// A proved, admitted pair: the state the handshake leaves behind, which is what
// `fileOffer` walks with `forEachReachable`. The route is the judge's answer and it
// is the only thing these blocks move.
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

// route is the judge's word for one pair, set through the module the offer asks.
const route = (id, on, dir) => presence.setRouted(id, on, dir);

// file is one picked file as the offer path reads it: a name, a size and a type.
const file = (size) => ({ name: 'a.png', size, type: 'image/png' });

// offers counts the offer frames the socket got, by the pair they were sealed for.
// A frame of any other kind is not counted: `fileOffer` writes one thing.
function offers() {
  const by = new Map();
  for (const frame of sent()) {
    if (frame.t !== 'enc') continue;
    const n = by.get(frame.to) || 0;
    by.set(frame.to, n + 1);
  }
  return by;
}

const rows = () => element('chat-log').children.length;

// ---- the arm: the judge's answer, asked at the offer
{
  fresh();
  // Nothing routed: a page in no conversation offers to nobody. This is the shape
  // the issue names — "while this page is not in a conversation with it".
  files.fileOffer(file(1024));
  check('an offer from a page in no conversation reaches no pair', offers().size === 0, [
    ...offers(),
  ]);
  check('and it leaves no offer of its own', files.own.files.size === 0, files.own.files.size);

  // The routed control: the same offer, one pair in earshot. A capture that
  // records nothing would pass the check above and fail this one.
  fresh();
  route(ALPHA, true);
  files.fileOffer(file(1024));
  check(
    'an offer to a pair in the conversation is sealed to that pair',
    offers().get(ALPHA) === 1,
    [...offers()],
  );
  check(
    'and it is kept as an offer this page sent',
    files.own.files.size === 1,
    files.own.files.size,
  );

  // The arm proper: a pair the judge puts out of earshot. It is admitted, proved
  // and reachable, and it is still not in the conversation.
  fresh();
  files.fileOffer(file(1024));
  check('an offer to a pair out of earshot is not sealed', !offers().has(ALPHA), [...offers()]);

  // The return: routed, then the judge takes it away. The offer must follow the
  // judge and not a copy of an earlier answer.
  fresh();
  route(ALPHA, true);
  route(ALPHA, false);
  files.fileOffer(file(1024));
  check('a pair that walked out of earshot before the offer gets none', !offers().has(ALPHA), [
    ...offers(),
  ]);

  // The podium's listening pair: this page hears a speaker and gives nothing back,
  // so an offer is exactly the thing it must not give.
  fresh();
  route(BETA, true, 'hear');
  check('the pair is routed the listening way', presence.hearsOnly(BETA), presence.isRouted(BETA));
  files.fileOffer(file(1024));
  check('an offer to a hearing-only pair is not sealed', !offers().has(BETA), [...offers()]);

  // Every pair at once, the room the issue describes: one in the conversation and
  // three the judge does not route. Only the one gets a frame.
  fresh();
  route(GAMMA, true);
  files.fileOffer(file(1024));
  check(
    'only the pairs in the conversation are sealed to',
    offers().size === 1 && offers().get(GAMMA) === 1,
    [...offers()],
  );
  check('and the row says so', rows() === 1, rows());
}

// ---- the ceiling on the sending side: refused before a record exists
{
  fresh();
  route(ALPHA, true);
  files.fileOffer(file(OVER));
  check('an offer over the ceiling writes no frame', offers().size === 0, [...offers()]);
  check('and no offer of this page exists', files.own.files.size === 0, files.own.files.size);
  check('and no row is drawn for it', rows() === 0, rows());

  // The exact edge the issue names: FILE_MAX + 1 is refused before the transfer id
  // exists, while exactly FILE_MAX is offered. Without the arm this is the pair of
  // checks that separates "a million" from "unbounded".
  files.fileOffer(file(CEILING + 1));
  check('an offer of one byte over the ceiling writes no frame either', offers().size === 0, [
    ...offers(),
  ]);
  check('and it leaves no offer of this page', files.own.files.size === 0, files.own.files.size);
  files.fileOffer(file(CEILING));
  check(
    'an offer of exactly the ceiling is offered to the pair',
    offers().get(ALPHA) === 1 && files.own.files.size === 1,
    { frames: [...offers()], offers: files.own.files.size },
  );

  // A stream is a file of no known size on the wire: `Number.isSafeInteger` already
  // refused it, and the ceiling must not turn that refusal into a record either.
  fresh();
  route(ALPHA, true);
  files.fileOffer({ name: 'a.png', size: Infinity, type: 'image/png' });
  check(
    'an offer of no known size is still refused',
    files.own.files.size === 0,
    files.own.files.size,
  );
}

// ---- the ceiling on the receiving side: refused before any bytes are booked
{
  fresh();
  route(ALPHA, true);
  const peer = state.peers.get(ALPHA);
  files.fileOnMessage(peer, { k: 'file', a: 'offer', x: 'ove0', n: 'a.png', z: OVER, m: 'a.png' });
  check('an oversize offer leaves no record', files.own.filesIn.size === 0, files.own.filesIn.size);
  check('and no row on the page', rows() === 0, rows());
  check('and no record for this peer', !files.own.filesIn.has(ALPHA + '|ove0'));

  // The honest control: an offer under the ceiling is held, so a page that refuses
  // everything can not pass the check above.
  files.fileOnMessage(peer, { k: 'file', a: 'offer', x: 'ok01', n: 'a.png', z: 1024, m: 'a.png' });
  check('an offer under the ceiling is held', files.own.filesIn.has(ALPHA + '|ok01'), [
    ...files.own.filesIn.keys(),
  ]);

  // The edge: the ceiling itself is a bound, so exactly FILE_MAX still crosses.
  // The number is read off the module and compared to the one this file was
  // written against: a tree with no FILE_MAX at all fails here, which is the
  // reading of the tree before the change.
  fresh();
  route(ALPHA, true);
  const named = files.FILE_MAX;
  check('the module names one ceiling for the sender and the receiver', named === CEILING, named);
  // The probes below use the number this file was written against, so on a tree
  // with no FILE_MAX the two checks that follow still read the tree's own
  // behaviour instead of comparing against `undefined`.
  const cap = CEILING;
  files.fileOnMessage(state.peers.get(ALPHA), {
    k: 'file',
    a: 'offer',
    x: 'edge',
    n: 'a.png',
    z: cap,
    m: 'a.png',
  });
  check('an offer of exactly the ceiling is held', files.own.filesIn.has(ALPHA + '|edge'), [
    ...files.own.filesIn.keys(),
  ]);
  files.fileOnMessage(state.peers.get(ALPHA), {
    k: 'file',
    a: 'offer',
    x: 'over',
    n: 'a.png',
    z: cap + 1,
    m: 'a.png',
  });
  check('one byte over the ceiling is refused', !files.own.filesIn.has(ALPHA + '|over'), [
    ...files.own.filesIn.keys(),
  ]);
}

report();
