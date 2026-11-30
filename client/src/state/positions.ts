/*
 Position frames over the sealed files channel, and the drawing that turns them
 back into somebody walking: thirty a second while the guest walks, one a second
 while it stands still, and one at once when it stops or turns.

 One pair, one direction: every guest holds a pair to every other guest and
 sends its place over that pair, at the cadence WorkAdventure sends at, so the
 server relays a frame per guest and never a broadcast. Nothing here decides who
 hears whom; that is the zone test of the receiver.
*/

import { state } from './state.js';
import { clamp } from './util.js';
import {
  aadOf,
  b64d,
  b64e,
  fileAAD,
  fileHead,
  pqCall,
  pqModule,
  reachable,
  sealBatch,
} from './sealed.js';
import { PART_MAX, posPartOf } from '../worky/part.js';
import type { Point } from '../worky/proximity.js';

// The cadence follows the walker instead of a fixed clock. A guest on the move
// sends thirty times a second, so a walk reads as a walk; a guest standing
// still sends IDLE_DELAY once a second, which is all a late joiner needs to
// learn where everybody is. A stop and a turn go out at once.
//
// A send can only happen on an animation frame, and two frames of a 60 Hz
// screen are 33.4 ms together but not always: a pair that lands early sums
// under that and the clock would take a third frame, which is 20 Hz and reads
// as a stutter. The threshold therefore sits under the pair, so any two frames
// count and 30 Hz holds at 60, 90 and 120 Hz alike.
const MOVING_DELAY = 30;
const IDLE_DELAY = 1000;

// ------------------------------------------------------------ the 1 euro filter
// A remote avatar is drawn from a filter, not from a slide between two frames.
// The 1 euro filter (Casiez, Roussel, Vogel: "1e Filter", CHI 2012) is one
// exponential low pass per axis whose cutoff rises with the speed of the
// motion: slow motion is smoothed hard, so a standing guest does not jitter,
// and fast motion is followed closely, so a walking guest does not lag its own
// position. It takes a timestamp for every step, so an irregular arrival rate
// (30 Hz walking, 1 Hz standing, a burst after a stall) needs no guess about
// the gap and no second mechanism to hide one.
//
// The three constants are the paper's, in the map's own pixels: at this map's
// scale a guest walks at about 200 px a second. A still guest sits at
// MIN_CUTOFF, and a walk lifts the cutoff with the speed of its motion.
const MIN_CUTOFF = 1.2;
export const BETA = 0.02;
const D_CUTOFF = 1.0;

// OneEuro is the filter of one axis: the filtered place and the filtered speed,
// stepped forward in time by the drawing frame. It is never stepped backwards,
// so a clock that jumps back (a tab restored from bfcache) is clamped and not
// folded into the estimate.
class OneEuro {
  hat: number;
  dhat: number;
  at: number;

  constructor(v: number, now: number) {
    this.hat = v;
    this.dhat = 0;
    this.at = now;
  }

  // snap puts the filter on a place with no history. It is what a stop, a guest
  // out of the conversation and a first frame all need: the picture goes where
  // the sender says and the next walk starts from there, not from a stale
  // history that would drag it back.
  snap(v: number, now: number) {
    this.hat = v;
    this.dhat = 0;
    this.at = now;
  }

  step(target: number, now: number): number {
    // The step is clamped both ways: two draws in one millisecond are not a
    // divide by zero, and a tab hidden for a second is not a crawl the cutoff
    // should follow.
    const dt = clamp((now - this.at) / 1000, 0.001, 0.25);
    this.at = now;
    const rate = 1 / dt;
    const dx = (target - this.hat) * rate;
    const aD = 1 / (1 + rate / (2 * Math.PI * D_CUTOFF));
    this.dhat = aD * dx + (1 - aD) * this.dhat;
    const cutoff = MIN_CUTOFF + BETA * Math.abs(this.dhat);
    const a = 1 / (1 + rate / (2 * Math.PI * cutoff));
    this.hat = a * target + (1 - a) * this.hat;
    return this.hat;
  }
}

