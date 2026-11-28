/*
 The variables a map's script keeps: WorkAdventure's WA.state, in its two
 halves, which are two different problems.

 **Per-player variables** (`WA.player.state`) are this page's own. Nothing is
 agreed with anybody, so there is no wire, no counter and no tie: the table
 lives in this page, the frame reads and writes it through the host, and it
 survives the map being reloaded because the page outlives the frame. The
 bounds are the same ones the shared half uses, because a broken script is as
 unbounded here as there.

 **Shared variables** (`WA.state`) have a value now and a guest that joins later
 must be able to read it, which WA.event is not: a broadcast stores nothing.
 There is no server in this tree, so the value lives in every page that holds it
 and a joiner is seeded by the pairs it has already proved, over the sealed
 channel, one `st` frame per key.

 Bounds, because a shared value is written by one guest and read by another and
 every field is attacker-controlled at both ends:

   - the key is a slug of at most 32 characters, matched and never repaired;
   - a page holds at most 64 keys, so a peer cannot make it hold a million;
   - a value is a scalar - a finite number, a boolean, or a string of at most
     256 characters - and never an object graph of the sender's choosing.
     WA accepts JSON there; this tree does not, and WORLD_CONTRACT says so and
     says why;
   - a page sends at most 10 writes a second, so a loop in a map script cannot
     turn a pair's strict sealed counter into a queue, and reads at most 200
     frames a second, which is one full table plus room to breathe.

 The tie-break is the one the claim and the gate already use: a per-key counter,
 raised by one on every write, and a tie goes to the lower peer id. It is not a
 CRDT and not a consensus: a mesh with no server cannot promise that two guests
 who write one key at the same moment both stay on the same value forever. What
 it does promise is that no page moves a key backwards, because (counter, author)
 is a total order and both ends read it the same way, and that a page which has
 seen the same frames as another holds the same table. The cost is written down
 in WORLD_CONTRACT: a hostile guest can send a large counter and pin a key until
 the room is left, because the table is cleared on leave and seeded again from
 the pairs.
*/

import { state } from './state.js';
import { sealedSend } from './gate.js';

// The alphabet a key is drawn from. The same expression is in
// static/script-host.js and in client/src/scripthost.ts: a key a script can
// write is a key that crosses, and one that does not match is dropped at every
// hop rather than cleaned up half way.
const KEY_RE = /^[A-Za-z0-9_.-]{1,32}$/;

// KEYS_MAX is how many keys one page holds, in either half. Past it a new key is
// refused and an existing one still takes writes, so a busy map degrades into a
// full table and never into an unbounded one.
const KEYS_MAX = 64;

// A value is one scalar. TEXT_MAX is well under the event payload cap: a
// variable is a value and not a document.
const TEXT_MAX = 256;
const NUM_MAX = 1e9;

// COUNT_MAX is the counter ceiling, the same number the claim and the gate use.
// A counter at the ceiling is a key nobody may write again.
const COUNT_MAX = 1e9;

// WRITES_PER_SEC is how many shared writes one page forwards; FRAMES_PER_SEC is
// how many state frames it reads or answers in a second. The answer is the
// larger because a seed is one frame per key and a joiner may be handed a full
// table, while the write is the one a script loop can drive.
const WRITES_PER_SEC = 10;
const FRAMES_PER_SEC = 200;

// A variable is one of these three and nothing else. undefined is not a value: a
// key that was never written reads as undefined at the script.
export type StateValue = string | number | boolean;

type Entry = { v: StateValue; c: number; by: string };

// mapStateStats counts what crossed the shared path: frames sent, frames
// accepted, and ones refused because they broke a bound or the rate. It is the
// observable a test reads, and the only place the rate limits show.
export const mapStateStats = { sent: 0, recv: 0, refused: 0 };

// target is the script host of this page's map, or null for a map that names no
// script. A page with no frame holds no shared variables and answers nobody.
type Target = {
  state(name: string, value: StateValue): boolean;
  playerState(entries: { n: string; v: StateValue }[]): boolean;
};

let target: Target | null = null;
// The two tables are page-wide and die with the room: stReset is called by
// worldLeave, so a second room's script never inherits the first one's values.
const shared = new Map<string, Entry>();
const player = new Map<string, StateValue>();
let outStart = 0;
let outCount = 0;
let inStart = 0;
let inCount = 0;

