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

import { state } from '../state/state.js';
import { sealedSend } from '../state/sealed.js';
import { forEachReachable } from '../state/sealed.js';
import { rateWindow, type RateCounter } from '../state/util.js';

// The event name alphabet, the payload cap and the rate are the scripting
// channel's bounds, not this file's: `bounds.ts` holds the one copy the page
// side compiles to, and the frame's own copy is load-bearing and separate.
import { EVENTS_PER_SEC, EVENT_DATA_MAX, EVENT_NAME } from '../state/bounds.js';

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
// The outbound and inbound windows, one object each: `rateWindow` answers the
// whole window, so there is no second copy of the counter to keep in step.
let outWindow: RateCounter = { start: 0, count: 0 };
let inWindow: RateCounter = { start: 0, count: 0 };

// eventBind names the host that hears incoming events. roomworld binds it with
// the map's script and unbinds it when the room is left, so an event that
// arrives after the map is gone finds nobody home.
export function eventBind(host: Target | null) {
  target = host;
}

// eventName answers a name this tree accepts, or an empty string. A name is not
// trimmed or transliterated: a handler registered under the name a map wrote is
// the only handler that ever runs.
function eventName(name: unknown): string {
  return typeof name === 'string' && EVENT_NAME.test(name) ? name : '';
}

// eventWire is the pair a sealed frame carries. The payload is text, so the
// receiver's bound is a length check on a string it already holds and never a
// walk of a nested object whose shape the sender chose.
function eventWire(name: unknown, payload: unknown): { n: string; d: string } | null {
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
  const gate = rateWindow(outWindow.start, outWindow.count, EVENTS_PER_SEC, Date.now());
  outWindow = gate;
  if (!gate.ok) {
    eventStats.refused++;
    return false;
  }
  const sent = forEachReachable(state.peers, (peer) =>
    sealedSend(peer, { k: 'evt', n: ev.n, d: ev.d }),
  );
  eventStats.sent += sent;
  return sent > 0;
}

// eventIn is one event a guest claims its map script emitted, and the peer is
// the pair it arrived on, exactly as stIn takes it: the two channels are the
// same room authority, so they read the waiting room from the same field of the
// same object and a guest the room is holding out can not reach one of them.
// The sender proved the room, but the payload is still whatever its script
// wrote, so both fields are re-bounded here and a map with no script drops the
// frame instead of paying for a delivery it can not make.
export function eventIn(peer: { id?: string; waiting?: boolean }, obj: unknown) {
  if (!target) return;
  if (!peer || peer.waiting) return;
  const frame = obj && typeof obj === 'object' ? (obj as Record<string, unknown>) : null;
  if (!frame) return;
  const ev = eventWire(frame['n'], frame['d']);
  if (!ev) {
    eventStats.refused++;
    return;
  }
  const gate = rateWindow(inWindow.start, inWindow.count, EVENTS_PER_SEC, Date.now());
  inWindow = gate;
  if (!gate.ok) {
    eventStats.refused++;
    return;
  }
  if (target.event(ev.n, ev.d)) eventStats.recv++;
}
