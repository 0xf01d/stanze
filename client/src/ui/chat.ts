/*
 The room log, its links, and this browser's copy of it.

 The log of the room is sealed end to end, so the relay keeps no history of it
 and can replay none: that stays true. What this file also does is keep this
 browser's own copy of the log of the room, so a reload does not lose it. That
 copy is a local note and not the sealed channel: it is unencrypted at rest, it
 is written per room under that room's id, it holds the display name, the text
 and the time of a line and nothing else (no key, fingerprint, SDP or peer id),
 it is bounded on the way out and again on the way back in because anything in
 the browser's storage is input from any script on this origin, and it goes when
 the call ends (`clearChat`).

 The whisper is not here: it is a side conversation over the sealed pair
 channel, so it lives in `whisper.ts` and borrows this file's row, its empty
 state and its clear hook.
*/

import { $ } from '../state/dom.js';
import { state } from '../state/state.js';
import { drop, keys, load, store } from '../state/prefs.js';
// The box and this browser's copy of it share one cap, so it is declared once in
// bounds.ts; CHAT_MAX is re-exported below for the modules that read it here.
import { CHAT_MAX, CHAT_ROOMS_MAX } from '../state/bounds.js';
import {
  chatStoreAppend,
  chatStoreAt,
  chatStoreKey,
  chatStoreParse,
  chatStorePack,
} from '../state/chatstore.js';
import type { StoredLine } from '../state/chatstore.js';

// ---------------------------------------------------------------- chat
// The sealed chat lines of this call. They never leave the browser in the clear,
// so there is no server history to replay. The box holds CHAT_MAX lines, and
// this browser's own copy of the log is bounded to the same number, because both
// names are the one bound in bounds.ts. It is re-exported here because this is
// where the room log is drawn and `files.ts` reads it from here.
export { CHAT_MAX };

export function chatTime(ts = null) {
  const d = ts ? new Date(ts) : new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// A posted address becomes a link, http and https only. Nothing is fetched
// until a guest clicks it, because a link that phones home tells the other side
// who reads the room. The title shows the real target, punycode included, and
// the tab gets no referrer and no handle back to this page.
const LINK_RE = /https?:\/\/[^\s<>"']+/gi;

// splitLink cuts the trailing marks that belong to the sentence and not to the
// address: punctuation, and a closing bracket without an opening one.
function splitLink(raw) {
  let url = raw;
  let tail = '';
  for (;;) {
    const last = url[url.length - 1];
    if (!last) break;
    let cut = '.,;:!?\'"'.includes(last);
    if (!cut && (last === ')' || last === ']' || last === '}')) {
      const open = { ')': '(', ']': '[', '}': '{' }[last];
      cut = url.split(last).length > url.split(open).length;
    }
    if (!cut) break;
    tail = last + tail;
    url = url.slice(0, -1);
  }
  return { url, tail };
}

// safeLink returns the parsed address when it may become a link, else null. A
// name with a user part (https://good.example@evil.example) is refused: the
// text would show one host and a click would go to another.
function safeLink(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname || u.username || u.password) return null;
  return u;
}

// linkify returns the text as nodes: plain text, and an anchor for each address.
function linkify(text) {
  const out = document.createDocumentFragment();
  let at = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const { url } = splitLink(m[0]);
    const u = safeLink(url);
    if (!u) continue;
    if (m.index > at) out.appendChild(document.createTextNode(text.slice(at, m.index)));
    const a = document.createElement('a');
    a.textContent = url;
    a.href = u.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer nofollow';
    a.referrerPolicy = 'no-referrer';
    a.title = `opens ${u.href}`;
    a.className = 'chat-link';
    out.appendChild(a);
    at = m.index + url.length;
  }
  if (at < text.length) out.appendChild(document.createTextNode(text.slice(at)));
  return out;
}

// blankLine shows the "no messages" line of a log and hides it again as soon as
// the log holds a line, so the empty state never sits under one. Every log of
// the page has its own: the room log and the whisper log are separate boxes and
// an empty whisper must not lend its word to the room.
export function blankLine(log, empty) {
  if (!log || !empty) return;
  empty.hidden = log.children.length > 0;
}

export function chatEmpty(log) {
  blankLine(log, document.getElementById('chat-empty'));
}