// allow spends one slot of a one second window for one of the counters. It is a
// counter and a clock, never a timer: a page that stops writing pays nothing for
// the window it no longer uses.
function allow(start: number, count: number, limit: number, now: number) {
  if (now - start >= 1000) return { start: now, count: 1, ok: true };
  const next = count + 1;
  return { start, count: next, ok: next <= limit };
}

// stKey answers a key this tree accepts, or an empty string. A key is never
// trimmed or case-folded: two scripts that spell one differently never meet.
export function stKey(name: unknown): string {
  return typeof name === 'string' && KEY_RE.test(name) ? name : '';
}

// stValue answers a bounded scalar, or undefined for anything this tree will not
// carry: an object, an array, a function, NaN, an infinity, an over-long string.
export function stValue(raw: unknown): StateValue | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && Math.abs(raw) <= NUM_MAX ? raw : undefined;
  }
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw.length <= TEXT_MAX ? raw : undefined;
  return undefined;
}

// stRead is the value of one shared key, or undefined. It is what this page
// holds: its own script's last write, or the newest frame from a peer.
export function stRead(name: unknown): StateValue | undefined {
  const key = stKey(name);
  return key ? shared.get(key)?.v : undefined;
}

// pvRead is the value of one per-player key, or undefined. It never crosses a
// pair: it is this page's own memory and nothing else's.
export function pvRead(name: unknown): StateValue | undefined {
  const key = stKey(name);
  return key ? player.get(key) : undefined;
}

// stBind names the frame that hears an adopted value and holds the per-player
// table. roomworld binds it with the map's script and unbinds it when the room
// is left, so a frame that has gone hears nothing.
export function stBind(host: Target | null) {
  target = host;
}

// stSet writes one shared key from this page's own script: the local table
// first, so the next read is the value just written, then one sealed frame per
// proved pair. A key at the counter ceiling, a table that is full of other keys,
// or a page past its write rate refuses the write and answers false. The frame
// is not told: a script's complaint belongs in its own console.
export function stSet(name: unknown, value: unknown): boolean {
  const key = stKey(name);
  const v = stValue(value);
  if (!key || v === undefined || !state.self || state.leaving) {
    mapStateStats.refused++;
    return false;
  }
  const held = shared.get(key);
  if (!held && shared.size >= KEYS_MAX) {
    mapStateStats.refused++;
    return false;
  }
  const c = (held ? held.c : 0) + 1;
  if (c > COUNT_MAX) {
    mapStateStats.refused++;
    return false;
  }
  const gate = allow(outStart, outCount, WRITES_PER_SEC, Date.now());
  outStart = gate.start;
  outCount = gate.count;
  if (!gate.ok) {
    mapStateStats.refused++;
    return false;
  }
  shared.set(key, { v, c, by: state.self });
  let sent = 0;
  for (const peer of state.peers.values()) {
    if (!peer.keys || peer.waiting) continue;
    sealedSend(peer, { k: 'st', n: key, v, c });
    sent++;
  }
  mapStateStats.sent += sent;
  // A write with nobody to tell is still a write: the map reads it back and a
  // guest that joins later is seeded from the table.
  return true;
}

// pvSet writes one per-player key. No counter, no peer, no agreement: the value
// is this page's and the next read of it is the one just written. A table that
// is full of other keys refuses a new one, exactly as the shared half does.
export function pvSet(name: unknown, value: unknown): boolean {
  const key = stKey(name);
  const v = stValue(value);
  if (!key || v === undefined) return false;
  if (!player.has(key) && player.size >= KEYS_MAX) return false;
  player.set(key, v);
  return true;
}

// stAdopt installs one value if it is newer than what this page holds, under the
// total order (counter, author). The same counter from the same author is the
// frame this page already holds and is ignored; a tie between two authors goes
// to the lower id, which both ends compute the same way. It answers whether the
// table changed.
function stAdopt(key: string, v: StateValue, c: number, by: string): boolean {
  const held = shared.get(key);
  if (held) {
    if (c < held.c) return false;
    if (c === held.c && (by === held.by || by >= held.by)) return false;
  } else if (shared.size >= KEYS_MAX) {
    return false;
  }
  shared.set(key, { v, c, by });
  return true;
}

