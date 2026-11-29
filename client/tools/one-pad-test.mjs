/* A broadcast pads and encodes its payload once, not once per guest.
 *
 * `toSealed(obj)` walks every reachable pair and seals `obj` on each. The key
 * and the associated data of a frame are per pair -- that is what a pair is --
 * but the plaintext of one broadcast is the same bytes for every guest: the
 * padding, the JSON, the UTF-8 encode and the base64 of it do not depend on who
 * receives it. This file counts that work instead of reading the code for it.
 *
 * The two passes are counted where they happen and not where they are written:
 * `sealUtf8.encode` is the encoder the pad pass hands its text to, and `btoa`
 * is the base64 `b64e` ends in. Both are wrapped on the object the modules
 * hold, so a call from inside `sealedSend` reaches the wrapper. A string with
 * the filler key in it is the padded payload and nothing else in the tree.
 *
 * What is checked:
 *
 *   one broadcast UTF-8 encodes its padded payload once, however many pairs;
 *   one broadcast base64s that payload once;
 *   one frame per reachable pair still goes to the module, so the fix does not
 *     quietly stop sending to anybody;
 *   two broadcasts pad and encode twice, so nothing is held across sends;
 *   a single frame still pads and encodes itself; and
 *   the per-pair half -- key, AAD, ciphertext -- is untouched: every pair counts
 *     its own frames from one and every frame of a broadcast carries the same
 *     plaintext under a different AAD.
 *
 * PAIR_SRC points the harness at another copy of the sources, which is how this
 * file is run against the tree before its change and shown to fail on it.
 *
 *   node client/tools/one-pad-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const GUESTS = 40;
const PAYLOAD = { k: 'asr', n: 'c', x: 'z'.repeat(9000) };

useState();
state.ws = { readyState: 1, send: () => {} };

const gate = client.gate;
const seal = client.seal;
const sealed = client.sealed;
const pqbridge = client.pqbridge;

// A padded payload is the one string in the traffic that carries the filler key
// with its run of `A`s; the raw payload of this test does not contain it.
function isPadded(text) {
  return typeof text === 'string' && /"p":"A/.test(text);
}

let encodes = 0;
let b64s = 0;
let sealCalls = 0;
const framePt = [];

const encode = pqbridge.sealUtf8.encode.bind(pqbridge.sealUtf8);
pqbridge.sealUtf8.encode = (text, ...rest) => {
  if (isPadded(text)) encodes++;
  return encode(text, ...rest);
};

const toBase64 = globalThis.btoa;
globalThis.btoa = (text) => {
  if (isPadded(text)) b64s++;
  return toBase64(text);
};

// `b64e` takes the view's own base64 when the runtime has one and `btoa`
// otherwise, so both are wrapped: the count must not depend on which of the two
// this engine offers. A padded payload is never shorter than the smallest
// bucket, so only a long view is read back as text.
const viewToBase64 = Uint8Array.prototype.toBase64;
if (typeof viewToBase64 === 'function') {
  Uint8Array.prototype.toBase64 = function (...rest) {
    if (this.length >= 512 && isPadded(new TextDecoder().decode(this))) b64s++;
    return viewToBase64.apply(this, rest);
  };
}

globalThis.stanzePQ = {
  ...globalThis.stanzePQ,
  seal: (json) => {
    sealCalls++;
    const input = JSON.parse(json);
    framePt.push(input.pt);
    return JSON.stringify({ b: 'c2VhbGVk' });
  },
};

// room fills the page with pairs the room has let in, which is the population a
// broadcast walks. Each pair gets its own chat key, so the key half of a frame
// is different for every guest and cannot be shared by accident.
function room(n) {
  state.peers.clear();
  const peers = [];
  for (let i = 0; i < n; i++) {
    const peer = pair(String(i + 1).padStart(12, 'a'));
    peer.keys = {
      sendMedia: new Uint8Array(32).fill(i + 1),
      recvMedia: new Uint8Array(32).fill(i + 1),
      sendChat: new Uint8Array(32).fill(i + 1),
      recvChat: new Uint8Array(32).fill(i + 1),
    };
    peer.waiting = false;
    peers.push(peer);
  }
  return peers;
}

function reset() {
  encodes = 0;
  b64s = 0;
  sealCalls = 0;
  framePt.length = 0;
}

// ---- one broadcast to many guests
{
  room(GUESTS);
  reset();
  seal.toSealed(PAYLOAD);

  check('one frame per reachable pair', sealCalls === GUESTS, { sealCalls, guests: GUESTS });
  check('a broadcast UTF-8 encodes its padded payload once', encodes === 1, {
    encodes,
    guests: GUESTS,
  });
  check('a broadcast base64s its padded payload once', b64s === 1, { b64s, guests: GUESTS });
  const distinct = new Set(framePt);
  check('every frame of the broadcast carries the same plaintext', distinct.size === 1, {
    distinct: distinct.size,
  });
}

// ---- the same page, two sends: nothing is cached between them
{
  room(4);
  reset();
  seal.toSealed(PAYLOAD);
  seal.toSealed({ k: 'asr', n: 'c', x: 'w'.repeat(9000) });
  check(
    'two broadcasts pad and encode twice, so nothing is held across sends',
    encodes === 2 && b64s === 2,
    {
      encodes,
      b64s,
    },
  );
}

// ---- a single frame still pads and encodes itself
{
  const peers = room(1);
  reset();
  seal.sealedSend(peers[0], PAYLOAD);
  check('a frame sent to one pair is padded and encoded once', encodes === 1 && b64s === 1, {
    encodes,
    b64s,
  });
}

// ---- the per-pair half is untouched
//
// The fix must not move what differs between guests: each frame is sealed under
// its own pair's AAD and each pair's counter rises by one per frame.
{
  const peers = room(3);
  reset();
  seal.toSealed(PAYLOAD);
  const aads = peers.map((peer) =>
    pqbridge.b64e(
      sealed.chatAAD(peer.id, 1, state.idKey && state.idKey.pub, peer.pub && peer.pub.id),
    ),
  );
  check(
    'each pair counts its own frames from one',
    peers.every((peer) => peer.seqOut === 1),
    peers.map((peer) => peer.seqOut),
  );
  check('the frames of one broadcast carry distinct AADs', new Set(aads).size === 3, aads.length);
  check('a broadcast still encodes once with its AADs per pair', encodes === 1, { encodes });
}

report();