// POS_MAX_JSON bounds the plaintext of one frame, so a broken page cannot grow
// the channel.
const POS_MAX_JSON = 200;
const POS_MAX_POINT = 65535;
// A sheet index comes from the sender: bounded here, clamped by the receiver.
const POS_MAX_SHEET = 63;
// The transfer field of the associated data. A literal, so a position frame
// can not be lifted onto a file of the same pair, and the reverse.
const POS_XFER = 'pos';

// The status field is one byte and its bits are frozen by
// `docs/WORLD_CONTRACT.md` section 1: a page of another build reads the same
// 0x01 as busy and the same 0x02 as away, so neither number is reused for
// something this tree likes better. Only these two are set by a guest about
// itself today; the rest are named in the contract and belong to people who
// have not needed them yet.
export const FLAG_DND = 0x01; // busy
export const FLAG_BACK_SOON = 0x02; // away
const POS_MAX_FLAGS = 0xff;

// IDLE_AFTER is how long a guest reads as idle on somebody else's page: no
// movement in the frames that arrive, counted on the receiver's own clock. It
// is deliberately not a wire field and not a bit of the status byte: the byte
// is full and frozen (see `docs/WORLD_CONTRACT.md` section 1), and "has not
// moved for a while" is a fact the receiver can measure from the heartbeat it
// already gets, one frame a second from a guest that stands still. A sender
// stops sending entirely when its tab is hidden, which is the one case where the
// mark is more true than the guest would like.
export const IDLE_AFTER = 120000;

// statusFlags answers the bits this page puts in the frame for its own guest:
// the one choice the guest made about itself, masked to the two bits this tree
// reads. A bit outside them is not a bit this page may set.
export function statusFlags(): number {
  return Number(state.status) & (FLAG_DND | FLAG_BACK_SOON);
}

export type PosFrame = {
  x: number;
  y: number;
  d: number;
  a: number; // the sheet this page picked: the avatar is the sender's
  f: number; // status bitfield, the guest's own word about itself
  // p is the map the sender stands on, and it is the one field that says whether
  // a place means anything to the receiver: two maps of one room share an origin
  // and nothing else, so (900, 700) on one is a wall on the other. It is absent
  // for a page on the map its room is named after, which is every page that has
  // never walked through a door, so a frame that carried no part reads as the base
  // map and an older build keeps drawing exactly as it did.
  p?: string;
  n: number;
};

// statusWord is the one word a status byte says about availability, or an empty
// string when the byte says nothing this tree draws. Busy wins over away: a
// guest that set both asked to be left alone.
export function statusWord(flags: number): string {
  const f = Number(flags) || 0;
  if (f & FLAG_DND) return 'busy';
  if (f & FLAG_BACK_SOON) return 'away';
  return '';
}

// Sample is what a receiver keeps: the place the sender reported, the clock it
// arrived on, whether it moved since the frame before, the availability the
// sender declared, when it last changed place, and the filter that draws it.
// The receiver's clock, never the sender's: two tabs are two machines.
type Sample = {
  x: number;
  y: number;
  d: number;
  a: number;
  f: number;
  // part is the map the frame named: the empty string for a page on its room's own
  // map, a part name for a page that walked through a door, and null for a field
  // that was there and was not a map name. A place is drawn only where the part
  // matches this page's, and null matches nothing.
  part: string | null;
  mv: boolean;
  at: number;
  stillAt: number;
  n: number;
  fx: OneEuro | null;
  fy: OneEuro | null;
};

// Mark is the high-water number of one direction of one session, with the
// session it belongs to beside it.
type Mark = { sid: string; n: number };

// seqOut is keyed `self|peerId`, seqIn by `peerId`. Both hold the high-water
// number of one session, and `posForget` is the one place they are given back.
const remotes = new Map<string, Sample>();
const seqOut = new Map<string, Mark>();
const seqIn = new Map<string, Mark>();

export function posReset() {
  remotes.clear();
  seqOut.clear();
  seqIn.clear();
}

