/*
 Media routing and the presence line.

 Nobody is subscribed to a stream they can not see. Audio is played and a
 picture is drawn for a guest only while that guest is in this page's
 conversation, and that is the same set the presence line lists. The line also
 says who each of them is talking to: every guest sends that word over its own
 pair, once per tick, so the answer is the guest's own and not a guess.

 The line therefore has three answers in it and nothing hidden behind them:
 who is in the room, who this page talks to, and who each of them talks to.
*/

import { $ } from '../state/dom.js';
import { state } from '../state/state.js';
import { load, store } from '../state/prefs.js';
import { applyFlags, applyGain } from '../state/volume.js';
import { attach, paintPeerScreen, paintPeerVideo } from '../audio/devices.js';
import { addChatLine } from '../ui/chat.js';
import { layoutStage, ownTile, paintStatusFor, rowOf } from '../video/tiles.js';
import { peerName, shortPeer } from '../state/sealed.js';
import {
  FLAG_BACK_SOON,
  FLAG_DND,
  remoteIdle,
  remoteStatus,
  statusWord,
} from '../state/positions.js';
import { statusChip, statusOfId, statusPush, statusReads } from '../state/status.js';

// The word a guest put in its position byte is the fallback for a build that
// never sends the sealed state word, and `positions.ts` is the only reader of
// it. It is wired here because this module already imports the frame layer and
// `status.ts` must not: the walking tests bundle `world.ts` alone, and a leaf
// there is what keeps them runnable without a page.
statusReads((id: string) => remoteStatus(id));

// A route is opened in one of two directions, and the difference is what the
// room's stage is for. `both` is the ordinary pair: two neighbours, each in the
// other's conversation, exchanging a picture and a voice the way they always do.
// `hear` is a pair this page opened to listen to a speaker on a podium it is not
// beside: it plays and draws that pair and offers nothing back on it, so the
// audience gains the speaker and the speaker gains no audience. Which one a pair
// is comes from the judge alone (`megaphone.ts` `onPodium`, read by
// `proximity.ts` `judge`), so no page can make itself the speaker's equal by
// sending anything.
export type RouteDir = 'both' | 'hear';

const routed = new Map<string, boolean>();
// Which half of a pair this page opened: the answer `setRouted` is given, kept
// beside the route so every site that asks can be told.
const routeDir = new Map<string, RouteDir>();
// The pair this page is on, as the guest on the other side reported it. It names
// peer ids, and the line turns them into names for a guest this page can see.
const talks = new Map<string, string[]>();

// presenceDebug writes one line of the proximity decision into the room log,
// so a guest can see why a neighbour is heard or not: who arrived, which
// facing pairs are routed, and where each guest stands. It is the same
// decision the presence line shows, with the numbers behind it. The lines are
// off in a person's page: they fill the room log, which is the sealed chat.
// The browser test turns them on through window.e2eApp.presenceDebug.
let proxNoteAt = 0;
function proxDebugOn(): boolean {
  const w = window as any;
  return !!(w && w.e2eApp && w.e2eApp.presenceDebug);
}
function where(peer: any): string {
  if (!peer) return ' (no peer)';
  const x = Number.isFinite(peer.x) ? Math.round(peer.x) : -1;
  const y = Number.isFinite(peer.y) ? Math.round(peer.y) : -1;
  return ' at ' + x + ',' + y + (peer.waiting ? ' waiting' : '');
}
function presenceDebug(text: string) {
  if (!proxDebugOn()) return;
  addChatLine('debug', text, Date.now());
}
// proxNote is the rate limited line: a moving guest would otherwise write a
// line per frame.
export function proxNote(text: string) {
  if (!proxDebugOn()) return;
  const now = Date.now();
  if (now - proxNoteAt < 1500) return;
  proxNoteAt = now;
  addChatLine('debug', text, now);
}

