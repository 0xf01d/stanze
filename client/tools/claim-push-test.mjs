/* A role claim is pushed when it exists, not only served to whoever asks first.
 *
 * The two pages of a pair prove the passphrase in either order, so the page that
 * asks who holds the role can ask before the answering page holds anything. That
 * question has no answer to give and nothing asks a second time: a claim that
 * arrives has to be pushed out, and the page that adopts one has to say so.
 *
 * What is checked on the client's own modules, bundled by the same esbuild the
 * page is built with:
 *
 *   a page that holds no claim answers the question with silence;
 *   a page that holds one answers it;
 *   issuing a claim pushes it onto every pair that proved the room;
 *   a pair that has not proved the room is never sent a role list;
 *   adopting a claim announces it on every proved pair.
 *
 * The fourth is the ordering the issue warns about. The push is gated on the
 * proof rather than left to the far side to hold, so a role list never goes to
 * a pair that has not proved the passphrase.
 *
 *   node client/tools/claim-push-test.mjs
 */
'use strict';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const ROOT = 'aaaa-aaaa-aaaa-aaaa-aaaa';
const ROOT_ROOM = ROOT + '-room';
const GUEST = '111111111111';
const OTHER = '222222222222';

useState();

const gate = client.gate;
const pqbridge = client.pqbridge;
const pairRules = client.pairRules;

// The sealer is the one seam that sees the plaintext of an outgoing frame, so
// the test records what each pair was actually handed. The frame still goes out
// through the real path; only the ciphertext is a stub.
let handed = [];

globalThis.stanzePQ = {
  ...globalThis.stanzePQ,
  seal: (json) => {
    const input = JSON.parse(json);
    try {
      const text = new TextDecoder().decode(pqbridge.b64d(input.pt));
      const obj = JSON.parse(text);
      delete obj.p; // the padding bucket, never content
      handed.push({ aad: input.aad, obj, to: String(obj.to || '') });
    } catch {
      handed.push({ aad: input.aad, obj: null });
    }
    return JSON.stringify({ b: 'c2VhbGVk' });
  },
};

state.ws = { readyState: 1, send: () => {} };

// claimsFor reads back the claim frames one pair was handed. The associated
// data names both identities and the pair, so a frame belongs to exactly one
// pair and a claim sealed for another pair does not count here.
function claimsFor(peer) {
  const selfPub = state.idKey && state.idKey.pub;
  const names = [String(selfPub), String(peer.pub && peer.pub.id)].sort().join(' ');
  const label = pairRules.pairLabel(peer.id);
  const tag = 'pq-e2e v2 chat ' + label + ' id ' + names + ' ';
  return handed
    .filter((one) => one.obj && one.obj.k === 'claim')
    .filter((one) => {
      const aad = new TextDecoder().decode(pqbridge.b64d(one.aad));
      return aad.startsWith(tag);
    })
    .map((one) => one.obj);
}

// roomAs makes this page a guest in the root's room: the id carries the root's
// fingerprint, which is a fingerprint this page does not hold.
function roomAs(self) {
  handed = [];
  state.peers.clear();
  state.root = '';
  state.room = ROOT_ROOM;
  state.self = self;
  state.name = 'alpha';
  state.idKey = { pub: 'own-key', kind: 'ed25519', fp: 'guest-fp' };
  state.auth = { n: -1, admins: [], by: '', sig: '' };
  state.admins.clear();
  state.leaving = false;
}

// proved builds a pair that holds keys and has finished the room proof, which is
// the only state in which this page may send that pair a role.
function proved(id) {
  const peer = pair(id);
  peer.pass = { id: 'pass-' + id, mine: 'mine', peerOk: true, finished: true, done: true };
  return peer;
}

// ---- a page with no claim answers the question with silence, and a page with
// one answers it
{
  roomAs(GUEST);
  const peer = proved(OTHER);
  gate.sealedSendClaim(peer);
  check(
    'a page that holds no claim answers the question with silence',
    claimsFor(peer).length === 0,
    {
      frames: claimsFor(peer),
    },
  );

  // The same page, once it holds a claim, answers the same question.
  state.auth = { n: 3, admins: [GUEST, OTHER], by: GUEST, sig: 'c2ln' };
  gate.sealedSendClaim(peer);
  const answered = claimsFor(peer);
  check('a page that holds a claim answers the question', answered.length === 1, answered);
  check(
    'the answer is the claim it holds',
    !!answered[0] && answered[0].n === 3 && answered[0].sig === 'c2ln',
    answered[0],
  );
}

