/* A page that followed a step can still hand a cold joiner the whole proof.
 *
 * Issue #176, part 1 landed the provenance frame: a `claim` carries the links
 * from the seed, and a cold page walks them from the fingerprint the room id
 * names. That closed the direct case -- the page that ISSUED the step sends the
 * chain it holds. It did not close the relay case, and this file is about the
 * relay case.
 *
 * A page that already holds step k and adopts step k+1 gets a chain cut at its
 * own step (`claimProof` answers `links.slice(at)`), so what it holds afterwards
 * starts at k and not at the seed. When that page announces, the frame it sends
 * starts at k too. A cold joiner that receives it has no seed to anchor on, so
 * `chainWalk` refuses it and the joiner stays at n = -1 -- the issue's symptom,
 * one hop further out. The room converges only while a page that still holds
 * the seed is in it; once the issuer has gone, nobody can onboard anybody.
 *
 * The whole run was verified by the walk before it was adopted, so keeping the
 * links below the held step is strictly more provenance and no new trust.
 *
 * What is proved here, against the real modules and a real Ed25519 signer:
 *
 *   1. A cold page adopts a delegated step (the shape part 1 fixed).
 *   2. The same page following one step further keeps the chain from the seed.
 *   3. A second cold joiner adopts what that page announces, with the issuer
 *      gone from the room -- the relay case.
 *   4. The announced relay frame is measured against the relay bound.
 *   5. A relay that invents a link below the seed is still refused.
 *   6. An unrooted room still has no anchor (part 2, untouched).
 *
 *   node client/tools/claim-chain-test.mjs
 */
'use strict';

import { createHash, generateKeyPairSync, sign as nodeSign, verify as nodeVerify } from 'node:crypto';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';
import { PAD_BUCKETS, ladderOf, sealedLen } from './pad-kinds.mjs';

const gate = client.gate;
const sealed = client.sealed;
const chain = client.claimchain;

// ---------------------------------------------------------------- identities
//
// Real Ed25519 over the encoding the identity module uses: `id` and `sig` are
// base64, and the message arrives as base64 of the signed bytes.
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
  const raw = Buffer.from(String(pub), 'base64');
  const digest = createHash('sha256').update(raw).digest();
  let bits = '';
  for (const byte of digest) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < 100; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return (
    out.slice(0, 4) + '-' + out.slice(4, 8) + '-' + out.slice(8, 12) + '-' + out.slice(12, 16) + '-' + out.slice(16, 20)
  );
}

globalThis.stanzePQ = Object.assign({}, globalThis.stanzePQ, {
  idfp: (json) => JSON.stringify({ fp: fpOf(JSON.parse(json).id) }),
  idverify: (json) => {
    const { id, msg, sig } = JSON.parse(json);
    const priv = keys.get(id);
    try {
      const ok = !!priv && nodeVerify(null, Buffer.from(msg, 'base64'), priv, Buffer.from(sig, 'base64'));
      return JSON.stringify({ ok });
    } catch {
      return JSON.stringify({ ok: false });
    }
  },
});

function signWith(pub, text) {
  return nodeSign(null, Buffer.from(text, 'utf8'), keys.get(pub)).toString('base64');
}

// ------------------------------------------------------------- the room
const ROOT_PUB = mkid();
const ROOT_FP = fpOf(ROOT_PUB);
const ROOT_ROOM = ROOT_FP + '-room';

const SELF = '111111111111';
const ROOT = '222222222222';
const ADMIN = '333333333333';
const OTHER = '444444444444';
const THIRD = '555555555555';

useState();

function coldPage(self = SELF) {
  state.peers.clear();
  state.room = ROOT_ROOM;
  state.root = '';
  state.self = self;
  state.name = 'alpha';
  state.admins.clear();
  state.auth = { n: -1, admins: [], by: '', sig: '' };
  state.leaving = false;
  state.idKey = null;
  chain.claimSet(null);
}

function proved(id) {
  const peer = pair(id);
  peer.pass = { id: 'pass-' + id, mine: 'mine', peerOk: true, finished: true, done: true };
  peer.proven = true;
  peer.fp = id === ROOT ? ROOT_FP : '';
  return peer;
}

const textOf = (link) => chain.stepText(ROOT_ROOM, ROOT_FP, link);

function linkFor(n, admins, fps, byPub, byId) {
  const link = { n, admins, fps, by: byId, sig: '', pub: byPub };
  link.sig = signWith(byPub, textOf(link));
  return link;
}

// A room with a delegated admin: the root seeds it, hands step 1 over, and the
// delegated admin issues steps 2 and 3 itself.
const ADMIN_PUB = mkid();
const ADMIN_FP = fpOf(ADMIN_PUB);

function roomChain() {
  const seed = linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT);
  const one = linkFor(1, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ROOT_PUB, ROOT);
  const two = linkFor(2, [ROOT, ADMIN, OTHER], [ROOT_FP, ADMIN_FP, ''], ADMIN_PUB, ADMIN);
  const three = linkFor(3, [ROOT, ADMIN, OTHER, THIRD], [ROOT_FP, ADMIN_FP, '', ''], ADMIN_PUB, ADMIN);
  return { seed, one, two, three };
}

