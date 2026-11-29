/* A claim a delegated admin issued is verifiable on a cold page.
 *
 * Issue #176, part 1. `sealedOnClaim` let a page that holds no step join the
 * chain only at a claim whose signer's fingerprint is the one the room id names.
 * The owner hands admin out through the host menu, so the new admin's own page
 * receives a step signed by the owner and adopts it; the gap opens when that
 * delegated admin issues the NEXT step itself (a second "give admin", or
 * resealOnLeave after a removal). Every page already in the room follows it. A
 * page that joins afterwards holds nothing at the root fingerprint, so it can
 * check no signature and stays at n = -1 for the whole call -- and because
 * isAdmin reads the list adoptClaim writes, every admin-gated frame is dead
 * there. That is the original symptom, for that page.
 *
 * The frame carried only the current step. A step signed by anybody but the
 * room's identity has nothing in it that names the room, so one step can never
 * be checked by a page that holds no key. claim/3 fixes that by making a step
 * an ENDORSEMENT: it names, for every admin in it, the fingerprint of the key
 * that admin signs the next step with, and that list is inside the signed text.
 * The seed endorses exactly the root, and the room id already pins the root, so
 * a receiver walks the signatures from the anchor to the step on top and needs
 * no trust in the page that relayed it.
 *
 * What is proved here, against the real modules bundled by the same esbuild the
 * page is built with, and a real Ed25519 signing module:
 *
 *   1. A root-issued step still adopts a cold page (the old behaviour, kept).
 *   2. A step a delegated admin issued adopts a cold page now, through the chain
 *      in the frame, with no page that holds the role in the room.
 *   3. A tampered link is refused: the signature stops matching the text.
 *   4. A chain with a dropped link is refused: the counter gap fails the walk.
 *   5. A wrong anchor is refused: the seed is not the fingerprint the id names.
 *   6. A step whose n does not advance by one is refused.
 *   7. An oversized chain is handled as the change decides: the frame is cut
 *      into slices, assembled by the receiver, and the whole run walks. Measured
 *      against the relay's own bound on one sealed blob, asserted, not assumed.
 *   8. Part 2 is NOT claimed: an unrooted room still has no anchor, and a cold
 *      page there still holds nothing.
 *
 * It must FAIL on a79ec6e, and it does: there claimFrames sends one step with no
 * chain, `c` is absent, and a delegated step lands on a cold page and is refused
 * for having no anchor. PAIR_SRC points the bundle at another copy of the
 * sources, which is how that is demonstrated.
 *
 *   node client/tools/claim-provenance-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/claim-provenance-test.mjs
 */
'use strict';

import { createHash, generateKeyPairSync, sign as nodeSign, verify as nodeVerify } from 'node:crypto';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const gate = client.gate;
const sealed = client.sealed;

// ---------------------------------------------------------------- identities
//
// The module's identity calls are the shipped contract, so they are stubbed
// here with real Ed25519 over the same encoding: `id` and `sig` are base64, and
// the message arrives as base64 of the signed bytes (pqwasm's signingBytes). A
// stub that answered `ok: true` would prove nothing at all about a chain, so
// this one really signs and really verifies.
const keys = new Map(); // base64 pub -> priv key

function mkid() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
  keys.set(pub, privateKey);
  return pub;
}

// fpOf is pq.Fingerprint's shape: 100 bits of SHA-256 over the public key, in
// lower case base32, in five groups of four. The real one is in the module; the
// page only ever compares the string, and the harness needs the same string the
// page will compute, so it is derived the same way.
const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

function fpOf(pub) {
  const raw = Buffer.from(String(pub), 'base64');
  const digest = createHash('sha256').update(raw).digest();
  let bits = '';
  for (const byte of digest) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < 100; i += 5) out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out.slice(0, 4) + '-' + out.slice(4, 8) + '-' + out.slice(8, 12) + '-' + out.slice(12, 16) + '-' + out.slice(16, 20);
}

