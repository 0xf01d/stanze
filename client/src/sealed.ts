/*
 Opaque payloads, the base64 and AAD helpers, and the sealed channel of a pair.
*/

import { state } from './state.js';
import { pairLabel, shortPeer } from './pair.js';
import { b64e, encOpaque, pqCall, pqModule, sealUtf8 } from './pqbridge.js';
import { send } from './wire.js';
import { connectPeer, onCandidate, onDescription } from './peers.js';
import { sealedSetE2E } from './gate.js';

// Both ends of a pair write the AAD in the same order, so each side names the
// two long-term identities by their fingerprints in one fixed order (low, high
// as strings, which the pair already uses to pick who initiates). A transcript
// captured from one pair therefore can not be opened by a pair with any other
// identity, even one that shares a peer id, and the order can not be swapped on
// a receiver that is not sure who is who.
function identityNames(_peerId, selfId, peerIdKey) {
  const a = String(selfId || '?');
  const b = String(peerIdKey || '?');
  return a < b ? a + ' ' + b : b + ' ' + a;
}

// The associated data names the protocol version, the pair, both identities and
// the sequence number of the frame, so a blob sealed for one pair can not be
// replayed into another, one captured frame can not be shown twice, and a
// peer's sealed line can not be lifted onto a pair where that peer id names a
// different identity.
export function chatAAD(peerId, seq, selfId, peerIdKey) {
  return sealUtf8.encode(
    'pq-e2e v2 chat ' +
      pairLabel(peerId) +
      ' id ' +
      identityNames(peerId, selfId, peerIdKey) +
      ' ' +
      seq,
  );
}

// A file chunk uses the chat key of the pair and the same shape of associated
// data: the version, the pair, both identities, the sender, the transfer id and
// the chunk number. The sender id is written the same way on both sides, so a
// chunk can not be moved to another pair, another transfer or another identity,
// and the chunk number must rise by one in the order the data channel delivers
// it.
export function fileAAD(peerId, fromId, xfer, seq, selfId, peerIdKey) {
  return sealUtf8.encode(
    'pq-e2e v2 file ' +
      pairLabel(peerId) +
      ' id ' +
      identityNames(peerId, selfId, peerIdKey) +
      ' from ' +
      String(fromId) +
      ' ' +
      xfer +
      ' ' +
      seq,
  );
}

// sealingAvailable answers the only question that matters for the media: can
// this browser put every encoded frame through the worker before it leaves? A
// browser without the transform would send the microphone and the camera in the
// clear, so the answer gates the media, not just a badge.
export function sealingAvailable() {
  return (
    typeof RTCRtpScriptTransform === 'function' &&
    typeof RTCRtpSender !== 'undefined' &&
    'transform' in RTCRtpSender.prototype &&
    typeof RTCRtpReceiver !== 'undefined' &&
    'transform' in RTCRtpReceiver.prototype
  );
}

// ------------------------------------------------------------- opaque payloads
export function sealedSendOpaque(to, obj) {
  send({ t: 'enc', to, b: encOpaque(obj) });
}

// ------------------------------------------------------------ the pair cache
//
// Two strings of a pair are constant for the life of its keys, and both were
// rebuilt for every frame of every burst: the chat key that leaves as base64 on
// every seal, and the head of the associated data, which names the version, the
// pair and two identities and is the same hundred bytes on frame one and frame
// nine hundred. A walking guest in a forty-guest room rebuilt each of them
// about thirteen hundred times a second.
//
// Each is cached against the values it was made from, compared field by field:
// a re-handshake that installs a new key, a new session id or a new identity is
// a miss and never a stale hit, and nothing has to remember to clear anything,
// because the inputs are the key of the cache. `sealedCacheBuilds` counts real
// computations, which is what a harness asserts on.
type Cached = { from: any; value: string };

let cacheBuilds = 0;

export function sealedCacheBuilds(): number {
  return cacheBuilds;
}

// sendKeyB64 is the base64 of the key this page seals to a pair with. It is
// held on the peer, so the peer leaving takes it with it.
export function sendKeyB64(peer: any): string {
  const bytes = peer && peer.keys && peer.keys.sendChat;
  const hit: Cached | undefined = peer && peer.sendKeyCache;
  if (hit && hit.from === bytes) return hit.value;
  cacheBuilds++;
  const made = { from: bytes, value: bytes ? b64e(bytes) : '' };
  if (peer) peer.sendKeyCache = made;
  return made.value;
}

// aadHead is the head of an AAD: every field of it but the counter, which is
// the only thing that changes between two frames of one pair. The inputs are
// compared one by one, because building the string is the cost being avoided,
// and the slot (the shape of the frame, and for a file chunk its transfer) is
// part of the key, so a chat line and a position frame of one pair never share
// a head. A pair keeps one head per slot it actually uses.
function aadHead(peer: any, slot: string, build: () => string): string {
  const fields = [state.self, state.idKey && state.idKey.pub, peer.pub && peer.pub.id];
  const heads = peer && (peer.aadHeads || (peer.aadHeads = {}));
  const hit = heads && heads[slot];
  if (hit && hit.fields.every((v: any, i: number) => v === fields[i])) return hit.value;
  cacheBuilds++;
  const value = build();
  if (heads) heads[slot] = { fields, value };
  return value;
}