// posForgetPlaces forgets where every peer stands and keeps the stream: `remotes`
// is a pixel of one map, and a map's place means nothing on the next one, but
// `seqIn`/`seqOut` are the pair's and survive a move inside the room. A part move
// is not a new room: clearing the sequence with the places made every peer's next
// frame fail `posFresh`, so a guest who walked through a door was missing from the
// room until its stream restarted, and a guest left behind on the old map was
// dropped for good.
export function posForgetPlaces() {
  remotes.clear();
}

// markOf answers the number this page accepted from this session on this key,
// and answers undefined both for a key it has never seen and for a number that
// belongs to another session. The session is the pair's session id: one guest,
// one call, one key agreement, one stream of numbers. It is the same word the
// handshake already restarts a pair on (`sealedOnPub`), because it is the same
// fact: a guest that comes back on a new session is a new stream, and the id
// the server minted for it is only a name the two of them share. So a pair that
// has just been seated is measured against nothing however much the table
// remembers under its old name, while a repeat within a live session is still
// the number this page already took.
//
// A pair with no session id is measured the old way, on the number alone. That
// costs nothing and refuses more rather than less, and no real pair reaches it:
// `posOnMessage` needs `peer.keys` and `posSend` needs the same, and the keys
// are installed from the bundle that carries `sid`.
function sessionOf(peer: any): string {
  const sid = peer && peer.pub && peer.pub.sid;
  return typeof sid === 'string' ? sid : '';
}

function markOf(table: Map<string, Mark>, key: string, peer: any): number | undefined {
  const mark = table.get(key);
  if (!mark) return undefined;
  const sid = sessionOf(peer);
  if (!sid || !mark.sid || mark.sid === sid) return mark.n;
  return undefined;
}

// markSet writes a number on the session that asked. The entry is updated in
// place, so a walk does not allocate a row per frame.
function markSet(table: Map<string, Mark>, key: string, peer: any, n: number) {
  const sid = sessionOf(peer);
  const mark = table.get(key);
  if (mark) {
    if (sid) mark.sid = sid;
    mark.n = n;
    return;
  }
  table.set(key, { sid, n });
}

// posForget forgets one peer as it leaves, and it is the single place the
// counters are given back: the place it was drawn at, the numbers this page
// accepted from it, and the numbers it sent on its pair. Both halves matter.
// The place is a pixel of a map the next session may not stand on, and the
// numbers grew by a row per id per join and never shrank, which is the leak the
// issue measured at about a hundred bytes a cycle.
//
// The outbound key is swept by its tail and not rebuilt from `self`: the page's
// own id changes under a reconnect, so a key written by the old session would
// outlive the peer it names.
//
// Clearing here is safe because a forget is only ever reached by a pair that is
// going (a drop, a kick, a withdraw) or by a sweep that has already found both
// tables empty for that id. What keeps a rejoin free is not this clear but
// `markOf`: a returning guest speaks on a new pair, and a pair that is new is
// judged by no number at all, even in the same call that forgot the old one.
export function posForget(peerId: string) {
  remotes.delete(peerId);
  seqIn.delete(peerId);
  const tail = '|' + peerId;
  for (const key of seqOut.keys()) if (key.endsWith(tail)) seqOut.delete(key);
}

// posSeqCounts is how many rows the three tables hold. It is the observable a
// harness reads to prove a join cycle gives its bytes back, instead of leaving
// a row per id per cycle the way the tables used to.
export function posSeqCounts(): { in: number; out: number; places: number } {
  return { in: seqIn.size, out: seqOut.size, places: remotes.size };
}

// posAt is where a remote avatar is drawn now: the filtered place, stepped to
// this frame. A guest that is not moving, a pair that is not talking and a page
// with no filter yet are drawn exactly where the sender put them, so a standing
// guest never creeps and a grey avatar never drifts.
export function posAt(id: string, now: number, smooth: boolean): Point {
  const sample = remotes.get(id);
  if (!sample) return { x: 0, y: 0 };
  if (!smooth || !sample.mv) {
    if (sample.fx) sample.fx.snap(sample.x, now);
    if (sample.fy) sample.fy.snap(sample.y, now);
    return { x: sample.x, y: sample.y };
  }
  if (!sample.fx) sample.fx = new OneEuro(sample.x, now);
  if (!sample.fy) sample.fy = new OneEuro(sample.y, now);
  return { x: sample.fx.step(sample.x, now), y: sample.fy.step(sample.y, now) };
}