// stageLayoutSoon marks the stage for one layout on the next frame. A routing
// change paints a tile and a painted tile asks for a layout, so a batch of them
// costs one layout and not one per pair.
let stageDirty = false;
export function stageLayoutSoon() {
  if (stageDirty) return;
  stageDirty = true;
  const run = () => {
    stageDirty = false;
    layoutStage();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
  else setTimeout(run, 0);
}

// setRouted turns the audio and the pictures of one pair on or off, and says
// which half of the pair this page opens. It is the only place a remote stream
// reaches its output, so a guest out of the conversation has a silent gain and no
// picture. The senders are the other half and the more important one: `attach`
// puts the camera and the screen on the wire only for a pair in the conversation,
// so an out of earshot guest is never handed a frame to drop and nothing of the
// picture crosses the relay for it. `paintPeerScreen` tests `isRouted` itself, so
// the one call here also stops a share that was already playing when the guest
// walked away.
//
// `dir` is the direction and it defaults to `both`, because every caller that
// knows only "in the conversation or not" is an ordinary pair and must keep
// behaving as one. `hear` is the podium's: the outputs of this page are opened and
// the senders are emptied, so a guest listening to a speaker across the room is
// given that speaker's voice and gives nothing back — not a picture, not a
// screen. It is the same pair, the same gain rule and the same audio path; what
// changes is that one half of it is never attached.
export function setRouted(peerId: string, on: boolean, dir: RouteDir = 'both') {
  const was = routed.get(peerId) === true;
  const direction = on ? dir : 'both';
  if (was === on && routeDir.get(peerId) === direction) return;
  routed.set(peerId, on);
  if (on) routeDir.set(peerId, direction);
  else routeDir.delete(peerId);
  const peer = state.peers.get(peerId);
  presenceDebug(
    'route ' +
      shortPeer(peerId) +
      ' ' +
      (on ? 'on' : 'off') +
      (on && direction === 'hear' ? ' (hearing only)' : '') +
      where(peer),
  );
  if (!peer) return;
  applyGain(peer);
  // The same one path the senders use, for every kind: on gives the pair what it
  // may have, off takes the track away. A listening pair sends nothing back, so
  // `send` is false for it and its voice leaves the sender with the pictures.
  const send = on && direction === 'both';
  for (const kind of ['audio', 'video', 'screen']) attach(peer, kind, send ? undefined : null);
  paintPeerVideo(peer);
  paintPeerScreen(peer);
  stageLayoutSoon();
}

export function isRouted(peerId: string): boolean {
  return routed.get(peerId) === true;
}

// hearsOnly is the direction of one pair this page opened: true for a pair this
// page listens to and offers nothing back on. The senders ask it through
// `attach`, so a track that arrives while the pair is already routed is never put
// on it.
export function hearsOnly(peerId: string): boolean {
  return isRouted(peerId) && routeDir.get(peerId) === 'hear';
}

// ------------------------------------------------------------- the podium mark
// Who is on the stage, as the judge found it: the guest ids `megaphone.ts`
// `onPodium` answered for in the tick that just ran. This module does not work
// it out — `roomworld.ts` hands it the answer, because the answer is read off the
// zones of the map and the places of the guests, and this module has neither. The
// set is the *display* half of the megaphone and nothing else: no pair is routed
// from it, no gain is read from it, and a page that never calls `setPodium` shows
// no podium at all.
const podium = new Set<string>();

export function isPodium(peerId: string): boolean {
  return podium.has(String(peerId || ''));
}

export function podiumIds(): string[] {
  return [...podium].sort();
}

// podiumLine is the one sentence the raised-hands panel gives the stage. It is a
// function of names and nothing else, so it can be read without a document, and
// an empty list is no line at all rather than an empty word.
export const PODIUM_MAX_NAMES = 2;
export function podiumLine(names: string[]): string {
  const list = (Array.isArray(names) ? names : []).filter((one) => !!one);
  if (!list.length) return '';
  const shown = list.slice(0, PODIUM_MAX_NAMES);
  const rest = list.length - shown.length;
  return 'podium: ' + shown.join(', ') + (rest > 0 ? ' +' + rest : '');
}

// setPodium takes the ids the judge found on a speaker zone and marks them where
// a guest reads them: the line in the raised-hands panel, the tile and the rail
// row of each holder. It paints the marks only when the answer changed, so a
// still room pays one comparison per guest on the world tick; the panel's
// visibility is asked on every tick, because the queue and the floor paint the
// same panel and either may have closed it on a room where nobody raised a hand.
export function setPodium(ids: unknown) {
  const next = new Set<string>(
    (Array.isArray(ids) ? ids : []).filter((one) => typeof one === 'string' && !!one),
  );
  let changed = next.size !== podium.size;
  if (!changed) for (const one of next) if (!podium.has(one)) changed = true;
  if (changed) {
    podium.clear();
    for (const one of next) podium.add(one);
    paintPodium();
  }
  if (!podium.size) return;
  const panel = $('hand-queue') as HTMLElement | null;
  if (panel) panel.hidden = false;
}

// paintPodium writes the one line and the two marks. A tile and a row are the
// markup `tiles.ts` builds and are owned by it; this writes one class on each of
// them and the stylesheet draws the word, so the stage never grows a panel of its
// own and a guest with no tile (a call room, a held guest) is silently skipped.
function paintPodium() {
  const names: string[] = [];
  for (const id of podiumIds()) {
    const peer = state.peers.get(id);
    // The id of this page has no peer entry: it is named by `state.name`, the
    // word its own join carries, so the stage names its own holder too.
    names.push(id === state.self ? state.name || 'you' : peer ? peerName(peer) : shortPeer(id));
  }
  const panel = $('hand-queue') as HTMLElement | null;
  const list = $('hand-queue-list') as HTMLElement | null;
  const line = podiumLineEl(panel, list);
  if (line) {
    line.textContent = podiumLine(names);
    line.hidden = !names.length;
    line.title = 'heard across the room by standing on the speaker zone';
  }
  // The panel shows while somebody is on the stage, the way it shows while a
  // floor is held, so a podium with no hands up is still a named stage.
  if (panel && names.length) panel.hidden = false;
  markQueueRows(list, names);
  markTiles();
}

// The line is created here rather than in the markup, so a page of an older
// build and a build that never saw a podium carry the same document.
function podiumLineEl(panel: HTMLElement | null, list: HTMLElement | null): HTMLElement | null {
  const found = $('hq-podium') as HTMLElement | null;
  if (found || !panel || !list) return found;
  const line = document.createElement('div');
  line.id = 'hq-podium';
  line.className = 'hq-podium';
  panel.insertBefore(line, list);
  return line;
}

function markQueueRows(list: HTMLElement | null, names: string[]) {
  if (!list) return;
  // The queue's rows carry the name they were drawn with and no id, so the mark
  // is matched on the label the panel writes: the guest's own row is the only
  // one that ends in " (you)".
  const labels = new Set<string>();
  for (const name of names) {
    labels.add(name);
    labels.add(name + ' (you)');
  }
  for (const row of Array.from(list.children || [])) {
    const label = row.querySelector ? row.querySelector('.hq-name') : null;
    const text = label ? String(label.textContent || '') : '';
    if (row.classList) row.classList.toggle('hq-podium-row', labels.has(text));
  }
}

function markTiles() {
  const self = ownTile();
  if (self) self.classList.toggle('podium', podium.has(String(state.self || '')));
  for (const peer of state.peers.values()) {
    if (!peer || !peer.tile) continue;
    const on = podium.has(String(peer.id));
    peer.tile.classList.toggle('podium', on);
    const row = rowOf.get(peer.tile);
    if (row) row.classList.toggle('podium', on);
  }
}

// What `isRouted` answers is *whether* a pair's media is exchanged, and it is
// the only thing the pair rule (and, for a guest on a map's speaker zone, the
// megaphone of `megaphone.ts`) may change. It is not how loud or whether the
// guest is muted: those are the list's own — `state.deaf` and the slider the
// listener set, read by `remoteGain` in `volume.ts` and written on the outputs
// by `applyGain`. The two questions are separate on purpose, so a talk on a
// podium turns a stream on or off and never raises, lowers or unmutes one. A
// wired `setRouted` call that also touched a gain would be a listener's volume
// being changed by somebody else's place on the map.

// setTalks takes the one word a guest sends about whom it is talking to. Only
// ids that are in this room are kept, so the line never names a stranger.
export function setTalks(peerId: string, ids: unknown) {
  if (!state.peers.has(peerId)) return;
  const list = Array.isArray(ids)
    ? ids.filter((one) => typeof one === 'string' && state.peers.has(one))
    : [];
  const before = talks.get(peerId) || [];
  if (before.length === list.length && before.every((one, i) => one === list[i])) return;
  talks.set(peerId, list);
  presenceDebug(
    'talks ' +
      shortPeer(peerId) +
      ' says ' +
      (list.length ? list.map(shortPeer).join(',') : 'nobody'),
  );
  paintPresence();
}

// The gain of a pair is written by `applyGain`, imported from the volume module
// rather than written here. The rule is the earshot of this module and the slider
// of that one at once, and `volume.ts` already imports this module, so the one
// implementation lives below both; see it for why the direction is down.

// routeNow applies the present state of one pair after its audio was built: a
// track that arrives out of the conversation starts silent.
export function routeNow(peer: any) {
  applyGain(peer);
  if (!isRouted(peer.id)) paintPeerVideo(peer);
}

export function forgetRoute(peerId: string) {
  routed.delete(peerId);
  routeDir.delete(peerId);
  talks.delete(peerId);
}

// ------------------------------------------------- the stage's outward half
// `isRouted` answers *whether* a pair's media crosses, and it gives one answer
// per pair. The megaphone is the one place the two ends of a pair disagree about
// it: `judge` asks from the listener's places, so the audience routes the pair
// and the page standing on the stage does not — that is the one direction the
// contract promises, and it gives the stage no audience. While the voice was
// exempt from the sender gate the disagreement could not be seen, because the
// speaker's microphone crossed anyway. With every kind gated on the route it can:
// the audience would hold a pair whose far end never attached a track, and a talk
// would be silent. So the stage's own half is named here.
//
// `voiceReach` is that half and only that half: the guests this page's *voice*
// crosses because this page stands on a speaker zone an author drew. It is
// computed by `roomworld.ts` from the same judge, on the same tick and the same
// places, and never from a word a peer sent. The microphone uses it; a picture,
// a screen and a gain never do, and `volume.ts` does not read it — so a talk is
// heard and still not seen, and the stage still hears nothing back.
const voiceReach = new Set<string>();

// reachesVoice answers whether this page's microphone is meant for that guest
// even though the route on this side is closed. It is read by `attach` at its
// earshot arm, for audio alone.
export function reachesVoice(peerId: string): boolean {
  return voiceReach.has(peerId);
}

// setVoiceReach replaces the set and moves the one sender whose answer changed.
// The axis that moved is the voice, so only the microphone is touched: a guest
// that steps onto a stage is heard on that tick, and one that steps off stops,
// with no renegotiation and no new transceiver.
export function setVoiceReach(ids: string[]): void {
  const next = new Set(ids);
  const touched: string[] = [];
  for (const id of next) {
    if (voiceReach.has(id)) continue;
    voiceReach.add(id);
    touched.push(id);
  }
  for (const id of [...voiceReach]) {
    if (next.has(id)) continue;
    voiceReach.delete(id);
    touched.push(id);
  }
  for (const id of touched) {
    const peer = state.peers.get(id);
    if (peer) attach(peer, 'audio', next.has(id) ? undefined : null);
  }
}

// forgetVoiceReach drops the stage when the room does, so a map left behind does
// not leave a voice reachable in the next one.
export function forgetVoiceReach() {
  voiceReach.clear();
}

// setGuestFlags takes the camera and microphone lamps of one guest from its own
// sealed flags, which the mesh delivers over the pair channel.
export function setGuestFlags(peerId: string, flags: { cam?: boolean; mic?: boolean }) {
  const peer = state.peers.get(peerId);
  if (!peer) return;
  const cam = flags.cam !== undefined ? flags.cam !== false : peer.camOn !== false;
  const mic = flags.mic !== undefined ? flags.mic !== false : peer.micOn !== false;
  const changed = cam !== peer.camOn || mic !== peer.micOn;
  peer.camOn = cam;
  peer.micOn = mic;
  if (peer.tile) applyFlags(peer.tile, mic, cam, false);
  if (changed) {
    paintPeerVideo(peer);
    paintPresence();
  }
}

// channelOf is the one word the presence line gives a guest about its media.
export function channelOf(peerId: string): string {
  const peer = state.peers.get(peerId);
  if (!peer) return '';
  if (peer.waiting) return 'not in this room';
  if (peer.camOn !== false) return 'camera on';
  return peer.micOn === false ? 'mic off' : 'voice';
}

// ------------------------------------------------------- availability, and idle
// Two marks, one word each, and two different owners. `busy` and `away` are the
// guest's own choice and arrive in the status byte of its position frame, so
// every page reads the same word about the same guest and none of them guesses.
// `idle` is not a choice and is not on the wire: it is this page's own clock
// against the last frame in which that guest changed place (see
// `positions.ts` IDLE_AFTER), so it can never be forged and costs no bit of a
// byte that has no free bit to spend.

// statusDeclared is the word the guest says about itself, for anything that
// names a guest by id: the sealed state word when it sent one and the position
// byte otherwise, and nothing at all for a pair that never spoke.
function statusDeclared(peerId: string): string {
  return statusChip(statusOfId(peerId));
}

// idleNow answers whether a guest has stood still long enough to read as idle.
// `now` is the drawing clock of the caller, so a test can move the clock.
function idleNow(peerId: string, now: number): boolean {
  return remoteIdle(peerId, now);
}

// SET_STATUS maps the menu's words to the bits of the frozen status byte. The
// map is the whole vocabulary: a word that is not a key here is not a status,
// and the guest's own stored number is masked to these bits before it travels.
const SET_STATUS: Record<string, number> = {
  online: 0,
  busy: FLAG_DND,
  away: FLAG_BACK_SOON,
};

// setStatus sets this guest's availability and tells every pair at once. It is
// the guest's own word, so it is stored and it rides the next position frame;
// a page that never calls it keeps the empty byte and behaves as before. The
// idle mark is not touched here: it is measured, not chosen.
export function setStatus(word: string): string {
  const key = String(word || '').toLowerCase();
  const bits = Object.hasOwn(SET_STATUS, key) ? SET_STATUS[key] : 0;
  state.status = bits;
  store('status', Object.hasOwn(SET_STATUS, key) ? key : 'online');
  // The own tile and its row read the same decision every other surface reads,
  // so a word picked in the menu can not disagree with the frame that carries it.
  paintStatusFor(ownTile(), '');
  // The two frames that carry it: the position byte is news on its own, so the
  // next send goes out at once instead of waiting on the idle cadence, and the
  // sealed state frame says which word the room should draw.
  statusChanged();
  statusPush();
  paintPresence();
  return statusWord(bits) || 'online';
}

// statusRestore reads the kept choice at the join, so the status a guest picked
// survives a reload the way WorkAdventure's does.
export function statusRestore(): void {
  const kept = load('status').toLowerCase();
  state.status = Object.hasOwn(SET_STATUS, kept) ? SET_STATUS[kept] : 0;
}

// statusChanged is the one hook the walker offers the status byte. It is set by
// the room layer, which owns the send clock, so this module never imports the
// world.
let statusChanged = () => {};
export function statusHook(fn: () => void): void {
  statusChanged = fn;
}

// statusLine is the one word the presence line adds to a name, or an empty
// string. It is the same mark the tile carries, and it is read through the same
// decision (`statusOf`), so the line and the tile cannot name a guest differently.
// The guest's own declared word wins; a guest that declared nothing and has not
// moved is `idle`.
export function statusLine(peerId: string, now: number): string {
  const word = statusDeclared(peerId);
  if (word) return word;
  return idleNow(peerId, now) ? 'idle' : '';
}

// putText is the one write of the line: a node's text and its title, each
// compared first, so a word that did not change is no DOM at all (#173).
function putText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
  if (node.title !== text) node.title = text;
}

