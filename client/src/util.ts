/*
 Small helpers that touch nothing but their arguments and storage.
*/

import { B32 } from './config.js';
import { $ } from './dom.js';
import { state } from './state.js';

// newRoomID builds a 128 bit room name in the client, so the lobby can suggest
// one without asking the server. With a fingerprint it is a rooted id: the
// fingerprint, a dash, then the name (see gate.ts ROOTED).
export function newRoomID(fp = '') {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return fp ? String(fp).toLowerCase() + '-' + out : out;
}

export function say(text) {
  const box = state.room ? $('stage-error') : $('lobby-error');
  state.notice = text;
  box.textContent = text;
  box.hidden = !text;
  // A word the guest has to read takes the focus: in the lobby it sits above
  // the enter button, so the reason of a failed join is never off the screen.
  // The stage notice is read by the reader alone, so a keyboard guest keeps
  // the place it was in.
  if (text && !state.room) box.focus();
}

// isAdmin answers whether this peer holds the role. Safe before the first
// `joined` message, when no role is known yet.
export function isAdmin(id) {
  return !!(id && state.admins && state.admins.has(id));
}

// setAdmins replaces the role list in place, so every reader of the same set
// sees the new list. A missing set is rebuilt instead of throwing.
export function setAdmins(list) {
  if (!(state.admins instanceof Set)) state.admins = new Set();
  state.admins.clear();
  for (const id of list || []) state.admins.add(id);
}

// detachMedia empties a media element and stops it. A pause on an element that
// is not playing throws in some browsers, which is not an error here.
export function detachMedia(media: HTMLMediaElement) {
  try {
    media.pause();
  } catch {
    /* not playing */
  }
  media.srcObject = null;
}

// clamp keeps a number inside a range.
export function clamp(n: number, lo: number, hi: number) {
  return Math.min(Math.max(n, lo), hi);
}

// rateWindow spends one slot of a one second window and answers whether the
// window had one left. It is a counter and a clock, never a timer: a page that
// stops sending pays nothing for the window it no longer uses. The limit is the
// caller's, because the event channel and the state channel are capped for
// different reasons. It answers the whole window, so a caller holds one
// `{ start, count }` and reassigns it, and never copies two fields back by hand.
//
// The edge is exact: `limit` calls in one window pass and the next is refused,
// and the window turns over 1000 ms after its first call. A count that is not a
// finite, non-negative number spends no slot.
export type RateCounter = { start: number; count: number };
export type RateWindow = RateCounter & { ok: boolean };

export function rateWindow(start: number, count: number, limit: number, now: number): RateWindow {
  if (!Number.isFinite(count) || count < 0) return { start, count, ok: false };
  if (now - start >= 1000) return { start: now, count: 1, ok: true };
  const next = count + 1;
  return { start, count: next, ok: next <= limit };
}

// stopQuietly stops a track or a source node. A second stop throws in some
// browsers, which is not an error at teardown.
export function stopQuietly(node: { stop(): void }) {
  try {
    node.stop();
  } catch {
    /* already stopped */
  }
}

// disconnectQuietly drops a node from its graph. A node that is already out
// throws, which is not an error at teardown.
export function disconnectQuietly(node: { disconnect(): void }) {
  try {
    node.disconnect();
  } catch {
    /* not connected */
  }
}

// stopTracks stops every track of a stream, the camera, the microphone or a
// screen.
export function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) stopQuietly(track);
}

// joinWords renders a short list for the status line ("a, b and c").
export function joinWords(list) {
  if (list.length <= 1) return list[0] || '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

// nextFrame runs one pass on the next animation frame, or on a timeout in a page
// with no frame clock (a headless test). It is the one spelling of the coalescing
// every "one pass per frame" caller asks for, so a second copy of the branch can
// not drift from this one.
export function nextFrame(run: () => void) {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}
