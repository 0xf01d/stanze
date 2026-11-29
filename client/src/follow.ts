/*
 Following another guest (issue #18): one walker re-routed toward the place
 another guest is drawn at, on a budget, and stopped a short distance away.

 This is movement and nothing else. Following a guest on a proximity map is the
 move a reader assumes is a step toward hearing them, so it is said here in one
 line: nothing in this module routes audio, subscribes to a stream or changes
 whom this page hears. The conversation set is `proximity.ts`'s, judged on the
 exact places of the frames, and a follower that stands beside somebody on a map
 with no meeting area hears them exactly when the bubble says so, whether or not
 it is following them.

 Nothing here is on the wire either. The guest a page follows is this page's
 choice, like the place a tap asked for: no frame carries it, no map field names
 it, and a room where nobody follows behaves, draws and sends exactly as before,
 because a follow that was never started costs one `if` in the world tick.

 The route is `path.ts`'s, and the stop is a cut in it: the planned waypoints are
 trimmed where the route comes within the stop distance of the guest being
 followed, so the walker lands on a point the search had already cleared. It
 therefore stands a short distance away without a second collision rule, and no
 step of it is a teleport.

 The stop distance is not this file's number alone (issue #251). `proximity.ts`
 `judge` answers, for the pair of two guests as they stand, the radius it measured
 them against — `Pair.reach` — and a follower that parked at its own constant
 could stand *outside* an area authored with a small `proximity` and be out of
 earshot of the guest it had just walked up to. So the gap below is capped by that
 radius: `min(FOLLOW_GAP_PX, reach - FOLLOW_SLACK_PX)`. The radius is *read*, on
 every tick, from the judgement the tick already made (`Proximity.reachOf`); this
 file computes no area rule of its own and could not: it is given a number. A
 follower therefore never stops outside the area it followed into, and where even
 that is not enough — an area too small for a body, or a pair no distance reaches
 at all — `out` says so and the map's note line, not the audio, carries the word.
*/

import { cellAt, findPath, free } from './path.js';
import type { Nav, Point } from './path.js';

// FOLLOW_REPLAN_MS is the budget: no two plans of one follow are closer together
// than this, however often the world tick runs.
//
// The failure this exists to prevent is a full A* per frame. A 60 Hz re-plan is
// the obvious one; the world tick is 5 Hz, and one plan per tick is still too
// often for a search over a whole map, because the tick is the clock of the
// zones and the conversation and not of the walk. Three hundred milliseconds is
// above the tick's own fifth of a second, so a plan can never land on two ticks
// in a row, and it is short against the only thing the number buys: a guest walks
// 200 px/s, so a plan three hundred milliseconds old is at most 60 px — under two
// tiles — behind the guest it was aimed at. A follower trails a walking guest by
// that much and closes to the gap below the moment the guest stops.
//
// The skip in `tick` is the other half: while the followed guest has not left the
// tile the last plan was aimed at, there is nothing a new search could find, so
// none is run. A guest standing still is planned for once and costs no search
// afterwards.
export const FOLLOW_REPLAN_MS = 300;

// FOLLOW_GAP_PX is how far from the followed guest the follower stops. It is a
// little over one tile of the maps this tree ships (32 px), so a follower is
// drawn beside the guest rather than on top of them and no two names are stacked
// on one square. It is a distance across the map and not a rule about hearing:
// see the note at the top. It is a ceiling, not the gap itself — `parkGap` below
// lowers it to the pair's own radius whenever the map authored one that is
// smaller.
export const FOLLOW_GAP_PX = 36;

// FOLLOW_SLACK_PX is the hysteresis of that distance. A route is cut at exactly
// the gap, and the cut is a point on a line rather than a cell middle, so the
// walker lands a fraction of a pixel outside it. Without the slack a follower
// that had arrived beside a guest would read as still out of range and plan
// again every budget for a walk of a fraction of a pixel.
//
// The same slack is the margin a gap taken from the pair's radius is measured
// *inward* by: the rule hears a pair at or inside its radius, and a cut lands at
// or just outside the gap it was given, so a gap of exactly the radius would put
// the follower half a pixel out of its own earshot. Standing a slack inside it
// costs six pixels of a narrow area and nothing at all of a wide one.
export const FOLLOW_SLACK_PX = 6;