// presenceSig folds what the line is made of into one number: the routed guests
// and the direction of each pair, how many guests are in the room, what each peer
// on the line is named by (its stored name and id, read through `peerName`), its
// channel word, the availability word it declared, its talks list, and the second
// `statusLine` measures idle against (an idle mark is not finer than one, so a
// whole second is the precision the sentence has). Anything that is not one of
// these can not change a character of the sentence, and folding raw values is the
// point:
// the fold sorts nothing and builds no name, which is what the walk it skips was
// paying for. `declared` and `channel` are passed in because they are the words
// the line prints: `statusLine` is the one read that is not a field of the peer,
// so it is the one the fold is handed.
function presenceSig(
  now: number,
  declared: (id: string) => string,
  channel: (id: string) => string,
): number {
  let h = 0x811c9dc5;
  const mix = (one: number) => {
    h ^= one;
    h = Math.imul(h, 0x01000193);
  };
  const word = (one: unknown) => {
    const text = String(one ?? '');
    for (let i = 0; i < text.length; i++) mix(text.charCodeAt(i));
    mix(0xffff);
  };
  mix(state.peers.size);
  mix(Math.floor(now / 1000));
  for (const [id, on] of routed) {
    if (!on) continue;
    const peer = state.peers.get(id);
    // A routed id with no peer is skipped by the walk, and a routed one with no
    // frame has no name of its own (`peerName` reads the id then).
    if (!peer) continue;
    word(id);
    mix(routeDir.get(id) === 'hear' ? 1 : 0);
    word(peer.name);
    word(channel(id));
    word(declared(id));
    for (const other of talks.get(id) || []) {
      if (other === state.self) continue;
      if (!state.peers.get(other)) continue;
      word(other);
    }
    mix(0xfffe);
  }
  return h;
}

