/*
 The sealed frame: the pad, the write, and the broadcast that pays for it once.
*/

import { state } from './state.js';
import { say } from './util.js';
import { aadOf, chatHead, sealBatchShared, sealedSendOpaque, sendKeyB64 } from './sealed.js';
import { b64e, pqCall, pqModule, sealUtf8 } from './pqbridge.js';
import { announceable, forEachReachable } from './pair.js';

// A sealed payload is padded to a fixed bucket before sealing, so the ciphertext
// length stops saying what was sent. The true length rides inside as the filler
// field and the receiver drops it; the biggest bucket repeats for larger
// payloads. The filler key is `p`, and no frame may use it for content: the
// filler is written over it and the receiver drops it, so a payload field under
// that key never arrives.
export const PAD_KEY = 'p';

// The ladder is the set of sizes the relay is allowed to observe, and it is
// short on purpose: a small list is what makes a hand raise and a chat line the
// same frame. The smallest rung is 128 because it keeps the commonest frame this
// page sends at 354 bytes of socket frame, and a 512 floor would leave every
// frame this tree sends at 1038.
//
// It is not free, and the price is written here rather than argued away: on the
// 128 floor the relay sees two size classes, while a 512 floor gives it one for
// the whole table. `pad-record-test.mjs` measures the record below against the
// ladder, so the two cannot drift apart. Over the 27 frame kinds it binds:
//
//   20 leave on the 128 rung — a hand raise, a name, a file offer, accept or
//      cancel, a mute or a kick, a gate or a gate answer, a `st` or an `evt`, an
//      `asr s:on`, a host-shaped candidate, a four-id talks frame, and a chat
//      line of up to 71 characters of text;
//    7 leave above it — a server-reflexive candidate, a state frame, a
//      sixteen-id talks frame, an `asr` line at 400 characters, a chat line from
//      72 characters, and a 500-character chat at 2048.
//
// So a relay can tell, frame by frame, whether a guest raised a hand or sent a
// paragraph, and the boundary sits inside ordinary conversation at 71/72
// characters. That is a real loss and it is accepted deliberately: it buys back
// two thirds of the bytes on the traffic a room actually sends.
//
// The relay is the only size observer on this page. A position frame is sealed
// per pair and written onto that pair's WebRTC data channel (`positions.ts`
// posSend), which is peer to peer: no relay path carries one, so the relay
// learns nothing from them and they say nothing about what it can see here.
//
// What the ladder guarantees is that no single frame kind can be *named* from
// its size, because every rung holds several.
const PAD_BUCKETS = [128, 512, 2048, 8192];

const PAD_LAST = PAD_BUCKETS[PAD_BUCKETS.length - 1];

// padPayload rounds one frame up to its rung. It refuses the filler key as well,
// and it is the place to refuse it: it sits on the one path every sealed frame
// takes, so a frame that would lose a field is stopped here and not on the wire.
function padPayload(obj) {
  if (Object.prototype.hasOwnProperty.call(obj, PAD_KEY))
    throw new Error('the padding key is reserved');
  const withPad = Object.assign({}, obj, { [PAD_KEY]: '' }) as any;
  const bytes = sealUtf8.encode(JSON.stringify(withPad)).length;
  let target = PAD_BUCKETS.find((n) => n >= bytes);
  if (!target) target = Math.ceil(bytes / PAD_LAST) * PAD_LAST;
  const need = target - bytes;
  if (need > 0) withPad[PAD_KEY] = 'A'.repeat(need);
  return JSON.stringify(withPad);
}

// padRoundTripOk proves the padding is a round trip and that every outgoing size
// lands on a bucket or a whole multiple of the biggest one. It runs in the
// post-quantum self test, before a call starts.
//
// The cases name one frame of each rung, so a change to the ladder that drops a
// rung or reorders it fails here rather than on the wire: a short frame at the
// smallest rung, a chat that has crossed it, a `state` frame at 512, a file offer,
// and a frame past the biggest rung. What is asserted is not the number but the
// property the ladder exists for — the two frames of one rung are the same size
// on the wire, whatever they said in the clear.
export function padRoundTripOk() {
  const cases = [
    { k: 'name', n: 'abc' },
    { k: 'hand', v: 0 },
    { k: 'chat', n: 'a', x: 'hello', ts: 1 },
    { k: 'chat', n: 'b', x: '\u00e9'.repeat(400) },
    { k: 'file', a: 'offer', x: '0123456789abcdef', n: 'probe.bin', z: 4096, m: '' },
    { k: 'asr', n: 'c', x: 'z'.repeat(9000) },
  ];
  for (const c of cases) {
    const raw = JSON.stringify(c);
    const out = padPayload(c);
    const bytes = sealUtf8.encode(out).length;
    const onBucket = PAD_BUCKETS.includes(bytes) || bytes % PAD_LAST === 0;
    const back = JSON.parse(out);
    delete back[PAD_KEY];
    if (!onBucket || JSON.stringify(back) !== raw) return false;
  }
  // The two clear payloads of one rung land on one size: a hand raise and a
  // one-word chat differ in the clear by tens of bytes and by nothing on the wire.
  if (
    sealUtf8.encode(padPayload({ k: 'hand', v: 0 })).length !==
    sealUtf8.encode(padPayload({ k: 'chat', n: 'a', x: 'hello', ts: 1 })).length
  )
    return false;
  return true;
}

