/*
 Proximity talk: who this page is in a conversation with.

 The rule is WorkAdventure's: a named area decides first. Two guests in the same
 meeting room talk at any distance, a guest over the capacity of an area has no
 company in it, and a silent area is no talk at all. An area either guest stands
 in widens the reach of the pair to its own radius, so two guests beside each
 other talk wherever they stand; with no area at all it is the conversation
 bubble around the guest. Nothing else connects anybody: there is no room wide
 stream and no hidden subscription.

 The one thing that reaches past the bubble is the megaphone (`megaphone.ts`): a
 guest standing in a speaker zone of the map is heard by every other guest in the
 room, one way, and nothing hears it from them in return. It reaches one room and
 no further (`megaphone.ts` SPEAKER_REACH, issue #188), because the place it is
 computed from is a number the sender writes. It is read here, in two places and
 for two questions about the same pair: `judge` asks `hearsSpeaker` ("does this
 page hear that guest") and `build` asks `speaksTo` ("is this page heard by that
 one", the stage's own half, which the sender gate in `devices.ts` `attach`
 needs). Both are one call of `podiumReach` in `megaphone.ts`, so a fifth input
 belongs in that function and not in a fifth copy of it. The order below is the
 whole of the rule: a silent area is read before the speaker zone, on either side,
 so an author's silence beats a podium however the two overlap.

 A side conversation (a whisper) is not part of this rule and must not be bent
 into it. `judge` is decided by place alone, and a place is a claim: a page can
 lie about where it stands, so every reach below is bounded by what standing
 somewhere is worth — a bubble, an area, one room. What a lie cannot do is buy a
 reach no honest guest could have, which is the promise the megaphone broke and
 #188 restored. A whisper is decided by consent, so it is a second and narrower
 thing: text only, on the sealed pair channel that already exists, to the guests
 that joined it. It never routes a frame of audio or video, so the answer below
 stays the only decider of who hears whom. `SIDE_MAX` and `sideSet` are the whole
 of what a whisper borrows from this file.
*/

import { legalPeerId } from '../state/config.js';
import { hearsSpeaker, silentPlace, speaksTo } from './megaphone.js';

export type Point = { x: number; y: number };

// BUBBLE is the radius of a conversation with no area in it: WorkAdventure's
// own conversation bubble, so two guests beside each other talk wherever they
// stand, inside a room or on open ground.
export const BUBBLE = 96;

// Who is where, in the terms the rule needs: the place, the areas the guest
// stands in with the radius each of them asks for, and the area that is full
// for it.
export type Guest = {
  at: Point;
  zones: { id: string; kind: string; proximity: number }[];
  full: string;
};

// order is one pair's answer.
//
// `reach` is the distance the answer was measured against, and it is reported
// rather than recomputed so that nothing downstream has to work the rule out a
// second time: the widest radius of an area the two guests share (a small
// `desk` area narrows it exactly as its author meant), the bubble when nothing
// is shared, `Infinity` where no distance decides the pair at all — a meeting
// area, and the podium, whose own bound is `megaphone.ts`'s — and `0` where no
// distance reaches it: an author's silence, or an area over its capacity. A
// follower (issue #251) reads this to stand *inside* the pair's earshot instead
// of beside it; it is the same number this function compared, not a second
// opinion about it.
export type Pair = {
  on: boolean;
  why: 'meeting' | 'near' | 'bubble' | 'silent' | 'full' | 'far' | 'speaker';
  reach: number;
};

function dist2(a: Point, b: Point): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

// An area both guests stand in, as the pair rule carries it: the id, and the two
// sides' copy of the area (their kinds and radii are the author's, so the two
// copies only differ when the pages loaded different maps, and then the widest
// of the two wins, the same way the shared radius always did).
type Shared = { id: string; a: Guest['zones'][number]; b: Guest['zones'][number] };