// pressed is the line as it was written: the three sentences, and the signature
// they were made from. `via` is empty when the node is hidden.
const pressed = { sig: 0, room: '', near: '', via: '' };

// paintPresence draws the one line. It runs five times a second for the whole of
// a session, and it used to sort the conversation, name every guest and join the
// sentence on every one of those ticks — about 17 µs at forty routed guests,
// with no DOM write to show for it. The sentence is a function of the routed set,
// the names, the two words per guest, the talks lists, the room count and the
// second `statusLine` measures idle against, and of nothing else: `pressed.sig`
// folds exactly that, so a tick whose inputs did not move is one hash and no
// walk.
//
// `now` is the caller's clock, so a test can move the idle clock; the page passes
// none and the line reads `performance.now()`.
export function paintPresence(now: number = performance.now()) {
  const room = $('presence-room') as HTMLElement | null;
  const near = $('presence-near') as HTMLElement | null;
  const via = $('presence-via') as HTMLElement | null;
  if (!room || !near) return;
  const sig = presenceSig(now, statusDeclared, channelOf);
  if (sig === pressed.sig) {
    // The inputs did not move, but a node that went away and came back did: the
    // pressed text is written again where the node no longer holds it.
    putPressing(room, near, via);
    return;
  }
  pressed.sig = sig;
  const total = state.peers.size;
  pressed.room = total ? 'room: ' + total + ' other' + (total === 1 ? '' : 's') : 'room: you alone';
  pressed.near = '';
  pressed.via = '';
  pressedRows(now);
  putPresence(room, near, via);
}