// pointsOut is the one map remotePoints hands out. It is refilled on every call
// and the same object comes back, so the call that runs on every animation frame
// allocates nothing: ten remotes at 60 Hz was six hundred objects a second for a
// list that is read and dropped in the same loop. A caller may read it only
// until its next call, which every one of the three callers already does.
const pointsOut = new Map<string, Point>();

// remotePoints is the exact place of every remote frame, unfiltered: it is what
// the pair rule is judged on, so two pages can never disagree because one of
// them drew a step late. The map is shared and mutated in place; it is typed
// read only so no caller can grow it or keep a value across a call.
export function remotePoints(): ReadonlyMap<string, Point> {
  for (const id of pointsOut.keys()) if (!remotes.has(id)) pointsOut.delete(id);
  for (const [id, sample] of remotes) {
    const at = pointsOut.get(id);
    if (!at) pointsOut.set(id, { x: sample.x, y: sample.y });
    else if (at.x !== sample.x || at.y !== sample.y) {
      at.x = sample.x;
      at.y = sample.y;
    }
  }
  return pointsOut;
}

export function remoteDir(id: string): number {
  const sample = remotes.get(id);
  return sample ? sample.d : 0;
}

export function remoteMoving(id: string): boolean {
  const sample = remotes.get(id);
  return !!(sample && sample.mv);
}

// remoteSheet is the sheet the sender chose, or -1 before its first frame.
export function remoteSheet(id: string): number {
  return remotes.get(id)?.a ?? -1;
}

// remoteStatus is the availability a remote guest declared about itself, as the
// sender's own word: `busy`, `away`, or an empty string. It is read for drawing
// and for nothing else. No route, no pair and no right follows from it, so a
// page that lies in this byte gains a word beside its name and no more.
export function remoteStatus(id: string): string {
  const sample = remotes.get(id);
  return sample ? statusWord(sample.f) : '';
}

// remoteIdle answers whether a remote guest has not moved for IDLE_AFTER, from
// this page's own clock and the frames that arrived. A guest that walks clears
// it on its next frame; a guest that stops keeps sending its once-a-second
// heartbeat, so the still time is measured against the receiver's clock and
// never against a number the sender chose. Only a guest with a first frame can
// read as idle: a pair that never spoke is not a guest that stood still.
export function remoteIdle(id: string, now: number): boolean {
  const sample = remotes.get(id);
  return !!sample && now - sample.stillAt >= IDLE_AFTER;
}

// posFrame builds the frame of one tick from the local avatar. The status byte
// is this page's own word and rides every frame, so a guest that changes it
// while standing still is seen within the once-a-second heartbeat, and a guest
// that walks is seen on its next step.
//
// `part` is the map this page stands on, named only when it is not the map the
// room is named after: a room whose map has no parts sends the frame it always
// sent, byte for byte, and a receiver that knows nothing of parts reads it as it
// did. The name is bounded here and again at the receiver.
export function posFrame(
  x: number,
  y: number,
  d: number,
  a: number,
  f = statusFlags(),
  part = '',
): PosFrame {
  const frame: PosFrame = {
    x: Math.round(clamp(x, 0, POS_MAX_POINT)),
    y: Math.round(clamp(y, 0, POS_MAX_POINT)),
    d: d === 1 || d === 2 || d === 3 ? d : 0,
    a: clamp(Math.floor(Number(a) || 0), 0, POS_MAX_SHEET),
    f: clamp(Math.floor(Number(f) || 0), 0, POS_MAX_FLAGS),
    n: 0,
  };
  const at = typeof part === 'string' ? part.slice(0, PART_MAX) : '';
  if (at) frame.p = at;
  return frame;
}

// remotePart is the map a remote frame named: the empty string for a page on its
// room's own map, the part it is on, and null for a page whose frames are not to
// be drawn here. It is the receiver's answer and not the sender's claim about
// geometry: a part is compared to this page's own map name, and nothing is drawn
// across the comparison.
export function remotePart(id: string): string | null {
  const sample = remotes.get(id);
  return sample ? sample.part : null;
}

