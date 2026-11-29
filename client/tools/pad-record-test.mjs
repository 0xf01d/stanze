/* #227: the recorded reason for the 128 floor must be the measured one.
 *
 * The comment on PAD_BUCKETS and the trade paragraph in README.md both used to
 * justify the smallest rung by comparing it to "the unpadded position channel".
 * That premise is false on this tree, so this file makes the record checkable
 * instead of remembered:
 *
 *   1. A position frame leaves the page on the pair's data channel and never
 *      reaches the relay. `posSend` is driven over thirty ticks and the socket is
 *      watched: thirty frames arrive on the channel, not one reaches the socket,
 *      and the same run then sends an ordinary sealed frame and checks the socket
 *      does move — so a silent socket is not a passing test. A static sweep says
 *      no source file both reaches the relay and builds a `pos` body, which is
 *      what catches a second path added later.
 *
 *   2. The classes the comment states are the classes the ladder produces. The
 *      comment says how many of how many kinds leave on each rung; the run
 *      measures both counts, and it reads the counts off the comment and compares
 *      them with the run, so a kind added at a size that moves it across the
 *      split fails here rather than drifting silently.
 *
 *   3. The boundary the comment and the README name is where it says it is: a
 *      71-character chat line is on the floor, a 72-character one is not, and a
 *      40-character line on the floor is 354 bytes on the socket.
 *
 *   4. The 512 floor really had no split, which is the premise of the trade
 *      being accepted at all: on the old ladder every kind in the table left at
 *      1038 bytes.
 *
 *   5. A merge is priced, not just refused: what floor would join a long kind to
 *      a hand raise, what it does to the 40-character chat line, and what it
 *      actually buys. The answer is a number on both sides.
 *
 *   node client/tools/pad-record-test.mjs
 *   PAIR_SRC=/path/to/an/older/src node client/tools/pad-record-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';
import { KINDS, NOW, SEALED_OVERHEAD, chatClear, ladderOf } from './pad-kinds.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const treeDir = path.resolve(here, '..', '..');
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(here, '..', 'src');

const { positions } = client;
const sealed = client.sealed;
const { posReset, posSend } = positions;
useState();

// ------------------------------------------------------------- the socket
//
// One list, the way pad-ladder-test.mjs does it: `send` hands the frame it built
// to `ws.send`, so what is counted is the frame a relay parses.
let socketFrames = [];
state.ws = {
  readyState: 1,
  send: (text) => {
    socketFrames.push(String(text));
  },
};

// The sealing module answers the sealed shape (plaintext plus the 29 fixed
// bytes), so both the plaintext length and the socket length are real.
let handed = null;
const stubSeal = (json) => {
  const input = JSON.parse(json);
  handed = Buffer.from(input.pt, 'base64');
  const blob = Buffer.alloc(handed.length + SEALED_OVERHEAD, 7);
  blob[0] = 1;
  return JSON.stringify({ b: blob.toString('base64') });
};
globalThis.stanzePQ = { ...globalThis.stanzePQ, seal: stubSeal, sealMany: undefined };

function guest(nick) {
  const peer = pair(nick);
  peer.waiting = false;
  peer.dc = null;
  return peer;
}

// measure sends one sealed application frame from `peer` and reads the chain
// back out of the socket frame, the same three encodes pad-ladder-test counts.
function measure(peer, obj) {
  handed = null;
  socketFrames = [];
  peer.seqOut = 0;
  sealed.sealedSend(peer, obj);
  if (socketFrames.length !== 1) throw new Error('one frame should reach the socket');
  const outer = JSON.parse(socketFrames[0]);
  const appText = Buffer.from(outer.b, 'base64').toString('utf8');
  const blob = Buffer.from(JSON.parse(appText).b, 'base64');
  return {
    clear: Buffer.byteLength(JSON.stringify(obj), 'utf8'),
    padded: handed.length,
    blob: blob.length,
    socket: Buffer.byteLength(socketFrames[0], 'utf8'),
  };
}

// ------------------------------------------- 1. the pos frame is not relayed
//
// The premise the old comment got wrong, measured first, and measured as a
// difference: a walk over thirty ticks, then one ordinary sealed frame in the
// same run against the same socket.
{
  posReset();
  const walker = guest('222222222222');
  const onChannel = [];
  walker.dc = {
    readyState: 'open',
    send: (raw) => onChannel.push(raw),
  };

  handed = null;
  socketFrames = [];
  for (let step = 0; step < 30; step += 1)
    posSend([walker], { x: 100 + step, y: 200, d: 3, a: 1, f: 0, n: 0 });

  check(
    'a walking guest sends a position frame on the pair data channel',
    onChannel.length === 30,
    {
      frames: onChannel.length,
    },
  );
  check('and not one of them is written to the socket the relay reads', socketFrames.length === 0, {
    socket: socketFrames.length,
  });
  check(
    'so no position frame is ever wrapped in a relay envelope',
    onChannel.every((raw) => JSON.parse(raw).t === 'pos'),
    { kinds: [...new Set(onChannel.map((raw) => JSON.parse(raw).t))] },
  );
  const first = JSON.parse(onChannel[0]);
  check(
    'the channel carries the frame as its own kind',
    first.t === 'pos' && typeof first.s === 'string',
    {
      keys: Object.keys(first),
    },
  );
  const posBody = JSON.parse(handed.toString('utf8'));
  check(
    'and what was sealed for the pair is a `pos` body, never an app frame',
    posBody.k === 'pos',
    {
      k: posBody.k,
    },
  );

  // The control: the relay path is live in this same run.
  socketFrames = [];
  sealed.sealedSend(walker, { k: 'chat', n: 'alpha', x: 'hello', ts: NOW });
  check(
    'the relay path is live for an ordinary sealed frame in the same run',
    socketFrames.length === 1,
    {
      socket: socketFrames.length,
    },
  );
  const relayed = socketFrames.length === 1 ? JSON.parse(socketFrames[0]) : null;
  check(
    'and the relay envelope names the target peer and the blob, as it always did',
    !!relayed && relayed.t === 'enc' && relayed.to === walker.id && typeof relayed.b === 'string',
    relayed ? Object.keys(relayed) : null,
  );
  check(
    'no source file both reaches the relay socket and builds a position body',
    relayPathCarriesPos().length === 0,
    {
      files: relayPathCarriesPos(),
    },
  );
}

// relayPathCarriesPos is the static half: which source files both reach the
// relay (`sealedSendOpaque` or a `toSealed({...})`) and build a `pos` body. The
// run above proves this path; this catches a second one added later. It answers
// file names and not their text.
function relayPathCarriesPos() {
  // The tree is grouped into directories, so this walks it: a flat readdir finds
  // no file at all and the check passes on an empty set.
  const walk = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const at = path.join(dir, e.name);
      if (e.isDirectory()) return walk(at);
      return e.name.endsWith('.ts') ? [path.relative(srcDir, at).split(path.sep).join('/')] : [];
    });
  return walk(srcDir).filter((name) => {
    const text = fs.readFileSync(path.join(srcDir, name), 'utf8');
    return /sealedSendOpaque\s*\(|\btoSealed\s*\(\s*\{/.test(text) && /k:\s*'pos'/.test(text);
  });
}

// ------------------------------------------- 2. the classes the comment states
//
// The measured population, through the shipped sealedSend. The comment's counts
// are read out of the source and compared with the run, so this assertion is
// about the record and not about a copy of it.
const reader = guest('333333333333');
const measured = Object.fromEntries(
  Object.entries(KINDS).map(([name, obj]) => [name, measure(reader, obj)]),
);
const onFloor = Object.entries(measured).filter(([, m]) => m.padded === 128);
const aboveFloor = Object.entries(measured).filter(([, m]) => m.padded > 128);

{
  const source = fs.readFileSync(path.join(srcDir, 'p2p/gate.ts'), 'utf8');
  const counts =
    /Over the (\d+) frame kinds it binds[\s\S]*?\n\/\/\s+(\d+) leave on the 128 rung[\s\S]*?\n\/\/\s+(\d+) leave above it/.exec(
      source,
    );
  check('the comment still states a kind count and the two class counts', !!counts, {
    found: counts ? counts.slice(1) : null,
  });
  if (counts) {
    check(
      'the comment counts the kinds the table measures',
      Number(counts[1]) === Object.keys(KINDS).length,
      {
        comment: Number(counts[1]),
        table: Object.keys(KINDS).length,
      },
    );
    check(
      'the short count in the comment is the count the ladder produces',
      Number(counts[2]) === onFloor.length,
      {
        comment: Number(counts[2]),
        measured: onFloor.length,
      },
    );
    check(
      'the long count in the comment is the count the ladder produces',
      Number(counts[3]) === aboveFloor.length,
      {
        comment: Number(counts[3]),
        measured: aboveFloor.length,
      },
    );
    check(
      'the two counts add up to the population, so no kind is unaccounted for',
      Number(counts[2]) + Number(counts[3]) === Number(counts[1]),
    );
  }
  check(
    'the comment no longer claims the position channel is relay evidence',
    !/position channel already gives it|coarser leak than the unpadded position/.test(source),
  );
  check('and it says the split is accepted as the price', /accepted deliberately/.test(source));
  check(
    'and it says the position channel does not reach the relay',
    /no relay path carries|does not reach the relay|never reach the relay/.test(source),
  );
}

// The class membership itself, by name, for every kind the comment calls out. A
// kind that moves rung appears in the wrong list here before it ever reaches the
// counts above.
{
  const shortNamed = [
    'hand',
    'lower',
    'gateq',
    'claimq',
    'mute',
    'kick',
    'gate',
    'name',
    'name 24',
    'asr s:on',
    'file offer',
    'file accept',
    'file cancel',
    'st',
    'evt',
    'cand host',
    'chat 20',
    'chat 40',
    'talks 4',
    'chat 71',
  ];
  const longNamed = [
    'cand srflx',
    'state',
    'talks 16',
    'asr 400',
    'chat 80',
    'chat 200',
    'chat 500',
  ];
  const wrongShort = shortNamed.filter((name) => measured[name].padded !== 128);
  const wrongLong = longNamed.filter((name) => measured[name].padded <= 128);
  check('every kind the comment places on the floor is on it', wrongShort.length === 0, {
    wrong: wrongShort,
  });
  check('every kind the comment places above it is above it', wrongLong.length === 0, {
    wrong: wrongLong,
  });
  check(
    'and the named lists are the whole table, with nothing left out',
    shortNamed.length + longNamed.length === Object.keys(KINDS).length,
    { named: shortNamed.length + longNamed.length, table: Object.keys(KINDS).length },
  );
}

// --------------------------------- 3. the boundary is where the record says
//
// The comment and the README both name 71 characters, so the boundary is
// measured on both sides of it. A change that moves either number fails here.
{
  check('a 71-character chat line is on the 128 rung', measured['chat 71'].padded === 128, {
    padded: measured['chat 71'].padded,
  });
  const at72 = measure(reader, { k: 'chat', n: 'alpha', x: 'a'.repeat(72), ts: NOW });
  check('a 72-character chat line has left it', at72.padded === 512, { padded: at72.padded });
  check(
    'and the floor keeps a 40-character line at 354 bytes on the socket',
    measured['chat 40'].socket === 354,
    {
      socket: measured['chat 40'].socket,
    },
  );
  const readme = fs.readFileSync(path.join(treeDir, 'README.md'), 'utf8').replace(/\s+/g, ' ');
  check('the README names the same boundary', /chat line up to 71 characters/.test(readme));
  check(
    'and the README says the split is accepted as the price',
    /accepted as the cost|accepted as the price/.test(readme),
  );
  check(
    'and the README says the position channel never reaches the relay',
    /position frames ride each pair's own data channel and never reach the relay/.test(readme),
  );
}

// ------------------------------------ 4. the 512 floor had no split to widen
//
// The trade is "one size became two". This prices the same table on the old
// ladder, over the kinds a single 512 rung can hold at all — the one kind that
// does not fit, a 500-character chat line, left at a whole multiple of 8192 on
// both ladders and is not part of the trade. If that column ever held two sizes,
// the trade the record describes would be a different trade.
{
  const fits = Object.entries(KINDS).filter(
    ([, obj]) => ladderOf(obj, [512, 2048, 8192]).padded === 512,
  );
  const old = fits.map(([, obj]) => ladderOf(obj, [512, 2048, 8192]));
  const distinct = new Set(old.map((c) => c.padded));
  check('on the old 512 floor every kind that fits it left at one size', distinct.size === 1, {
    kinds: fits.length,
    sizes: [...distinct],
  });
  const sockets = new Set(old.map((c) => c.socket));
  check(
    'and that one size is the 1038-byte socket frame the trade names',
    sockets.size === 1 && [...sockets][0] === 1038,
    { sizes: [...sockets] },
  );
  const on128 = new Set(fits.map(([name]) => measured[name].padded));
  check(
    'on the 128 floor those same kinds are two classes, which is the loss the record admits',
    on128.size === 2,
    {
      sizes: [...on128],
    },
  );
}

// ------------------------------------- 5. a merge is priced, not just refused
//
// The acceptance says: if a short kind and a long kind could be merged into one
// rung without losing the 40-character chat win, do it; if not, say so with the
// number. Both answers are measured here, for the two long kinds the issue names
// — a candidate and a long chat line — against the 400-byte socket frame
// pad-ladder-test.mjs pins for a 40-character line.
const SOCKET_BUDGET = 400;
const chat40 = { k: 'chat', n: 'alpha', x: 'a'.repeat(40), ts: NOW };
const floorFor = (bytes) =>
  [128, 144, 160, 176, 192, 204, 208, 224, 256, 384, 512].find((f) => f >= bytes);

{
  check(
    'a 40-character chat line on the shipped floor is 354 bytes',
    ladderOf(chat40, [128, 512, 2048, 8192]).socket === 354,
  );

  // A server-reflexive candidate: the long kind the issue names first. A floor
  // must hold its plaintext plus the filler key, which is one `"p":""` long.
  const candFloor = floorFor(
    Buffer.byteLength(JSON.stringify({ ...KINDS['cand srflx'], p: '' }), 'utf8'),
  );
  check(
    'a server-reflexive candidate needs a 204-byte floor to join a hand raise',
    candFloor === 204,
    {
      floor: candFloor,
    },
  );
  const chat40AtCand = ladderOf(chat40, [candFloor, 2048, 8192]).socket;
  check(
    'and on that floor a 40-character chat line costs 486 bytes, past the 400 budget',
    chat40AtCand === 486 && chat40AtCand > SOCKET_BUDGET,
    { socket: chat40AtCand, budget: SOCKET_BUDGET },
  );

  // A long chat line: the cheapest long kind there is, and the one that fits.
  const chat80Floor = floorFor(chatClear(80));
  check('an 80-character chat line does fit a 144-byte floor', chat80Floor === 144, {
    floor: chat80Floor,
  });
  const chat40At144 = ladderOf(chat40, [144, 2048, 8192]).socket;
  check(
    'and a 40-character line there costs 382 bytes, inside the budget',
    chat40At144 === 382 && chat40At144 <= SOCKET_BUDGET,
    { socket: chat40At144 },
  );

  // What that buys, which is the number that makes the merge a bad trade rather
  // than a missing feature: the boundary moves, it does not go away, and every
  // short frame pays 28 more bytes for it.
  let longestOn144 = 0;
  for (let n = 1; n <= 400; n += 1) if (chatClear(n) <= 144) longestOn144 = n;
  check(
    'but the split only moves to 87 characters, so the merge buys a boundary and not indistinguishability',
    longestOn144 === 87,
    { boundary: longestOn144 },
  );
  check('and every short frame pays 28 bytes for it', chat40At144 - 354 === 28, {
    extra: chat40At144 - 354,
  });

  // A full merge is the old 512 floor: one size for the whole table, at 1038
  // bytes on every short frame, which is the three-times cost this rung removed.
  check(
    'the only floor that merges the whole table is 512, at 1038 bytes on every short frame',
    ladderOf(chat40, [512, 2048, 8192]).socket === 1038,
  );
}

report();
