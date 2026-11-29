/* Measure the padding floor: the sizes the relay can observe, per frame kind,
 * on the shipped ladder and on candidate ladders. Numbers only, no assertions
 * about policy: it prints, a reader decides.
 *
 *   node client/tools/pad-measure.mjs
 *
 * The shipped column is measured the way pad-ladder-test.mjs measures it: the
 * real `sealedSend` through the pair harness, a stub sealer that answers the
 * sealed shape (`plaintext + 29`), and the socket frame read back out. The
 * candidate columns re-run the same ladder arithmetic locally with a different
 * bucket list; the shipped ladder is also printed that way, beside the measured
 * one, so a reader can see the two agree before trusting a proposal.
 */
'use strict';

import { check, client, pair, state, useState } from './pair-harness.mjs';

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

const SEALED_OVERHEAD = 1 + 12 + 16;
const id = (n) => String(n).padStart(12, 'a');
const NOW = 1750000000000;

const CAND_SRFLX = {
  k: 'cand',
  c: {
    candidate:
      'candidate:842163049 1 udp 1677729535 203.0.113.42 51234 typ srflx raddr 192.168.1.10 rport 54321 generation 0 ufrag abcd network-id 1',
    sdpMid: '0',
    sdpMLineIndex: 0,
  },
};
const CAND_HOST = {
  k: 'cand',
  c: {
    candidate: 'candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host',
    sdpMid: '0',
    sdpMLineIndex: 0,
  },
};

const KINDS = {
  hand: { k: 'hand', v: 0 },
  lower: { k: 'lower' },
  gateq: { k: 'gateq' },
  claimq: { k: 'claimq' },
  mute: { k: 'mute', of: id(2) },
  kick: { k: 'kick', of: id(2) },
  gate: { k: 'gate', v: 'v'.repeat(8), n: 3 },
  name: { k: 'name', n: 'alpha' },
  'name 24': { k: 'name', n: 'a'.repeat(24) },
  'asr s:on': { k: 'asr', s: 'on' },
  'file offer': { k: 'file', a: 'offer', x: '0123456789abcdef', n: 'p.png', z: 4096, m: 'image/png' },
  'file accept': { k: 'file', a: 'accept', x: '0123456789abcdef' },
  'file cancel': { k: 'file', a: 'cancel', x: '0123456789abcdef' },
  st: { k: 'st', n: 'door', v: 1, c: 1 },
  evt: { k: 'evt', n: 'door', d: { n: 'a' } },
  'cand srflx': CAND_SRFLX,
  'cand host': CAND_HOST,
  'chat 20': { k: 'chat', n: 'alpha', x: 'a'.repeat(20), ts: NOW },
  'chat 40': { k: 'chat', n: 'alpha', x: 'a'.repeat(40), ts: NOW },
  'talks 3': { k: 'talks', ids: [id(1), id(2), id(3)] },
  'talks 4': { k: 'talks', ids: [id(1), id(2), id(3), id(4)] },
  'chat 80': { k: 'chat', n: 'alpha', x: 'a'.repeat(80), ts: NOW },
  'chat 200': { k: 'chat', n: 'alpha', x: 'a'.repeat(200), ts: NOW },
  'talks 16': { k: 'talks', ids: Array.from({ length: 16 }, (_, i) => id(i)) },
  state: {
    k: 'state',
    mic: false,
    cam: false,
    deaf: false,
    screen: false,
    hand: false,
    ts: NOW,
    status: 'online',
    pad: 1,
    outFilter: 'off',
    inFilter: 'off',
  },
  'asr 400': { k: 'asr', n: 'c', x: 'z'.repeat(400) },
  'chat 500': { k: 'chat', n: 'alpha', x: 'a'.repeat(500), ts: NOW },
};

// The position frame as positions.ts builds it. It rides the pair's data
// channel and never reaches the relay; it is measured here only to say so with
// a number (pos-channel-test.mjs asserts the path).
const POS = { k: 'pos', x: 1234, y: 987, d: 1, a: 0, f: 0, n: 7 };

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
    socket: socketFrame.length,
  };
}

// socketOf is the length of {t:'enc',to,b} for a plaintext of n bytes: sealed
// (n + 29), base64 into {k:'app',q,b}, that text base64'd into the outer frame.
// It exists so a candidate ladder can be priced without running it.
function socketOf(plain) {
  const sealed = plain + SEALED_OVERHEAD;
  const b1 = Math.ceil(sealed / 3) * 4;
  const appText = JSON.stringify({ k: 'app', q: 1, b: 'A'.repeat(b1) });
  const b2 = Math.ceil(Buffer.byteLength(appText, 'utf8') / 3) * 4;
  return Buffer.byteLength(JSON.stringify({ t: 'enc', to: id(2), b: 'A'.repeat(b2) }), 'utf8');
}

// ---- a candidate ladder, same arithmetic, another bucket list ---------