// chatRow builds one line: the time, the speaker and the text with the links a
// posted address becomes. The room log and the whisper log use the same row, so
// a line reads alike wherever it is and only the box it lands in differs.
function chatRow(name, text, ts) {
  const li = document.createElement('li');
  const when = document.createElement('span');
  when.className = 'when';
  when.textContent = chatTime(ts);
  li.appendChild(when);
  const who = document.createElement('span');
  who.className = 'who';
  who.textContent = `${name || 'guest'}:`;
  li.appendChild(who);
  li.appendChild(document.createTextNode(' '));
  li.appendChild(linkify(String(text)));
  return li;
}

// addLine puts one row at the end of a log and keeps the log at its own cap.
// The cap belongs to the box, not to the conversation: a whisper holds as many
// lines as the room does and no more.
export function addLine(log, name, text, ts) {
  if (!log) return null;
  const li = chatRow(name, text, ts);
  log.appendChild(li);
  while (log.children.length > CHAT_MAX) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
  return li;
}

// addChatLine puts one line in the room log and keeps nothing. It is the entry a
// note uses: a debug line, a transcript, a word from the map or from the page.
// Those are this page's own reading of the call and not the room's talk, so they
// are drawn and forgotten. A guest's chat line goes through `chatSay`.
export function addChatLine(name, text, ts) {
  const log = $('chat-log');
  if (!log) return;
  addLine(log, name, text, ts);
  chatEmpty(log);
}

// chatSay draws one line of the room's chat and writes it to this browser's copy
// of this room's log. It is the only entry that stores, and it is called from the
// two places a chat line is: the own line (`sendSealedChat`, gate.ts) and a line
// another guest said (`chatHeard`, below). A transcript, a debug note and a map's
// own line never reach it, so nothing a page inferred from a peer's audio is
// left in a profile.
export function chatSay(name, text, ts) {
  addChatLine(name, text, ts);
  chatKeep(name, text, ts);
}

// ------------------------------------------------------- this browser's copy
// The room log is sealed on the wire and the relay keeps no history of it; the
// copy below is this page's own note, so a reload lands in the room it left. It
// is one key per room, written from the row a line was drawn as, and never from
// anything the sealed channel holds besides the three fields below.
//
// It is not encrypted and it is not the sealed channel: any script on this
// origin, and anyone who opens this browser profile, can read it. Nothing here
// is allowed to make it more than the lines: no peer id, no fingerprint, no key,
// no SDP. A name is a display name that the line showed anyway.
//
// A room with no log says nothing on disk, so a room that is only joined and
// never used leaves no key behind.

// The stored copy of one room's log is a `ChatBook`: the room it belongs to and
// the lines it holds, in order and already bounded. It is what the next write
// leaves on disk, the box is the view, and the two hold the same lines.
//
// The room is a field, and the two edges that open and close a copy — `restore`
// and `forget` — are the only methods that assign it.
class ChatBook {
  // The room this copy belongs to, '' when it belongs to none. Read once at the
  // join, so a write after a switch can not land the lines of one room under
  // another's key.
  room = '';
  // This page's copy of the log it is in, in order, already bounded.
  lines: StoredLine[] = [];

  // sweep drops the logs of other rooms when a browser holds more than
  // CHAT_ROOMS_MAX of them, least recently written first. It runs on the write
  // that would otherwise go over, and never on the read: a load must not delete
  // somebody else's room to show this one.
  private sweep(keep: string): void {
    const all = keys('chat.');
    if (all.length <= CHAT_ROOMS_MAX) return;
    const held = all
      .map((key) => ({ key, at: key === keep ? Date.now() : chatStoreAt(load(key)) }))
      .sort((a, b) => a.at - b.at);
    for (const one of held.slice(0, held.length - CHAT_ROOMS_MAX)) {
      if (one.key !== keep) drop(one.key);
    }
  }

  // flush writes this page's copy under the key of its room. A storage that
  // refuses the write (quota, private mode) is not an error the room hears
  // about: the log is a convenience and the call is the thing.
  private flush(): void {
    const key = chatStoreKey(this.room);
    if (!key) return;
    if (!this.lines.length) {
      drop(key);
      return;
    }
    store(key, chatStorePack(this.lines, this.room, Date.now()));
    this.sweep(key);
  }