// sharedAreas is every area both guests stand in, in one order (by id), so the
// same pair is read the same way whichever end asks. It is the only list the
// rule walks, and it is built from both guests at once: nothing here can see one
// side without the other.
function sharedAreas(mine: Guest, them: Guest): Shared[] {
  const out: Shared[] = [];
  for (const a of mine.zones) {
    const b = them.zones.find((one) => one.id === a.id);
    if (b) out.push({ id: a.id, a, b });
  }
  return out.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

// Reach is how far a pair talks, in one expression for both halves of the rule.
// `far` is the widest radius an area gives the pair; `talk` is what the rule
// answers with. Areas the two guests share bound it — the widest radius among
// them, so a small `desk` area still narrows a conversation the way its author
// meant, and the bubble is not read over it. With no shared area an area either
// guest stands in widens the bubble, and the bubble is the floor; the radii are
// read from `mine` and `them` alike, so neither end can widen the pair alone.
// `talk` is the number `judge` reports as the pair's `reach`.
type Reach = { far: number; talk: number };

function pairReach(mine: Guest, them: Guest, shared: Shared[]): Reach {
  let widest = 0;
  if (shared.length) {
    for (const one of shared) widest = Math.max(widest, one.a.proximity, one.b.proximity);
    return { far: widest, talk: widest };
  }
  for (const one of mine.zones) widest = Math.max(widest, one.proximity);
  for (const one of them.zones) widest = Math.max(widest, one.proximity);
  return { far: widest, talk: Math.max(BUBBLE, widest) };
}

// judge decides one pair from both guests as they stand now. It never reads a
// word a peer sent about its own state, only the places — and a place is itself a
// claim the peer wrote (`positions.ts` `posOnMessage` is the sender's word about
// itself), so the megaphone's reach is bounded to one room rather than to the map
// (`megaphone.ts` `inStageEarshot`, issue #188). Nothing else needs the bound: a
// bubble, an area and a neighbour are what standing somewhere is worth anyway.
//
// The answer is a property of the pair, not of the direction it is asked from:
// both guests' areas are read together, so the two ends of one pair can not
// disagree. The one exception is deliberate and is the megaphone: `hearsSpeaker`
// is one way round, and its other half is `speaksTo`, read by `Proximity.build`
// below for the sender gate. Both come from the one `podiumReach` in
// `megaphone.ts`, so changing who the room hears means changing that function
// and not this arm. Among everybody off the podium a room with a talk in it is
// still a room of neighbours, judged as before.
export function judge(mine: Guest, them: Guest): Pair {
  // Silence first, on both sides: an author's "no talk here" is one statement
  // about the pair, so it is read wherever either guest stands, before the
  // podium and before any area. No distance reaches the pair in a silent place,
  // which is the one fact `reach` says with a zero.
  if (silentPlace(mine) || silentPlace(them)) return { on: false, why: 'silent', reach: 0 };
  if (hearsSpeaker(mine, them)) return { on: true, why: 'speaker', reach: Infinity };
  // Below this line there is no "this page" and "that guest": the two places are
  // read as a pair, in one order, so `judge(a, b)` and `judge(b, a)` agree.
  const shared = sharedAreas(mine, them);
  // A cap mutes the area it caps and not the pair: an area either guest is over
  // the capacity of is not company, so it is dropped and the rest still decides.
  const open = shared.filter((one) => mine.full !== one.id && them.full !== one.id);
  // A meeting room talks at any distance.
  if (open.some((one) => one.a.kind === 'meeting' || one.b.kind === 'meeting')) {
    return { on: true, why: 'meeting', reach: Infinity };
  }
  // Every area the two guests share is full for one of them: no company in any of
  // it, which is the word the presence line already had for a capped room.
  if (!open.length && shared.length) return { on: false, why: 'full', reach: 0 };
  const reach = pairReach(mine, them, open);
  if (dist2(mine.at, them.at) > reach.talk * reach.talk) {
    return { on: false, why: 'far', reach: reach.talk };
  }
  // The word says which half of the reach answered: an area the two guests share
  // is the author's room and says `near`; with no shared area, an area of either
  // guest that actually reaches across the pair says `near`, and only the bubble
  // covering them says `bubble`. A radius of zero reaches nobody, so a pair on
  // open ground is never `near` for having stood at the same point.
  if (open.length) return { on: true, why: 'near', reach: reach.talk };
  return {
    on: true,
    why: reach.far > 0 && dist2(mine.at, them.at) <= reach.far * reach.far ? 'near' : 'bubble',
    reach: reach.talk,
  };
}

// Proximity holds one page's conversation set, and the one word the presence
// line gives each pair.
export class Proximity {
  private near = new Set<string>();
  private why = new Map<string, string>();
  // reach is the radius `judge` measured each pair against on the last `build`,
  // kept per peer id for the one reader that may not ask again: the follow
  // (`follow.ts`, issue #251) stops the follower inside the earshot of the guest
  // it walks after, and it reads the number here rather than working out the area
  // rule a second time. A pair no judgement has been made for answers Infinity,
  // which is the "the look is the only bound" case.
  private reach = new Map<string, number>();
  // The pairs this page's *voice* crosses because this page stands on a stage.
  // A route is one answer for a pair, and the megaphone is the one place the two
  // ends of a pair disagree about it: `hearsSpeaker` reads `them` only, so the
  // audience routes the pair and the page on the stage does not. While the voice
  // was exempt from the sender gate that disagreement was invisible, because the
  // speaker's microphone crossed anyway; now that `attach` asks the earshot of
  // every kind the stage's own half has to be named, or a talk has no track on
  // the wire to play. That half is `megaphone.ts` `speaksTo(mine, them)` — the
  // same `podiumReach` call, other field — and not a second copy of the rule. It
  // is kept out of `near`, so the stage still gains no listener and still hears
  // nothing back.
  private voice = new Set<string>();

  reset() {
    this.near.clear();
    this.why.clear();
    this.reach.clear();
    this.voice.clear();
  }

  build(selfId: string, guests: Map<string, Guest>): string[] {
    const mine = guests.get(selfId);
    const next = new Set<string>();
    this.why.clear();
    this.reach.clear();
    this.voice.clear();
    if (!mine) {
      this.near.clear();
      return [];
    }
    for (const [id, them] of guests) {
      if (id === selfId) continue;
      const pair = judge(mine, them);
      this.why.set(id, pair.why);
      this.reach.set(id, pair.reach);
      if (pair.on) next.add(id);
      // The stage's outward half, named: `speaksTo` is `podiumReach(...).heard`,
      // the other side of the same call `judge` just made. It is asked for every
      // pair, routed or not: `judge` answers from *this* page's places, so a
      // listener inside the stage's earshot is a pair this page routes two-way,
      // and the listener's page routes it one-way. The route alone would give the
      // stage nothing to send on, and the talk would be silent in exactly the
      // case the stage exists for.
      if (speaksTo(mine, them)) this.voice.add(id);
    }
    this.near = next;
    return [...next];
  }

  // voiceIds is the stage's outward half: the guests that hear this page because
  // it stands on a speaker zone. The microphone may cross to them; a picture may
  // not, and `presence.ts` is the only reader, so a talk is heard and not seen.
  voiceIds(): string[] {
    return [...this.voice];
  }

  isNear(id: string): boolean {
    return this.near.has(id);
  }

  nearIds(): string[] {
    return [...this.near];
  }

  reason(id: string): string {
    return this.why.get(id) || 'far';
  }

  // reachOf is the radius the last judgement measured this page's pair with `id`
  // against: the number `judge` compared, reported by it (`Pair.reach`) rather
  // than worked out again here. Infinity means no distance decided the pair — a
  // meeting area, or the podium — and 0 means no distance reaches it: an author's
  // silence, or an area over its capacity. A pair with no judgement yet answers
  // Infinity, so a reader before the first tick is left with the bubble's own look
  // and nothing narrowed by guesswork.
  reachOf(id: string): number {
    const reach = this.reach.get(id);
    if (reach === undefined) return Number.POSITIVE_INFINITY;
    return reach;
  }
}

// ------------------------------------------------------------ side conversation
// A whisper is a guest plus the guests it invited, and nothing else. The bound
// is small on purpose: a side conversation is a few people saying a sentence
// each, not a second room, and every line costs one sealed frame per member on
// the same pair channel the room already pays for.
export const SIDE_MAX = 4;

// sideClean keeps a list of peer ids to the ones a page may hold: legal ids, no
// repeat, never more than SIDE_MAX, and never the given guest itself. It is what
// an invite list is cleaned with, on the sending side: a guest cannot invite
// itself, because it is already in the conversation by definition.
export function sideClean(selfId: string, ids: unknown): string[] {
  return sideIds(ids).filter((id) => id !== String(selfId || ''));
}

// sideIds is the same bounds without the self test. The membership a member
// holds must contain itself, so the list the owner sends is read with this one:
// the owner names every member, its own id included.
export function sideIds(ids: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(ids)) return out;
  for (const one of ids) {
    if (!legalPeerId(one)) continue;
    if (out.includes(one)) continue;
    out.push(one);
    if (out.length >= SIDE_MAX) break;
  }
  return out;
}

// sideSet is the membership of one whisper as every member holds it: the guest
// that opened it first, then the others, so two pages that were told the same
// thing in a different order still agree on the whole list. The guest reading
// this is one of the members and stays in the list: it is the list the owner
// sent, bounded and put in one order, not the owner's view of everybody else.
export function sideSet(selfId: string, ownerId: string, ids: unknown): string[] {
  const owner = String(ownerId || '');
  const rest = sideIds(ids).filter((id) => id !== owner);
  return [owner, ...rest].slice(0, SIDE_MAX).sort();
}

// sideAlive answers whether a whisper still has a conversation in it: the guest
// that owns it counts only while somebody else is still in it, because a
// whisper of one is the guest talking to itself.
export function sideAlive(selfId: string, members: string[], present: Set<string>): boolean {
  const self = String(selfId || '');
  let others = 0;
  for (const id of members) {
    if (id === self) continue;
    if (present.has(id)) others++;
  }
  return others > 0;
}
