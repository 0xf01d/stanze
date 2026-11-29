/*
 Who a pair is and what may be sent to it: the two rules that sit one word
 apart, the names a peer is drawn with, and the verification code shown as
 emoji. Nothing here seals, and nothing here sends: a caller that only asks
 who may receive must not import the channel to ask it.
*/

import { B32 } from './config.js';
import { state } from './state.js';

// The short code is 13 base32 characters: fine to compare on a screen, clumsy to
// read aloud. The same bits are shown as six OpenMoji drawings with a different
// shape and a different name each, so two people on a voice call can compare them
// without spelling anything and without confusing two of them. The third field
// is the file name of the drawing in static/openmoji.
const VERIFY_EMOJI = [
  ['⚓', 'anchor', '2693'],
  ['🔔', 'bell', '1F514'],
  ['🚲', 'bicycle', '1F6B2'],
  ['🌵', 'cactus', '1F335'],
  ['📷', 'camera', '1F4F7'],
  ['🕯', 'candle', '1F56F'],
  ['🥕', 'carrot', '1F955'],
  ['🕐', 'clock', '1F550'],
  ['☁️', 'cloud', '2601'],
  ['👑', 'crown', '1F451'],
  ['🐬', 'dolphin', '1F42C'],
  ['🐉', 'dragon', '1F409'],
  ['🥁', 'drum', '1F941'],
  ['🦅', 'eagle', '1F985'],
  ['🐟', 'fish', '1F41F'],
  ['👻', 'ghost', '1F47B'],
  ['🎸', 'guitar', '1F3B8'],
  ['🔨', 'hammer', '1F528'],
  ['🚁', 'helicopter', '1F681'],
  ['🔑', 'key', '1F511'],
  ['🧲', 'magnet', '1F9F2'],
  ['🍄', 'mushroom', '1F344'],
  ['🦉', 'owl', '1F989'],
  ['✏️', 'pencil', '270F'],
  ['🚀', 'rocket', '1F680'],
  ['✂️', 'scissors', '2702'],
  ['🚢', 'ship', '1F6A2'],
  ['☀️', 'sun', '2600'],
  ['☂️', 'umbrella', '2602'],
  ['🎻', 'violin', '1F3BB'],
  ['🐝', 'bee', '1F41D'],
  ['🐌', 'snail', '1F40C'],
];

// A sealed name never reaches the server, but it does reach a tile and a chat
// line, so control characters are dropped exactly like a plain name.
export function cleanSealedName(raw) {
  // Control characters are what this removes, so the expression carries them.
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 32);
}

export function shortPeer(id) {
  return String(id || '').slice(0, 6);
}

// peerName is the name of a guest for a tile, a row or a log line, with the
// short id while the sealed name has not arrived yet.
export function peerName(peer) {
  return String((peer && peer.name) || '').trim() || shortPeer(peer && peer.id);
}

export function pairLabel(peerId) {
  return [state.self, peerId].sort().join('|');
}

// --------------------------------------------------------- pair eligibility
//
// Two rules live one word apart, and confusing them is not a style problem:
//
//   reachable   keys && !waiting  the pair is routed and the room has let this
//                                 guest in, so it may receive room news: a chat
//                                 line, a flag, a file offer, a variable, an
//                                 event, a name of whom we talk to.
//   announceable keys             the pair can be sealed to at all: the
//                                 handshake, the name, the negotiation and the
//                                 door's own frames (held, admit, in, wait,
//                                 gate, claim, kick) must reach a guest the
//                                 room is still holding out, or it could never
//                                 be let in - or be told that the role it is
//                                 reading names the page that may let it in.
//                                 The dispatcher's guard names exactly that
//                                 list (WAITING_OK, handshake.ts) and refuses
//                                 every other kind to a held peer.
//   eligible     keys && proof && !waiting
//                                 the pair proved the room passphrase and is
//                                 inside, so a room-control frame may be handed
//                                 to it. A proof travels one way only: the far
//                                 side does not buffer control frames, so this
//                                 is the rule for who may be told the role list
//                                 or asked to hand it over.
//
// `waiting` means the pair is routed but not yet admitted. A frame of room
// content to a waiting guest is a frame whose recipient the room rule has not
// cleared, so a broadcast uses reachable and never its own spelling of it. The
// data channel is the one wire the dispatcher does not stand on: a position
// frame is written straight onto it in both directions, so `positions.ts` asks
// this same rule on both ends rather than answering the door itself (#228).
//
// The proof is deliberately NOT part of `reachable`, and that is the one place
// this file reads as a weaker rule than it looks. A receiver holds every
// application frame of an unproved pair (`appHeld`, handshake.ts) and replays it
// at the proof, so a broadcast to a keys-only pair is delivered late and never
// exposed; the buffer, not the sender, is what keeps it. Dropping it here
// instead would lose the frame: a map variable written during the proof window
// would never reach that guest, while sending it costs one held slot. So the
// broadcast rule stops at keys and waiting, and `eligible` is the stricter one
// for the frames the far side acts on directly.
export function reachable(peer) {
  return !!peer && !!peer.keys && !peer.waiting;
}

export function announceable(peer) {
  return !!peer && !!peer.keys;
}

// proved answers whether this pair has proved the room passphrase. The proof is
// the one thing a stranger can not fake with keys alone: an ephemeral handshake
// binds two ends, and only SPAKE2 knows the room word.
export function proved(peer) {
  return !!peer && !!peer.keys && !!(peer.pass && peer.pass.done);
}

// eligible is `proved` and inside: the pair may be handed a room-control frame it
// acts on directly (a role list, a hand-over request). It is stricter than
// `reachable` by the proof, because a control frame is not buffered on arrival
// the way an application frame is.
export function eligible(peer) {
  return proved(peer) && !peer.waiting;
}

// forEachReachable is the broadcast shape: one sealed copy for every guest the
// room has let in, and the count, so a caller that reports what it sent keeps
// its own counter. A caller with extra work per guest (a file offer that keeps
// state) passes it here rather than writing the loop and the rule again.
export function forEachReachable(peers, fn) {
  let n = 0;
  for (const peer of peers.values()) {
    if (!reachable(peer)) continue;
    fn(peer);
    n++;
  }
  return n;
}

export function verifyEmojis(code) {
  const out: any[] = [];
  for (const ch of String(code || '').toLowerCase()) {
    const index = B32.indexOf(ch);
    if (index < 0) continue;
    out.push(VERIFY_EMOJI[index % VERIFY_EMOJI.length]);
    if (out.length === 6) break;
  }
  return out;
}

export function verifyText(code) {
  return verifyEmojis(code)
    .map((pair) => pair[0])
    .join(' ');
}
