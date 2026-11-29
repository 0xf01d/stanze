/* A cold joiner verifies a step a delegated admin issued, by walking the chain.
 *
 * Issue #176, shape 1. `sealedOnClaim` let a page that holds no step join the
 * chain only at a claim whose signer's fingerprint is the one the room id names
 * (`joinsChain`). The role is handed out by an admin, so a page that receives a
 * step signed by that admin adopts it, and the gap opens at the NEXT step: the
 * delegated admin signs it itself (`issueClaim`, from a second "give admin" or
 * from `resealOnLeave` after a removal). Every page already on the chain
 * follows it. A page that arrives afterwards holds nothing but the anchor, so it
 * could check no signature at all and stayed at n = -1 for the whole call — and
 * because isAdmin reads the list an adoption writes, every admin-gated frame was
 * dead on that page.
 *
 * The frame now carries its provenance: the steps from the seed to the top, cut
 * into slices that each stay under the relay's per-frame bound, and a page that
 * holds no step walks the signatures from the anchor the room id names to the
 * step on top of them. Nothing about the top is believed because of where it
 * arrived from.
 *
 * What is pinned here, against the real modules bundled by the same esbuild the
 * page is built with and a real Ed25519 signer:
 *
 *   1. A three-link chain — the root's seed, the root's handover to a delegated
 *      admin, and the step that delegated admin issued itself — is adopted by a
 *      cold page at the last step, with the roster the room has.
 *   2. The same step with no chain (the old frame) leaves that page at n = -1.
 *      That is the negative control: it is why the frame carries the run.
 *   3. A bad middle signature is refused, in three shapes.
 *   4. A chain whose first link is not the room's anchor is refused, and so is
 *      one that does not start at the seed: a page that can not walk to the
 *      anchor adopts nothing.
 *   5. An old page handed the bigger frame does not choke: its claim/2 arm reads
 *      the top, ignores the fields it does not know, and refuses cleanly.
 *   6. A page that can only vouch for the step itself announces the step and
 *      never a run that does not reach the seed, and the pages that hold the
 *      step below still follow it.
 *   7. A slice number that is not an index (NaN) is refused, not filed at a
 *      property no slot reads while its bytes are charged to the run.
 *   8. The frame's cost at 1, 3 and 6 links, measured through the real announce
 *      path and the real pad-and-seal arithmetic, against ENC_MAX.
 *   9. Shape 2 is NOT touched: a room id with no root in it still has no anchor.
 *
 *   node client/tools/claim-cold-test.mjs
 */
'use strict';

import { createHash, generateKeyPairSync, sign as nodeSign, verify as nodeVerify } from 'node:crypto';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';
import { sealedLen } from './pad-kinds.mjs';

const gate = client.gate;
const sealed = client.sealed;
const chain = client.claimchain;

// ---------------------------------------------------------------- identities
//
// The module's identity calls are the shipped contract, so they are stubbed
// with real Ed25519 over the same encoding: `id` and `sig` are base64, and the
// message arrives as base64 of the signed bytes.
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
  return out.slice(0, 4) + '-' + out.slice(4, 8) + '-' + out.slice(8, 12) + '-' + out.slice(12, 16) + '-' + out.slice(16, 20);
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
const ROOM = ROOT_FP + '-room';

const SELF = '111111111111';
const ROOT = '222222222222';
const ADMIN = '333333333333';
const OTHER = '444444444444';
const THIRD = '555555555555';

useState();

function coldPage(self = SELF) {
  state.peers.clear();
  state.room = ROOM;
  state.root = '';
  state.self = self;
  state.name = 'alpha';
  state.admins.clear();
  state.auth = { n: -1, admins: [], by: '', sig: '' };
  state.leaving = false;
  state.idKey = null;
  chain.claimSet(null);
}

// proved builds a pair that has proved the room. The identity key is a real
// key from this harness, so a signature the old claim/2 arm checks really
// verifies; peer.fp is the anchor for the page that made the room.
function proved(id, pub = '') {
  const peer = pair(id);
  peer.pass = { id: 'pass-' + id, mine: 'mine', peerOk: true, finished: true, done: true };
  peer.proven = true;
  peer.pub = { id: pub || 'peerkey-' + id, m: 'peer-m', sid: 'peer-sid' };
  peer.fp = id === ROOT ? ROOT_FP : '';
  return peer;
}

