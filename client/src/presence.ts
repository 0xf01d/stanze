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

import { $ } from './dom.js';
import { state } from './state.js';
import { load, store } from './prefs.js';
import { applyFlags, applyGain } from './volume.js';
import { attach, paintPeerScreen, paintPeerVideo } from './devices.js';
import { addChatLine } from './chat.js';
import { layoutStage, ownTile, paintStatusFor } from './tiles.js';
import { peerName, shortPeer } from './sealed.js';
import { FLAG_BACK_SOON, FLAG_DND, remoteIdle, remoteStatus, statusWord } from './positions.js';
import { statusChip, statusOfId, statusPush, statusReads } from './status.js';

// The word a guest put in its position byte is the fallback for a build that
// never sends the sealed state word, and `positions.ts` is the only reader of
// it. It is wired here because this module already imports the frame layer and
// `status.ts` must not: the walking tests bundle `world.ts` alone, and a leaf
// there is what keeps them runnable without a page.
statusReads((id: string) => remoteStatus(id));

const routed = new Map<string, boolean>();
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
export function presenceDebug(text: string) {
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

// setRouted turns the media of one pair on or off. It is the only place a
// remote stream reaches its output, so a guest out of the conversation has a
// silent gain and no picture. The senders are the other half and the more
// important one: `attach` puts the voice, the camera and the screen on the wire
// only for a pair in the conversation, so an out of earshot guest is never handed
// a frame to drop and nothing of its media crosses the relay for it. Every kind
// is in the loop below for the same reason, and it is the same loop that gives a
// pair walking back into earshot its track without a renegotiation.
// `paintPeerScreen` tests `isRouted` itself, so the one call here also stops a
// share that was already playing when the guest walked away.
export function setRouted(peerId: string, on: boolean) {
  if (routed.get(peerId) === on) return;
  routed.set(peerId, on);
  const peer = state.peers.get(peerId);
  presenceDebug('route ' + shortPeer(peerId) + ' ' + (on ? 'on' : 'off') + where(peer));
  if (!peer) return;
  applyGain(peer);
  // The same one path the senders use, for every kind: on gives the pair what it
  // may have, off takes the track away. Nothing here writes a gain: that is
  // `applyGain` above, from the listener's own slider.
  for (const kind of ['audio', 'video', 'screen']) attach(peer, kind, on ? undefined : null);
  paintPeerVideo(peer);
  paintPeerScreen(peer);
  stageLayoutSoon();
}

export function isRouted(peerId: string): boolean {
  return routed.get(peerId) === true;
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
export function statusDeclared(peerId: string): string {
  return statusChip(statusOfId(peerId));
}

// idleNow answers whether a guest has stood still long enough to read as idle.
// `now` is the drawing clock of the caller, so a test can move the clock.
export function idleNow(peerId: string, now: number): boolean {
  return remoteIdle(peerId, now);
}

// SET_STATUS maps the menu's words to the bits of the frozen status byte. The
// map is the whole vocabulary: a word that is not a key here is not a status,
// and the guest's own stored number is masked to these bits before it travels.
export const SET_STATUS: Record<string, number> = {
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

// paintPresence draws the one line.
export function paintPresence() {
  const room = $('presence-room') as HTMLElement | null;
  const near = $('presence-near') as HTMLElement | null;
  const via = $('presence-via') as HTMLElement | null;
  if (!room || !near) return;
  const total = state.peers.size;
  room.textContent = total
    ? 'room: ' + total + ' other' + (total === 1 ? '' : 's')
    : 'room: you alone';
  const mine: string[] = [];
  const theirs: string[] = [];
  for (const id of [...routed.keys()].sort()) {
    if (!isRouted(id)) continue;
    const peer = state.peers.get(id);
    if (!peer) continue;
    const name = peerName(peer);
    // The availability word rides the media word of the same guest, so the line
    // that already says whether a guest can be heard also says whether it asked
    // to be left alone or has stood still.
    const mark = statusLine(id, performance.now());
    mine.push(name + ' [' + channelOf(id) + (mark ? ', ' + mark : '') + ']');
    const list: string[] = [];
    for (const other of talks.get(id) || []) {
      if (other === state.self) continue;
      const one = state.peers.get(other);
      if (one) list.push(peerName(one));
    }
    if (list.length) theirs.push(name + ' with ' + list.join(', '));
  }
  near.textContent = mine.length
    ? 'hearing: ' + mine.join(' · ')
    : 'hearing: nobody, walk closer or into an area';
  // The line is cut with an ellipsis rather than wrapped, so the box never grows
  // and the column below it never moves. The whole sentence stays on the title.
  near.title = near.textContent;
  room.title = room.textContent;
  if (via) {
    via.textContent = theirs.length ? 'also: ' + theirs.join('; ') : '';
    via.title = via.textContent;
    via.hidden = !theirs.length;
  }
}