// ---- issuing a claim pushes it to every proved pair
{
  roomAs(GUEST);
  state.self = GUEST;
  state.idKey = { pub: 'root-key', kind: 'ed25519', fp: ROOT, sign: () => Promise.resolve('c2ln') };

  const one = proved('444444444444');
  const two = proved('555555555555');

  const ok = await gate.issueClaim(0, [GUEST]);
  check('the root seeds step 0', ok === true && state.auth.n === 0, { ok, auth: state.auth });

  const toOne = claimsFor(one);
  const toTwo = claimsFor(two);
  check('the claim is pushed to every proved pair', toOne.length === 1 && toTwo.length === 1, {
    one: toOne.length,
    two: toTwo.length,
  });
  check(
    'the pushed claim is the one this page adopted',
    !!toOne[0] && toOne[0].n === 0 && toOne[0].by === GUEST && toOne[0].admins.join(',') === GUEST,
    toOne[0],
  );
}

// ---- a pair that has not proved the room is never sent a role list
//
// A claim pushed to a pair before its proof would still be ciphertext on the
// wire to a page nobody has proved, and the far side would hand it a role list
// the moment its own proof landed. Gating the push means it is never sent.
{
  roomAs(GUEST);
  state.self = GUEST;
  state.idKey = { pub: 'root-key', kind: 'ed25519', fp: ROOT, sign: () => Promise.resolve('c2ln') };

  const unproved = pair('666666666666'); // keys, no proof at all
  const half = pair('999999999999'); // a proof that has not finished
  half.pass = { id: 'p9', mine: '', peerOk: false, finished: true, done: false };
  const ok = proved('777777777777');

  await gate.issueClaim(0, [GUEST]);
  check(
    'a pair with no proof is not sent the role list',
    claimsFor(unproved).length === 0,
    claimsFor(unproved),
  );
  check(
    'a pair whose proof has not finished is not sent it',
    claimsFor(half).length === 0,
    claimsFor(half),
  );
  check('the proved pair in the same room is told', claimsFor(ok).length === 1, claimsFor(ok));

  // And a page that never seeded a claim sends nothing at all, which is the
  // guard that keeps an empty claim off the wire.
  roomAs(OTHER);
  const fresh = proved('121212121212');
  gate.sealedSendClaim(fresh);
  check(
    'an empty claim is never answered onto the wire',
    claimsFor(fresh).length === 0,
    claimsFor(fresh),
  );
}

// ---- adopting somebody else's claim announces it
//
// This is the half of the fix that no existing push covers. A page that adopts a
// claim it did not sign (a later step, signed by another admin) has to pass it
// on: a pair that was behind, or that asked before this page caught up, would
// otherwise never hear it, because nothing asks a second time.
{
  roomAs(GUEST);
  state.self = GUEST;
  state.idKey = { pub: 'own-key', kind: 'ed25519', fp: 'guest-fp' };
  // This page is an admin of step 2 and holds it already.
  const behind = proved('333333333333'); // a pair that is behind, proved
  const signer = pair('444444444444'); // the admin that signs step 3
  signer.pass = { id: 'p4', mine: 'm', peerOk: true, finished: true, done: true };
  signer.proven = true;
  signer.fp = 'signer-fp';
  signer.pub = { id: 'signer-key', m: 'peer-m', sid: 'peer-sid' };

  state.auth = { n: 2, admins: [GUEST, signer.id], by: GUEST, sig: 'sig2' };
  state.admins.clear();
  for (const id of state.auth.admins) state.admins.add(id);

  const verify = globalThis.stanzePQ.idverify;
  globalThis.stanzePQ.idverify = () => JSON.stringify({ ok: true });

  // Step 3 arrives, signed by the other admin, and adds a third member, so the
  // step is a real change and not the duplicate the gate ignores.
  const added = '555555555555';
  gate.sealedOnClaim(signer, {
    n: 3,
    admins: [GUEST, signer.id, added],
    by: signer.id,
    sig: 'c2ln',
  });
  globalThis.stanzePQ.idverify = verify;

  check('the later step is adopted', state.auth.n === 3 && state.auth.sig === 'c2ln', state.auth);
  const told = claimsFor(behind);
  check('adopting a claim announces it to the other proved pairs', told.length === 1, told);
  check(
    'the announcement is the step that was adopted',
    !!told[0] && told[0].n === 3 && told[0].sig === 'c2ln' && told[0].by === signer.id,
    told[0],
  );
}

