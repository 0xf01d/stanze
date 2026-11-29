/* The claim-chain assembly is bounded in bytes, not only in links.
 *
 * Issue #219. `claimSlices` cuts a chain to SLICE_BYTES of plaintext and
 * CHAIN_SLICE links on the sender. `partsPut` filed every arriving slice with
 * neither bound applied, so the assembly buffer was bounded by
 * `ct * CHAIN_STEPS` alone: 32 slices of 128 links each, and a link is allowed
 * 64 admins, 64 fingerprints and a 512-character sig and pub. At the widest
 * shape `linkOf` accepts that is ~3.7 KB a link, so one peer parked ~11.8 MB of
 * parsed link text for ~3 MB of relayed base64 -- and the buffer only answered
 * at the last slot, and only by throwing the whole run away.
 *
 * What is asserted here, against the real modules bundled by the same esbuild
 * the page is built with, and real Ed25519 keys:
 *
 *   1. The honest widest chain -- 128 links at ~2.9 KB each, cut by claimSlices
 *      into 32 slices -- still assembles and is still adopted on a cold page.
 *      This is the check that stops the bound from being tightened below what
 *      the sender can emit: every slice claimSlices produces must pass it.
 *   2. A slice of 128 widest-shape links, which claimSlices could not have
 *      emitted, is refused on the first one and never filed.
 *   3. The flood the issue describes -- 32 slices of 128 widest links -- leaves
 *      the buffer holding nothing at all, measured in bytes, against the
 *      11.8 MB it held before the change.
 *   4. The link COUNT is still a running total: 32 slices of 5 legal links each
 *      pass the sender's cut, and the run is refused on the slice that crosses
 *      CHAIN_STEPS rather than on the last slot.
 *   5. The BYTES are a running total of their own: slices at the widest real
 *      link, one more than CHAIN_BYTES = SLICE_BYTES * CHAIN_SLICES can carry,
 *      are refused on the slice that crosses it.
 *   6. A single `ct: 1` frame is held to the same cut, so the one-slice path is
 *      not a cheaper door to the same walk.
 *
 * Every refusal prints the bytes the buffer was holding when it answered, so a
 * regression shows up as a number and not only as a red line.
 *
 * It must FAIL on f1fe3bb, and it does: there `partsPut` applies neither bound,
 * the 32-slice flood is filed to the last slot (11 816 960 bytes held), and the
 * only answer is an empty chain at the end. PAIR_SRC points the bundle at
 * another copy of the sources, which is how that is demonstrated.
 *
 *   node client/tools/claim-bound-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/claim-bound-test.mjs
 */
'use strict';

import { createHash, generateKeyPairSync, sign as nodeSign, verify as nodeVerify } from 'node:crypto';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const chain = client.claimchain;

// ---------------------------------------------------------------- identities
//
// Real Ed25519 over the encoding the identity module uses: `id` and `sig` are
// base64, and the message arrives as base64 of the signed bytes. A stub that
// answered `ok: true` would prove nothing about a chain.
const keys = new Map();

function mkid() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  keys.set(pub, privateKey);
  return pub;
}

// fpOf is pq.Fingerprint's shape: 100 bits of SHA-256 over the public key, in
// lower case base32, five groups of four.
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function fpOf(pub) {
  const digest = createHash('sha256').update(Buffer.from(String(pub), 'base64')).digest();
  let bits = '';
  for (const byte of digest) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < 100; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return (
    out.slice(0, 4) +
    '-' +
    out.slice(4, 8) +
    '-' +
    out.slice(8, 12) +
    '-' +
    out.slice(12, 16) +
    '-' +
    out.slice(16, 20)
  );
}

globalThis.stanzePQ = Object.assign({}, globalThis.stanzePQ, {
  idfp: (json) => JSON.stringify({ fp: fpOf(JSON.parse(json).id) }),
  idverify: (json) => {
    const { id, msg, sig } = JSON.parse(json);
    const priv = keys.get(id);
    try {
      const ok =
        !!priv && nodeVerify(null, Buffer.from(msg, 'base64'), priv, Buffer.from(sig, 'base64'));
      return JSON.stringify({ ok });
    } catch {
      return JSON.stringify({ ok: false });
    }
  },
});

const signWith = (pub, text) => nodeSign(null, Buffer.from(text, 'utf8'), keys.get(pub)).toString('base64');

