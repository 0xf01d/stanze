/*
 The megaphone: one guest speaks to the whole room, and the room is a place.

 WorkAdventure sells a megaphone as a capability a person switches on. That is
 the one shape this tree will not have, because a bit a page may set for itself
 is a bit a page may set for itself in a frame: the rule every other media path
 here is built on — nobody is subscribed to a stream they cannot see — would
 then be a promise kept only by the pages that chose to keep it, and the one
 page that did not would be heard by the whole room.

 So the right to speak to the room is a property of the map, and of standing in
 it: a zone whose kind is `speaker` (`zones.ts` SPEAKER_KIND). It reaches this
 module the one way `meeting` and `silent` do — an author word in the map file,
 parsed by `map.ts`, held by `zones.ts`, and judged against the place a guest
 stands on. The status byte's megaphone bit (0x20) is named in the contract and
 set by nobody: this rule does not read it, and a page that sets it is a page
 with a word beside its name and no listener.

 What the place is, though, is the number the sender wrote (issue #188). A
 position frame is sealed by its sender, and the receiver's copy of a peer's
 place is that peer's word about itself: nothing in this tree can prove a guest
 is standing where it says. Every other rule survives that because a lie buys
 only what standing there would buy — a bubble, an area, a neighbour. The
 megaphone was the exception: a claim of one rectangle bought the whole room, so
 one sealed frame turned a microphone on across the map. A room-wide reach
 computed from an unprovable number is a room-wide reach anybody can take.

 So the claim is bounded, in the only place a bound can come from: the
 listener's own place, which this page read off its own walker and never off a
 frame. A podium is honoured at `SPEAKER_REACH` and no further (`inStageEarshot`
 below), and a listener standing in an `audience` area hears the podium at any
 distance whatever, because that place is the listener's own. A stage therefore
 still reaches its room, and the reach of a lie is the front of the room and the
 seats the author drew — a stage for the room it can plausibly fill, not a
 microphone that answers to a number.

 The rule is one way, and it is a question asked about one pair at a time. The
 reach goes outward from the podium: the room hears the speaker, and the speaker
 is not subscribed to the room by drawing a stage. Two guests who are both off
 the podium are judged by proximity among themselves, exactly as before, which is
 what keeps a room with a talk in it from becoming an open bridge where every
 pair hears every pair.

 A pair therefore has two questions and one answer each, and `podiumReach` below
answers both in one call: `hears` is "does this page hear that guest" (true when
`them` stands in a speaker zone the pair is close enough to, or when `mine`
stands in an audience area) and `heard` is "is this page heard by that one"
(true when `mine` does, on the listener's own place). They are the same rule read
from the two ends, and both are needed: `judge` in `proximity.ts` asks `hears` to
route a listener, and the sender gate in `devices.ts` `attach` asks `heard` to
know whether a page standing on the stage has a track to put on the pair at all —
`judge` calls the pair `far` on the stage's own page, so the route alone would
leave a talk silent. One function, one pair, two named answers: a reader of the
rule sees both, because a caller cannot take one half without the other being
written beside it.

The bound is in both halves and it is the same one. A listener three quarters of
the room away does not hear a stage, and a stage does not reach a listener that
far either; that is one rule and not a pair of rules, because it is one distance
between two places. The two halves differ in whose place is trusted, and that is
all they differ in: the listener's half reads its own place off its own walker,
and the stage's half takes the listener's place from the listener. So a peer that
lies about standing on a stage is heard by the front of the room, and a page that
lies about standing next to a stage hears a stage that may be nowhere near it.
Both are bounded by the same distance, which is the point: the lie is worth what
the bubble is worth, and never the whole room.

 Silence wins. A guest in a `silent` zone hears no megaphone, and a guest in a
 silent zone is no megaphone even if a speaker rectangle was drawn over it: an
 author's explicit "no talk here" is a stronger statement than the podium beside
 it, and a rule that let a speaker through it would make the one kind an author
 uses to guarantee quiet the one kind that can be shouted over. It is read first,
 on both sides of the pair, so the overlap of two rectangles can never turn
 silence off.

 Capacity holds on the podium too. A speaker zone with a capacity is an area like
any other, so a guest over its cap is not on the podium and is heard by nobody
across the room: the author asked for a stage for N, not for a way around the cap.

 The other half of a podium is the audience (`zones.ts` AUDIENCE_KIND), and it is
 read here because it is the same pair seen from the listener's end. A guest
 standing in an audience area is **listen-only**: it hears the podium, and since
 the bound above it is the one place that hears a stage from further than
 `SPEAKER_REACH` — a room that needs its stage heard at the back draws the floor,
 and the sentence is the author's. It also *is* nothing: an audience area drawn
 over a speaker zone makes the guest in it no podium, for the same reason the
 silent zone does — the author said this place listens, and a place that listens
 does not also speak. Its microphone is held off by `devices.ts` while it stands
 there, which is the visible half of the same sentence; the routing half is that no
 pair in the room finds it on a stage.

 Silence is read before both halves and is not argued with. A guest in a silent
 zone in an audience area hears nothing and is nothing, exactly as it would be
 without the audience area at all: the audience kind narrows who may speak, it
 never widens who may listen.

 The rule is asked from two places in `proximity.ts`, and they are two questions
 about the same pair rather than two copies of the rule: `judge` takes `reach.hears`
 for the listener ("does this page hear that guest") and `Proximity.build` takes
 `reach.heard` for the stage ("is this page heard by that one"), which is what the
 sender gate in `devices.ts` `attach` needs to put a track on the wire. Everything
 downstream — `isRouted`, the gain the listener set, the send gate, the presence
 line — reads one of those two answers, so this is a fifth input to the routing
 rule and not a fifth copy of it.

 One thing this file does not decide, because a route here is a property of a
 pair and not of a direction: `setRouted` turns a pair on for both its streams at
 once, so a listener that routes a podium also offers its own camera on that pair,
 the way it does on any pair it hears. Splitting "may receive" from "may send"
 per pair is a second mark read by `devices.ts` `attach`, and no such mark is
 invented here.
*/