function ladder(rows, buckets) {
  const last = buckets[buckets.length - 1];
  return rows.map((r) => {
    const probe = JSON.stringify({ ...r.obj, p: '' });
    const bytes = Buffer.byteLength(probe, 'utf8');
    let target = buckets.find((n) => n >= bytes);
    if (!target) target = Math.ceil(bytes / last) * last;
    const filler = Math.max(0, target - bytes);
    const plain = Buffer.byteLength(JSON.stringify({ ...r.obj, p: 'A'.repeat(filler) }), 'utf8');
    return { padded: plain, socket: socketOf(plain) };
  });
}

const rows = Object.entries(KINDS).map(([name, obj]) => {
  const m = measure(obj);
  return { name, obj, clear: m.clear, padded: m.padded, blob: m.blob, socket: m.socket };
});

const SHIPPED = [128, 512, 2048, 8192];
const local = ladder(rows, SHIPPED);
check(
  'the local arithmetic reproduces the measured plaintext size on every kind',
  local.every((c, i) => c.padded === rows[i].padded),
  rows.filter((r, i) => local[i].padded !== r.padded).map((r, i) => [r.name, r.padded]),
);
check(
  'and the measured socket size on every kind',
  local.every((c, i) => c.socket === rows[i].socket),
  rows.filter((r, i) => local[i].socket !== r.socket).map((r, i) => [r.name, r.socket, local[i].socket]),
);

function fmt(label, cells) {
  console.log('\n== ' + label);
  console.log('kind'.padEnd(14) + 'clear'.padStart(7) + 'padded'.padStart(8) + 'socket'.padStart(8));
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const c = cells[i];
    console.log(r.name.padEnd(14) + String(r.clear).padStart(7) + String(c.padded).padStart(8) + String(c.socket).padStart(8));
  }
}

fmt('shipped ladder, measured through sealedSend', rows.map((r) => ({ padded: r.padded, socket: r.socket })));
fmt('old 512 floor', ladder(rows, [512, 2048, 8192]));
fmt('candidate A: 128/256/512/2048/8192', ladder(rows, [128, 256, 512, 2048, 8192]));
fmt('candidate B: one 512 rung for the short kinds too', ladder(rows, [512, 2048, 8192]));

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
  for (const [size, names] of classesOf(cells)) console.log(String(size).padStart(7) + '  ' + names.join(', '));
}

showClasses('the shipped ladder', rows.map((r) => ({ padded: r.padded })));
showClasses('the old 512 floor', ladder(rows, [512, 2048, 8192]));

// ---- where a chat line crosses the smallest rung ---------------------
//
// A short/long split that lands inside ordinary conversation is the whole cost
// of the 128 floor, so the crossing is measured, not guessed: the largest chat
// text that still leaves at 128 and the smallest that leaves at 512.
let lastShort = 0;
let firstLong = 0;
for (let n = 1; n <= 200; n++) {
  const bytes = Buffer.byteLength(JSON.stringify({ k: 'chat', n: 'alpha', x: 'a'.repeat(n), ts: NOW, p: '' }), 'utf8');
  if (bytes <= 128) lastShort = n;
  else if (!firstLong) firstLong = n;
}
console.log('\na chat line stays on the 128 rung up to ' + lastShort + ' characters of text');
console.log('and leaves on 512 at ' + firstLong + ' characters');

// ---- what buying the split back would cost ---------------------------
//
// The cheapest way to undo the split is a bigger floor: one rung that holds a
// hand raise and a long kind together. Every kind fits a floor F when its
// plaintext plus the filler key fits, so the floor a merge needs is a number,
// and the price is the chat line the acceptance pins (a 40-character line under
// 400 bytes on the socket). Both are printed per candidate floor.
const chat40 = { k: 'chat', n: 'alpha', x: 'a'.repeat(40), ts: NOW };
console.log('\nfloor   chat40 plain   chat40 socket   widest kind that joins a hand raise');
for (const floor of [128, 144, 160, 176, 192, 208, 224, 256]) {
  const c = ladder([{ name: 'chat 40', obj: chat40 }], [floor, 512, 2048, 8192])[0];
  const joined = rows
    .filter((r) => ladder([r], [floor, 512, 2048, 8192])[0].padded === floor)
    .sort((a, b) => b.clear - a.clear)[0];
  console.log(
    String(floor).padStart(5) +
      String(c.padded).padStart(14) +
      String(c.socket).padStart(16) +
      '   ' +
      (joined ? joined.name + ' (' + joined.clear + ' B clear)' : '-'),
  );
}

// ---- the pos frame: the data channel, and nothing else ---------------
const pos = measure(POS);
console.log(
  '\npos frame: ' + pos.clear + ' B clear, ' + pos.padded + ' B on its own rung; ' +
    'it rides the data channel and never reaches the relay (pos-channel-test.mjs)',
);