// FOLLOW_MAX_PX is where a follow stops being a follow. Two walkers on one map
// walk at the same speed, so a follower this far behind can never close the gap:
// the trail is a full A* per plan and nothing else, which is the shape of a bug
// and not of a feature. The numbers: 1200 px is 37 tiles, above the diagonal of
// every map shipped here (the office is 992x544 px), so on those maps this bound
// never fires and the map's own walls are the only bound a follow needs. It fires
// on a large map, or when a guest was put somewhere by a room change or a script
// rather than by walking, and a follow that ends there ended because it could not
// catch up.
export const FOLLOW_MAX_PX = 1200;

// A place on the map, in map pixels: the shape a walker and a drawn avatar both
// already have.
export type Spot = { x: number; y: number };

// WalkTarget is the part of `Walker` this module drives. It is spelled out so a
// follow can be tested against the real walker and against a stand-in, and so
// nothing here can reach past a route: there is no assignment of `x` or `y` in
// this file, which is what keeps a follow a walk.
export type WalkTarget = {
  readonly x: number;
  readonly y: number;
  route: {
    on: boolean;
    goal: Point | null;
    start(points: Point[], goal: Point | null): void;
  };
  // goalAt is a place a map script asked this guest to walk to. A script's ask
  // outranks a follow: the guest at the keyboard can see the script's intent on
  // the map, and two loops steering one walker is a walker that fights itself.
  readonly goalAt: Point | null;
  stop(): void;
};

// FollowStep is what one tick of a follow did, so a caller paints its line on a
// change and not on every tick.
//   none     nobody is being followed
//   waiting  following, and standing still: close enough, or too soon to plan
//   walking  following, on a route
//   ended    the follow stopped on this tick
//
// `ended` says only that it is over. `out` is the word the map's note line needs
// (issue #251): why it ended, so a guest whose pair has just gone quiet reads a
// sentence instead of watching audio drop out.
export type FollowStep = 'none' | 'waiting' | 'walking' | 'ended';

// FollowOut is the whole answer of one tick: the step above, the word for a
// follow that just ended, and whether the follower is standing outside the
// earshot the pair rule gives it. It decides nothing — the judgement is
// `proximity.ts`'s, handed in as a number — and it routes nothing: a follow never
// changes whom this page hears.
export type FollowOut = {
  step: FollowStep;
  end: FollowEnd;
  out: boolean;
};

// FollowEnd is why a follow stopped, or '' when it is still going.
//   reach     the guest is past FOLLOW_MAX_PX, or a place that is not a number
//   refused   this page will not follow that id — the map's cell is one no body
//             fits in, or the pair no longer hears each other across a vehicle
//   beyond    this page has no drawing of that guest any more: they left the room
//   blocked   no route at all: a wall this map has no way round
//   far       still no route after four plans: a cut the walk can never reach
//   foreign   a route this follow did not plan, or a place a script asked for
//   hand      a walk key held: the guest at the keyboard is steering
export type FollowEnd =
  '' | 'reach' | 'refused' | 'beyond' | 'blocked' | 'far' | 'foreign' | 'hand';

// OUT_EPS_PX is how far past the pair's radius a follower may stand and still be
// counted inside it. The rule hears a pair at or inside its radius, and a walk
// lands within a pixel of any line drawn through the map, so a pixel over is read
// as at the radius: a note that flickers at the boundary is worse than no note.
const OUT_EPS_PX = 1;

// END_NOTE is the sentence a page says for each end, and it is here beside the
// words it explains rather than in the page that paints it: an end is this
// module's fact, and a caller that had to spell seven sentences for it would be a
// second reading of `FollowEnd`. `endNote` answers '' for a follow that has not
// ended, which is how a caller tells "ended, and why" from "still on".
const END_NOTE: { [end: string]: (label: string) => string } = {
  hand: (label) => 'stopped following ' + label + ': your hands are on the keys',
  reach: (label) => 'stopped following ' + label + ': too far behind to catch up',
  beyond: (label) => 'stopped following ' + label + ': they left the room',
  blocked: (label) => 'stopped following ' + label + ': no way through to them',
  far: (label) => 'stopped following ' + label + ': no path that gets any closer',
  foreign: (label) => 'stopped following ' + label + ': you walked somewhere else',
  refused: (label) => 'stopped following ' + label + ': nothing to stand beside',
};