const textOf = (link) => chain.stepText(ROOM, ROOT_FP, link);

function linkFor(n, admins, fps, byPub, byId) {
  const link = { n, admins, fps, by: byId, sig: '', pub: byPub };
  link.sig = signWith(byPub, textOf(link));
  return link;
}

function frameOf(top, links, extra = {}) {
  return Object.assign(
    { k: 'claim', n: top.n, admins: top.admins, by: top.by, sig: top.sig, cn: top.n, ci: 0, ct: 1, c: links },
    extra,
  );
}

let seqIn = 0;

function adopt(peer, obj) {
  seqIn += 1;
  deliver(peer.id, (peer.seqIn || 0) + 1, obj);
  peer.seqIn = (peer.seqIn || 0) + 1;
  void seqIn;
  return state.auth;
}

// The delegated admin, and the room's three-link chain: the root seeds it, the
// root hands the role over, and the delegated admin issues the next step itself.
const ADMIN_PUB = mkid();
const ADMIN_FP = fpOf(ADMIN_PUB);

function roomChain() {
  const seed = linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT);
  const one = linkFor(1, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ROOT_PUB, ROOT);
  // The step the delegated admin signs on its own page. It names no key for
  // OTHER, which it did not know when it signed: an entry that endorses nobody.
  const two = linkFor(2, [ROOT, ADMIN, OTHER], [ROOT_FP, ADMIN_FP, ''], ADMIN_PUB, ADMIN);
  return { seed, one, two, links: [seed, one, two] };
}

// -------------------------- 1. a cold page adopts the delegated admin's step
{
  coldPage();
  const { seed, one, two } = roomChain();
  adopt(proved(OTHER), frameOf(two, [seed, one, two]));
  check(
    'a cold page adopts the last step of a three-link chain',
    state.auth.n === 2 && state.auth.by === ADMIN && state.auth.admins.join(',') === [ROOT, ADMIN, OTHER].join(','),
    { n: state.auth.n, by: state.auth.by, admins: state.auth.admins },
  );
  check(
    'and the room it adopted is the room the chain describes',
    state.admins.has(ROOT) && state.admins.has(ADMIN) && state.admins.has(OTHER),
    [...state.admins],
  );
  const held = chain.claimHeld();
  check(
    'and it holds the run from the seed, so it can hand it on',
    held.length === 3 && held[0].n === 0 && held[2].n === 2,
    { links: held.length, first: held.length ? held[0].n : null },
  );
}

// --------------------------- 2. the same step without a chain is not adopted
//
// The old frame, still understood for an old page: one step, no provenance. A
// cold page has no anchor for it, because the signer is not the room's identity.
// This is what the chain in the frame exists to fix.
{
  coldPage();
  const { two } = roomChain();
  const bare = { k: 'claim', n: two.n, admins: two.admins, by: two.by, sig: two.sig };
  adopt(proved(ADMIN), bare);
  check('a step with no chain leaves a cold page at n = -1', state.auth.n === -1, state.auth.n);
}

// ---------------------------------------- 3. a bad middle signature is refused
{
  coldPage();
  const { seed, one, two } = roomChain();
  // A real signature, well formed, made by a key the seed does not endorse for
  // that step: the walk stops at the middle link.
  const wrongKey = Object.assign({}, one, { sig: signWith(ADMIN_PUB, textOf(one)) });
  adopt(proved(OTHER), frameOf(two, [seed, wrongKey, two]));
  check('a chain with a bad middle signature is refused', state.auth.n === -1, state.auth.n);

  // And a signature over different text: the same refusal from the other side.
  coldPage();
  const otherText = Object.assign({}, one, { sig: signWith(ROOT_PUB, textOf(one) + 'x') });
  adopt(proved(OTHER), frameOf(two, [seed, otherText, two]));
  check('a middle signature over other text is refused', state.auth.n === -1, state.auth.n);

  // The counter is the same rule from a third side: 0, 2, 2 has no step 1.
  coldPage();
  const skip = Object.assign({}, one, { n: 2 });
  adopt(proved(OTHER), frameOf(two, [seed, skip, two]));
  check('a chain that skips the middle step is refused', state.auth.n === -1, state.auth.n);
}

