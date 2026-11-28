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
 trimmed where the route comes within `FOLLOW_GAP_PX` of the guest being followed,
 so the walker lands on a point the search had already cleared. It therefore
 stands a short distance away without a second collision rule, and no step of it
 is a teleport.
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
// see the note at the top.
export const FOLLOW_GAP_PX = 36;

// FOLLOW_SLACK_PX is the hysteresis of that distance. A route is cut at exactly
// the gap, and the cut is a point on a line rather than a cell middle, so the
// walker lands a fraction of a pixel outside it. Without the slack a follower
// that had arrived beside a guest would read as still out of range and plan
// again every budget for a walk of a fraction of a pixel.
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
export type FollowStep = 'none' | 'waiting' | 'walking' | 'ended';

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

  get on(): boolean {
    return this.id !== null;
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
    return true;
  }

  // stop ends the follow where it is. It touches no route: the walker may be mid
  // waypoint to a place that is still a legal place to stand, and the caller that
  // wants the walk over on the same frame calls the walker's own stop.
  stop() {
    this.id = null;
    this.aim = null;
    this.tile = '';
    this.settled = false;
    this.stuck = 0;
    this.from = null;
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
  tick(
    now: number,
    target: Spot | null,
    self: Spot,
    walker: WalkTarget,
    nav: Nav,
    held: boolean,
  ): FollowStep {
    if (!this.id) return 'none';
    // A hand on the keys, or a place a script asked for, is a newer intent than
    // this follow: both end it on the tick that sees it, so the walker is never
    // handed two plans.
    if (held || walker.goalAt) {
      this.stop();
      return 'ended';
    }
    if (!target) {
      // The guest is gone. The walk that was following them goes with them, so a
      // guest that walked out of the room does not drag a follower across the
      // map to the last place it stood.
      this.stop();
      walker.stop();
      return 'ended';
    }
    const gap = Math.hypot(target.x - self.x, target.y - self.y);
    // A place that is not a number is a frame this page can not judge, and a
    // guest a whole map away is a chase and not a follow: see FOLLOW_MAX_PX.
    if (!Number.isFinite(gap) || gap > FOLLOW_MAX_PX) {
      this.stop();
      walker.stop();
      return 'ended';
    }
    // A route this follow did not plan is somebody else's — a tap on the floor,
    // or a walk a person started — and it wins: the follow ends instead of
    // overwriting a place the guest at this page asked to walk to.
    if (walker.route.on && !same(this.aim, walker.route.goal)) {
      this.stop();
      return 'ended';
    }
    // Close enough, with the hysteresis above: the follower stands and drops any
    // route planned before the guest stopped walking.
    if (gap <= FOLLOW_GAP_PX + FOLLOW_SLACK_PX) {
      if (walker.route.on) walker.stop();
      this.aim = null;
      this.settled = true;
      return 'waiting';
    }
    const at = cellAt(nav, target.x, target.y);
    // A guest drawn in a cell no body fits in is a place this page can not walk
    // to. `findPath` would answer the nearest free cell instead — that is the
    // right answer for a tap on a wall, which asks to walk as close as the map
    // allows, and the wrong one here: it would walk the follower to a wall and
    // stand it there for ever. So the follow ends instead.
    if (!free(nav, at.cx, at.cy)) {
      this.stop();
      walker.stop();
      return 'ended';
    }
    const tile = at.cx + ',' + at.cy;
    // The skip: the guest has not left the tile the last plan was aimed at, and
    // that plan either left a route being walked or found nothing left to walk.
    // Nothing a second search could find, so none is run.
    if (tile === this.tile && walker.route.on) return 'walking';
    if (tile === this.tile && this.settled) return 'waiting';
    const due = now - this.at >= FOLLOW_REPLAN_MS;
    // Inside the budget with no route to walk on: standing is the honest answer,
    // because a plan now is a plan the budget says this follow can not afford
    // yet. A route still being walked is the `walking` above and needs no plan
    // either.
    if (!due) return walker.route.on ? 'walking' : 'waiting';
    // The give-up rule, judged before this plan overwrites the memory the last one
    // left. A plan that ran while the walker had not moved a pixel, toward a guest
    // that had not left its tile, and that found no route to walk, is a plan that
    // failed; four of those in a row is a guest this map will not let anyone walk
    // to, and a follow of it would be a search every budget for ever. `Walker.step`
    // already re-plans a route it stalls on; this is the other half, for a cut the
    // walk can never reach. The follow ends, quietly, with nothing left moving.
    const still =
      !!this.from && Math.abs(this.from.x - self.x) < 1 && Math.abs(this.from.y - self.y) < 1;
    if (still && tile === this.tile && !walker.route.on) this.stuck++;
    else this.stuck = 0;
    if (this.stuck >= 4) {
      this.stop();
      walker.stop();
      return 'ended';
    }
    this.from = { x: self.x, y: self.y };
    const points = findPath(nav, self, target);
    this.at = now;
    this.tile = tile;
    this.plans++;
    this.settled = false;
    // No route at all: the guest is behind a wall this map has no way round, or
    // off a part of the map the router refuses. The follow ends, the walker is
    // stopped where it stands, and neither is an error a guest has to hear about.
    if (!points) {
      this.stop();
      walker.stop();
      return 'ended';
    }
    // The give-up rule: a plan that produced a route, from a place the walker has
    // not left, to a guest that has not moved tile, is a plan that failed. The
    // walker's own step already re-plans a route it has stalled on; this is the
    // other half, for a cut the walk can not reach at all. Four of those in a row
    // is a guest this map will not let anyone walk to, and a follow of it would be
    // a search every budget for ever: the follow ends, quietly.
    const samePlace =
      !!this.from && Math.abs(this.from.x - self.x) < 1 && Math.abs(this.from.y - self.y) < 1;
    if (samePlace && tile === this.tile && !walker.route.on) this.stuck++;
    else this.stuck = 0;
    this.from = { x: self.x, y: self.y };
    if (this.stuck >= 4) {
      this.stop();
      walker.stop();
      return 'ended';
    }
    const route = stopShort(self, points, target, FOLLOW_GAP_PX);
    if (!route.length) {
      // As close as a route can take it without walking into the guest: stand.
      walker.stop();
      this.aim = null;
      this.settled = true;
      return 'waiting';
    }
    this.aim = route[route.length - 1];
    walker.route.start(route, this.aim);
    return 'walking';
  }
}

// same answers whether two places are one place. It is exact on purpose: the goal
// compared is the point this module handed the walker, not one recomputed from
// it, so a route is ours when it leads to the point the last plan produced.
function same(a: Point | null, b: Point | null): boolean {
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y;
}