// endNote is the one sentence for one end of a follow, ready to be painted.
export function endNote(end: FollowEnd, label: string): string {
  const say = END_NOTE[end];
  if (!say) return '';
  return say(label || 'them');
}

// followNote is the line for a follow that is still on: whom this page walks
// after, the tap that lets them go, and — when the pair rule says the two are too
// far apart to hear each other — the fact that walking closer is what fixes it.
// It is here with `endNote` so the whole vocabulary of the note line is one file's,
// and so a page that adds a reason to stop does not have to find a second place to
// spell it.
export function followWord(label: string, out: boolean): string {
  const word = 'following ' + (label || 'them') + ', tap them again to stop';
  return out ? word + ' — out of earshot, walk closer' : word;
}

// noteLine is the whole note line for one follow: the word while it is on, the
// sentence it ended with, or the fallback when there is nothing to say. Both halves
// live here so a page paints the vocabulary and does not spell it.
export function noteLine(f: Follow, label: string, fallback: string): string {
  return (f.on ? followWord(label, f.out) : endNote(f.end, label)) || fallback;
}

// parkGap is the distance this follow stops at, given the radius the pair rule
// measured the two guests against (`proximity.ts` `Pair.reach`).
//
//   Infinity  no distance decides the pair — a meeting area, or the podium — so
//             the look is the only bound, and the ceiling stands.
//   a radius  the follower must stand inside it or be out of earshot, so the gap
//             is the radius less the slack, and never more than the ceiling.
//   0         no distance reaches the pair at all: an author's silence, or an
//             area over its capacity. Standing closer would not buy a word, so
//             the ceiling stands and `inEarshot` says the truth about it.
//
// A radius under the slack is an area narrower than two bodies standing apart:
// the gap floors at zero, the follower walks as close as the route allows, and
// `inEarshot` still answers honestly if that was not close enough.
export function parkGap(reach: number): number {
  if (!(reach > 0) || reach === Infinity) return FOLLOW_GAP_PX;
  return Math.max(0, Math.min(FOLLOW_GAP_PX, reach - FOLLOW_SLACK_PX));
}

// inEarshot answers whether a follower standing `gap` from the guest is inside
// the radius the pair is judged by. It is a comparison of the one number the
// judge reported and not a second copy of the rule: a radius of 0 (silence, a
// capped area) is no earshot at any distance, an Infinity (a meeting room, the
// podium) is earshot at every distance, and a number is a number. All three are
// the judge's own word for this pair.
export function inEarshot(gap: number, reach: number): boolean {
  if (!(reach > 0)) return false;
  return gap <= reach + OUT_EPS_PX;
}

// stopShort cuts a planned route where it comes within `gap` of `target`, and
// answers the waypoints still to walk: an empty list when the follower already
// stands inside the gap.
//
// `from` is where the walker actually stands, because the route a search answers
// starts at the walker's own cell and its first waypoint can already be inside
// the gap. Without it a follower one tile behind a guest would be told to stand
// for ever, one tile short: the closest waypoint it could reach is inside the gap
// and there would be nothing left of the route to walk.
//
// The cut lands on a segment between two points the walk — not the search — is
// about to walk, so the point it names is ground the walker's own collision has
// not contradicted. Nothing here asks whether the point is clear at the resolution
// of the body test: the walker walks toward it through the map's collision like
// every other step, so a cut that a wall clipped is a step that stopped, and never
// a body placed inside one.
//
// The crossing is found by halving the segment rather than by solving the
// quadratic: a cut happens once per plan and not once per frame, so the loop is
// cheaper than the branch a root of a quadratic needs, and the answer is exact to
// a hundred-thousandth of a pixel, which is far finer than a walk can feel.
export function stopShort(from: Spot, points: Point[], target: Spot, gap: number): Point[] {
  if (!points.length) return [];
  if (!Number.isFinite(from.x) || !Number.isFinite(from.y)) return [];
  const outside = (p: Spot) => Math.hypot(p.x - target.x, p.y - target.y) >= gap;
  // Already as close as a follow goes: stand and do not jostle.
  if (!outside(from)) return [];
  const chain = [from, ...points];
  let i = 1;
  while (i < chain.length && outside(chain[i])) i++;
  // Every point of the route is still outside the gap: the walk is kept whole.
  if (i === chain.length) return points.slice();
  const a = chain[i - 1];
  const b = chain[i];
  let lo = 0;
  let hi = 1;
  for (let n = 0; n < 24; n++) {
    const mid = (lo + hi) / 2;
    const at = { x: a.x + (b.x - a.x) * mid, y: a.y + (b.y - a.y) * mid };
    if (outside(at)) lo = mid;
    else hi = mid;
  }
  const cut = { x: a.x + (b.x - a.x) * lo, y: a.y + (b.y - a.y) * lo };
  // `i - 1` is the number of planned waypoints before the segment's start.
  return [...points.slice(0, i - 1), cut];
}

