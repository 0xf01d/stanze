/*
 The rules of the room log's own copy: one stored line, the caps on it, and what
 a page accepts back from a store any script on this origin could write.

 The log is sealed end to end so nothing outside the two ends reads it, and this
 file does not change that. The copy below is this browser's own, one per room,
 and it is neither the sealed channel nor encrypted at rest: a line is stored as
 the text the page drew, readable by any script on this origin and by anyone who
 opens the browser profile. What it buys is a reload that does not lose the room.
 No key, fingerprint, SDP or other thing a sealed pair reveals is stored here.

 Nothing in this file touches a browser API, a key or the wire, so the same rules
 run on a page and in a test (client/tools/chatstore-test.mjs).
*/

import { ROOM_RE } from './config.js';
import { CHAT_MAX, CHAT_NAME_MAX, CHAT_ROOMS_MAX, CHAT_TEXT_MAX } from './bounds.js';

// The most lines one room keeps on disk is the most the room log holds
// (bounds.ts CHAT_MAX): a store that kept more than the box shows would restore
// lines a guest never saw. One name here because this is the store's side of it.
export const CHAT_STORE_MAX = CHAT_MAX;
// One field, capped: a name as the sealed handshake caps it (sealed.ts
// cleanSealedName) and a line as the input field and the `side` frame cap it.
// Both are the scripting channel's sizes too, so they are declared in bounds.ts
// and re-exported here for the callers that already read them from this module.
export { CHAT_NAME_MAX, CHAT_TEXT_MAX };
// The version of the stored shape, so a later build refuses an older document
// instead of guessing at what it meant.
export const CHAT_STORE_V = 1;
// How many rooms' logs one browser keeps. A guest who visits a hundred rooms is
// not owed a hundred logs: over the cap the least recently written room goes.
// Declared in bounds.ts; re-exported here because this module is what a sweep
// reads it from.
export { CHAT_ROOMS_MAX };

// The most a document of full lines could weigh. A value longer than this is not
// the document this build wrote, so it is refused before it is parsed.
const CHAT_STORE_BYTES = CHAT_STORE_MAX * (CHAT_TEXT_MAX + CHAT_NAME_MAX + 64) + 512;

export interface StoredLine {
  n: string;
  x: string;
  ts: number;
}

// chatClean drops what a stored line may not carry: C0 controls, DEL, and the
// bidi marks and overrides that would let one line reorder the rows around it.
// It is a code point filter and not an expression, so the characters it drops
// are named by number and there is no control-character pattern to read past.
function chatClean(text: string): string {
  let out = '';
  for (const ch of text) {
    const code = ch.codePointAt(0) as number;
    if (code <= 0x1f || code === 0x7f) continue;
    if (code === 0x200e || code === 0x200f) continue;
    if (code >= 0x202a && code <= 0x202e) continue;
    if (code >= 0x2066 && code <= 0x2069) continue;
    out += ch;
  }
  return out.trim();
}

// chatStoreKey is the storage key of one room's log, or '' when the id is not a
// room id. A key per room is the whole of the isolation: a log written in one
// room is never read in another. A room id is not a secret, so a key that names
// it leaks nothing the guest did not already type.
export function chatStoreKey(room: string): string {
  const id = String(room || '');
  return ROOM_RE.test(id) ? 'chat.' + id : '';
}

// chatStoreLine normalises one entry to a stored line, or answers null when it is
// not one. Every field here is attacker-controlled on the way back in: the value
// came out of localStorage, which any script on this origin can write. So each
// field is type-checked before it is touched, every bound is applied here rather
// than at a call site, and a line that does not fit is dropped and never
// repaired into something that does.
export function chatStoreLine(entry: unknown, now: number): StoredLine | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const one = entry as Record<string, unknown>;
  if (typeof one['n'] !== 'string' || typeof one['x'] !== 'string') return null;
  if (!Number.isSafeInteger(one['ts'])) return null;
  const ts = one['ts'] as number;
  // A clock outside this day either way is not a line this page wrote.
  if (ts <= 0 || ts > now + 86_400_000) return null;
  const text = chatClean(one['x']).slice(0, CHAT_TEXT_MAX);
  if (!text) return null;
  return { n: chatClean(one['n']).slice(0, CHAT_NAME_MAX), x: text, ts };
}

// keptLines normalises a list of entries to the lines this build would store,
// bounded to the newest CHAT_STORE_MAX. An entry that is not a line is dropped.
function keptLines(list: unknown, now: number): StoredLine[] {
  const kept: StoredLine[] = [];
  for (const old of Array.isArray(list) ? list.slice(-CHAT_STORE_MAX) : []) {
    const line = chatStoreLine(old, now);
    if (line) kept.push(line);
  }
  return kept;
}

// chatStoreAppend adds one line to a bounded list: the newest CHAT_STORE_MAX are
// kept and the oldest go first, so a page that says a thousand lines stores the
// last two hundred. An entry that is not a line is not added.
export function chatStoreAppend(list: unknown, entry: unknown, now: number): StoredLine[] {
  const kept = keptLines(list, now);
  const line = chatStoreLine(entry, now);
  if (line) kept.push(line);
  return kept.length > CHAT_STORE_MAX ? kept.slice(kept.length - CHAT_STORE_MAX) : kept;
}

// readDoc parses a stored value that is a document of this build's shape, or
// answers null. The length bound is applied before the parse, so a value that is
// not a document costs one comparison and not a parse of a megabyte.
function readDoc(raw: unknown): Record<string, unknown> | null {
  const text = typeof raw === 'string' ? raw : '';
  if (!text || text.length > CHAT_STORE_BYTES) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  return doc && typeof doc === 'object' && !Array.isArray(doc)
    ? (doc as Record<string, unknown>)
    : null;
}

// chatStoreParse reads a stored document back. A value that is not the document
// this build wrote, a document written for another room, or one that will not
// parse answers nothing: a torn or a foreign value is empty, not something to
// repair. The cap is applied to the tail, so a document that grew past it keeps
// the newest lines.
export function chatStoreParse(raw: unknown, room: string, now: number): StoredLine[] {
  const out: StoredLine[] = [];
  const shape = readDoc(raw);
  if (!shape) return out;
  if (shape['v'] !== CHAT_STORE_V) return out;
  if (shape['r'] !== String(room || '')) return out;
  const lines = Array.isArray(shape['lines']) ? shape['lines'].slice(-CHAT_STORE_MAX) : [];
  for (const entry of lines) {
    const line = chatStoreLine(entry, now);
    if (line) out.push(line);
  }
  return out;
}

// chatStorePack writes the document a page leaves on disk. It is bounded on the
// way out for the same reason it is bounded on the way in: a list that grew past
// the cap, or one a caller built in a hurry, is cut here and not stored. `at` is
// when the document was last written, which is the only thing the sweep over a
// browser's kept rooms reads.
export function chatStorePack(list: unknown, room: string, now: number): string {
  const lines = keptLines(list, now);
  return JSON.stringify({ v: CHAT_STORE_V, r: String(room || ''), at: now, lines });
}

// chatStoreAt answers when a document was last written, or 0 when the value is
// not one this build wrote. The sweep reads it to drop a browser's oldest kept
// room first, so a page that visits many rooms can not fill the quota with logs.
// It is the timestamp and nothing else: the parse is the same bounded value the
// restore reads, and it only runs on the write that would go over the room cap.
export function chatStoreAt(raw: unknown): number {
  const at = readDoc(raw)?.['at'];
  return Number.isSafeInteger(at) && (at as number) > 0 ? (at as number) : 0;
}