function frameOf(top, links, extra = {}) {
  return Object.assign(
    { k: 'claim', n: top.n, admins: top.admins, by: top.by, sig: top.sig, cn: top.n, ci: 0, ct: 1, c: links },
    extra,
  );
}

function adopt(peer, obj) {
  deliver(peer.id, (peer.seqIn || 0) + 1, obj);
  peer.seqIn = (peer.seqIn || 0) + 1;
  return state.auth;
}

// ------------------------------------------- 1. a cold page takes a delegated step
{
  coldPage();
  const { two } = roomChain();
  const all = [roomChain().seed, roomChain().one, two];
  adopt(proved(OTHER), frameOf(two, all));
  check('a cold page adopts a delegated step', state.auth.n === 2, state.auth);
  check('and holds the whole run it walked', chain.claimHeld().length === 3, chain.claimHeld());
}

// ------------------------------- 2. following a step keeps the run from the seed
//
// This is the relay case. The page holds step 2 and takes step 3 from an admin
// of the room. What it holds afterwards must still reach the seed: it is the
// only page left that can onboard anybody.
{
  coldPage();
  const { seed, one, two, three } = roomChain();
  adopt(proved(OTHER), frameOf(two, [seed, one, two]));
  check('the follower starts from a delegated step', state.auth.n === 2, state.auth.n);

  adopt(proved(ADMIN), frameOf(three, [seed, one, two, three]));
  check('the follower takes the next step', state.auth.n === 3, state.auth.n);

  const held = chain.claimHeld();
  check(
    'and the run it holds still starts at the seed, so it can be relayed',
    held.length === 4 && held[0].n === 0,
    { links: held.length, first: held.length ? held[0].n : null },
  );

  // ------------------------------------- 3. a second cold joiner, issuer gone
  //
  // Only the follower is left: the root's page and the delegated admin's page
  // are gone, so nothing that holds the seed except the follower can answer.
  const frames = [];
  const keep = globalThis.stanzePQ.seal;
  globalThis.stanzePQ.seal = (json) => {
    try {
      frames.push(JSON.parse(new TextDecoder().decode(sealed.b64d(JSON.parse(json).pt))));
    } catch {
      // Not one of ours.
    }
    return keep(json);
  };
  gate.announceClaim(proved(THIRD));
  globalThis.stanzePQ.seal = keep;

  const claims = frames.filter((f) => f && f.k === 'claim');
  check('the follower announces a claim frame', claims.length >= 1, claims.length);
  check(
    'the frame carries the run from the seed',
    !!claims[0] && Array.isArray(claims[0].c) && claims[0].c[0].n === 0,
    claims[0] && Array.isArray(claims[0].c) ? { first: claims[0].c[0].n, links: claims[0].c.length } : null,
  );

  // The newcomer, and only the follower's own frames.
  const joiner = (() => {
    const saved = chain.claimHeld();
    return saved;
  })();
  coldPage();
  check('the joiner starts with nothing', state.auth.n === -1, state.auth.n);
  const relay = proved(THIRD);
  // Re-send the captured frames from the one page that still holds the room:
  // the harness delivery is per pair, so this is the same plaintext.
  claims.forEach((frame) => adopt(relay, frame));
  check('a second cold joiner adopts the relayed run', state.auth.n === 3, {
    got: state.auth.n,
    want: 3,
  });
  check(
    'and onboards the same roster',
    state.auth.admins.join(',') === [ROOT, ADMIN, OTHER, THIRD].join(','),
    state.auth.admins,
  );

  // ---------------------------------------- 4. the relay frame and the bound
  //
  // Measured on the widest frame this shape produces: the whole run, priced on
  // the shipped ladder, sealed and base64'd, against the relay's own bound. One
  // ladder and one seal arithmetic, both imported: a second copy of either is
  // what this test used to be.
  const widest = claims.reduce((big, frame) => {
    const blob = sealedLen(ladderOf(frame, PAD_BUCKETS).padded);
    return Math.max(big, blob);
  }, 0);
  check('the relay frame stays inside the relay bound', widest <= gate.ENC_MAX, {
    widest,
    bound: gate.ENC_MAX,
  });
  void joiner;
}

// ------------------------- 5. a link invented below the seed is still refused
{
  coldPage();
  const { seed, one, two } = roomChain();
  // A link the walk never vouched for, prepended below the real seed: the
  // receiver must anchor on n = 0 and nothing else.
  const fake = Object.assign({}, seed, { n: -0 });
  const forged = linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT);
  const run = [Object.assign({}, forged, { sig: seed.sig }), seed, one, two];
  adopt(proved(OTHER), frameOf(two, run));
  check('a run with two seeds is refused', state.auth.n === -1, state.auth.n);
  void fake;
}

// ------------------------------------------- 6. part 2 is still not claimed
{
  coldPage();
  state.room = 'typed-room';
  const seed = linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT);
  adopt(proved(OTHER), frameOf(seed, [seed]));
  check('an unrooted room still has no anchor (part 2)', state.auth.n === -1, state.auth.n);
}