// posDelay is how long to wait before the next frame. A walking guest sends at
// about thirty a second, and one frame per pair, so the cost grows with the
// room. A guest standing still sends once a second, which is all a late
// joiner needs to learn where everybody is.
function posDelay(moving: boolean): number {
  return moving ? MOVING_DELAY : IDLE_DELAY;
}

// shouldSend answers whether this animation frame is a frame of the cadence. A
// stop or a turn goes out at once, so the last step of a walk and the new
// facing are never held back by a slow clock.
export function shouldSend(now: number, lastAt: number, moving: boolean, edge: boolean): boolean {
  return edge || now - lastAt >= posDelay(moving);
}

// posSend seals one frame for every proven pair and puts it on the files
// channel of that pair. A pair whose channel is closed this tick is skipped:
// the next tick in 200 ms is the retry, and a queue of stale positions is worse
// than a gap. The channel is looked up here and not kept, because the pair
// drops and rebuilds it under a live call.
//
// A pair the waiting room has not let in is skipped too, and by `reachable`,
// which is the rule `sealed.ts` owns and the dispatcher reads: a held guest is
// routed, and a position frame is room content like a chat line or a file
// offer. The data channel does not pass the dispatcher's guard, so the rule is
// asked here rather than spelled a second time; without it a guest held at the
// door broadcast its walk at thirty a second while its own page believed it was
// outside.
//
// The burst is one crossing, not one per pair. The floor of a seal is the
// boundary and not the cipher, so forty pairs written one at a time pay forty
// floors for forty sixteen-byte frames; `sealBatch` hands the module the whole
// burst and takes back one blob per pair. What is built per pair here is only
// what genuinely differs: its counter, its key and the last number of its AAD.
//
// posUtf8 is the one encoder of this file. It holds no state between calls — it
// turns a string into bytes and forgets it — so the page allocates it once and
// not once per burst: a walking guest used to make a fresh one thirty times a
// second.
const posUtf8 = new TextEncoder();
export function posSend(peerList: Iterable<any>, frame: PosFrame) {
  if (!state.self || state.leaving) return;
  const batch: { peer: any; n: number; key: string; aad: Uint8Array; pt: Uint8Array }[] = [];
  for (const peer of peerList) {
    if (!reachable(peer)) continue;
    const dc = peer.dc;
    if (!dc || dc.readyState !== 'open') continue;
    const key = state.self + '|' + peer.id;
    const n = markOf(seqOut, key, peer) || 0;
    const body = { k: 'pos', ...frame, n };
    // The counter is part of the plaintext and of the associated data, so a
    // receiver opens the frame with the number the payload names and the
    // number on the wire is only a header.
    const plain = JSON.stringify(body);
    if (plain.length > POS_MAX_JSON) continue;
    batch.push({
      peer,
      n,
      key,
      aad: aadOf(fileHead(peer, state.self, POS_XFER), n),
      pt: posUtf8.encode(plain),
    });
  }
  if (!batch.length) return;
  // One answer for the burst. A blast the module refused answers numbers, not
  // blobs, and a pair is paid for only when its own blob came back: a number
  // spent on a frame that never went would desync both counters for the rest
  // of the call.
  const blobs = sealBatch(batch);
  batch.forEach((entry, i) => {
    const blob = blobs[i];
    if (typeof blob !== 'string' || !blob) return;
    const dc = entry.peer && entry.peer.dc;
    if (!dc || dc.readyState !== 'open') return;
    try {
      dc.send(JSON.stringify({ t: 'pos', s: blob }));
    } catch {
      // A channel that closed between the check and the send is the next
      // tick's problem.
      return;
    }
    markSet(seqOut, entry.key, entry.peer, entry.n + 1);
  });
}

