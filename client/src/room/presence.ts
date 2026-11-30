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
  remotePart,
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
//
// The reach is the page's own half of a talk and may only open a pair the route
// leaves closed. A pair whose route is open is the route's to write, and the
// reach leaves it alone: `setRouted` is what puts the voice on such a pair, and
// it runs on every edge the route has. The old code wrote a live track on it,
// because `undefined` is the current microphone and `attach` accepts it on an
// open route. So a page that stepped off a stage put a microphone back on a guest
// it had left, and the reach and the route could not be told apart.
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
    // A pair the route holds open already has its answer, and the route is what
    // writes it. The reach writes the pair the route leaves closed, and it takes
    // its own microphone back when the guest leaves the reach.
    if (!peer || (isRouted(id) && !hearsOnly(id))) continue;
    attach(peer, 'audio', next.has(id) ? undefined : null);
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

// paintPresence draws the one line. It is called on the world tick, five times a
// second and for the whole of a session, so every write here is compared first:
// an unchanged word costs no DOM write at all (#173). The comparison is per
// node and not one flag for the line, because the room count, the names and the
// talks note change on different events and a flag would repaint all three for
// any of them. What this does NOT skip is the walk: `statusLine` is asked on
// every call, so a guest going idle on this page's own clock still turns up in
// the line on the tick it happened.
//
// A signature cache was tried here (fold the inputs, skip the walk when the fold
// has not moved) and measured against this function at 8, 40, 120 and 300 routed
// guests. The fold runs the same walk it would skip, so at steady state it saved
// between nothing and one part in seven, and on the tick a guest was renamed it
// paid the fold and the walk: twice the cost at forty guests and more above. It
// is out; `client/tools/tick-tail-test.mjs` now counts the reads a still tick
// makes so a cache can only come back with a number behind it.
function putText(node: HTMLElement, text: string) {
  if (node.textContent !== text) node.textContent = text;
  if (node.title !== text) node.title = text;
}

// lineReads counts the guests the line walked: one per routed guest whose name,
// channel word and status word the tick asked for. It stays zero in a page that
// does not ask for it, and the tick-tail test asks by setting
// `window.e2eLineReads`: how much of the line a still tick rebuilt is a thing to
// count and not a thing to guess.
let lineWalked = 0;
function countedLine(): boolean {
  const w = window as any;
  return !!(w && w.e2eLineReads);
}

export function lineReads(): number {
  return lineWalked;
}

// herePart is the map this page stands on, set by the room layer on every mount
// (`setHerePart`). Presence may not import the world, so the one word it needs
// to tell "with me" from "on another map" is handed to it here. An empty string
// before the first mount reads every guest as elsewhere, which is right: nothing
// is drawn and the room is still joining.
let herePart = '';

export function setHerePart(part: string): void {
  herePart = String(part || '');
}

// elsewhere is the other-map guests of the room, grouped by the map they stand on,
// each as the name a person reads. A part is printed by its stem, which is the
// word `acrossWord` already puts on the rail row, so the line and the row agree.
// A guest whose frame names no part and a page with no map are left out: the
// first stands on this map and the second can not tell.
//
// It is exported because it is the user list's own answer to "who is on which
// map": `paintPresence` prints it below, and `worldHook().list()` reads it, so a
// test checks the list the page draws and not a second copy of the rule.
export function elsewhere(): { part: string; names: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const peer of state.peers.values()) {
    // A frame with no part field stands on the map the call joined on, so it is
    // here when this page is and there is nothing to say; a part the same as
    // this page's is this page's. Only a named, different map is grouped.
    const part = remotePart(peer.id);
    if (!part || part === herePart) continue;
    const names = groups.get(part);
    const name = peerName(peer);
    if (names) names.push(name);
    else groups.set(part, [name]);
  }
  return [...groups.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([part, names]) => ({ part, names: names.sort() }));
}

export function paintPresence(now: number = performance.now()) {
  const room = $('presence-room') as HTMLElement | null;
  const near = $('presence-near') as HTMLElement | null;
  const via = $('presence-via') as HTMLElement | null;
  if (!room || !near) return;
  const count = countedLine();
  const total = state.peers.size;
  putText(room, total ? 'room: ' + total + ' other' + (total === 1 ? '' : 's') : 'room: you alone');
  const mine: string[] = [];
  const theirs: string[] = [];
  for (const id of [...routed.keys()].sort()) {
    if (!isRouted(id)) continue;
    const peer = state.peers.get(id);
    if (!peer) continue;
    if (count) lineWalked++;
    // The availability word rides the media word of the same guest, so the line
    // that already says whether a guest can be heard also says whether it asked
    // to be left alone or has stood still.
    const mark = statusLine(id, now);
    // The podium rides the same word. A pair this page only listens to is marked
    // as such, because a name in the line and a pair this page offers nothing
    // back on are two different things and the line is where a guest reads which
    // one it is.
    const course = hearsOnly(id) ? ', podium' : '';
    mine.push(peerName(peer) + ' [' + channelOf(id) + (mark ? ', ' + mark : '') + course + ']');
    const list = talkNames(id);
    if (list.length) theirs.push(peerName(peer) + ' with ' + list.join(', '));
  }
  // The other maps of this room, under a heading that names each. A guest there
  // is in the room and not on this map: it is never routed, so the line above can
  // not name it, and the row is the only other place it could be read. The
  // heading is the part's own word and the names are the ones a person reads.
  const away = elsewhere();
  for (const group of away) {
    mine.push('in ' + group.part + ': ' + group.names.join(', '));
  }
  // The line is cut with an ellipsis rather than wrapped, so the box never grows
  // and the column below it never moves. The whole sentence stays on the title.
  putText(
    near,
    mine.length ? 'hearing: ' + mine.join(' · ') : 'hearing: nobody, walk closer or into an area',
  );
  if (via) {
    putText(via, theirs.length ? 'also: ' + theirs.join('; ') : '');
    const hidden = !theirs.length;
    if (via.hidden !== hidden) via.hidden = hidden;
  }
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