// ---- a guest page adopts the claim a proved root delivered, and the three
// admin-gated frames work on it once it has
//
// This is the part the issue names, and the check this file used to carry stood
// here asserting the opposite. The step rule in sealedOnClaim asked this page to
// *be* the room's root at every step, so a page that joined a room somebody else
// made refused every step and stayed at n = -1 however many claims reached it —
// and because isAdmin reads the list adoptClaim writes, every admin-gated frame
// was dead on that page.
//
// The rule the fix rests on is that a page ADOPTS a delivered claim or AUTHORS
// its own, and the two need different things. Adopting is anchored on the one
// fact the room id carries: the signer of the step must be the identity the room
// id names. peer.fp is fingerprint(peer.pub.id) over the room id's 100 bits, and
// sealedProved is the only writer of it, so it is not a field a stranger picks.
// Authorship is still the root's alone, which the block after this one pins.
{
  roomAs(GUEST); // a guest in the root's room, a proved pair, a claim arrives
  const rootPeer = proved(OTHER);
  rootPeer.proven = true;
  rootPeer.fp = ROOT;
  rootPeer.pub = { id: 'root-key', m: 'peer-m', sid: 'peer-sid' };
  const verify = globalThis.stanzePQ.idverify;
  globalThis.stanzePQ.idverify = () => JSON.stringify({ ok: true });

  // The root's own seed, then its handover of the room to the members. Both are
  // signed by the identity the room id names, which is the whole of the anchor.
  gate.sealedOnClaim(rootPeer, { n: 0, admins: [OTHER], by: OTHER, sig: 'c2ln' });
  check('a guest page adopts the root step it is delivered', state.auth.n === 0, state.auth);

  gate.sealedOnClaim(rootPeer, { n: 1, admins: [OTHER, GUEST], by: OTHER, sig: 'c2ln' });
  check(
    'a guest page follows the handover to the next step',
    state.auth.n === 1 && state.auth.admins.join(',') === OTHER + ',' + GUEST,
    state.auth,
  );
  // isAdmin is `state.admins.has(id)`, and state.admins is the set adoptClaim
  // fills, so this is the reading every gated frame below makes.
  check(
    'the adopted list makes an admin out of the guest the root named',
    state.admins.has(GUEST) && state.admins.has(OTHER),
    [...state.admins],
  );

  // The frames the issue names, each through the real dispatcher rather than a
  // direct call, so what is pinned is the wire path a guest page actually takes.
  // Every one of them began `if (!isAdmin(peer.id)) return;` and so dropped
  // everything while the list was empty.

  // gate.ts sealedOnWait: the waiting switch. Two pages disagreeing about this
  // was the concrete consequence — the root moved it and every guest ignored it.
  // What lands is the value and its counter, which is what this page re-sends;
  // the switch itself is `applySeat`'s alone (issue #184), so this frame must
  // not move it even though the record here says nothing about a held guest.
  state.wait = { on: false, n: 0 };
  state.waitingRoom = false;
  deliver(OTHER, 1, { k: 'wait', on: true, n: 1 });
  check(
    'the waiting switch value an admin sent lands on the guest page',
    state.wait.on === true && state.wait.n === 1,
    { wait: state.wait },
  );
  check(
    'and the sealed switch does not move the field the record owns',
    state.waitingRoom === false,
    { waitingRoom: state.waitingRoom },
  );

  // handshake.ts sealedOnGate: the passphrase change, the same isAdmin rule on
  // the value that gates the door. adoptGate derives the scalar in a worker and
  // this harness has none, so only the value and its counter are read here.
  state.gate = { v: 'one', n: 0 };
  deliver(OTHER, 2, { k: 'gate', v: 'two', n: 1 });
  check(
    'the passphrase change an admin sent lands on the guest page',
    state.gate.v === 'two' && state.gate.n === 1,
    state.gate,
  );

  // handshake.ts, the `lower` frame: an admin takes a raised hand down.
  state.hand = true;
  deliver(OTHER, 3, { k: 'lower' });
  check('an admin can lower the guest hand on the guest page', state.hand === false, {
    hand: state.hand,
  });

  globalThis.stanzePQ.idverify = verify;
}