// --------------------------- 7. the slice arithmetic, measured, and the cut
//
// The two comments on SLICE_BYTES/CHAIN_SLICES say a widest legal link is 2885
// bytes, that a slice holds four of them and that 128 such links are exactly 32
// slices -- not the "five links, room to spare" they used to claim. Those are
// measurements of this code and not of a note, so they are asserted here: if a
// link grows a field, the comment is wrong before this test is.
//
// The second half is the refusal. `claimSlices` used to stop at CHAIN_SLICES and
// answer what it had, which is a prefix of a run: unverifiable at every receiver
// and announced as a whole one. It answers nothing now, and the gate falls back
// to the step-alone frame.
{
  const poolIds = [];
  const poolFps = [];
  for (let i = 0; i < 61; i++) {
    poolIds.push((0x100000 + i).toString(16).padStart(12, '0'));
    poolFps.push(fpOf(mkid()));
  }
  // The widest link a real signer makes: 64 ids, 64 real 24-character
  // fingerprints, a real 88-character signature over a real 44-character key.
  const widestFor = (n) =>
    linkFor(
      n,
      [ROOT, ADMIN, (0x200000 + n).toString(16).padStart(12, '0'), ...poolIds],
      [ROOT_FP, ADMIN_FP, fpOf(mkid()), ...poolFps],
      ADMIN_PUB,
      ADMIN,
    );

  const one = widestFor(1);
  const linkBytes = JSON.stringify(one).length + 1;
  check('a 64-roster link with real fingerprints is legal', chain.linkOf(one) !== null, linkBytes);
  check('the widest legal link measures 2885 bytes', linkBytes === 2885, linkBytes);
  check(
    'so one slice holds four of them and not five',
    Math.floor(chain.SLICE_BYTES / linkBytes) === 4,
    { sliceBytes: chain.SLICE_BYTES, linkBytes, exact: chain.SLICE_BYTES / linkBytes },
  );

  const run = [];
  for (let n = 0; n < chain.CHAIN_STEPS; n++) run.push(widestFor(n));
  const slices = chain.claimSlices(run);
  check(
    '128 widest links are exactly CHAIN_SLICES slices, with no room to spare',
    slices.length === chain.CHAIN_SLICES && chain.CHAIN_STEPS / 4 === chain.CHAIN_SLICES,
    { slices: slices.length, cap: chain.CHAIN_SLICES },
  );
  check(
    'and every link of that run is carried',
    slices.reduce((n, slice) => n + slice.length, 0) === chain.CHAIN_STEPS,
    slices.map((slice) => slice.length),
  );
  check(
    'and every slice it emits is inside its own cut',
    slices.every((slice) => slice.length <= chain.CHAIN_SLICE && chain.sliceText(slice) <= chain.SLICE_BYTES),
    { maxLinks: Math.max(...slices.map((s) => s.length)), maxBytes: Math.max(...slices.map(chain.sliceText)) },
  );

  // At a two-admin step the link is 323 bytes, so CHAIN_SLICE is what bites.
  const twoAdmin = [];
  for (let n = 0; n < chain.CHAIN_STEPS; n++) {
    twoAdmin.push(linkFor(n, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ADMIN_PUB, ADMIN));
  }
  const twoSlices = chain.claimSlices(twoAdmin);
  check(
    'a two-admin run is cut by the link cap, four slices of 32',
    twoSlices.length === 4 && twoSlices.every((slice) => slice.length === chain.CHAIN_SLICE),
    { slices: twoSlices.length, links: twoSlices.map((s) => s.length) },
  );

  // One step past the longest chain a room may have: a 33rd slice, which the
  // cap can not give. The answer must be nothing, not the first 32 slices.
  const over = run.concat([widestFor(chain.CHAIN_STEPS)]);
  check(
    'a run that would need a 33rd slice is refused and not truncated',
    chain.claimSlices(over).length === 0,
    { links: over.length, cap: chain.CHAIN_SLICES },
  );

  // And through the gate: the refusal is the step-alone frame, never a short
  // run announced with a top no receiver can reach.
  coldPage();
  const top = over[over.length - 1];
  state.auth = { n: top.n, admins: top.admins.slice(), by: top.by, sig: top.sig };
  chain.claimSet(over);
  const frames = [];
  const keep = globalThis.stanzePQ.seal;
  globalThis.stanzePQ.seal = (json) => {
    try {
      frames.push(JSON.parse(new TextDecoder().decode(sealed.b64d(JSON.parse(json).pt))));
    } catch {
      // Not one of ours.
    }
    return keep(json);
  };
  gate.announceClaim(proved(OTHER));
  globalThis.stanzePQ.seal = keep;
  const claims = frames.filter((f) => f && f.k === 'claim');
  check(
    'a chain the cut can not fit travels as the step alone, with no slice at all',
    claims.length === 1 && claims[0].c === undefined && claims[0].n === top.n,
    claims.map((f) => ({ n: f.n, c: f.c === undefined ? null : f.c.length, ct: f.ct })),
  );
  chain.claimSet(null);
}

report();