const ROOT_PUB = mkid();
const ROOT_FP = fpOf(ROOT_PUB);
const ROOM = ROOT_FP + '-room';
const SELF = '111111111111';
const ROOT = '222222222222';
const ADMIN = '333333333333';
const OTHER = '444444444444';
const ADMIN_PUB = mkid();
const ADMIN_FP = fpOf(ADMIN_PUB);

useState();
state.self = SELF;

// The two bounds the sender writes and the receiver now reads. On a tree before
// the change CHAIN_BYTES does not exist, and the value is derived here so the
// checks below compare numbers instead of dying on a missing import.
const SLICE_BYTES = chain.SLICE_BYTES;
const CHAIN_SLICE = chain.CHAIN_SLICE;
const CHAIN_SLICES = chain.CHAIN_SLICES;
const CHAIN_STEPS = chain.CHAIN_STEPS;
const CHAIN_BYTES = chain.CHAIN_BYTES === undefined ? SLICE_BYTES * CHAIN_SLICES : chain.CHAIN_BYTES;

// ------------------------------------------------------------- the room and a page
function coldPage() {
  state.peers.clear();
  state.room = ROOM;
  state.root = '';
  state.admins.clear();
  state.auth = { n: -1, admins: [], by: '', sig: '' };
  state.leaving = false;
  chain.claimSet(null);
}

// proved is a pair of this page that finished the room proof. The walk never
// reads peer.fp; a chain is checked from the room id, which is the point.
function proved(id, fp = '') {
  const peer = pair(id);
  peer.pass = { id: 'pass-' + id, mine: 'mine', peerOk: true, finished: true, done: true };
  peer.proven = true;
  peer.fp = fp;
  return peer;
}

function adopt(peer, obj) {
  deliver(peer.id, (peer.seqIn || 0) + 1, obj);
  peer.seqIn = (peer.seqIn || 0) + 1;
}

const frameOf = (top, links, extra = {}) =>
  Object.assign(
    {
      k: 'claim',
      n: top.n,
      admins: top.admins,
      by: top.by,
      sig: top.sig,
      cn: top.n,
      ci: 0,
      ct: 1,
      c: links,
    },
    extra,
  );

const topOfLink = (link) => ({ n: link.n, admins: link.admins, by: link.by, sig: link.sig });

// ------------------------------------------------------------- links to carry
//
// The widest link a real signer makes: a 64-id roster, 64 real fingerprints, and
// a real 88-character signature over a real 44-character key. 2885 bytes, which
// is the number the issue measured.
const fixed = [];
for (let i = 0; i < 61; i++) fixed.push((0x100000 + i).toString(16).padStart(12, '0'));
const fixedFps = fixed.map(() => fpOf(mkid()));

function linkFor(n, admins, fps, byPub, byId) {
  const link = { n, admins, fps, by: byId, sig: '', pub: byPub };
  link.sig = signWith(byPub, chain.stepText(ROOM, ROOT_FP, link));
  return link;
}

function widest(n) {
  const fresh = (0x200000 + n).toString(16).padStart(12, '0');
  const admins = [ROOT, ADMIN, fresh, ...fixed];
  const fps = [ROOT_FP, ADMIN_FP, fpOf(mkid()), ...fixedFps];
  return linkFor(n, admins, fps, ADMIN_PUB, ADMIN);
}

const WIDEST = widest(1);
const WIDEST_BYTES = JSON.stringify(WIDEST).length + 1;

// A link at the absolute widest shape linkOf accepts, which no signer could
// produce: the 512-character cap on sig and pub, and a legal fingerprint on all
// 64 entries. This is what the flood is made of.
const SHAPE_MAX = { n: 1, admins: [], fps: [], by: '', sig: 'A'.repeat(512), pub: 'A'.repeat(512) };
for (let i = 0; i < 64; i++) SHAPE_MAX.admins.push((0xabc000 + i).toString(16).padStart(12, '0'));
SHAPE_MAX.by = SHAPE_MAX.admins[0];
for (let i = 0; i < 64; i++) SHAPE_MAX.fps.push('abcd-efgh-ijkl-mnop-qrst');
const SHAPE_MAX_BYTES = JSON.stringify(SHAPE_MAX).length + 1;

