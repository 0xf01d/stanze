/*
 The availability word: what a guest says about itself, what every other page
 draws beside its name, and the one word this page works out for itself.

 Issue 31 gave the wire a word. A guest picks online, busy or away in the menu,
 the choice is stored, and its bits ride the status byte of the position frame
 (`positions.ts` FLAG_DND, FLAG_BACK_SOON), which is the field the contract
 already froze for it. Every page reads the same number about the same guest.

 This module is the other half, the one a guest never has to set: a page that has
 neither taken a step nor heard a word from its own microphone for
 `own.idleMs` (five minutes) says `away` about itself, and the first step or the
 first word puts it back. WorkAdventure derives the same mark from the absence of
 a person, and a guest who walks away to answer the door should read as gone to
 the room without touching a menu.

 Where the derived word travels. The chosen word is already on the position frame
 and it stays there: that byte is the guest's own statement and it is frozen. What
 the page works out is not a choice and not a place, so it rides the sealed state
 frame beside the microphone and camera flags, the message that already says what
 is true about this guest rather than where it stands. `audio.ts` builds that
 frame and reads `statusLive` for it; this module never imports it back.

 The derivation only ever produces `away`, and only over a guest's own `online`.
 A guest that said busy said so itself, and a guess about a still body does not
 get to overwrite a sentence.

 One word, four surfaces. The own tile, the rail row, the presence line and the
 mark over the head on the map all read `statusOf` (or `statusLive` for this
 page's own guest), so they cannot disagree about a guest; the word itself is the
 sender's, which is why two pages read the same thing about a third.
*/

import { state } from './state.js';

// The page state only this module owns.
export const own = {
  idleMs: 300000, // five minutes still and silent, and this page says it is away
};
import { clamp } from './util.js';

// The four words of the wire. `silent` is a word another build may send about a
// microphone it gated; this page never picks it and never derives it, but a word
// it cannot name is a mark that goes missing, so it is drawn like the rest. The
// three a guest may pick are the menu's, in `presence.ts` SET_STATUS.
export const WIRE_STATUS = ['online', 'busy', 'away', 'silent'] as const;

export type StatusWord = (typeof WIRE_STATUS)[number];

// The colour of each word. The chip on the tile and the mark over the head are
// the same word about the same guest, so they are the same colour: a guest who
// reads a blue word in the rail finds a blue mark on the map.
const COLOUR: Record<StatusWord, string> = {
  online: '',
  busy: '#f0b8b8',
  away: '#b8d4f0',
  silent: '#5aa0ff',
};

// statusOfText narrows a word off the wire to one this page draws. A peer that
// sent nothing, or a word this build does not know, is online.
export function statusOfText(value: unknown): StatusWord {
  return WIRE_STATUS.find((one) => one === value) || 'online';
}

// ownWord is the word this guest picked about itself. The byte is the only
// stored copy of the choice that every other module already reads, so the menu,
// the position frame and the tile cannot disagree about what was picked.
function ownWord(): StatusWord {
  const bits = Number(state.status) || 0;
  if (bits & 0x01) return 'busy';
  if (bits & 0x02) return 'away';
  return 'online';
}

// statusNow is the word this guest chose, with no derivation applied. It is what
// the picker shows and what the position frame carries.
export function statusNow(): StatusWord {
  return ownWord();
}

// statusLive is the word this page says about itself right now: the guest's own
// choice, or `away` while the page has worked out that nobody is in front of it.
// The guess applies only over `online`; that is the whole of the rule, and it
// lives here so no caller can hold a different opinion about it.
export function statusLive(): StatusWord {
  const own = ownWord();
  return own === 'online' && derived === 'away' ? 'away' : own;
}

// statusChip is the text a tile or a row shows for a word. Online is nothing at
// all: an ordinary guest carries no chip, which is what a room that never uses
// the feature looks like.
export function statusChip(word: unknown): string {
  const one = statusOfText(word);
  return one === 'online' ? '' : one;
}

// statusColour is the colour a word is drawn in, or an empty string for a word
// that draws nothing.
export function statusColour(word: unknown): string {
  return COLOUR[statusOfText(word)];
}

