/* The frame kinds the padding ladder is measured on, and the arithmetic that
 * prices one.
 *
 * Two files need the same population: `pad-measure.mjs` prints the table for a
 * reader, and `pad-record-test.mjs` asserts that the counts the comment on
 * PAD_BUCKETS states are the counts the ladder produces. A second copy of the
 * table would drift from the first and the assertion would then be about the
 * copy, so both import this one.
 *
 * The shapes are realistic rather than minimal: a candidate is a real SDP line,
 * a chat line carries a real sender name and timestamp, and a `state` frame
 * carries every flag this tree sets. A kind that is missing here is a kind whose
 * size nothing pins, so this map is where one is added.
 */
'use strict';

export const SEALED_OVERHEAD = 1 + 12 + 16;
// PAD_BUCKETS is the shipped ladder, `gate.ts` PAD_BUCKETS, in the one place a
// tool can reach it: the tests that price a frame before the page seals it use
// this rather than writing the ladder out again. `pad-record-test.mjs` proves
// the counts it produces against the real `padPayload`.
export const PAD_BUCKETS = [128, 512, 2048, 8192];

export const NOW = 1750000000000;
export const id = (n) => String(n).padStart(12, 'a');

export const KINDS = {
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
  'file offer': {
    k: 'file',
    a: 'offer',
    x: '0123456789abcdef',
    n: 'p.png',
    z: 4096,
    m: 'image/png',
  },
  'file accept': { k: 'file', a: 'accept', x: '0123456789abcdef' },
  'file cancel': { k: 'file', a: 'cancel', x: '0123456789abcdef' },
  st: { k: 'st', n: 'door', v: 1, c: 1 },
  evt: { k: 'evt', n: 'door', d: { n: 'a' } },
  'cand srflx': {
    k: 'cand',
    c: {
      candidate:
        'candidate:842163049 1 udp 1677729535 203.0.113.42 51234 typ srflx raddr 192.168.1.10 rport 54321 generation 0 ufrag abcd network-id 1',
      sdpMid: '0',
      sdpMLineIndex: 0,
    },
  },
  'cand host': {
    k: 'cand',
    c: {
      candidate: 'candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    },
  },
  'chat 20': { k: 'chat', n: 'alpha', x: 'a'.repeat(20), ts: NOW },
  'chat 40': { k: 'chat', n: 'alpha', x: 'a'.repeat(40), ts: NOW },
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
  'chat 71': { k: 'chat', n: 'alpha', x: 'a'.repeat(71), ts: NOW },
};

// A position frame as positions.ts builds it. It rides the pair's data channel
// and never reaches the relay; it is here so both files can say that with a
// number rather than a claim.
export const POS = { k: 'pos', x: 1234, y: 987, d: 1, a: 0, f: 0, n: 7 };

// socketOf is the socket length of a plaintext of `plain` bytes: sealed with the
// 29 fixed bytes, base64'd into {k:'app',q,b}, that text base64'd into
// {t:'enc',to,b}. It prices a candidate ladder without running it.
export function socketOf(plain) {
  const sealed = plain + SEALED_OVERHEAD;
  const b1 = Math.ceil(sealed / 3) * 4;
  const appText = JSON.stringify({ k: 'app', q: 1, b: 'A'.repeat(b1) });
  const b2 = Math.ceil(Buffer.byteLength(appText, 'utf8') / 3) * 4;
  return Buffer.byteLength(JSON.stringify({ t: 'enc', to: id(2), b: 'A'.repeat(b2) }), 'utf8');
}

// sealedLen is the length of one sealed blob in the base64 the wire carries it
// as: `padded` bytes of plaintext, plus the 29 fixed bytes, base64'd. It is the
// string `sealedFits` measures against ENC_MAX, so a test that asks whether a
// frame fits asks this and not a second copy of the arithmetic.
export function sealedLen(padded) {
  return Math.ceil((padded + SEALED_OVERHEAD) / 3) * 4;
}

// ladderOf is the bucket rule itself: the first rung at or above the padded
// plaintext, or a whole multiple of the biggest rung past it. It is the same
// arithmetic `padPayload` runs, kept here so a candidate ladder can be priced
// before anyone commits to it.
export function ladderOf(obj, buckets) {
  const last = buckets[buckets.length - 1];
  const bytes = Buffer.byteLength(JSON.stringify({ ...obj, p: '' }), 'utf8');
  let target = buckets.find((n) => n >= bytes);
  if (!target) target = Math.ceil(bytes / last) * last;
  const plain = Buffer.byteLength(
    JSON.stringify({ ...obj, p: 'A'.repeat(Math.max(0, target - bytes)) }),
    'utf8',
  );
  return { padded: plain, socket: socketOf(plain) };
}

// chatClear is the padded plaintext length of a chat line of `n` characters, so
// the callers that look for the boundary do not each spell the shape.
export function chatClear(n) {
  return Buffer.byteLength(
    JSON.stringify({ k: 'chat', n: 'alpha', x: 'a'.repeat(n), ts: NOW, p: '' }),
    'utf8',
  );
}