// pressedRows walks the routed set once and fills the two sentences of the line:
// whom this page hears, with the media word and the availability word of each,
// and whom each of them hears. A guest's own row is its name and the words about
// it, in the order the line prints them, so a busy guest's line is built here and
// folded by `presenceSig` from the same reads.
function pressedRows(now: number) {
  const mine: string[] = [];
  const theirs: string[] = [];
  for (const id of [...routed.keys()].sort()) {
    if (!isRouted(id)) continue;
    const peer = state.peers.get(id);
    if (!peer) continue;
    // The podium rides the media word. A pair this page only listens to is marked
    // as such: a name in the line and a pair this page offers nothing back on are
    // two different things and the line is where a guest reads which one it is.
    const mark = statusLine(id, now);
    mine.push(lineRow(id, peer, mark));
    const list = talkNames(id);
    if (list.length) theirs.push(peerName(peer) + ' with ' + list.join(', '));
  }
  // The line is cut with an ellipsis rather than wrapped, so the box never grows
  // and the column below it never moves. The whole sentence stays on the title.
  pressed.near = mine.length
    ? 'hearing: ' + mine.join(' · ')
    : 'hearing: nobody, walk closer or into an area';
  pressed.via = theirs.length ? 'also: ' + theirs.join('; ') : '';
}