// stIn is one `st` frame a guest sent. The sender proved the room, but the key,
// the value and the counter are whatever its script wrote, so all three are
// bounded here again before the table moves, and an adopted value is handed to
// this page's own frame only when the map has one.
export function stIn(peer: { id?: string; waiting?: boolean }, obj: unknown) {
  // A page whose map names no script has nobody to deliver to and holds no
  // table: an `st` frame is dropped here, exactly as an `evt` frame is dropped
  // in events.ts. The check is first because it is the cheapest one.
  if (!target) return;
  if (!peer || peer.waiting) return;
  const frame = obj && typeof obj === 'object' ? (obj as Record<string, unknown>) : null;
  if (!frame) return;
  const key = stKey(frame.n);
  const v = stValue(frame.v);
  // The counter is a number and not a string that looks like one: `Number('3')`
  // would let a frame the sender built carelessly order against a real write.
  const c = frame.c;
  if (
    !key ||
    v === undefined ||
    typeof c !== 'number' ||
    !Number.isSafeInteger(c) ||
    c < 0 ||
    c > COUNT_MAX
  ) {
    mapStateStats.refused++;
    return;
  }
  const gate = allow(inStart, inCount, FRAMES_PER_SEC, Date.now());
  inStart = gate.start;
  inCount = gate.count;
  if (!gate.ok) {
    mapStateStats.refused++;
    return;
  }
  const by = typeof peer.id === 'string' ? peer.id : '';
  if (!by || !stAdopt(key, v, c, by)) return;
  mapStateStats.recv++;
  if (target) target.state(key, v);
}

// stAsk asks one proved pair for its table. It is asked of every pair that
// proves the room, so a late joiner is seeded by the pages it can already talk
// to and not only by the first one that answered. A page whose map names no
// script asks nothing: a room that does not use variables must produce no
// state frame at all, which is the same rule the emit arm follows.
export function stAsk(peer: { keys?: unknown; waiting?: boolean }) {
  if (!target || !peer || !peer.keys || peer.waiting || !state.self) return;
  sealedSend(peer, { k: 'stq' });
}

// stAnswer hands one pair this page's table, one frame per key. It is the answer
// to stAsk and it goes to the asking peer alone: a variable is room state, but
// there is no reason to push a table at a guest that did not ask.
export function stAnswer(peer: { keys?: unknown; waiting?: boolean }) {
  if (!target || !peer || !peer.keys || peer.waiting || !state.self || state.leaving) return;
  const gate = allow(outStart, outCount, FRAMES_PER_SEC, Date.now());
  outStart = gate.start;
  outCount = gate.count;
  if (!gate.ok) {
    mapStateStats.refused++;
    return;
  }
  let sent = 0;
  for (const [key, entry] of shared) {
    if (sent >= KEYS_MAX) break;
    sealedSend(peer, { k: 'st', n: key, v: entry.v, c: entry.c });
    sent++;
  }
  mapStateStats.sent += sent;
}

// stSeed hands a frame that has just said hello everything this page already
// holds: the shared table and the per-player table. It is called when the map's
// script starts, which is also the moment a map reloaded under a running room
// gets its variables back, and it asks every pair for the shared half again so
// the table converges on the highest (counter, author) rather than on whichever
// page answered first. A map that names no script binds no target and sends
// nothing at all.
export function stSeed() {
  if (!target) return;
  for (const [key, entry] of shared) target.state(key, entry.v);
  target.playerState([...player].map(([n, v]) => ({ n, v })));
  for (const peer of state.peers.values()) stAsk(peer);
}

// stReset drops both tables. It is called when the room is left: a second room's
// script is a different map and must not inherit the first one's values, and a
// fresh join seeds itself from the pairs again.
export function stReset() {
  shared.clear();
  player.clear();
  target = null;
  outStart = 0;
  outCount = 0;
  inStart = 0;
  inCount = 0;
}

// stKeys is the number of shared keys this page holds. It is the observable a
// test reads for the cap.
export function stKeys(): number {
  return shared.size;
}

// pvKeys is the same for the per-player half.
export function pvKeys(): number {
  return player.size;
}