// Follow is one page's follow of one guest: whom it follows, the route it last
// planned and when, and the budget those plans are held to. One instance lives in
// `roomworld.ts` and is driven from the world tick; nothing else reads it.
export class Follow {
  // id is the guest being followed, and null when nobody is. It is a peer id,
  // so the own avatar's `self` and a map's `npc:` figures can never be one.
  id: string | null = null;
  // plans counts the routes this follow has asked the search for. It is the
  // budget made visible: the test pins that a still guest is planned for once and
  // that a walking one is not planned for on every tick.
  plans = 0;
  // at is the clock of the last plan, aim the place that plan walked to, tile the
  // followed guest's cell at the time, and settled whether that plan found
  // nothing left to walk. All four are what the cadence and the skip are judged
  // on. `stuck` and `from` are the give-up rule below.
  private at = 0;
  private aim: Point | null = null;
  private tile = '';
  private settled = false;
  private stuck = 0;
  private from: Point | null = null;
  // park is the gap the last tick settled on, reach the radius the judge gave
  // that tick's pair: both kept so the note line can name what the guest can not
  // see — the distance the pair is parked at, and whether it is inside it. `out`
  // is the answer of the last tick, kept for the same reason.
  private park = FOLLOW_GAP_PX;
  private reach = Infinity;
  out = false;
  // retune is set when the pair's radius moved the gap under this follow: the
  // plan the last budget made was cut for the old gap, so one plan is spent at
  // once rather than waiting out a budget the follower can not afford to wait for
  // (a guest that steps into a narrow area leaves the follower outside it, and
  // five ticks of standing there is a pair that looks together and is not heard).
  // A radius moves on a crossing of an area boundary, not per frame, so this is a
  // plan per crossing and not a search loop.
  private retune = false;
  // end is why the last follow stopped, and '' while one is on. It is written
  // once, on the tick that stops the follow, and cleared by `start`, so a line
  // painted on every tick after that still has the word.
  end: FollowEnd = '';

  get on(): boolean {
    return this.id !== null;
  }

  // parkGap answers the distance this follow is stopping at now, for the radius
  // the pair is judged by.
  get stopGap(): number {
    return this.park;
  }

  // start begins following one guest. It refuses an empty id and the two ways a
  // page names itself: following yourself is a walker chasing its own tail and a
  // plan every budget for ever.
  start(id: string, self: string): boolean {
    const who = String(id || '');
    if (!who || who === 'self' || who === String(self || '')) return false;
    this.id = who;
    this.at = 0;
    this.aim = null;
    this.tile = '';
    this.settled = false;
    this.plans = 0;
    this.stuck = 0;
    this.from = null;
    this.park = FOLLOW_GAP_PX;
    this.reach = Infinity;
    this.out = false;
    this.retune = false;
    this.end = '';
    return true;
  }

  // stop ends the follow where it is. It touches no route: the walker may be mid
  // waypoint to a place that is still a legal place to stand, and the caller that
  // wants the walk over on the same frame calls the walker's own stop.
  //
  // A follow that ends says why out loud, on the last tick's answer: `end` holds
  // the word until the next `start`, so the note line can name it after the fact.
  // The one place `end` is not written here is the end of an ordinary unfollow —
  // a tap on the guest again, or a room left — which the caller does with `stop`
  // and its own sentence.
  stop() {
    this.id = null;
    this.aim = null;
    this.tile = '';
    this.settled = false;
    this.stuck = 0;
    this.from = null;
    this.out = false;
    this.retune = false;
    this.end = '';
  }

