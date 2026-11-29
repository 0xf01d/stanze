/* Measure the padding floor: the sizes the relay can observe, per frame kind,
 * on the shipped ladder and on candidate ladders. Numbers only, no assertions
 * about policy: it prints, a reader decides.
 *
 *   node client/tools/pad-measure.mjs
 *
 * The shipped column is measured the way pad-ladder-test.mjs measures it: the
 * real `sealedSend` through the pair harness, a stub sealer that answers the
 * sealed shape (`plaintext + 29`), and the socket frame read back out. The
 * candidate columns re-run the same ladder arithmetic with a different bucket
 * list; the shipped ladder is also printed that way, beside the measured one, so
 * a reader can see the two agree before trusting a proposal.
 */
'use strict';

import { check, client, pair, state, useState } from './pair-harness.mjs';
import { KINDS, POS, SEALED_OVERHEAD, chatClear, ladderOf, socketOf } from './pad-kinds.mjs';

const gate = client.gate;
useState();

let socketFrame = '';
state.ws = {
  readyState: 1,
  send: (text) => {
    socketFrame = String(text);
  },
};

const peer = pair('aaaaaaaaaaaa');
peer.keys = {
  sendMedia: new Uint8Array(32).fill(1),
  recvMedia: new Uint8Array(32).fill(1),
  sendChat: new Uint8Array(32).fill(1),
  recvChat: new Uint8Array(32).fill(1),
};
peer.waiting = false;

// ---- the shipped measurement -------------------------------------------

function stubSeal(json) {
  const input = JSON.parse(json);
  const blob = Buffer.alloc(Buffer.from(input.pt, 'base64').length + SEALED_OVERHEAD, 7);
  blob[0] = 1;
  return JSON.stringify({ b: blob.toString('base64') });
}

let handed = null;
function measure(obj) {
  globalThis.stanzePQ = {
    ...globalThis.stanzePQ,
    seal: (json) => {
      handed = Buffer.from(JSON.parse(json).pt, 'base64');
      return stubSeal(json);
    },
  };
  handed = null;
  socketFrame = '';
  // The counter is reset so every kind is priced at one digit of `q`: the
  // sequence number widens the app frame by a byte every ten frames, which is
  // the counter's business and not the ladder's.
  peer.seqOut = 0;
  gate.sealedSend(peer, obj);
  if (!socketFrame) throw new Error('no frame reached the socket');
  const outer = JSON.parse(socketFrame);
  const appText = Buffer.from(outer.b, 'base64').toString('utf8');
  const blob = Buffer.from(JSON.parse(appText).b, 'base64');
  return {
    clear: Buffer.byteLength(JSON.stringify(obj), 'utf8'),
    padded: handed.length,
    blob: blob.length,
    socket: Buffer.byteLength(socketFrame, 'utf8'),
  };
}

const rows = Object.entries(KINDS).map(([name, obj]) => {
  const m = measure(obj);
  return { name, obj, clear: m.clear, padded: m.padded, blob: m.blob, socket: m.socket };
});

const SHIPPED = [128, 512, 2048, 8192];
const ladder = (list, buckets) => list.map((r) => ladderOf(r.obj || r, buckets));

check(
  'the local arithmetic reproduces the measured plaintext size on every kind',
  ladder(rows, SHIPPED).every((c, i) => c.padded === rows[i].padded),
  rows.filter((r, i) => ladder(rows, SHIPPED)[i].padded !== r.padded).map((r) => r.name),
);
check(
  'and the measured socket size on every kind',
  ladder(rows, SHIPPED).every((c, i) => c.socket === rows[i].socket),
  rows.filter((r, i) => ladder(rows, SHIPPED)[i].socket !== r.socket).map((r) => r.name),
);