  // keep adds one line to this page's copy and writes it. It is called from
  // `chatSay` only, which is the one function a chat line of the room goes
  // through, so every line the guest can see in the room's own talk is a line
  // the next load sees. A line with no room behind it (the lobby, before a join)
  // is only drawn: it is not this room's log and it never lands on disk.
  keep(name: unknown, text: unknown, ts: number): void {
    if (!this.room || !chatStoreKey(this.room)) return;
    this.lines = chatStoreAppend(
      this.lines,
      { n: String(name || ''), x: String(text || ''), ts },
      Date.now(),
    );
    // The box and the copy are held to the same cap, so the store never keeps a
    // line the view dropped.
    if (this.lines.length > CHAT_MAX) this.lines = this.lines.slice(this.lines.length - CHAT_MAX);
    this.flush();
  }

  // restore reads one room's copy back into the box and makes this copy that
  // room's. Everything it reads is input from the browser's storage and not from
  // this page, so the rules in chatstore.ts bound every field before it is used,
  // and the row it lands in is built by the same `chatRow` a live line uses:
  // textContent and an anchor, never innerHTML. A value that is not this build's
  // document for this room draws no line at all.
  //
  // It is called once per join, after state.room is set and before any peer can
  // say anything, so a restored line is always older than a live one.
  restore(room: unknown): void {
    const id = String(room || '');
    const log = $('chat-log');
    this.room = chatStoreKey(id) ? id : '';
    this.lines = [];
    const key = chatStoreKey(id);
    if (!key) return;
    const lines = chatStoreParse(load(key), id, Date.now());
    if (!log || !lines.length) return;
    for (const line of lines) {
      addLine(log, line.n, line.x, line.ts);
      this.lines.push(line);
    }
    chatEmpty(log);
  }

  // forget takes this room's copy off the disk and out of the page. It is the
  // write half of `clear`, and it is separate from `clearChat` because a call
  // that ends for another reason (a refusal, a lost room) keeps nothing either.
  forget(): void {
    const key = chatStoreKey(this.room);
    this.lines = [];
    if (key) drop(key);
  }
}

// The page's one copy of the log of the room it is in.
const chatBook = new ChatBook();

// chatKeep adds one line to this page's copy. The callers name it, so the page
// keeps one entry point and the object stays a field.
function chatKeep(name, text, ts) {
  chatBook.keep(name, text, ts);
}

// chatRestore reads this room's copy back into the box; see `ChatBook.restore`.
export function chatRestore() {
  chatBook.restore(state.room);
}

// ------------------------------------------------------------------- the script feed
// A map's script listens to the room through WA.chat.onChatMessage, and what it
// hears is the sealed chat of the room and nothing else. The feed is written in
// the one function a line from another guest goes through, `chatHeard`, so the
// page's own lines, the debug notes and the map's own lines are never handed
// back: a script that answers every line it hears can not answer itself into a
// loop, and one guest's typing is not read by a script on its own page.
let heardSink: ((name: string, text: string) => void) | null = null;

// chatOnHeard sets where a heard line goes, or clears it with null. One slot on
// purpose: the room log is one box and the map of a room is one script, so a
// second listener would be a second answer to the same line.
export function chatOnHeard(fn: ((name: string, text: string) => void) | null) {
  heardSink = fn;
}

// chatHeard draws one line another guest said and hands it to the map's script.
// The bounds a script is held to are the host's, not this file's: the room log
// draws the line the room always drew, and the frame gets the same text cut to
// the size the bridge and the host both name.
export function chatHeard(name, text, ts) {
  chatSay(name, text, ts);
  const sink = heardSink;
  if (!sink) return;
  try {
    sink(typeof name === 'string' ? name : '', typeof text === 'string' ? text : '');
  } catch {
    /* a broken script must not stop the room log from drawing the line */
  }
}

// clearHooks are what a call ending takes with it besides the room log. A side
// conversation is part of the call and not of the page, so it goes here rather
// than in a second place that has to remember the same edges.
const clearHooks: Array<() => void> = [];

export function chatOnClear(fn: () => void) {
  clearHooks.push(fn);
}

// clearChat takes the log back to its empty state, which is a new call or a
// call that ended. It clears the stored copy as well as the view: a `clear` that
// only emptied the box would come back on the next load, which is not a clear.
// The room is forgotten with it, so a hook that writes below, and the next
// `chatKeep`, have no key to land the cleared lines under again.
export function clearChat() {
  const log = $('chat-log');
  chatBook.forget();
  if (!log) return;
  log.replaceChildren();
  chatEmpty(log);
  for (const fn of clearHooks) {
    try {
      fn();
    } catch {
      /* a hook that throws must not stop the log from clearing */
    }
  }
}