// posDrops counts the position frames this page refuses, by reason. A frame that
// is dropped is a guest this page can not draw, and until this object existed
// every way of losing one was silent: `worldStats.recv` counts the frames that
// were accepted, so a pair whose frames never open looked exactly like a pair
// that had not moved. It is one flat object of rising numbers and nothing else,
// so the hot path pays one increment and allocates nothing.
//
// The reasons are disjoint and are raised at the first test that refused the
// frame, in the order `posOnMessage` asks them:
//
//   held          the room has the pair at the door
//   noKeys        the pair has no keys yet, so no frame can have been sealed
//   open          the seal did not open with any counter this page could try
//   malformed     it opened, and it is not a position frame with a counter
//   illegal       it names a place outside the map
//   replay        its counter is not news for the session the pair is on
export const posDrops = { held: 0, noKeys: 0, open: 0, malformed: 0, illegal: 0, replay: 0 };

// posDropReset clears the counters: a page that leaves a room starts counting a
// new room's frames.
export function posDropReset() {
  posDrops.held = 0;
  posDrops.noKeys = 0;
  posDrops.open = 0;
  posDrops.malformed = 0;
  posDrops.illegal = 0;
  posDrops.replay = 0;
}

// posOnMessage opens one position frame of a peer. It answers the frame for the
// avatar layer, or null for anything that is not a legal one. A hostile page
// can send anything, so every field is bounded before it is used.
//
// The thread the channel arrives on does not pass the dispatcher's waiting-room
// guard (#189), so the guard is asked here, first and before the frame is even
// opened: a held peer's place is not room news. `reachable` is the same rule the
// send side asks, and the same one the dispatcher names in WAITING_OK's inverse,
// so the door has one spelling on both ends of the channel. Without it a guest
// the room refused was handed a live map of every admitted guest walking, which
// is the input the earshot judge reads.
export function posOnMessage(peer: any, raw: any): PosFrame | null {
  // The door is asked before the frame is touched. A page that holds this pair
  // is not told what it refused, but it is still a receiver: `openBody` guesses
  // the next number, and a guess that failed would leave the pair's place (and
  // its part) behind for the held frame to move. The flag is read here, and
  // `posOpened` keeps the same refusal one call later.
  if (peer && peer.waiting) return posDrop('held');
  const body = posOpened(peer, raw);
  if (!body) return null;
  const n = Number(body.n);
  if (!Number.isSafeInteger(n) || n < 0) return posDrop('malformed');
  if (!posPlaceLegal(body)) return posDrop('illegal');
  // The channel is ordered and every frame is sealed with its own counter, so a
  // repeat is a replay or a bug and is not news. The number is the session's
  // own: a pair that has just been seated is measured against nothing, and a
  // frame of the live pair is still measured against the last one accepted of
  // it. This is what lets a guest that rejoined move on its first frame.
  if (!posFresh(peer, n)) return posDrop('replay');
  markSet(seqIn, peer.id, peer, n);
  const part = posPartOf(body.p);
  const frame = posReadable(body, n, part);
  posRemember(peer, frame, part);
  return frame;
}

// posDrop raises one reason and answers null, so a refusal is one line at the
// place it happened and the caller's guard reads as the test it is.
function posDrop(reason: keyof typeof posDrops): null {
  posDrops[reason]++;
  return null;
}

// posOpened is the first half of the receiver: the pair is reachable and the
// frame opened into a position body. Every refusal here raises its own reason
// (`posDrop`) and answers null; a body that opened and is not a position frame
// is a frame this receiver does not know, and one that did not open is the
// seal's.
function posOpened(peer: any, raw: any): any {
  if (!raw || typeof raw.s !== 'string') return posDrop('held');
  // `reachable` is keys and the door; a pair with no keys is the one that can
  // never have sealed a frame for this page, and it is the one a bug report
  // asks about first.
  if (!reachable(peer)) return posDrop(peer && peer.keys ? 'held' : 'noKeys');
  const body = openBody(peer, raw.s);
  if (!body) return posDrop('open');
  return body.k === 'pos' ? body : posDrop('malformed');
}

// posPlaceLegal is the two fields a frame can not be drawn without: a place
// that is a whole number inside the map, in both axes. Everything else has a
// defined fallback (`posReadable` names one per field), because a legal frame
// from another build may carry a value this tree does not know.
function posPlaceLegal(body: any): boolean {
  if (!Number.isSafeInteger(body.x) || !Number.isSafeInteger(body.y)) return false;
  if (body.x < 0 || body.x > POS_MAX_POINT || body.y < 0 || body.y > POS_MAX_POINT) return false;
  return true;
}