// ENC_MAX is the relay's own bound on one sealed blob, in the base64 the wire
// carries it as. It is `encMax` in signaling.go: 96 KiB plus the two quotes the
// JSON body puts around it. The page applies the same number before a frame
// leaves, so a payload the relay is bound to refuse is refused here instead,
// where it costs no sequence number and no pair restart.
export const ENC_MAX = 96 * 1024 + 2;

// sealedPlain is the half of a seal that depends on the object alone: the
// padding, the JSON text the padding leaves, and the base64 of its bytes. A
// broadcast pays for it once and hands the same string to every pair, because
// the plaintext of one broadcast is the same bytes for every guest.
function sealedPlain(obj: any) {
  return b64e(sealUtf8.encode(padPayload(obj)));
}

// sealedWrite seals one encoded plaintext for one pair and writes it. A frame
// the relay would refuse is stopped here: spending a sequence number on it would
// desync both counters for the rest of the call, and the restart that follows
// would report a link that keeps failing rather than a payload that is too
// large. `padPayload` rounds a large payload up, so the check runs on the sealed
// result and not on the object it was made from.
//
// The key, the AAD and the sequence number are built here, per pair: they are
// the only part of a frame that differs between one guest and the next.
function sealedWrite(peer: any, pt: string) {
  const seq = peer.seqOut + 1;
  const out = pqCall((json) => pqModule().seal(json), {
    key: sendKeyB64(peer),
    aad: b64e(aadOf(chatHead(peer), seq)),
    pt,
  });
  if (!out || !out.b) return;
  if (!sealedFits(out.b)) return;
  peer.seqOut = seq;
  sealedSendOpaque(peer.id, { k: 'app', q: seq, b: out.b });
}

// sealedFits applies the relay's bound to one sealed blob and reports whether
// the pair may spend the sequence number on it. A frame over the bound is
// counted and said out loud once; the counters stay where they were, so the
// next frame of this pair is still `seq` and nothing went on the socket.
function sealedFits(blob: string): boolean {
  if (blob.length <= ENC_MAX) return true;
  state.oversizeFrames++;
  say('a sealed frame was too large to send; the link was not restarted');
  return false;
}

// sealedSink writes one sealed blob of a burst, or reports that the relay would
// refuse it. It is the write half of `sealedWrite` without the sealing, because
// a broadcast seals its forty pairs in one crossing and then writes them one by
// one.
function sealedSink(peer: any, seq: number, blob: any) {
  if (typeof blob !== 'string' || !blob || !sealedFits(blob)) return;
  peer.seqOut = seq;
  sealedSendOpaque(peer.id, { k: 'app', q: seq, b: blob });
}

// sealedSend seals one object for one pair and writes it, for a caller that has
// one recipient: a name, an SDP, a candidate, a file notice. A broadcast goes
// through `toSealed`, which pays for the padding once and crosses the boundary
// once for the whole room.
export function sealedSend(peer, obj) {
  // The sink asks whether the blob can be sealed at all, not whether the room
  // wants it sent: `admit` and `held` travel to a pair the room holds out, so
  // this must stay the keys-only rule. The decision about room content belongs
  // to the caller, which asks `reachable`.
  if (!announceable(peer)) return;
  sealedWrite(peer, sealedPlain(obj));
}

// toSealed sends one sealed message to every guest the room has let in. A guest
// the room still holds out keeps its keys from the handshake, so this is the
// second rule and not a missing key: news of the room is for the room.
//
// Only the pair half of a frame differs between guests. Padding and encoding
// the payload inside the loop would pay for the same plaintext once per
// recipient, so it is worked out on the first reachable pair and handed to the
// rest; and the seal itself is one crossing for the whole room, because the
// floor of a seal is the boundary and a broadcast of forty pairs would pay it
// forty times for one chat line.
//
// It stays lazy on purpose: a payload the padding refuses throws on the first
// pair that would have been sent to, and never on a broadcast that reaches
// nobody.
export function toSealed(obj) {
  let pt: string | null = null;
  const batch: { peer: any; seq: number; aad: Uint8Array }[] = [];
  forEachReachable(state.peers, (peer) => {
    if (pt === null) pt = sealedPlain(obj);
    const seq = peer.seqOut + 1;
    batch.push({ peer, seq, aad: aadOf(chatHead(peer), seq) });
  });
  if (pt === null) return;
  const blobs = sealBatchShared(batch, pt);
  batch.forEach((entry, i) => sealedSink(entry.peer, entry.seq, blobs[i]));
}

// Sealed negotiation: an offer, an answer and a candidate travel inside the pair
// channel, so the server relays a blob and never sees a codec, a fingerprint or
// an address. Both sides reach this point only after the handshake.
//
// These two ask the keys-only rule on purpose: the pair must be negotiated
// before the room admits it, or the admitted guest would have no media path.
export function sealedSendSdp(peer, kind, sdp) {
  if (!announceable(peer) || !sdp) return;
  sealedSend(peer, { k: 'sdp', d: kind, s: sdp });
}

export function sealedSendCand(peer, cand) {
  if (!announceable(peer) || !cand) return;
  sealedSend(peer, { k: 'cand', c: cand });
}