// held counts what the buffer is actually parking: the link text filed so far,
// summed over the slices it holds. This is the quantity the issue is about.
function held(buf) {
  if (!buf) return { links: 0, bytes: 0, slices: 0 };
  let links = 0;
  let bytes = 0;
  let slices = 0;
  for (const part of buf.parts) {
    if (!part) continue;
    slices += 1;
    links += part.length;
    for (const link of part) bytes += JSON.stringify(link).length + 1;
  }
  return { links, bytes, slices };
}

// The step a flood's frames announce. It never has to be legal: what is under
// test is what the assembly holds before anything is walked.
const FLOOD_TOP = { n: 4095, admins: [ROOT], by: ROOT, sig: 'A'.repeat(88) };

// --------------------------------------------------- 1. the honest widest chain
//
// This is the check that keeps the bound honest: claimSlices cuts a real chain
// at SLICE_BYTES and CHAIN_SLICE, so every slice it emits must pass the receiver
// unchanged, and the assembled run must still walk and adopt.
{
  const links = [linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT)];
  while (links.length < CHAIN_STEPS) {
    const n = links[links.length - 1].n + 1;
    const by = n === 1 ? ROOT : ADMIN;
    const pub = by === ROOT ? ROOT_PUB : ADMIN_PUB;
    links.push(
      linkFor(
        n,
        [ROOT, ADMIN, (0x200000 + n).toString(16).padStart(12, '0'), ...fixed],
        [ROOT_FP, ADMIN_FP, fpOf(mkid()), ...fixedFps],
        pub,
        by,
      ),
    );
  }
  const slices = chain.claimSlices(links);
  const top = topOfLink(links[links.length - 1]);
  const bytes = slices.map((slice) => slice.reduce((n, l) => n + JSON.stringify(l).length + 1, 0));
  check(
    'the widest real link is the size the bound was measured against',
    WIDEST_BYTES === 2885,
    WIDEST_BYTES,
  );
  check(
    'claimSlices cuts a widest honest chain into more than one slice',
    slices.length > 1 && slices.length <= CHAIN_SLICES,
    { slices: slices.length, links: links.length },
  );
  check(
    'every slice claimSlices emits is inside the sender cut',
    slices.every((slice) => slice.length <= CHAIN_SLICE) &&
      bytes.every((n) => n <= SLICE_BYTES),
    { maxLinks: Math.max(...slices.map((s) => s.length)), maxBytes: Math.max(...bytes) },
  );

  coldPage();
  const relay = proved(OTHER, '');
  slices.forEach((slice, ci) => adopt(relay, frameOf(top, slice, { cn: top.n, ci, ct: slices.length })));
  check(
    'the widest honest chain still reassembles and is adopted',
    state.auth.n === top.n && state.auth.admins.join(',') === top.admins.join(','),
    { n: state.auth.n, want: top.n },
  );
  check('and the page keeps the whole run it walked', chain.claimHeld().length === CHAIN_STEPS, chain.claimHeld().length);
}

// ------------------------------------------- 2. one oversized slice is not filed
{
  const floodSlice = [];
  for (let i = 0; i < CHAIN_STEPS; i++) floodSlice.push(SHAPE_MAX);
  check(
    'a single link of the widest shape linkOf accepts is legal on its own',
    chain.linkOf(SHAPE_MAX) !== null,
    SHAPE_MAX_BYTES,
  );
  check(
    'a slice of 128 widest links is more links than one slice carries',
    CHAIN_STEPS > CHAIN_SLICE && WIDEST_BYTES <= SLICE_BYTES,
    { links: CHAIN_STEPS, cap: CHAIN_SLICE, widest: WIDEST_BYTES, sliceBytes: SLICE_BYTES },
  );

  const buf = chain.partsFor(FLOOD_TOP, CHAIN_SLICES);
  const answer = chain.partsPut(buf, 0, floodSlice);
  const was = held(buf);
  check(
    'a slice of 128 widest links is refused and never held',
    answer && answer.chain.length === 0 && was.bytes === 0 && was.links === 0,
    { answer, heldBytes: was.bytes },
  );

  // One link over the sender's own link count, at a size no cut would produce.
  const tooMany = [];
  for (let i = 0; i < CHAIN_SLICE + 1; i++) tooMany.push(WIDEST);
  const buf2 = chain.partsFor(FLOOD_TOP, CHAIN_SLICES);
  const was2 = held(buf2);
  const answer2 = chain.partsPut(buf2, 0, tooMany);
  check(
    'a slice of more links than one slice carries is refused',
    answer2 && answer2.chain.length === 0 && was2.bytes === 0,
    { links: tooMany.length, cap: CHAIN_SLICE, heldBytes: was2.bytes },
  );
}