// posFresh answers whether the counter of a frame is news: the number of the
// session this pair is on, and higher than the last one accepted of it.
function posFresh(peer: any, n: number): boolean {
  const seen = markOf(seqIn, peer.id, peer);
  return seen === undefined || n > seen;
}

// posReadable builds the frame the avatar layer draws. The place and the count
// are the ones the caller already checked; the facing, the sheet and the status
// byte are the sender's own word, and a value this tree does not know becomes
// zero rather than refusing a frame that is otherwise legal.
function posReadable(body: any, n: number, part: string | null): PosFrame {
  const frame: PosFrame = {
    x: body.x,
    y: body.y,
    d: body.d === 1 || body.d === 2 || body.d === 3 ? body.d : 0,
    a: Number.isSafeInteger(body.a) && body.a >= 0 && body.a <= POS_MAX_SHEET ? body.a : 0,
    // The status byte is the sender's own word. It is bounded to one byte and
    // nothing else, because a bit this tree does not know is a bit another
    // build of this tree may; the drawing reads the two bits it names.
    f: Number.isSafeInteger(body.f) && body.f >= 0 && body.f <= POS_MAX_FLAGS ? body.f : 0,
    n,
  };
  // The part is bounded as every other field is, and a value that is there and is
  // not a map name is kept as null rather than dropped: the frame is legal, its
  // place is not usable here, and the receiver has to be able to tell that apart
  // from a page that stands on this map. Only a named part is put on the frame;
  // the null is kept in the table `posRemember` writes.
  if (part) frame.p = part;
  return frame;
}

// posRemember puts the frame in the table the drawing reads. `part` is passed
// rather than read off the frame: the frame carries it only when it named a map,
// and a value that was there and was not one is kept here as null.
function posRemember(peer: any, frame: PosFrame, part: string | null) {
  const before = remotes.get(peer.id);
  const now = performance.now();
  // A frame that changed place is a step, and the filter that draws it is kept:
  // it is stepped to this frame by the draw, not by the arrival, so a burst of
  // two frames costs no smoothing and a stall costs no crawl.
  const moved = before !== undefined && (before.x !== frame.x || before.y !== frame.y);
  remotes.set(peer.id, {
    x: frame.x,
    y: frame.y,
    d: frame.d,
    a: frame.a,
    f: frame.f,
    part,
    mv: moved,
    at: now,
    // A first frame starts the still clock: a pair that has just spoken is not
    // a guest that has been standing there. A frame that did not change place
    // keeps the clock it had, which is what makes a stop measurable at all.
    stillAt: before && !moved ? before.stillAt : now,
    n: frame.n,
    fx: before && moved ? before.fx : null,
    fy: before && moved ? before.fy : null,
  });
}

// openBody opens one sealed body. The counter lives in the plaintext, so the
// only way to name it before the frame is open is to try: the next number this
// pair expects, then the last accepted one (a duplicate the counter refuses),
// then zero (a pair whose channel was rebuilt).
function openBody(peer: any, blob: string): any {
  const last = markOf(seqIn, peer.id, peer);
  const next = last === undefined ? 0 : last + 1;
  return (
    openWith(peer, blob, next) ||
    openWith(peer, blob, last === undefined ? -1 : last) ||
    openWith(peer, blob, 0)
  );
}

function openWith(peer: any, blob: string, seq: number): any {
  const out = pqCall((json) => pqModule().open(json), {
    key: b64e(peer.keys.recvChat),
    aad: b64e(
      fileAAD(
        peer.id,
        peer.id,
        POS_XFER,
        seq,
        state.idKey && state.idKey.pub,
        peer.pub && peer.pub.id,
      ),
    ),
    b: blob,
  });
  if (!out || out.error || typeof out.pt !== 'string') return null;
  try {
    return JSON.parse(new TextDecoder().decode(b64d(out.pt)));
  } catch {
    return null;
  }
}
