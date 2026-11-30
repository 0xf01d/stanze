/* The signature of a handshake lands on the pair it was started for.
 *
 * `sealedSigned` awaits the identity signature, then holds the agreed keys, the
 * transcript and the signature on the pair. The peer can restart its handshake
 * during that await: `sealedRestart` bumps `peer.gen` and wipes the keys. A
 * result that lands after that restart belongs to the old handshake, and it
 * must not put the old keys, transcript or signature back on the pair.
 *
 * This page is the responder here, the side whose `sealedRespond` awaits its own
 * signature after it answers a hello. Two runs go through the sealed dispatcher:
 *
 *   restart  the hello arrives, the signature is held, a gap on the pair starts
 *            it again, the signature resolves. The pair must hold no keys, no
 *            transcript and no signature, and the page must send no `ok`.
 *   plain    the same hello with no restart lands. The pair must hold the keys,
 *            the transcript and the signature, and the page must send its `ok`.
 *            This run fails on a tree that drops every result.
 *
 *   node client/tools/sealed-signed-test.mjs
 *   PAIR_SRC=/path/to/an/older/src node client/tools/sealed-signed-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { handshake, sealed } = client;

const OTHER = '222222222222';
// The high id, so this page answers a hello and sends none of its own.
const SELF_HI = 'ffffffffffff';
const HELLO = { k: 'hello', epk: 'epk', ct: 'ct', sid: 'peer-sid', sig: 'peer-sig' };
const BUNDLE = { k: 'pub', x: 'peer-x', m: 'peer-m', sid: 'peer-sid' };

// The module answers the hello with this bundle. The stub `open` in the harness
// already hands a chosen plaintext to any frame, so only the answer is set here.
function stubModule() {
  globalThis.stanzePQ.respond = () =>
    JSON.stringify({
      keys: {
        sendMedia: 'c2VuZA==',
        recvMedia: 'cmVjdg==',
        sendChat: 'c2VuZGNoYXQ=',
        recvChat: 'cmVjdmNoYXQ=',
        sas: 'sas-held',
      },
      confirm: 'tag-held',
      transcript: 'transcript-2',
      epk: 'epk',
      ct: 'ct',
    });
}

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

// run drives one hello through the dispatcher. `restart` starts the pair again
// while the signature of this page is still in flight.
async function run(restart) {
  useState();
  state.self = SELF_HI;
  state.identity = {
    xsk: new Uint8Array(32).fill(1),
    dk: new Uint8Array(32).fill(2),
    xpub: 'xpub',
    ek: 'ek',
  };
  const peer = pair(OTHER);
  peer.pub.id = 'peerkey-' + OTHER;
  peer.initiator = false;
  // A hello is answered only before this side holds keys of its own.
  peer.keys = null;
  peer.keysInstalled = false;
  stubModule();
  let release = null;
  state.idKey = {
    pub: 'idkey-shadow',
    kind: 'ed25519',
    fp: 'fp-shadow',
    sign: () =>
      new Promise((resolve) => {
        release = () => resolve('sig-held');
      }),
  };
  try {
    handshake.sealedHandleOpaque(peer.id, sealed.encOpaque(HELLO));
    await settle();
    const reached = typeof release === 'function';
    if (!reached) return { reached };
    if (restart) {
      // A frame that skips a number on the pair is a gap, and a gap starts the
      // pair again: new generation, no keys, no transcript.
      handshake.sealedHandleOpaque(
        peer.id,
        sealed.encOpaque({ k: 'app', q: peer.seqIn + 2, b: 'c2VhbGVk' }),
      );
      await settle();
      // The bundle the restarted pair re-sends is answered by this page only
      // when it names a session, so this frame keeps the pair in one piece.
      handshake.sealedHandleOpaque(peer.id, sealed.encOpaque(BUNDLE));
      await settle();
    }
    release();
    await settle();
    return {
      reached,
      keys: peer.keys,
      transcript: peer.transcript,
      sig: peer.mySig,
      ready: peer.ready,
      sentConfirm: peer.sentConfirm,
      gen: peer.gen,
      peers: state.peers.get(peer.id) === peer,
    };
  } finally {
    delete globalThis.stanzePQ.respond;
  }
}

// ---- restart: a result that lands after a restart stays off the pair
{
  const r = await run(true);
  check('the hello reaches the signature of this page', r.reached === true, r.reached);
  check('after a restart during the await the pair holds no keys', !r.keys, {
    keys: r.keys ? Object.keys(r.keys) : null,
  });
  check('after a restart during the await the pair holds no transcript', r.transcript === null, {
    transcript: r.transcript,
  });
  check('after a restart during the await the pair keeps no signature', r.sig === '', {
    sig: r.sig,
  });
  check(
    'after a restart during the await the pair is not handshake-ready',
    r.ready !== 'handshake',
    {
      ready: r.ready,
    },
  );
  check('after a restart during the await the page sends no ok', r.sentConfirm === false, {
    sentConfirm: r.sentConfirm,
  });
  check('the restarted pair is still the one in the map', r.peers === true);
}

// ---- plain: the same hello with no restart lands
{
  const r = await run(false);
  check('the hello reaches the signature of this page', r.reached === true, r.reached);
  check('without a restart the pair holds the agreed keys', !!r.keys, {
    keys: r.keys ? Object.keys(r.keys) : null,
  });
  check('without a restart the pair holds the new transcript', r.transcript === 'transcript-2', {
    transcript: r.transcript,
  });
  check('without a restart the pair keeps the signature', r.sig === 'sig-held', { sig: r.sig });
  check('without a restart the pair is handshake-ready', r.ready === 'handshake', {
    ready: r.ready,
  });
  check('without a restart the page sends its ok', r.sentConfirm === true, {
    sentConfirm: r.sentConfirm,
  });
}

report();