// posWord reads the availability a guest put in its position byte. It is the
// fallback for a guest running a build that never learned the state word, and it
// is wired by `presence.ts`, which already reads `positions.ts`: this module is
// imported by `world.ts`, which the walking tests bundle on its own, so it must
// stay a leaf of the graph and import neither the frame nor the seal.
let posWord: (id: string) => string = () => '';

export function statusReads(fn: (id: string) => string) {
  posWord = fn;
}

// statusOf is the one word this page holds about one remote guest: the word on
// its sealed state frame once it sent one, and the byte of its position frame
// otherwise. A peer whose state word is junk falls back to the byte, which is
// the word it picked and never the page's guess.
export function statusOf(peer: any): StatusWord {
  if (!peer) return 'online';
  const said = peer.status;
  if (typeof said === 'string' && said) return statusOfText(said);
  return statusOfText(posWord(String(peer.id || '')));
}

export function statusOfId(id: string): StatusWord {
  return statusOf(state.peers.get(id));
}

// tell is the one report of a change, wired once by the entry to the state frame
// sender: this module must not import `audio.ts`, or the two would import it
// back, and a word is worth nothing if it never leaves the page.
let tell: () => void = () => {};

export function statusWire(fn: () => void) {
  tell = fn;
}

// statusPush tells every pair the word this page says now. Both halves call it,
// whoever moved: the guest picking a word, or the page noticing the walk stopped.
export function statusPush() {
  tell();
}

// ------------------------------------------------------------------------ idle
// A still body is not a choice, so it is measured on the page that owns it: the
// clock is this page's own, and it is reset by the two things a person at a page
// does that this room can see — a step, and a word loud enough for the page's own
// microphone analyser to pick up. Nothing else counts, because nothing else means
// somebody is there.
let lastActiveAt = Date.now();
let derived: '' | 'away' = '';
let idleTimer: ReturnType<typeof setInterval> | null = null;

// statusAwake answers whether the page has looked at the clock and found a
// person. It is the derivation's own state, for a test and for the stats line.
export function statusAwake(): boolean {
  return derived !== 'away';
}

// statusMark records that a person is here. It is called on the frame path, so it
// writes one number, and when the guess had already said the guest was gone it
// takes the guess back at once: the first step of a returning guest is exactly
// the moment peers should stop reading `away`, and waiting for the next tick of
// the clock would leave a guest standing in the room while the map says they are
// not.
export function statusMark(at: number = Date.now()) {
  lastActiveAt = at;
  if (derived === 'away') {
    derived = '';
    statusPush();
  }
}

// statusIdleAt is one look at the clock, and it answers whether the word changed.
// `now` is the caller's clock, so a test can move it and a tick can pass the time
// it already holds.
export function statusIdleAt(now: number = Date.now()): boolean {
  const still = ownWord() === 'online' && now - lastActiveAt >= Number(own.idleMs);
  const next: '' | 'away' = still ? 'away' : '';
  if (next === derived) return false;
  derived = next;
  return true;
}

// statusIdleStep is one look at the clock that also tells every pair when the
// answer moved. A page that is not in a call sends nothing: the state frame
// returns early with no room, and the word is painted again on the next join.
export function statusIdleStep(now: number = Date.now()): boolean {
  if (!statusIdleAt(now)) return false;
  statusPush();
  return true;
}

// idleEvery is the shortest wait that still notices an idle guest promptly, and
// it follows `idleMs` so a test that shortens the window is not made to wait
// five seconds for a check the page already knows the answer to.
function idleEvery(): number {
  return clamp(Math.floor(Number(own.idleMs) / 4) || 100, 100, 5000);
}

// statusIdleStart arms the one timer of the derivation. It is started by the
// entry whatever the call does — a guest standing on a map with nobody beside it
// is still a guest the room may look at — and a changed `idleMs` re-arms it,
// which is how a test shortens the window.
export function statusIdleStart() {
  if (idleTimer) clearInterval(idleTimer);
  idleTimer = setInterval(() => statusIdleStep(), idleEvery());
  statusIdleStep();
}