// chatHead is chatAAD without its counter, trailing space and all, so
// `aadOf(chatHead(peer), n)` is byte for byte `chatAAD(..., n)`.
export function chatHead(peer: any): string {
  return aadHead(peer, 'chat', () => {
    const text = chatAAD(peer.id, 0, state.idKey && state.idKey.pub, peer.pub && peer.pub.id);
    return decode(headWithoutTail(text));
  });
}

// fileHead is fileAAD without its counter, for the same reason. The sender and
// the transfer are in the slot because they are in the AAD.
export function fileHead(peer: any, fromId: string, xfer: string): string {
  return aadHead(peer, 'file ' + String(fromId) + ' ' + String(xfer), () => {
    const text = fileAAD(
      peer.id,
      fromId,
      xfer,
      0,
      state.idKey && state.idKey.pub,
      peer.pub && peer.pub.id,
    );
    return decode(headWithoutTail(text));
  });
}

// headWithoutTail answers an AAD up to and including the space that introduces
// the counter, which is exactly what chatAAD/fileAAD write before it. It is
// written once so a head can not be spelled two ways.
function headWithoutTail(text: Uint8Array): Uint8Array {
  let end = text.length;
  while (end > 0 && text[end - 1] !== 0x20) end--;
  // The space stays in the head: `aadOf` appends the counter to it and nothing
  // else, which is what `chatAAD`/`fileAAD` write between the two.
  return text.subarray(0, end);
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

// aadOf is the second half of chatAAD/fileAAD for a caller that cached the
// first: the head carries its own trailing space.
export function aadOf(head: string, seq: number): Uint8Array {
  return sealUtf8.encode(head + seq);
}

// ----------------------------------------------------------- one crossing
//
// The seal is flat in payload size: the crossing costs what it costs and the
// AES-GCM under 60 bytes is noise beside it. A room seals one frame per guest
// per tick, so the crossing and not the cipher is what a forty-guest room pays.
// These two send a whole burst through `sealMany` in one call and answer one
// blob per entry, in the order they were given.
//
// A burst fails whole. A caller that took a half answer would spend sequence
// numbers on frames that never went, which desyncs both counters of a pair for
// the rest of the call and reads as a link that keeps failing. A null in the
// answer means the module refused the burst, and the caller sends nothing.
//
// The fallback is a page whose wasm is older than its app.js, which is a
// partial deploy and not a normal state (both are served under the same build
// query): one `seal` per frame costs exactly what it cost before.
function sendBatch(many: any[], shared: any): any[] {
  const mod: any = pqModule();
  if (!mod) return many.map(() => null);
  let blobs: any[] | null = null;
  if (typeof mod.sealMany === 'function') {
    const out = pqCall((json: string) => mod.sealMany(json), { ...shared, many });
    if (out && Array.isArray(out.b) && out.b.length === many.length) blobs = out.b;
  } else {
    blobs = many.map((frame: any) => {
      const one = pqCall((json: string) => mod.seal(json), { ...shared, ...frame });
      return one && one.b ? one.b : null;
    });
  }
  if (!blobs) return many.map(() => null);
  return blobs.map((b: any) => (typeof b === 'string' ? b : null));
}

// sealBatch seals one frame per entry, each with its own text: the position
// frame of a burst, whose counter differs per pair.
export function sealBatch(entries: { peer: any; aad: Uint8Array; pt: Uint8Array }[]): any[] {
  return sendBatch(
    entries.map((entry) => ({
      key: sendKeyB64(entry.peer),
      aad: b64e(entry.aad),
      pt: b64e(entry.pt),
    })),
    {},
  );
}

// sealBatchShared seals one encoded plaintext for many pairs, which is what a
// broadcast is: the same bytes for every guest and only the AAD differs. The
// text travels once, so the module decodes it once.
export function sealBatchShared(entries: { peer: any; aad: Uint8Array }[], pt: string): any[] {
  return sendBatch(
    entries.map((entry) => ({ key: sendKeyB64(entry.peer), aad: b64e(entry.aad) })),
    { pt },
  );
}

// ------------------------------------------------------------- sealed signaling
// The code of a pair is derived from the keys of that pair, never from the
// local self test: that one is ours alone and proves nothing about the other
// side. A mesh has one pair per two guests, so two different codes in one room
// are normal and only the code of one pair can be checked by voice. A pair
// whose key confirmation failed is the alarm, and it stays on that pair.
export function sealedRoomCodes() {
  const codes = new Set();
  for (const peer of state.peers.values()) if (peer.sas) codes.add(peer.sas);
  return codes;
}

export function sealedFailedPairs() {
  const out: any[] = [];
  for (const peer of state.peers.values()) if (peer.ready === 'failed') out.push(peer);
  return out;
}

export function sealedPairNames(pairs) {
  return pairs.map((peer) => peer.name || shortPeer(peer.id)).join(', ');
}

export async function sealedOnOffer(peer, sdp) {
  if (state.leaving) return;
  // The answer is made from the keys the worker holds. A first frame without
  // them stays sealed, and no retry brings it back.
  if (peer.keyPromise && !(await peer.keyPromise.catch(() => false))) {
    sealedSetE2E(peer, 'failed');
    return;
  }
  if (!state.peers.has(peer.id)) return; // the peer left while the keys installed
  const target = connectPeer(peer.id, false);
  for (const cand of target.candEarly || []) onCandidate(target, cand);
  target.candEarly = [];
  await onDescription(target, 'offer', sdp);
}