import { AUDIENCE_KIND, SPEAKER_KIND } from './zones.js';

// SILENT_KIND is the author's word for no talk at all. It is spelled here
// because this module is what says the megaphone loses to it, and because a word
// compared in two files should not be typed twice.
export const SILENT_KIND = 'silent';

// SPEAKER_REACH is how far a podium is honoured, in map pixels: one room. It is
// fifty tiles of this tree's 32 px map, which is wider than the diagonal of every
// map in `static/world/maps` (the widest is 40x14 tiles, 1356 px corner to corner),
// so an honest stage on a real map still reaches its whole floor and the bound
// never cuts a talk the author drew. A larger authored room is not left without an
// answer: its stage is heard at the back by drawing an `audience` area over the
// floor, which is the §7.3 word for exactly that and is exempt below.
//
// It is not a distance a person is meant to notice; it is the width of the claim
// the receiver will believe. The number it replaces was infinity, and infinity is
// the one value a sender-written place must not be able to buy (issue #188): a
// place is a number a peer writes, and the megaphone was the one rule that let a
// number buy the whole room instead of a bubble. One room is the most a claim is
// worth, and a claim from outside the room this listener stands in is not a stage.
export const SPEAKER_REACH = 1600;

// A zone of a place, as the pair rule carries it: enough to know which area it
// is and what kind of ground it is. The other fields of `Zone` (exit, start) are
// not part of a judgement.
export type PlaceZone = { id: string; kind: string; proximity: number };

// A place is one guest as the tick judged it, the same shape `proximity.ts`
// `Guest` has. It is written out here rather than imported so the two files can
// be read one after the other with no cycle between them.
export type Place = { at: { x: number; y: number }; zones: PlaceZone[]; full: string };

// inKind answers whether a place stands in an area of one kind. It reads the list
// the loader built for this page and never a word a peer sent.
export function inKind(place: Place | null, kind: string): boolean {
  if (!place || !Array.isArray(place.zones)) return false;
  return place.zones.some((zone) => !!zone && zone.kind === kind);
}

// silentPlace is the question silence asks: is this guest in an area that means
// no talk at all.
export function silentPlace(place: Place | null): boolean {
  return inKind(place, SILENT_KIND);
}

// onPodium is the half of the rule that reads the speaker kind: this guest stands
// in a speaker zone that has room for it, and it is not standing in a silent one.
// `full` is the area the judge already found over its capacity for that guest, so
// a capped stage caps the megaphone with it. An audience area is read here too: a
// place that listens is not a place that speaks, so the guest in one is no podium
// even if a speaker rectangle was drawn over it.
export function onPodium(place: Place | null): boolean {
  if (!place || !Array.isArray(place.zones)) return false;
  if (silentPlace(place) || inAudience(place)) return false;
  for (const zone of place.zones) {
    if (!zone || zone.kind !== SPEAKER_KIND) continue;
    if (place.full === zone.id) continue;
    return true;
  }
  return false;
}