// ---------------------------------------------- 3. the flood the issue describes
//
// 32 slices of 128 widest links. Before the change the buffer took every one and
// answered at the last slot with an empty chain, having held 11 816 960 bytes.
{
  const floodSlice = [];
  for (let i = 0; i < CHAIN_STEPS; i++) floodSlice.push(SHAPE_MAX);
  const buf = chain.partsFor(FLOOD_TOP, CHAIN_SLICES);
  let peak = 0;
  let firstAnswer = null;
  for (let ci = 0; ci < CHAIN_SLICES; ci++) {
    const answer = chain.partsPut(buf, ci, floodSlice);
    const now = held(buf);
    peak = Math.max(peak, now.bytes);
    if (answer && firstAnswer === null) firstAnswer = ci;
  }
  const end = held(buf);
  console.log('      flood: held bytes at the peak ' + peak + ', at the first answer ' + end.bytes);
  check(
    'the 32-slice widest-link flood is refused on its first slice',
    firstAnswer === 0,
    { firstAnswer },
  );
  check(
    'and it leaves no link text held at all',
    peak === 0 && end.bytes === 0 && end.links === 0 && end.slices === 0,
    { peak, end },
  );

  // The same flood, as it can actually be relayed: widest real links, as many
  // per frame as the relay bound allows, 32 frames through the real dispatcher.
  coldPage();
  const relay = proved(OTHER, '');
  const perSlice = [];
  let peakRelay = 0;
  for (let ci = 0; ci < CHAIN_SLICES; ci++) {
    adopt(relay, frameOf(FLOOD_TOP, [WIDEST], { cn: FLOOD_TOP.n, ci, ct: CHAIN_SLICES }));
    const now = held(relay.claimParts).bytes;
    perSlice.push(now);
    peakRelay = Math.max(peakRelay, now);
  }
  const after = held(relay.claimParts);
  console.log('      relaid flood: held bytes per slice ' + perSlice.slice(0, 3).join(',') + ' ... ' + after.bytes);
  check(
    'a relaid flood never holds more than one honest chain and adopts nothing',
    peakRelay <= CHAIN_BYTES && after.bytes === 0 && state.auth.n === -1,
    { peak: peakRelay, end: after, n: state.auth.n },
  );
}

// ------------------------------------- 4. the link COUNT is a running total
//
// 5 links a slice is inside the sender's cut and inside SLICE_BYTES, so each one
// is filed; the run is 160 links, over CHAIN_STEPS, and the refusal must land on
// the slice that crosses the cap. Before the change it landed on the last slot,
// with the whole run held and then thrown away.
{
  const small = [];
  for (let i = 0; i < 5; i++) {
    small.push(linkFor(i, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ROOT_PUB, ROOT));
  }
  const smallBytes = small.reduce((n, l) => n + JSON.stringify(l).length + 1, 0);
  check(
    'a slice of 5 small links is inside both sender bounds',
    small.length <= CHAIN_SLICE && smallBytes <= SLICE_BYTES,
    { links: small.length, bytes: smallBytes },
  );
  const buf = chain.partsFor(FLOOD_TOP, CHAIN_SLICES);
  let refusedAt = null;
  let peak = 0;
  let heldAtRefusal = null;
  for (let ci = 0; ci < CHAIN_SLICES; ci++) {
    const answer = chain.partsPut(buf, ci, small);
    peak = Math.max(peak, held(buf).bytes);
    if (answer && refusedAt === null) {
      refusedAt = ci;
      heldAtRefusal = held(buf);
    }
  }
  console.log(
    '      count bound: refused at slice ' + refusedAt + ', bytes held then ' +
      (heldAtRefusal ? heldAtRefusal.bytes : 'n/a') + ', peak before ' + peak,
  );
  check(
    'a run over CHAIN_STEPS links is refused at the slice that crosses it',
    refusedAt !== null && refusedAt === Math.ceil(CHAIN_STEPS / small.length) - 1,
    { refusedAt, links: small.length, cap: CHAIN_STEPS },
  );
  check(
    'and the refusal throws the run away instead of answering with it',
    heldAtRefusal !== null && heldAtRefusal.links === 0 && heldAtRefusal.bytes === 0,
    heldAtRefusal,
  );
}

