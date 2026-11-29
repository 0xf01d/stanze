/*
 A pair that restarts keeps its media, or it does not.

 `sealedRestart` is reached by three real paths: `sealedGapReset` when one sealed
 frame went missing, `sealedOnPub` when a rebundle names a different session, and
 `identity.ts` when this device's identity was reset. Each closes the
 RTCPeerConnection and nulls `peer.pc`, and then the pair is built again by
 `sealedPassDone` -> `connectPeer` -> `preparePeer`.

 `preparePeer` is the one place the transceivers are made, and it opens with
 `if (peer.tx) return;` - a pair that already holds transceivers does not get
 more. That guard is right, and it is why the restart has to clear `peer.tx`
 beside `peer.pc`: a new connection with the old `tx` on it is a connection
 whose transceivers belong to a closed pc, and the pair negotiates a data
 channel and nothing else. No audio, no video, no key frame, for the rest of the
 call, while the room says the link started again.

 This file drives the real modules and reads what `preparePeer` actually built.
 It fails on a tree where the restart leaves `tx` behind.
*/
'use strict';

import { check, client, pair, report, useState } from './pair-harness.mjs';

const { devices, handshake } = client;

useState();

const OTHER = '222222222222';

// A proven pair that has already been prepared: transceivers, transforms and
// the tracks of a running call. This is the state every pair is in when one of
// the three restart paths fires.
function running() {
  const peer = pair(OTHER);
  peer.pass = { done: true, finished: true, peerOk: true, id: 'pass' };
  peer.waiting = false;
  peer.sealed = true;
  devices.preparePeer(peer);
  return peer;
}

// built answers how many transceivers the pair holds and whether the peer
// connection that holds them is the one on the peer now.
const built = (peer) => {
  const tx = peer.tx || {};
  const kinds = Object.keys(tx);
  return {
    kinds,
    count: kinds.length,
    // A transceiver made on the old pc: the restart closed that pc, so a pair
    // still holding its tx is holding orphans.
    onCurrentPc: kinds.every((kind) => tx[kind] && tx[kind].sender),
  };
};

// ---- the pair a restart fires on is a running pair
{
  const peer = running();
  const before = built(peer);
  check('a prepared pair holds its three transceivers', before.count === 3, before);
  check('and its peer connection is the one they were made on', !!peer.pc && !peer.pc.closed, {
    closed: peer.pc && peer.pc.closed,
  });

  // The restart: the same call every one of the three paths makes.
  handshake.sealedRestart(peer, false);

  check('a restart closes and drops the peer connection', !peer.pc, { pc: !!peer.pc });
  // The bug: tx survives, so preparePeer refuses to build on the new pc and the
  // pair negotiates a data channel only.
  check(
    'a restart drops the transceivers with the connection they were made on',
    !peer.tx,
    { tx: peer.tx ? Object.keys(peer.tx) : null },
  );

  // And the consequence, stated as the thing a guest feels: the pair the proof
  // rebuilds must build transceivers on the connection it rebuilds, not inherit
  // the closed one's. A fresh connection is what `connectPeer` makes; this is
  // that step, so the count read back is this connection's own.
  peer.pass = { done: true, finished: true, peerOk: true, id: 'pass-2' };
  const pc = new globalThis.RTCPeerConnection();
  peer.pc = pc;
  devices.preparePeer(peer);
  check(
    'the rebuilt pair negotiates its transceivers on the new connection',
    pc.added === 3,
    { added: pc.added, tx: peer.tx ? Object.keys(peer.tx) : null },
  );
}

// ---- and the restart is not a widener: it still drops the keys
{
  const peer = running();
  peer.keys = { sendMedia: new Uint8Array(32), recvMedia: new Uint8Array(32) };
  peer.seqIn = 7;
  peer.seqOut = 7;
  peer.gen = 3;
  handshake.sealedRestart(peer, false);
  check('a restart still wipes the pair keys', !peer.keys, { keys: !!peer.keys });
  check('and gives the pair a new generation', peer.gen !== 3, { gen: peer.gen });
  check('and reopens the frame sequence', peer.seqIn === 0 && peer.seqOut === 0, {
    seqIn: peer.seqIn,
    seqOut: peer.seqOut,
  });
}

report();