// ---- ...and the same guest page still cannot author a claim of its own
//
// Adoption is the whole of the widening. Neither shape of authorship is
// reachable from a page that joined the room: issueClaim refuses step 0 and
// step 1 to anything but the identity the room id names, and a claim a non-root
// pair delivers is refused for having no anchor to the room id. This is the
// half that stops a hostile guest from minting itself the role, so it is pinned
// beside the adoption rather than trusted to survive a later edit.
{
  roomAs(GUEST); // a guest with no step, in the root's room
  state.idKey = {
    pub: 'own-key',
    kind: 'ed25519',
    fp: 'guest-fp',
    sign: () => Promise.resolve('c2ln'),
  };

  const seed = await gate.issueClaim(0, [GUEST]);
  const hand = await gate.issueClaim(1, [GUEST, OTHER]);
  check('a guest page seeds no step 0 for itself', seed === false && state.auth.n === -1, {
    seed,
    auth: state.auth,
  });
  check('a guest page hands itself no step 1', hand === false && state.auth.n === -1, state.auth);

  // The other route a hostile guest has: sign a claim itself and deliver it over
  // its own pair. It verifies — it is its own key over its own text — and is
  // still refused, because that pair's fingerprint is not the room's.
  const own = pair(OTHER);
  own.proven = true;
  own.fp = 'guest-fp';
  own.pub = { id: 'own-key', m: 'peer-m', sid: 'peer-sid' };
  const verify = globalThis.stanzePQ.idverify;
  globalThis.stanzePQ.idverify = () => JSON.stringify({ ok: true });

  gate.sealedOnClaim(own, { n: 0, admins: [OTHER], by: OTHER, sig: 'c2ln' });
  check(
    'a claim a page signs for itself is refused without the room id anchor',
    state.auth.n === -1 && state.admins.size === 0,
    { auth: state.auth, admins: [...state.admins] },
  );
  globalThis.stanzePQ.idverify = verify;
}

// ---- the edges of the adoption rule, so widening it did not widen these
//
// The anchor gets a guest onto the chain. It does not let it in at a seed that
// carries a roster, at a step the room's own identity did not sign, or at a step
// that jumps the counter. Each is one way the old root rule could be relaxed
// into a hole by a later edit, so each is read here.
{
  roomAs(GUEST); // a guest with no step, in the root's room
  const rootPeer = proved(OTHER);
  rootPeer.proven = true;
  rootPeer.fp = ROOT;
  rootPeer.pub = { id: 'root-key', m: 'peer-m', sid: 'peer-sid' };
  const stranger = proved('333333333333');
  stranger.proven = true;
  stranger.fp = 'stranger-fp';
  stranger.pub = { id: 'stranger-key', m: 'peer-m', sid: 'peer-sid' };
  const verify = globalThis.stanzePQ.idverify;
  globalThis.stanzePQ.idverify = () => JSON.stringify({ ok: true });

  // A seed is the room's own identity and nobody else: it can not smuggle a
  // roster past a page that has no list to check it against yet.
  gate.sealedOnClaim(rootPeer, { n: 0, admins: [OTHER, GUEST], by: OTHER, sig: 'c2ln' });
  check('a seed that names a second admin is refused', state.auth.n === -1, state.auth);

  // Nor does the anchor reach a step the root did not sign. This is the one
  // shape a cold joiner can not check today — it holds nothing, so a delegated
  // admin's step and a guest's own look alike — so it is refused rather than
  // trusted: an unreachable recovery step is worse than a closed one.
  gate.sealedOnClaim(stranger, {
    n: 2,
    admins: [stranger.id, GUEST],
    by: stranger.id,
    sig: 'c2ln',
  });
  check(
    'a step above the seed from a pair the room id does not name is refused',
    state.auth.n === -1,
    state.auth,
  );

  // Onto the chain at the root's own seed, then a step that skips a counter:
  // only the next one is taken.
  gate.sealedOnClaim(rootPeer, { n: 0, admins: [OTHER], by: OTHER, sig: 'c2ln' });
  gate.sealedOnClaim(rootPeer, { n: 2, admins: [OTHER, GUEST], by: OTHER, sig: 'c2ln' });
  check('a step that skips a counter is refused', state.auth.n === 0, state.auth);

  globalThis.stanzePQ.idverify = verify;
}

report();