globalThis.stanzePQ = Object.assign({}, globalThis.stanzePQ, {
  idfp: (json) => {
    const { id } = JSON.parse(json);
    return JSON.stringify({ fp: fpOf(id) });
  },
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

// signerFor is the `sign` a page carries in state.idKey: botSign hands it base64
// of the bytes and it answers base64 of the signature, over the private key of
// that public key. A step the page makes is then one a cold page can really
// verify, which is the point of the round-trip loop below.
function signerFor(pub) {
  return (b64) => nodeSign(null, Buffer.from(b64, 'base64'), keys.get(pub)).toString('base64');
}

// signWith signs one text the way botSign does for a seed identity: over the
// decoded bytes, handed back base64.
function signWith(pub, text) {
  return nodeSign(null, Buffer.from(text, 'utf8'), keys.get(pub)).toString('base64');
}

// ------------------------------------------------------------- the room and one page
//
// The root's identity is the fingerprint the room id carries, which is the whole
// anchor. A page in this room holds no key but that one, which is exactly the
// cold joiner's position.
const ROOT_PUB = mkid();
const ROOT_FP = fpOf(ROOT_PUB);
const ROOT_ROOM = ROOT_FP + '-room';

// chain is the module under test. On a tree before it existed (PAIR_SRC pointing
// at a79ec6e) there is no claim/3 at all, and the whole shape below falls back
// to the old claim/2 text so the harness still runs and shows the failure the
// change is about rather than dying on a missing import.
const chain = client.claimchain || legacyChain();

// legacyChain is the a79ec6e world in the two shapes this harness uses: the
// claim/2 text, and a slice function that hands the whole chain back untouched.
// Everything else it does not answer, and the checks that need it fail loudly,
// which is what "must fail on a79ec6e" looks like.
function legacyChain() {
  return {
    CHAIN_STEPS: 128,
    stepText: () => '',
    claimSlices: (links) => [links],
    claimSet: () => {},
    claimHeld: () => [],
  };
}

const SELF = '111111111111';
const ROOT = '222222222222';
const ADMIN = '333333333333';
const OTHER = '444444444444';

useState();

// A page with nothing: no claim, no pairs, a room rooted on somebody else.
function coldPage(room = ROOT_ROOM, self = SELF) {
  state.peers.clear();
  state.room = room;
  state.root = '';
  state.self = self;
  state.name = 'alpha';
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

// ------------------------------------------------------------- a chain to deliver
//
// The chain a real page would have issued, built the way gate.makeClaim builds
// one: claim/3 text, the fingerprint list inside it, signed by the admin's own
// key. Building it here rather than in the page is deliberate -- this is the
// wire a delegated admin's page puts out, and the test is about what a receiver
// makes of those bytes, not about the sender agreeing with itself.

// textOf mirrors claimchain.stepText for one link.
const textOf = (link) => chain.stepText(ROOT_ROOM, ROOT_FP, link);

function linkFor(n, admins, fps, byPub, byId) {
  const link = { n, admins, fps, by: byId, sig: '', pub: byPub };
  link.sig = signWith(byPub, textOf(link));
  return link;
}

// seedLink is step 0: the root names itself and endorses its own key.
function seedLink() {
  return linkFor(0, [ROOT], [ROOT_FP], ROOT_PUB, ROOT);
}

// A room with two admins: the root hands step 1 to a delegated admin, and that
// admin issues step 2 itself. Both keys are known to the issuer, so both fps
// entries are real fingerprints.
const ADMIN_PUB = mkid();
const ADMIN_FP = fpOf(ADMIN_PUB);

function handoverChain() {
  const seed = seedLink();
  const one = linkFor(1, [ROOT, ADMIN], [ROOT_FP, ADMIN_FP], ROOT_PUB, ROOT);
  const two = linkFor(2, [ROOT, ADMIN, OTHER], [ROOT_FP, ADMIN_FP, ''], ADMIN_PUB, ADMIN);
  return { links: [seed, one, two], top: two, seed, one };
}

// claimFrameOf is the frame the chain's top would travel in: the step repeated
// for a reader that can not walk, and the chain in `c`, numbered the way
// claimFrames numbers it (ci of ct, one slice unless the caller says more).
function frameOf(top, links, extra = {}) {
  return Object.assign(
    { k: 'claim', n: top.n, admins: top.admins, by: top.by, sig: top.sig, cn: top.n, ci: 0, ct: 1, c: links },
    extra,
  );
}

// adopt delivers one frame from a proved pair and answers whether the page took
// it. The dispatcher is the real one, so what is pinned is the wire path. The
// counter is the pair's own and the dispatcher keeps it: this only hands it the
// next number, because a replayed number is a replay to it.
function adopt(peer, obj) {
  deliver(peer.id, (peer.seqIn || 0) + 1, obj);
  // The stub dispatcher is handed the plaintext directly, so it does not advance
  // the counter the way a socket does; this keeps the next frame in order.
  peer.seqIn = (peer.seqIn || 0) + 1;
  return state.auth;
}

// ---------------------------------------------------------------- 1. the root
{
  coldPage();
  const sender = proved(ROOT, ROOT_FP);
  const seed = seedLink();
  adopt(sender, frameOf(seed, [seed]));
  check('a root-issued seed still adopts a cold page', state.auth.n === 0, state.auth);
}

// ------------------------------------------------- 2. a delegated admin's step
//
// This is the issue. The frame is what the delegated admin's page holds: the
// chain from the seed to its own step 2. Nothing in it is signed by the pair
// that delivered it, and no page that holds the role is in the room.
{
  coldPage();
  const { links, top } = handoverChain();
  const relay = proved(OTHER, '');
  adopt(relay, frameOf(top, links));
  check(
    'a step a delegated admin issued adopts a cold page through the chain',
    state.auth.n === 2 && state.auth.by === ADMIN && state.auth.admins.join(',') === [ROOT, ADMIN, OTHER].join(','),
    state.auth,
  );
  check('the adopted list makes the named ids admins here', state.admins.has(ROOT) && state.admins.has(ADMIN), [...state.admins]);
  // And the page can hand the same proof on, which is what makes a room of cold
  // joiners converge instead of each of them needing the issuer.
  check('the page keeps the chain it walked, so it can pass it on', chain.claimHeld().length === 3, chain.claimHeld().length);
}

// ------------------------------------------- 3. a tampered link is refused
{
  coldPage();
  const { links, top } = handoverChain();
  // One byte of the middle link's roster, changed after it was signed: the
  // signature no longer covers the text the receiver rebuilds.
  const tampered = links.map((link, i) =>
    i === 1 ? Object.assign({}, link, { admins: [ROOT, OTHER] }) : link,
  );
  adopt(proved(OTHER), frameOf(top, tampered));
  check('a chain with a tampered link is refused', state.auth.n === -1, state.auth);

  // A tampered signature is the same answer, and the one a relay would try.
  const resig = links.map((link, i) => (i === 1 ? Object.assign({}, link, { sig: links[2].sig }) : link));
  coldPage();
  adopt(proved(OTHER), frameOf(top, resig));
  check('a chain with a link signed by the wrong key is refused', state.auth.n === -1, state.auth);
}

// -------------------------------------- 4. a chain with a dropped link is refused
{
  coldPage();
  const { links, top } = handoverChain();
  // Step 1 is missing: 0 then 2. The counter gap is what fails, before any
  // signature is even asked about.
  adopt(proved(OTHER), frameOf(top, [links[0], links[2]]));
  check('a chain with a dropped link is refused', state.auth.n === -1, state.auth);

  // The seed dropped is the same chain from the receiver's point of view: the
  // first link it is handed is not the seed, so there is no anchor.
  coldPage();
  adopt(proved(OTHER), frameOf(top, [links[1], links[2]]));
  check('a chain that does not start at the seed is refused', state.auth.n === -1, state.auth);
}

// ---------------------------------------------- 5. a wrong anchor is refused
{
  // A different room id names a root whose key signed none of this, so the seed
  // does not match the anchor even though the chain is internally consistent.
  const otherPub = mkid();
  const otherRoom = fpOf(otherPub) + '-room';
  coldPage(otherRoom);
  const { links, top } = handoverChain();
  adopt(proved(OTHER), frameOf(top, links));
  check('a chain whose seed is not the room id anchor is refused', state.auth.n === -1, state.auth);

  // And the same chain replayed into that other room: the claim text binds the
  // room id, so every signature fails there too.
  coldPage();
  const foreign = { n: 0, admins: [ROOT], fps: [ROOT_FP], by: ROOT, sig: '', pub: ROOT_PUB };
  foreign.sig = signWith(ROOT_PUB, chain.stepText(ROOT_FP + '-other', ROOT_FP, foreign));
  adopt(proved(OTHER), frameOf(foreign, [foreign]));
  check('a step signed for another room is refused here', state.auth.n === -1, state.auth);
}

// ------------------------------- 6. a step whose n does not advance by one
{
  coldPage();
  const { links, top } = handoverChain();
  // A link in the middle wearing the wrong counter: 0, 2, 2. Its signature was
  // made over the real text, so this is the counter rule alone.
  const skipped = links.map((link, i) => (i === 1 ? Object.assign({}, link, { n: 2 }) : link));
  adopt(proved(OTHER), frameOf(top, skipped));
  check('a chain whose counter skips a step is refused', state.auth.n === -1, state.auth);

  // The frame's own n disagreeing with the top of its chain is the same refusal
  // from the other side: a relay that edits the repeat can not smuggle a step.
  coldPage();
  adopt(proved(OTHER), frameOf(top, links, { n: top.n + 1 }));
  check('a frame whose n disagrees with its chain is refused', state.auth.n === -1, state.auth);
}

// ------------------------------------ 7. an oversized chain, and the bound
//
// A long-lived room accumulates steps. The change sends the chain in slices of
// at most SLICE_BYTES of plaintext, numbered ci of ct, and a receiver assembles
// them; a chain that can not be assembled whole is not adopted. What is asserted
// here is the real encoded size of one frame against the relay's own bound, so a
// change to a link's fields can not quietly outgrow the wire.
{
  coldPage();
  const links = [seedLink()];
  // Every step after the seed is issued by an admin the step below endorses, and
  // each one changes the roster, so each is a real step. The roster is the
  // longest a claim allows (64 ids) with real fingerprints, which is the worst
  // case for a frame; the root and the delegated admin sit in it so their keys
  // can be endorsed, and one entry rotates per step so every step is a change.
  // 61 fixed plus those three is the 64 a link is allowed.
  const fixed = [];
  for (let i = 0; i < 61; i++) fixed.push((0x100000 + i).toString(16).padStart(12, '0'));
  while (links.length < chain.CHAIN_STEPS) {
    const n = links[links.length - 1].n + 1;
    // Step 1 is the root's handover; every step after it is the delegated
    // admin's, which is the shape the issue is about.
    const by = n === 1 ? ROOT : ADMIN;
    const pub = by === ROOT ? ROOT_PUB : ADMIN_PUB;
    const fresh = (0x200000 + n).toString(16).padStart(12, '0');
    const admins = [ROOT, ADMIN, fresh, ...fixed];
    const fps = admins.map((id) => (id === ROOT ? ROOT_FP : id === ADMIN ? ADMIN_FP : ''));
    links.push(linkFor(n, admins, fps, pub, by));
  }
  const top = links[links.length - 1];
  const slices = chain.claimSlices(links);
  check(
    'a full chain is cut into more than one slice',
    slices.length > 1,
    slices.map((s) => s.length),
  );
  // The real bound: the plaintext of one frame, padded to a bucket, sealed, then
  // base64. The page refuses a blob over ENC_MAX before it reaches the socket,
  // so the assertion is that the encoder's own bound is never met.
  const worst = slices.reduce((big, slice) => {
    const frame = frameOf(top, slice, { cn: top.n, ci: 0, ct: slices.length });
    const padded = JSON.stringify(Object.assign({}, frame, { p: '' })).length;
    const bucket = padded <= 8192 ? 8192 : Math.ceil(padded / 8192) * 8192;
    // AES-GCM: 12 byte nonce, 16 byte tag; the wire is base64 of that.
    const blob = Math.ceil((bucket + 28) / 3) * 4;
    return Math.max(big, blob);
  }, 0);
  check(
    'a sliced frame stays inside the relay bound on one sealed blob',
    worst <= gate.ENC_MAX && worst <= 96 * 1024,
    { worst, bound: gate.ENC_MAX },
  );

  // And it is adopted when the slices are assembled, from a cold page, over the
  // real dispatcher: the sliced shape is not a cheaper, weaker path. One relay
  // for the whole run, because an assembly is per pair and a second pair's
  // slices do not finish the first pair's chain.
  const ct = slices.length;
  const relay = proved(OTHER);
  slices.forEach((slice, ci) => adopt(relay, frameOf(top, slice, { cn: top.n, ci, ct })));
  check('the assembled chain is adopted on a cold page', state.auth.n === top.n, {
    got: state.auth.n,
    want: top.n,
  });

  // One slice missing is not a shorter chain: nothing is adopted, and nothing
  // half-adopted either.
  coldPage();
  const late = proved(OTHER);
  slices.slice(0, -1).forEach((slice, ci) => adopt(late, frameOf(top, slice, { cn: top.n, ci, ct })));
  check('a chain missing its last slice is refused', state.auth.n === -1, state.auth);
}

// ---------------------------------------------- 8. the whole loop, through the page
//
// The sections above prove the receiver against frames the harness built. This
// one proves the sender: the delegated admin's own page signs the step with the
// real issueClaim, sends what announceClaim actually puts on the wire, and a
// cold page adopts it. Nothing here is hand-built, so the two halves can not
// drift apart -- a field renamed on one side fails this, not a reviewer.
{
  // The issuer: a page that holds the role at step 1, with the root's key on a
  // proved pair so adminFps can endorse it for step 2.
  coldPage(ROOT_ROOM, ADMIN);
  state.idKey = { pub: ADMIN_PUB, kind: 'ed25519', fp: ADMIN_FP, sign: signerFor(ADMIN_PUB) };
  state.auth = { n: 1, admins: [ROOT, ADMIN], by: ROOT, sig: 'step-one' };
  state.admins.clear();
  for (const id of state.auth.admins) state.admins.add(id);
  const rootPeer = proved(ROOT, ROOT_FP);

  // The issuer's own chain has to exist to be continued: a page that adopted a
  // step from a chain keeps it, and that is what the next step sits on.
  const { links, one, seed } = handoverChain();
  chain.claimSet([seed, one]);
  void links;

  const issued = await gate.issueClaim(2, [ROOT, ADMIN, OTHER]);
  check('a delegated admin issues the next step from its own page', issued === true && state.auth.n === 2, state.auth);
  check('its page now holds a chain it can hand on', chain.claimHeld().length === 3, chain.claimHeld().length);

  // What announceClaim actually puts on the wire, captured at the sealer.
  const frames = [];
  const keep = globalThis.stanzePQ.seal;
  globalThis.stanzePQ.seal = (json) => {
    try {
      frames.push(JSON.parse(new TextDecoder().decode(sealed.b64d(JSON.parse(json).pt))));
    } catch {
      // A frame the stub can not read is not one of ours.
    }
    return keep(json);
  };
  gate.announceClaim(rootPeer);
  globalThis.stanzePQ.seal = keep;

  const claims = frames.filter((f) => f && f.k === 'claim');
  check('the announcement is a claim frame that carries the chain', !!claims[0] && Array.isArray(claims[0].c) && claims[0].c.length === 3, {
    claims: claims.length,
    keys: claims[0] ? Object.keys(claims[0]) : [],
  });
  check('the frame names the slice it is and how many there are', !!claims[0] && claims[0].ci === 0 && claims[0].ct === 1, claims[0] && { ci: claims[0].ci, ct: claims[0].ct });

  // The cold page: nothing at all, and the same frame off a pair that signed
  // none of it.
  coldPage();
  const cold = proved(OTHER, '');
  claims.forEach((frame) => adopt(cold, frame));
  check('the cold page adopts what the delegated page actually sent', state.auth.n === 2, state.auth);
  check(
    'and holds the same roster the issuer does',
    state.auth.admins.join(',') === [ROOT, ADMIN, OTHER].join(','),
    state.auth.admins,
  );
}

// ---------------------------------------------- 9. part 2 is not claimed here
//
// An unrooted room id has no anchor: the root lives in the record of the
// browser that made the room, and no other browser holds it. The chain can not
// help, because there is nothing to walk from, and giving such a room a root is
// a record on the server and not a frame. It is left exactly as it was.
{
  coldPage('typed-room');
  const seed = linkFor(0, [ROOT], [fpOf(ROOT_PUB)], ROOT_PUB, ROOT);
  const typed = Object.assign({}, seed, { sig: signWith(ROOT_PUB, textOf(seed)) });
  adopt(proved(OTHER), frameOf(typed, [typed]));
  check('an unrooted room still adopts nothing (part 2, untouched)', state.auth.n === -1, state.auth);
}

report();