  // tick drives one follow for one world tick, and answers what it did.
  //
  // `target` is the place the followed guest is drawn at, or null when this page
  // has no such guest any more: a guest that left the room, dropped out, or was
  // moved by a room change is a follow with nothing to walk toward, and the
  // follow ends rather than holding a route to a ghost.
  //
  // `held` is a walk key held by hand. A guest that took the controls is steering,
  // and a follow that kept re-routing under the keys would be a walker fighting
  // its own guest.
  //
  // `reach` is the radius the pair rule measured this pair against, read from the
  // judgement the tick already made (`proximity.ts` `Pair.reach`, handed over by
  // `Proximity.reachOf`). It is Infinity when no distance decides the pair, 0 when
  // no distance reaches it, and a number for everything between; the gap is
  // `parkGap(reach)` and nothing here re-derives it.
  tick(
    now: number,
    target: Spot | null,
    self: Spot,
    walker: WalkTarget,
    nav: Nav,
    held: boolean,
    reach: number,
  ): FollowOut {
    if (!this.id) return { step: 'none', end: '', out: false };
    this.reach = reach;
    // A hand on the keys, or a place a script asked for, is a newer intent than
    // this follow: both end it on the tick that sees it, so the walker is never
    // handed two plans.
    if (held || walker.goalAt) return this.endWith(held ? 'hand' : 'foreign', target, self);
    if (!target) {
      // The guest is gone. The walk that was following them goes with them, so a
      // guest that walked out of the room does not drag a follower across the
      // map to the last place it stood.
      walker.stop();
      return this.endWith('beyond', target, self);
    }
    const gap = Math.hypot(target.x - self.x, target.y - self.y);
    // A place that is not a number is a frame this page can not judge, and a
    // guest a whole map away is a chase and not a follow: see FOLLOW_MAX_PX.
    if (!Number.isFinite(gap) || gap > FOLLOW_MAX_PX) {
      walker.stop();
      return this.endWith('reach', target, self);
    }
    // A route this follow did not plan is somebody else's — a tap on the floor,
    // or a walk a person started — and it wins: the follow ends instead of
    // overwriting a place the guest at this page asked to walk to.
    if (walker.route.on && !same(this.aim, walker.route.goal)) {
      return this.endWith('foreign', target, self);
    }
    const park = this.settle(reach);
    // Close enough, with the hysteresis above: the follower stands and drops any
    // route planned before the guest stopped walking. The gap it stands at is the
    // pair's, so "close enough" can not be further away than the earshot the rule
    // gives this pair — that is the whole of issue #251.
    if (gap <= park + FOLLOW_SLACK_PX) {
      if (walker.route.on) walker.stop();
      this.aim = null;
      this.settled = true;
      return this.answer('waiting', gap);
    }
    const at = cellAt(nav, target.x, target.y);
    // A guest drawn in a cell no body fits in is a place this page can not walk
    // to. `findPath` would answer the nearest free cell instead — that is the
    // right answer for a tap on a wall, which asks to walk as close as the map
    // allows, and the wrong one here: it would walk the follower to a wall and
    // stand it there for ever. So the follow ends instead.
    if (!free(nav, at.cx, at.cy)) {
      walker.stop();
      return this.endWith('refused', target, self);
    }
    const tile = at.cx + ',' + at.cy;
    // The skip: the guest has not left the tile the last plan was aimed at, and
    // that plan either left a route being walked or found nothing left to walk.
    // Nothing a second search could find, so none is run.
    if (tile === this.tile && walker.route.on) return this.answer('walking', gap);
    if (tile === this.tile && this.settled) return this.answer('waiting', gap);
    const due = now - this.at >= FOLLOW_REPLAN_MS || this.retune;
    // Inside the budget with no route to walk on: standing is the honest answer,
    // because a plan now is a plan the budget says this follow can not afford
    // yet — unless the pair's radius just moved the gap, which is a plan the
    // follower can not afford to put off. A route still being walked is the
    // `walking` above and needs no plan either.
    if (!due) return this.answer(walker.route.on ? 'walking' : 'waiting', gap);
    // The give-up rule, judged before this plan overwrites the memory the last one
    // left. A plan that ran while the walker had not moved a pixel, toward a guest
    // that had not left its tile, and that found no route to walk, is a plan that
    // failed; four of those in a row is a guest this map will not let anyone walk
    // to, and a follow of it would be a search every budget for ever. `Walker.step`
    // already re-plans a route it stalls on; this is the other half, for a cut the
    // walk can never reach. The follow ends, and says so on the note line.
    if (this.stalled(self, tile, walker)) {
      walker.stop();
      return this.endWith('far', target, self);
    }
    this.from = { x: self.x, y: self.y };
    const points = findPath(nav, self, target);
    this.at = now;
    this.tile = tile;
    this.plans++;
    this.settled = false;
    this.retune = false;
    // No route at all: the guest is behind a wall this map has no way round, or
    // off a part of the map the router refuses. The follow ends, the walker is
    // stopped where it stands, and the note says why.
    if (!points) {
      walker.stop();
      return this.endWith('blocked', target, self);
    }
    // The give-up rule again, on the plan that did produce a route: a route from a
    // place the walker has not left, to a guest that has not moved tile, that the
    // walk still could not take, is a plan that failed.
    const stuck = this.stalled(self, tile, walker);
    this.from = { x: self.x, y: self.y };
    if (stuck) {
      walker.stop();
      return this.endWith('far', target, self);
    }
    const route = stopShort(self, points, target, park);
    if (!route.length) {
      // As close as a route can take it without walking into the guest: stand.
      walker.stop();
      this.aim = null;
      this.settled = true;
      return this.answer('waiting', gap);
    }
    this.aim = route[route.length - 1];
    walker.route.start(route, this.aim);
    return this.answer('walking', gap);
  }