// ------------------------- 4. a chain that does not reach the anchor is refused
{
  // A second room, internally consistent and signed by real identities, whose
  // seed is not the fingerprint THIS room's id names.
  const strangerPub = mkid();
  const strangerFp = fpOf(strangerPub);
  const stranger = (n, admins, fps, byPub, byId) => {
    const link = { n, admins, fps, by: byId, sig: '', pub: byPub };
    link.sig = signWith(byPub, chain.stepText(ROOM, strangerFp, link));
    return link;
  };
  const s0 = stranger(0, [ROOT], [strangerFp], strangerPub, ROOT);
  const s1 = stranger(1, [ROOT, ADMIN], [strangerFp, ADMIN_FP], strangerPub, ROOT);
  const s2 = stranger(2, [ROOT, ADMIN, OTHER], [strangerFp, ADMIN_FP, ''], ADMIN_PUB, ADMIN);

  coldPage();
  adopt(proved(OTHER), frameOf(s2, [s0, s1, s2]));
  check('a chain whose first link is not the room anchor is refused', state.auth.n === -1, state.auth.n);

  // The chain that does not start at the seed at all: it can not be walked to
  // the anchor, so there is nothing to adopt.
  coldPage();
  const { seed, one, two } = roomChain();
  adopt(proved(OTHER), frameOf(two, [one, two]));
  check('a chain with no seed in it is refused', state.auth.n === -1, state.auth.n);

  // A link invented below the real seed is the same refusal, not a longer chain.
  coldPage();
  adopt(proved(OTHER), frameOf(two, [seed, seed, one, two]));
  check('a chain with two seeds is refused', state.auth.n === -1, state.auth.n);
}

// ------------------------ 5. an old page handed the bigger frame does not choke
//
// The claim/2 arm of a page from before this change: it reads the top, refuses
// anything not signed by the pair that sent it, and verifies the claim/2 text.
// It knows nothing of `c`, `cn`, `ci` or `ct`, so the only question here is that
// the bigger frame lands in it as a step and is answered, not thrown at.
{
  coldPage();
  const { one, two } = roomChain();
  const oldClaimOf = (peer, obj) => {
    const n = Number(obj.n);
    if (!Number.isSafeInteger(n) || n < 0) return null;
    if (!Array.isArray(obj.admins) || !obj.admins.length || obj.admins.length > 64) return null;
    if (typeof obj.sig !== 'string' || !obj.sig) return null;
    if (obj.by !== peer.id || !obj.admins.includes(peer.id)) return null;
    const text = chain.legacyText(ROOM, ROOT_FP, n, obj.admins, obj.by);
    if (!gate.botVerify(peer.pub.id, text, obj.sig)) return null;
    return { n, admins: obj.admins.slice(), by: obj.by, sig: obj.sig };
  };

  const big = frameOf(two, roomChain().links);
  let threw = null;
  let got = 'unset';
  try {
    got = oldClaimOf(proved(OTHER, ROOT_PUB), big);
  } catch (err) {
    threw = String((err && err.message) || err);
  }
  check('the bigger frame does not throw an old claim/2 arm', threw === null, threw);
  check('and the old arm refuses it, because the step is signed as claim/3', got === null, got && got.n);

  // The old arm still takes what it could always take: one step signed as
  // claim/2 by the pair that sent it, even with the bigger frame's fields on it.
  const legacySig = signWith(ROOT_PUB, chain.legacyText(ROOM, ROOT_FP, 1, one.admins, ROOT));
  const legacy = { k: 'claim', n: 1, admins: one.admins, by: ROOT, sig: legacySig, c: roomChain().links };
  const taken = oldClaimOf(proved(ROOT, ROOT_PUB), legacy);
  check('and still takes a claim/2 step with the bigger frame attached', !!taken && taken.n === 1, taken && taken.n);
}