// inAudience answers whether a place stands in a zone of the audience kind: the
// listen-only half of a podium. The rule it carries is one sentence — this guest
// is not the one speaking — and it is read by `onPodium` above, so an audience
// area and a speaker area drawn over each other resolve to silence from the
// stage's end, and the judge's one answer for the pair still comes from here.
export function inAudience(place: Place | null): boolean {
  return inKind(place, AUDIENCE_KIND);
}

// inStageEarshot is the bound on the podium, and it is asked of the pair: two
// places, one distance, no more than SPEAKER_REACH apart. It reads nothing else,
// so it is a function of the same two places every other rule here is a function
// of.
//
// What it is *for* is the half the rule cannot prove. `theirs` may be a number a
// peer wrote (issue #188), so "this guest stands on a stage" is a claim about a
// rectangle that only the claimant can check; `mine` may likewise be a lie on the
// page that hears. A bound on the pair is the only shape that survives both: it
// does not need to know which of the two places is honest, because a liar on
// either end can only shorten its own lie to one room. The alternative — a
// movement budget on the frames (`positions.ts`) — was rejected here because a
// first frame has no predecessor to be measured against and a pair that rejoins
// starts from nothing, so the one frame that matters is exactly the one a budget
// cannot judge; and because a budget refuses an honest guest whose tab was asleep
// while this page stayed awake, for a hop the guest really did not take.
export function inStageEarshot(mine: Place | null, them: Place | null): boolean {
  if (!mine || !them || !mine.at || !them.at) return false;
  const dx = mine.at.x - them.at.x;
  const dy = mine.at.y - them.at.y;
  return dx * dx + dy * dy <= SPEAKER_REACH * SPEAKER_REACH;
}

// seated answers whether a listener stands in the seats: a place of the audience
// kind. The reach of a seat is `SPEAKER_REACH` exemption, not a stage, and it is
// the author's answer to the bound above — a room whose stage must be heard at the
// back draws an audience area over the floor, and then every seat hears it at any
// distance (§7.3). That is a rectangle in a map file, so it is the author's
// decision and not a page's, which is the whole difference between this exemption
// and the megaphone the bound is closing.
function seated(place: Place | null): boolean {
  return inAudience(place);
}

// PodiumReach is one pair's megaphone answers, both ends at once. `hears` is what
// `judge` reports as `why: 'speaker'`; `heard` is the stage's outward half, the
// one the sender gate reads. Both are computed here so neither reader has to know
// that the other question exists.
export type PodiumReach = { hears: boolean; heard: boolean };

// podiumReach is the whole megaphone rule, asked of one pair. Silence is read
// first, on both sides, and then the podium — for each end separately, because
// the reach is one way: on a pair with one guest on the stage, the listener's
// `hears` is true and the stage's is false, and the stage's `heard` is true and
// the listener's is false. Both answers come from the same two predicates, so a
// reader of the rule cannot take one and miss the other.
//
// The bound is read once, because it is one distance: `inStageEarshot` is the
// answer to "are these two places in one room", and a stage that is out of
// earshot is out of earshot in both directions. It is applied to both halves and
// it is the same number, so neither end can be widened by the other's claim.
//
// The seats are the one exemption, and it is read on the listener's end both
// times because a seat is where the listener is: on `hears` it is this page's own
// place, read off its own walker, which is the most trustworthy number in this
// file; on `heard` it is the listener's claim, which the stage's page can only
// believe. Believing it costs the stage nothing it was not already giving away —
// before this bound the stage's voice reached every listener in the room at any
// distance whatever place it claimed, and it still does, because the stage speaks
// to the room. What the bound closes is the other direction: a listener's
// microphone. Nobody's claim of a seat ever gets a page heard by the room.
export function podiumReach(mine: Place | null, them: Place | null): PodiumReach {
  if (silentPlace(mine) || silentPlace(them)) return { hears: false, heard: false };
  const here = onPodium(mine);
  const there = onPodium(them);
  if (!here && !there) return { hears: false, heard: false };
  const near = inStageEarshot(mine, them);
  return { hears: there && (near || seated(mine)), heard: here && (near || seated(them)) };
}

// hearsSpeaker is the listener's half of `podiumReach`: "does this page hear that
// guest". It is the answer `judge` routes a pair on, and the name the contract
// and the tests use for the reach.
export function hearsSpeaker(mine: Place | null, them: Place | null): boolean {
  return podiumReach(mine, them).hears;
}

// speaksTo is the stage's half: "is this page heard by that one", which is
// `podiumReach(mine, them).heard`. It is the same rule read from the far end, and
// named because the sender gate asks it — a guest on the stage has no route on its
// own side of the pair, so without this answer a talk has no track at all.
export function speaksTo(mine: Place | null, them: Place | null): boolean {
  return podiumReach(mine, them).heard;
}
