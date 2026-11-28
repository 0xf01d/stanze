/*
 The events a map's script broadcasts to the other guests: WorkAdventure's
 WA.event, carried as one more sealed frame on the pair channel that already
 exists.

 A map script emits a name and a JSON payload; every other guest running the
 same map hears it and its script's handler runs. Nothing is stored and nothing
 is replayed: an event is a broadcast at one moment, not a variable, which is
 what makes it safe to carry over a mesh with no server behind it.

 Both ends of this file treat the payload as hostile. A name is matched against
 a fixed alphabet and never cleaned up, so two scripts that spell one name
 differently never meet half way; a payload is JSON text capped in length before
 it leaves a frame and again before it reaches one, so a receiver never parses a
 string it has not bounded. An event carries no position and is never read by
 the pair rule: place comes from the position frame alone.
*/

import { state } from './state.js';
import { sealedSend } from './gate.js';

// The bound on an event name. It is a slug a map author types and it crosses a
// frame boundary, a sealed frame and back into another frame, so it is short and
// matched, never repaired.
const EVENT_NAME = /^[a-z0-9._-]{1,32}$/i;

// The bound on one payload, as the length of its serialised form. A script that
// wants to move more than this should move it as a map property or a file; a
// broadcast is a nudge, and the cap is what keeps one scripted map from turning
// every pair's sealed channel into a bulk transport.
const EVENT_DATA_MAX = 1024;

// EVENTS_PER_SEC is how many events one page forwards in a second, and how many
// it delivers into its own frame. A script is a loop away from flooding every
// pair it holds, and the sealed channel is strict: a queue of stale events costs
// the same counters a chat line does. The receive side is capped as well,
// because the sender of a sealed frame is a guest whose own cap this page can
// not see.
const EVENTS_PER_SEC = 20;

// eventStats counts what crossed this page's event path: frames forwarded to the
// pairs, events delivered into the frame, and broadcasts refused because they
// broke a bound or the rate. A browser test reads it, and it is the only place
// the rate limits are observable.
export const eventStats = { sent: 0, recv: 0, refused: 0 };

// target is the script host of this page's map, or null for a map that names no
// script. A page with no frame has nobody to deliver to, and it emits nothing
// itself because the emit arm only exists inside a frame.
type Target = { event(name: string, payload: string): boolean };

let target: Target | null = null;
let outStart = 0;
let outCount = 0;
let inStart = 0;
let inCount = 0;

// allow spends one slot of a one second window and answers whether the window
// had one left. It is a counter and a clock, never a timer: a page that stops
// emitting pays nothing for the window it no longer uses.
function allow(
  start: number,
  count: number,
  now: number,
): { start: number; count: number; ok: boolean } {
  if (now - start >= 1000) return { start: now, count: 1, ok: true };
  const next = count + 1;
  return { start, count: next, ok: next <= EVENTS_PER_SEC };
}

// eventBind names the host that hears incoming events. roomworld binds it with
// the map's script and unbinds it when the room is left, so an event that
// arrives after the map is gone finds nobody home.
export function eventBind(host: Target | null) {
  target = host;
}

// eventName answers a name this tree accepts, or an empty string. A name is not
// trimmed or transliterated: a handler registered under the name a map wrote is
// the only handler that ever runs.
export function eventName(name: unknown): string {
  return typeof name === 'string' && EVENT_NAME.test(name) ? name : '';
}

// eventWire is the pair a sealed frame carries. The payload is text, so the
// receiver's bound is a length check on a string it already holds and never a
// walk of a nested object whose shape the sender chose.
export function eventWire(name: unknown, payload: unknown): { n: string; d: string } | null {
  const n = eventName(name);
  if (!n || typeof payload !== 'string' || !payload || payload.length > EVENT_DATA_MAX) return null;
  return { n, d: payload };
}

// eventSend puts one event on every pair this page holds. It goes to the room
// and not to the conversation: WorkAdventure broadcasts to every other guest of
// the map, so a guest out of earshot is excluded from the talk and included in
// the event, and a map's counter counts the whole room.
//
// A guest held outside the room is skipped, the same as every other sealed
// frame on this path: it has not proved the room, so it is not a guest of this
// map yet.
export function eventSend(name: unknown, payload: unknown): boolean {
  const ev = eventWire(name, payload);
  if (!ev || !state.self || state.leaving) {
    eventStats.refused++;
    return false;
  }
  const gate = allow(outStart, outCount, Date.now());
  outStart = gate.start;
  outCount = gate.count;
  if (!gate.ok) {
    eventStats.refused++;
    return false;
  }
  let sent = 0;
  for (const peer of state.peers.values()) {
    if (!peer.keys || peer.waiting) continue;
    sealedSend(peer, { k: 'evt', n: ev.n, d: ev.d });
    sent++;
  }
  eventStats.sent += sent;
  return sent > 0;
}

// eventIn is one event a guest claims its map script emitted. The sender proved
// the room, but the payload is still whatever its script wrote, so both fields
// are re-bounded here and a map with no script drops the frame instead of paying
// for a delivery it can not make.
export function eventIn(obj: unknown) {
  if (!target) return;
  const frame = obj && typeof obj === 'object' ? (obj as Record<string, unknown>) : null;
  if (!frame) return;
  const ev = eventWire(frame.n, frame.d);
  if (!ev) {
    eventStats.refused++;
    return;
  }
  const gate = allow(inStart, inCount, Date.now());
  inStart = gate.start;
  inCount = gate.count;
  if (!gate.ok) {
    eventStats.refused++;
    return;
  }
  if (target.event(ev.n, ev.d)) eventStats.recv++;
}