// ------------------- 6. a page with no seed announces the step, not a bad run
//
// The page that learned the step the old way holds the step and no run. It must
// announce the step alone: a chain that starts above zero can not be walked by
// anybody, and a receiver reads the presence of `c` as "this is a chain", so a
// seedless run would stop the pages that hold the step below from following it.
{
  coldPage();
  const { seed, one, two } = roomChain();
  adopt(proved(OTHER), frameOf(two, [seed, one, two]));
  check('the page holds the run before it is cut back', state.auth.n === 2 && chain.claimHeld().length === 3);

  // Exactly what an adoption through the old frame leaves: the step in
  // state.auth, nothing in the held run.
  chain.claimSet([two]);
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
  check(
    'a page with no seed announces the step and not a seedless run',
    claims.length === 1 && claims[0].c === undefined,
    claims.map((f) => ({ c: f.c ? f.c.map((l) => l.n) : 'absent' })),
  );

  // And the pages that hold the step below still follow it, which is the room
  // continuing to advance at all. This is what a seedless run broke: a receiver
  // saw `c` and stopped applying the one-step rule, so a step it could not walk
  // was refused by everybody -- including the pages that would have taken it as
  // a step from the admin who signed it.
  //
  // The step here is signed as claim/2, which is what a page from before this
  // change issues; that is the one case a step with no run can still be followed,
  // and the fixed announce leaves it reachable instead of masking it with a chain
  // that walks nowhere.
  const legacyTwo = signWith(ADMIN_PUB, chain.legacyText(ROOM, ROOT_FP, 2, two.admins, ADMIN));
  const asStep = { k: 'claim', n: 2, admins: two.admins, by: ADMIN, sig: legacyTwo };

  coldPage();
  const follower = proved(OTHER);
  adopt(follower, frameOf(one, [seed, one]));
  check('the follower holds the step below the announcement', state.auth.n === 1, state.auth.n);
  adopt(proved(ADMIN, ADMIN_PUB), asStep);
  check('and follows the step a page with no run announced', state.auth.n === 2, state.auth.n);

  // The pre-fix shape, for the record: the same step wrapped in a run that starts
  // at 2. It is refused by that follower, because the presence of `c` makes it a
  // chain and a chain is walked from the seed.
  coldPage();
  adopt(proved(OTHER), frameOf(one, [seed, one]));
  adopt(proved(ADMIN, ADMIN_PUB), Object.assign({}, asStep, { cn: 2, ci: 0, ct: 1, c: [two] }));
  check('a seedless run is refused by a page that holds the step below', state.auth.n === 1, state.auth.n);
}

// ------------------------- 7. a slice number that is not an index is refused
//
// `ci` indexes the assembly buffer. A value that is not an index used to file
// its slice at a property no array slot ever reads, while its bytes and links
// were charged to the run: the assembly could never complete and the budget was
// spent on nothing.
{
  const fake = { top: { n: 2, admins: [], by: '', sig: 'x' }, ct: 2 };
  const buf = chain.partsFor(fake.top, 2);
  const links = [linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT), linkFor(1, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ROOT_PUB, ROOT)];
  const answer = chain.partsPut(buf, Number('nope'), links);
  check(
    'a slice number that is not an index is refused and charges nothing',
    answer === null && buf.links === 0 && buf.bytes === 0 && !Object.prototype.hasOwnProperty.call(buf.parts, 'NaN'),
    { answer, links: buf.links, bytes: buf.bytes, slots: buf.parts.length },
  );

  // The real slices of the same claim still assemble: the refusal above is not
  // a pair left holding a buffer it can not complete.
  const good = chain.partsFor(fake.top, 2);
  chain.partsPut(good, 0, links);
  const whole = chain.partsPut(good, 1, links);
  check('and the two real slices still assemble', !!whole && whole.chain.length === 4, whole && whole.chain.length);
}

// -------------------------------------------------- 8. what the frame costs
//
// Measured through the real announce path: a page that holds a run of 1, 3 or 6
// links is asked to announce, and every plaintext it seals is read back. The
// padded length is the page's own padding, so the blob the relay sees is that
// plus the 29 fixed bytes of the seal (version, nonce, tag), in base64.
// A run of n links, every step after the handover issued by the delegated admin
// (the shape the issue is about). Each step names `roster` admins and changes
// the roster, which is what makes it a step: the last slot holds one id on one
// step and another on the next, so the size is identical and the list differs.
// Every endorsement is a real fingerprint, which is the widest a link gets.
function run(n, roster = 3) {
  const links = [linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT)];
  if (n < 2) return links;
  links.push(linkFor(1, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ROOT_PUB, ROOT));
  // Two ids per rotation slot, so a step can differ from the one below it
  // without changing the roster's length.
  const extra = [];
  for (let i = 0; i < 62; i++) {
    extra.push([
      [(0x100000 + i).toString(16).padStart(12, '0'), (0x200000 + i).toString(16).padStart(12, '0')],
      mkid(),
      mkid(),
    ]);
  }
  while (links.length < n) {
    const step = links.length;
    const ids = [ROOT, ADMIN];
    const fps = [ROOT_FP, ADMIN_FP];
    for (let i = 0; i < roster - 2; i++) {
      const [pair, , pubB] = extra[i];
      const side = step % 2;
      ids.push(pair[side]);
      fps.push(side ? fpOf(pubB) : fpOf(extra[i][1]));
    }
    links.push(linkFor(step, ids, fps, ADMIN_PUB, ADMIN));
  }
  return links;
}

