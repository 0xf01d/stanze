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

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const ROOT = 'aaaa-aaaa-aaaa-aaaa-aaaa';
const ROOT_ROOM = ROOT + '-room';
const GUEST = '111111111111';
const OTHER = '222222222222';

useState();

const gate = client.gate;
const sealed = client.sealed;

// The sealer is the one seam that sees the plaintext of an outgoing frame, so
// the test records what each pair was actually handed. The frame still goes out
// through the real path; only the ciphertext is a stub.
let handed = [];

globalThis.stanzePQ = {
  ...globalThis.stanzePQ,
  seal: (json) => {
    const input = JSON.parse(json);
    try {
      const text = new TextDecoder().decode(sealed.b64d(input.pt));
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
  const label = sealed.pairLabel(peer.id);
  const tag = 'pq-e2e v2 chat ' + label + ' id ' + names + ' ';
  return handed
    .filter((one) => one.obj && one.obj.k === 'claim')
    .filter((one) => {
      const aad = new TextDecoder().decode(sealed.b64d(one.aad));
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
  check('a page that holds no claim answers the question with silence', claimsFor(peer).length === 0, {
    frames: claimsFor(peer),
  });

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
  check('a pair with no proof is not sent the role list', claimsFor(unproved).length === 0, claimsFor(unproved));
  check('a pair whose proof has not finished is not sent it', claimsFor(half).length === 0, claimsFor(half));
  check('the proved pair in the same room is told', claimsFor(ok).length === 1, claimsFor(ok));

  // And a page that never seeded a claim sends nothing at all, which is the
  // guard that keeps an empty claim off the wire.
  roomAs(OTHER);
  const fresh = proved('121212121212');
  gate.sealedSendClaim(fresh);
  check('an empty claim is never answered onto the wire', claimsFor(fresh).length === 0, claimsFor(fresh));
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
  gate.sealedOnClaim(signer, { n: 3, admins: [GUEST, signer.id, added], by: signer.id, sig: 'c2ln' });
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

// ---- delivery is not the whole of #86: a guest page adopts no claim at all
//
// This is the part the issue's diagnosis misses, and it is why the browser
// assertion cannot pass on delivery alone. Step 0 and step 1 in sealedOnClaim
// both require this page to be the room's own root: `isRootOwner(root)` for
// step 0, and `state.auth.by === state.self` for step 1. A page that joined a
// room somebody else made is neither, so it refuses every step and stays at
// n = -1 however many claims reach it.
//
// The check below pins the current rule rather than changing it: the root check
// and the counter rule are an authorization decision, and a delivery fix is not
// the place to move them. When the rule is widened on purpose, this check is
// the one that has to be rewritten.
{
  roomAs(GUEST); // a guest in the root's room, proved pair, claim arrives
  const rootPeer = pair('222222222222');
  rootPeer.proven = true;
  rootPeer.fp = ROOT;
  rootPeer.pub = { id: 'root-key', m: 'peer-m', sid: 'peer-sid' };
  const verify = globalThis.stanzePQ.idverify;
  globalThis.stanzePQ.idverify = () => JSON.stringify({ ok: true });

  gate.sealedOnClaim(rootPeer, { n: 0, admins: ['222222222222'], by: '222222222222', sig: 'c2ln' });
  gate.sealedOnClaim(rootPeer, {
    n: 1,
    admins: ['222222222222', GUEST],
    by: '222222222222',
    sig: 'c2ln',
  });
  globalThis.stanzePQ.idverify = verify;

  check(
    'a guest page in a rooted room still adopts no claim: the gate, not the delivery',
    state.auth.n === -1 && state.admins.size === 0,
    { auth: state.auth, admins: [...state.admins] },
  );
}

report();
