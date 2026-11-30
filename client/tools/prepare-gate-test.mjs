/* The media path stays behind the pair proof.
 *
 * preparePeer builds the transceivers, the frame transforms and the tracks of
 * one pair, which is work a page does for a guest it has proved and not for a
 * stranger. Three places reach it: the initiator's own connection, the
 * description that answers an offer, and the key-frame request. Each is driven
 * here on a pair that has not proved the room passphrase, and each has to be a
 * no-op that leaves the hold behind, because the hold is what the proof picks
 * up. Then the whole path is driven through the real dispatcher: the passphrase
 * exchange completes on one frame, and the prepare it held has to run.
 *
 *   node client/tools/prepare-gate-test.mjs
 */
'use strict';

import { check, client, deliver, pair, posted, report, useState } from './pair-harness.mjs';

const { peers, handshake, sealed: sealing } = client;

useState();
const OTHER = '222222222222';

// ---- the initiator's own connection
{
  const peer = pair(OTHER);
  check('the initiator of an unproved pair gets no transceiver', peer.pc.added === 0, {
    added: peer.pc.added,
    tx: !!peer.tx,
  });
  check('the initiator of an unproved pair leaves the prepare held', peer.prepareHeld === true, {
    prepareHeld: peer.prepareHeld,
  });
}

// ---- the description that answers an offer
//
// The polite side builds its transceivers after setRemoteDescription, so this
// is the second way in. An answer is only applied over a local offer, which is
// the state a browser is in when one arrives.
for (const kind of ['offer', 'answer']) {
  const peer = pair(OTHER);
  if (kind === 'answer') peer.pc.signalingState = 'have-local-offer';
  let threw = '';
  try {
    await peers.onDescription(peer, kind, 'v=0');
  } catch (err) {
    threw = String(err);
  }
  const what = kind === 'offer' ? 'an offer' : 'an answer';
  check(
    what + ' applied to an unproved pair builds no transceiver',
    peer.pc.added === 0 && !threw,
    {
      added: peer.pc.added,
      tx: !!peer.tx,
      threw,
    },
  );
  check(what + ' leaves the prepare held', peer.prepareHeld === true, {
    prepareHeld: peer.prepareHeld,
  });
}

// ---- the key-frame request
//
// It travels as a frame of its own rather than a sealed application frame,
// because it carries nothing.
{
  const peer = pair(OTHER);
  posted.length = 0;
  handshake.sealedHandleOpaque(peer.id, sealing.encOpaque({ k: 'key' }));
  check('an unproved pair asks the worker for no key frame', posted.length === 0, posted);
  peer.pass = { id: 'pass', mine: '', peerOk: false, finished: true, done: true };
  handshake.sealedHandleOpaque(peer.id, sealing.encOpaque({ k: 'key' }));
  const asked = posted.filter((msg) => msg.type === 'keyframe');
  check('a proved pair does ask for its key frame', asked.length === 1, posted);
}

// ---- the hold is picked up at the proof
//
// The real path: the passphrase exchange is finished on this side and only the
// peer's confirmation is missing, which is the state the last frame arrives in.
{
  const peer = pair(OTHER);
  check('the pair starts with no transceiver', peer.pc.added === 0 && !peer.tx, peer.pc.added);
  peer.pass = { id: 'pass-2', mine: 'mine', peerOk: false, finished: true, done: false };
  deliver(peer.id, 1, { k: 'spakeok', c: 'tag' });
  check('the last proof frame completes the passphrase', peer.pass.done === true, {
    pass: peer.pass,
  });
  check('the proof builds the transceivers it held', !!peer.tx && peer.pc.added === 3, {
    tx: peer.tx ? Object.keys(peer.tx) : null,
    added: peer.pc.added,
  });
}

report();