  // settle turns the pair's radius into the gap this follow parks at, and keeps
  // it: `stopGap` is the distance this follow is standing off at, which the tests
  // read, and `park` is what the next cut uses.
  //
  // A radius that changed the gap invalidates the plan the last settle left: the
  // follower walked to a place that was close enough for the old gap and is not
  // for the new one (a guest that stepped into a narrow area, or out of one), so
  // the skip is dropped and the walk is re-planned instead of standing there. The
  // route already under way is kept — `aim` is still this follow's own — so the
  // plan is a re-cut and not a foreign route.
  private settle(reach: number): number {
    const park = parkGap(reach);
    if (park !== this.park) {
      this.settled = false;
      this.tile = '';
      this.retune = true;
    }
    this.park = park;
    return park;
  }

  // answer is the tick's answer for a follow that is still on: the step, no end
  // word, and whether the follower stands inside the pair's earshot.
  private answer(step: FollowStep, gap: number): FollowOut {
    this.end = '';
    this.out = !inEarshot(gap, this.reach);
    return { step, end: '', out: this.out };
  }

  // endWith stops the follow on the word given and answers the tick with it. The
  // distance is measured here and not by the caller, because whether the pair is
  // still in earshot of each other is a fact about where the follower stands and
  // not about why the walk stopped: a follow that ended because a wall blocked it
  // can still be standing well inside the area, and one that ended past
  // FOLLOW_MAX_PX is out by definition.
  private endWith(end: FollowEnd, target: Spot | null, self: Spot): FollowOut {
    const gap = target && self ? Math.hypot(target.x - self.x, target.y - self.y) : Infinity;
    this.stop();
    this.end = end;
    this.out = !inEarshot(gap, this.reach);
    return { step: 'ended', end, out: this.out };
  }

  // stalled runs the give-up rule: a plan from a place the walker has not left,
  // toward a guest that has not left its tile, with no route under way, is a plan
  // that failed. It answers whether this tick is one of the four.
  private stalled(self: Spot, tile: string, walker: WalkTarget): boolean {
    const still =
      !!this.from && Math.abs(this.from.x - self.x) < 1 && Math.abs(this.from.y - self.y) < 1;
    if (still && tile === this.tile && !walker.route.on) this.stuck++;
    else this.stuck = 0;
    return this.stuck >= 4;
  }
}

// same answers whether two places are one place. It is exact on purpose: the goal
// compared is the point this module handed the walker, not one recomputed from
// it, so a route is ours when it leads to the point the last plan produced.
function same(a: Point | null, b: Point | null): boolean {
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y;
}