function measure(links) {
  coldPage();
  const top = links[links.length - 1];
  adopt(proved(OTHER), frameOf(top, links));
  if (state.auth.n !== top.n) return { failed: true, at: state.auth.n };

  const frames = [];
  const keep = globalThis.stanzePQ.seal;
  globalThis.stanzePQ.seal = (json) => {
    try {
      const pt = sealed.b64d(JSON.parse(json).pt);
      frames.push({ obj: JSON.parse(new TextDecoder().decode(pt)), padded: pt.length });
    } catch {
      // Not one of ours.
    }
    return keep(json);
  };
  gate.announceClaim(proved(THIRD));
  globalThis.stanzePQ.seal = keep;

  const claims = frames.filter((f) => f && f.obj.k === 'claim');
  // The relay's bound is on one sealed blob: padded plaintext, plus the 29 fixed
  // bytes of the seal, in base64 — exactly the string sealedFits measures before
  // it spends a sequence number on it.
  const blobs = claims.map((f) => sealedLen(f.padded));
  return {
    links: links.length,
    frames: claims.length,
    plain: Math.max(...claims.map((f) => JSON.stringify(f.obj).length)),
    padded: Math.max(...claims.map((f) => f.padded)),
    widest: blobs.length ? Math.max(...blobs) : 0,
    linkText: Math.max(...claims.map((f) => (f.obj.c || []).reduce((s, l) => s + JSON.stringify(l).length + 1, 0))),
  };
}

{
  const rows = [];
  for (const count of [1, 3, 6]) {
    const got = measure(run(count));
    rows.push(['room', got]);
    check(
      'a ' + count + '-link run announces inside the relay bound',
      !got.failed && got.widest > 0 && got.widest <= gate.ENC_MAX,
      { links: got.links, widest: got.widest, bound: gate.ENC_MAX },
    );
  }
  // The same count at the widest roster a link carries, which is what decides
  // how many links a slice holds and so what the frame costs in the worst case.
  for (const count of [3, 6]) {
    const got = measure(run(count, 12));
    rows.push(['wide', got]);
    check(
      'a ' + count + '-link run at a wide roster announces inside the relay bound',
      !got.failed && got.widest > 0 && got.widest <= gate.ENC_MAX,
      { links: got.links, widest: got.widest, bound: gate.ENC_MAX },
    );
  }

  console.log('claim frame cost (relay bound ENC_MAX = ' + gate.ENC_MAX + ' B):');
  console.log('  roster  links  frames  link text  padded  sealed blob  % of bound');
  for (const [kind, got] of rows) {
    console.log(
      '  ' +
        kind.padEnd(7) +
        String(got.links).padStart(5) +
        String(got.frames).padStart(8) +
        String(got.linkText + ' B').padStart(11) +
        String(got.padded + ' B').padStart(8) +
        String(got.widest.toLocaleString('en-US') + ' B').padStart(13) +
        ((100 * got.widest) / gate.ENC_MAX).toFixed(1).padStart(12) +
        '%',
    );
  }

  const one = rows[0][1];
  const six = rows[2][1];
  const wide6 = rows[4][1];
  check('the cost grows with the run', six.plain > one.plain && wide6.widest >= six.widest, {
    one: one.widest,
    six: six.widest,
    wide6: wide6.widest,
    bound: gate.ENC_MAX,
  });
}

// ------------------------------------------- 9. shape 2 is still not claimed
{
  coldPage();
  state.room = 'typed-room';
  const { seed, one, two } = roomChain();
  adopt(proved(OTHER), frameOf(two, [seed, one, two]));
  check('an unrooted room still has no anchor (shape 2, untouched)', state.auth.n === -1, state.auth.n);
}

report();