// lineRow is one guest in the line: its name and, in brackets, the media word,
// the availability word it declared or this page measured, and the podium.
function lineRow(id: string, peer: any, mark: string): string {
  const course = hearsOnly(id) ? ', podium' : '';
  return peerName(peer) + ' [' + channelOf(id) + (mark ? ', ' + mark : '') + course + ']';
}

// talkNames is the names of the guests one peer says it talks to, as the line
// prints them: the guests of this room, never this page itself.
function talkNames(id: string): string[] {
  const list: string[] = [];
  for (const other of talks.get(id) || []) {
    if (other === state.self) continue;
    const one = state.peers.get(other);
    if (one) list.push(peerName(one));
  }
  return list;
}

// putPresence writes the three sentences of the last build.
function putPresence(room: HTMLElement, near: HTMLElement, via: HTMLElement | null) {
  putText(room, pressed.room);
  putText(near, pressed.near);
  if (via) {
    putText(via, pressed.via);
    if (via.hidden !== !pressed.via) via.hidden = !pressed.via;
  }
}

// putPressing writes the last build again, but only where a node no longer holds
// it: a line whose words did not change costs no DOM at all.
function putPressing(room: HTMLElement, near: HTMLElement, via: HTMLElement | null) {
  if (room.textContent !== pressed.room || room.title !== pressed.room) putText(room, pressed.room);
  if (near.textContent !== pressed.near || near.title !== pressed.near) putText(near, pressed.near);
  if (!via) return;
  if (via.textContent !== pressed.via || via.title !== pressed.via) putText(via, pressed.via);
  if (via.hidden !== !pressed.via) via.hidden = !pressed.via;
}