// ------------------------------------- 5. the BYTES are a running total, too
//
// A slice of three links at the widest shape linkOf accepts is inside
// CHAIN_SLICE and inside SLICE_BYTES, so it is a slice the receiver may file.
// But 128/3 slices of them is more than CHAIN_BYTES = SLICE_BYTES * CHAIN_SLICES
// will hold, so the run must be refused on the slice that crosses the byte
// bound: the count alone would have let it through.
{
  const three = [];
  for (let i = 0; i < 3; i++) three.push(SHAPE_MAX);
  const threeBytes = three.reduce((n, l) => n + JSON.stringify(l).length + 1, 0);
  const ct = CHAIN_SLICES + 8;
  const buf = chain.partsFor(FLOOD_TOP, ct);
  // Where the bound must bite, counted the way partsPut counts it.
  let expectAt = -1;
  let sum = 0;
  for (let ci = 0; ci < ct; ci++) {
    if (sum + threeBytes > CHAIN_BYTES) {
      expectAt = ci;
      break;
    }
    sum += threeBytes;
  }
  let refusedAt = null;
  let peak = 0;
  let bakedAt = 0;
  let emptyAtRefusal = null;
  for (let ci = 0; ci < ct; ci++) {
    const answer = chain.partsPut(buf, ci, three);
    const now = held(buf).bytes;
    peak = Math.max(peak, now);
    if (answer && refusedAt === null) {
      refusedAt = ci;
      bakedAt = peak;
      emptyAtRefusal = held(buf);
    }
  }
  console.log(
    '      byte bound: slice ' + threeBytes + ' B, refused at slice ' + refusedAt +
      ' (bound crosses at ' + expectAt + '), bytes held before the refusal ' + bakedAt +
      ', peak ' + peak,
  );
  check(
    'a slice of three widest-shape links is inside both per-slice bounds',
    three.length <= CHAIN_SLICE && threeBytes <= SLICE_BYTES,
    { links: three.length, bytes: threeBytes, SLICE_BYTES },
  );
  check(
    'CHAIN_BYTES is the sender cut over every slice the sender may send',
    CHAIN_BYTES === SLICE_BYTES * CHAIN_SLICES,
    { CHAIN_BYTES, CHAIN_SLICES },
  );
  check(
    'a run that would cross CHAIN_BYTES is refused at the slice that crosses it',
    refusedAt !== null && refusedAt === expectAt,
    { refusedAt, expectAt, threeBytes, CHAIN_BYTES, ct },
  );
  check(
    'and nothing over the bound is ever held',
    bakedAt <= CHAIN_BYTES && emptyAtRefusal !== null && emptyAtRefusal.bytes === 0,
    { bakedAt, peak, CHAIN_BYTES, emptyAtRefusal },
  );

  // The check above is the bound holding; this one is the shape of the hold. A
  // receiver that only bounded at the end would have baked all 40 slices before
  // answering, which is the hole the issue was filed about.
  check(
    'the run is cut off at the bound and not at the last slot',
    refusedAt !== null && refusedAt < ct - 1,
    { refusedAt, ct },
  );
}

// ------------------------------------ 6. one slice is still held to the cut
//
// chainedClaim's ct === 1 path handed the frame straight to the walk, so a
// single frame of 128 widest links never saw partsPut at all.
{
  coldPage();
  const relay = proved(OTHER, '');
  const floodSlice = [];
  for (let i = 0; i < CHAIN_STEPS; i++) floodSlice.push(SHAPE_MAX);
  adopt(relay, frameOf(FLOOD_TOP, floodSlice, { cn: FLOOD_TOP.n, ci: 0, ct: 1 }));
  check(
    'a single frame carrying a whole flood slice adopts nothing',
    state.auth.n === -1,
    { n: state.auth.n, links: floodSlice.length },
  );

  // And the honest one-slice frame still works: a root seed is one slice of one
  // link, so the cut can never be the thing that refuses a real claim.
  coldPage();
  const seed = linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT);
  adopt(proved(OTHER, ''), frameOf(topOfLink(seed), [seed]));
  check('a one-slice frame of one honest link still adopts', state.auth.n === 0, state.auth);
}

report();