function fmt(label, cells) {
  console.log('\n== ' + label);
  console.log(
    'kind'.padEnd(14) + 'clear'.padStart(7) + 'padded'.padStart(8) + 'socket'.padStart(8),
  );
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const c = cells[i];
    console.log(
      r.name.padEnd(14) +
        String(r.clear).padStart(7) +
        String(c.padded).padStart(8) +
        String(c.socket).padStart(8),
    );
  }
}

fmt(
  'shipped ladder, measured through sealedSend',
  rows.map((r) => ({ padded: r.padded, socket: r.socket })),
);
fmt('old 512 floor', ladder(rows, [512, 2048, 8192]));
fmt('candidate A: 128/256/512/2048/8192', ladder(rows, [128, 256, 512, 2048, 8192]));
fmt('candidate B: one 384 rung between the floor and 512', ladder(rows, [128, 384, 2048, 8192]));

// ---- what the relay can tell apart, on each ladder -------------------

function classesOf(cells) {
  const map = new Map();
  for (let i = 0; i < rows.length; i++) {
    const key = cells[i].padded;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(rows[i].name);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

function showClasses(label, cells) {
  console.log('\n-- classes on ' + label);
  for (const [size, names] of classesOf(cells))
    console.log(String(size).padStart(7) + '  ' + names.join(', '));
}

showClasses(
  'the shipped ladder',
  rows.map((r) => ({ padded: r.padded })),
);
showClasses('the old 512 floor', ladder(rows, [512, 2048, 8192]));

// ---- where a chat line crosses the smallest rung ---------------------
//
// A short/long split that lands inside ordinary conversation is the whole cost
// of the 128 floor, so the crossing is measured, not guessed: the largest chat
// text that still leaves at 128 and the smallest that leaves at 512.
let lastShort = 0;
let firstLong = 0;
for (let n = 1; n <= 200; n++) {
  if (chatClear(n) <= 128) lastShort = n;
  else if (!firstLong) firstLong = n;
}
console.log('\na chat line stays on the 128 rung up to ' + lastShort + ' characters of text');
console.log('and leaves on 512 at ' + firstLong + ' characters');

// ---- what buying the split back would cost ---------------------------
//
// "Merge a short kind and a long kind into one rung" is a floor question: a
// floor F puts every kind whose plaintext fits F onto the same rung. So the cost
// of a merge is a number and so is the thing it buys. Per candidate floor: the
// price of the 40-character chat line (the acceptance keeps it under 400 bytes
// of socket frame), how many kinds join the hand raise, and the longest chat
// line that still shares the floor — which is the split, moved not removed.
const chat40 = { k: 'chat', n: 'alpha', x: 'a'.repeat(40), ts: 1750000000000 };
const total = rows.length;
console.log('\nfloor   chat40 socket   kinds merged   longest chat on the floor   still split off');
for (const floor of [128, 144, 160, 176, 192, 204, 208, 224, 256, 512]) {
  const c = ladderOf(chat40, [floor, 2048, 8192]);
  const off = rows.filter((r) => ladderOf(r.obj, [floor, 2048, 8192]).padded > floor);
  let longest = 0;
  for (let n = 1; n <= 400; n += 1) if (chatClear(n) <= floor) longest = n;
  console.log(
    String(floor).padStart(5) +
      String(c.socket).padStart(15) +
      (total - off.length + '/' + total).padStart(15) +
      String(longest + ' chars').padStart(27) +
      '   ' +
      (off.length ? off.map((r) => r.name).join(', ') : 'nothing'),
  );
}

// ---- the pos frame: the data channel, and nothing else ---------------
const pos = ladderOf(POS, SHIPPED);
console.log(
  '\npos frame: ' +
    Buffer.byteLength(JSON.stringify(POS), 'utf8') +
    ' B clear, ' +
    pos.padded +
    ' B on its own rung (' +
    pos.socket +
    ' B if it went through the relay). It rides the data channel and never reaches ' +
    'the relay; pad-record-test.mjs asserts that path.',
);
console.log(
  '\nsocketOf is the arithmetic this file and pad-record-test share: ' +
    socketOf(128) +
    ' for a 128 floor',
);
