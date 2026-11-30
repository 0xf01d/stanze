/*
 Routes across a map's cells (issue #17): an eight direction A* that never cuts a
 corner, the prices WorkAdventure puts on a door and on a crowded room, and the
 follower that hands a walker one waypoint at a time.

 A route is map pixels in and map pixels out. Nothing here draws, nothing here
 touches the wire, and no map gains a field for it: the place a guest asked to
 walk to never leaves the page. A map with no walls keeps its straight line,
 because every cell of it is free and the search has nothing to go round.

 The grid holds two facts per cell: whether a body fits in it, and what kind of
 ground it is. Both are built once by the loader (`map.ts`) out of the same
 collision grid the walk itself tests, so a route can never disagree with the
 wall that stops a footstep. A cell the loader could not judge is a cell a route
 does not enter, which is the safe direction to be wrong in.
*/

// The tile kinds, numbered as WorkAdventure's `PathTileType` numbers them
// (`play/src/front/Utils/PathfindingManager.ts` at the pinned commit): the
// number is the kind and never the price, which is TILE_COST beside it.
export const TILE_WALKABLE = 0;
export const TILE_COLLIDER = 1;
export const TILE_EXIT = 2;
export const TILE_START = 3;
export const TILE_MEETING = 4;
export const TILE_DESK = 5;

// TILE_COST is what a cell of that kind adds to the length of a route: the
// extra price WorkAdventure sets on top of plain floor, nothing more.
//
// An exit is charged the most (100): a door carries a guest out of the room, so
// a route rounds one when there is a way round and crosses it only when there is
// not. A meeting room is where a crowd stands and a desk is a piece of
// furniture, so both cost 50 and are walked round when the floor beside them is
// free. A start area is a landing and a collider is never entered at all, so
// both are 0: the collider's price would only ever be a lie about a step the
// search refuses.
//
// A desk is priced here and produced by nothing in this tree yet: no area of a
// stanze map says "personal desk" (WorkAdventure's `personalAreaPropertyData`),
// so a ported map's desk is a plain area and its cells cost floor. The number
// is in the table so the day an area can say it, the price is already the one
// the port notes name.
export const TILE_COST = [0, 0, 100, 0, 50, 50];

// MAX_CELLS bounds the search. A room of a few thousand cells is searched
// whole; a map larger than this answers no route, which reads as a tap that does
// nothing rather than as a page that hangs on a click.
const MAX_CELLS = 40000;

// The length of a diagonal step, for the same reason a walk normalises one: a
// corner is not walked twice as far as a side.
const DIAG = Math.SQRT2;

export type Point = { x: number; y: number };

// Nav is the grid a route is planned on. fit marks the cells a body fits in,
// kind is the cost table's answer for each cell, and foot is how far below a
// cell's middle the body's foot line sits, which is what keeps the whole box
// inside one tile while it walks. fits is the map's own body test: the search
// needs the grid per cell, and shortening a route needs the test per point.
export type Nav = {
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
  foot: number;
  fit: Uint8Array;
  kind: Uint8Array;
  fits(x: number, y: number): boolean;
};

// NavOptions is what the loader hands over: the two grids it built, and the body
// test they were built from. Every field is optional past the grid itself, so a
// caller with only a collision grid still gets a router.
export type NavOptions = {
  cols: number;
  rows: number;
  tileW: number;
  tileH: number;
  fit: Uint8Array;
  kind?: Uint8Array;
  foot?: number;
  fits?: (x: number, y: number) => boolean;
};

// buildNav takes the grids of one map. Neither array is copied: one map is one
// grid, read many times and written never, and a copy would be a second answer
// to drift from the first.
export function buildNav(options: NavOptions): Nav {
  const cols = Math.max(1, Math.floor(options.cols) || 1);
  const rows = Math.max(1, Math.floor(options.rows) || 1);
  const cells = cols * rows;
  const fit = options.fit && options.fit.length >= cells ? options.fit : new Uint8Array(cells);
  const nav: Nav = {
    cols,
    rows,
    tileW: Math.max(1, Math.floor(options.tileW) || 1),
    tileH: Math.max(1, Math.floor(options.tileH) || 1),
    foot: Math.round(Number(options.foot) || 0),
    fit,
    kind: options.kind && options.kind.length >= cells ? options.kind : new Uint8Array(cells),
    // A caller with no body test of its own gets the grid's answer, which is the
    // same rule at the resolution of a cell: it is right for a grid the loader
    // filled cell by cell and a straight line is all it can shorten.
    fits:
      options.fits ||
      ((x: number, y: number) => free(nav, Math.floor(x / nav.tileW), Math.floor(y / nav.tileH))),
  };
  return nav;
}

// free answers whether a body fits in one cell. A cell off the map is not free:
// a route never leaves the map, and the edge is a wall like any other.
export function free(nav: Nav, cx: number, cy: number): boolean {
  if (cx < 0 || cy < 0 || cx >= nav.cols || cy >= nav.rows) return false;
  return nav.fit[cy * nav.cols + cx] === 1;
}

// aim is the map point a walk aims at in one cell: its middle across, and the
// foot line the body box fits on. The loader fills the fit grid at this same
// point, so the grid and the walk can never disagree about which cell a body is
// standing in.
export function aim(nav: Nav, cx: number, cy: number): Point {
  return {
    x: cx * nav.tileW + Math.floor(nav.tileW / 2),
    y: cy * nav.tileH + Math.floor(nav.tileH / 2) + nav.foot,
  };
}

// cellAt names the cell a map point is in, the way the grid counts them.
export function cellAt(nav: Nav, x: number, y: number): { cx: number; cy: number } {
  return { cx: Math.floor(x / nav.tileW), cy: Math.floor(y / nav.tileH) };
}

// The eight steps: south, east, north, west, then the four diagonals. Exported
// because a landing that must step around an occupied cell walks the same ring.
export const STEPS: [number, number][] = [
  [0, 1],
  [1, 0],
  [0, -1],
  [-1, 0],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
];

// findPath answers the map points to walk through, in order, and null when there
// is no way at all. An empty answer means the guest already stands in the
// destination's cell, which is a tap that asks for nothing rather than a walk to
// the middle of the tile it is on.
//
// A destination in a cell no body fits in lands on the nearest free cell, so a
// tap on a wall walks as close to it as the map allows instead of doing nothing.
export function findPath(nav: Nav, from: Point, to: Point): Point[] | null {
  if (!nav || !nav.fit.length) return null;
  if (![from.x, from.y, to.x, to.y].every((n) => Number.isFinite(n))) return null;
  const a = cellAt(nav, from.x, from.y);
  let b = cellAt(nav, to.x, to.y);
  if (!free(nav, a.cx, a.cy)) return null;
  if (!free(nav, b.cx, b.cy)) {
    const near = nearestFree(nav, b.cx, b.cy);
    if (!near) return null;
    b = near;
  }
  if (a.cx === b.cx && a.cy === b.cy) return [];
  const total = nav.cols * nav.rows;
  if (total > MAX_CELLS) return null;

  const g = new Float64Array(total).fill(Infinity);
  const came = new Int32Array(total).fill(-1);
  const closed = new Uint8Array(total);
  const start = a.cy * nav.cols + a.cx;
  const goal = b.cy * nav.cols + b.cx;
  const heap = new Heap();
  g[start] = 0;
  heap.push(start, octile(a.cx, a.cy, b.cx, b.cy));
  let found = false;
  while (heap.size) {
    const cur = heap.pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goal) {
      found = true;
      break;
    }
    const cx = cur % nav.cols;
    const cy = (cur - cx) / nav.cols;
    for (const [dx, dy] of STEPS) {
      const nx = cx + dx;
      const ny = cy + dy;
      if (!free(nav, nx, ny)) continue;
      // No corner cutting: a diagonal needs both cells it passes between, so a
      // body never slips through the point where two walls touch. This is the
      // one rule the search exists for; a guest that cut it would be seen to
      // walk through the join of two walls a footstep can not pass.
      if (dx !== 0 && dy !== 0 && (!free(nav, cx + dx, cy) || !free(nav, cx, cy + dy))) continue;
      const next = ny * nav.cols + nx;
      if (closed[next]) continue;
      const step = dx !== 0 && dy !== 0 ? DIAG : 1;
      const cand = g[cur] + step + (TILE_COST[nav.kind[next]] || 0);
      if (cand >= g[next]) continue;
      g[next] = cand;
      came[next] = cur;
      heap.push(next, cand + octile(nx, ny, b.cx, b.cy));
    }
  }
  if (!found) return null;
  const points: Point[] = [];
  for (let at = goal; at >= 0; at = came[at]) {
    const cx = at % nav.cols;
    points.push(aim(nav, cx, (at - cx) / nav.cols));
    if (at === start) break;
  }
  points.reverse();
  // The guest already stands in the first cell, so the walk starts at the second
  // waypoint: walking to the middle of the tile it is on would be a step back.
  return simplify(nav, points.slice(1));
}

// nearestFree is the closest free cell to a blocked one, in rings, so a tap on a
// wall lands one step off it rather than somewhere across the room. Rings of
// growing radius, each scanned whole before the next is tried, is what makes the
// answer the nearest and not merely the first.
function nearestFree(nav: Nav, cx: number, cy: number): { cx: number; cy: number } | null {
  const ring = Math.max(nav.cols, nav.rows);
  for (let r = 1; r <= ring; r++) {
    let best: { cx: number; cy: number } | null = null;
    let bestD = Infinity;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
        if (!free(nav, cx + dx, cy + dy)) continue;
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = { cx: cx + dx, cy: cy + dy };
        }
      }
    }
    if (best) return best;
  }
  return null;
}

// simplify drops the waypoints the line between them already covers: a straight
// run across a room is one waypoint instead of forty, and the walk has no stop
// at every cell boundary to stutter on. The line is judged before it is taken.
function simplify(nav: Nav, points: Point[]): Point[] {
  if (points.length <= 2) return points;
  const out: Point[] = [];
  let i = 0;
  while (i < points.length - 1) {
    let j = points.length - 1;
    for (; j > i + 1; j--) if (clearLine(nav, points[i], points[j])) break;
    out.push(points[j]);
    i = j;
  }
  return out;
}

// clearLine answers whether a body can walk the straight line between two points
// without leaving free ground, and without passing between two free cells that
// only touch at a corner. Every sample is the map's own body test, so a
// shortened route is held to the same rule a footstep is.
//
// A line is also refused when it crosses ground a route pays for. The search
// walks round a door and a meeting room, and a shortener that straightened the
// answer back across them would undo the one decision the price table makes; the
// two ends are exempt, because a guest may have asked to stand on a door.
function clearLine(nav: Nav, a: Point, b: Point): boolean {
  const span = Math.hypot(b.x - a.x, b.y - a.y);
  const grain = Math.max(4, Math.min(nav.tileW, nav.tileH) / 4);
  const n = Math.max(1, Math.ceil(span / grain));
  const ends = [cellAt(nav, a.x, a.y), cellAt(nav, b.x, b.y)];
  let prev = ends[0];
  for (let i = 1; i <= n; i++) {
    const point = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
    if (!nav.fits(point.x, point.y)) return false;
    const at = cellAt(nav, point.x, point.y);
    const end = ends.some((one) => one.cx === at.cx && one.cy === at.cy);
    if (!end && TILE_COST[nav.kind[at.cy * nav.cols + at.cx]] > 0) return false;
    if (at.cx !== prev.cx && at.cy !== prev.cy) {
      // The line crossed a corner. A body passes a corner only when there is
      // free ground on both sides of it, which is the search's rule word for
      // word: a shortened line that cut a join the search refuses would walk
      // the guest through two walls, and the shortcut is not worth that.
      if (!free(nav, at.cx, prev.cy) || !free(nav, prev.cx, at.cy)) return false;
    }
    prev = at;
  }
  return true;
}

// octile is the shortest a route between two cells can be, so the search never
// walks past a better one on a hunch: the estimate is a lower bound on the cost,
// whatever the prices of the cells in between.
function octile(ax: number, ay: number, bx: number, by: number): number {
  const dx = Math.abs(ax - bx);
  const dy = Math.abs(ay - by);
  return Math.max(dx, dy) + (DIAG - 1) * Math.min(dx, dy);
}

// Heap is the open set: a binary min heap keyed by the estimated cost. The open
// set of a route across a room holds a few hundred cells, and a scan per step is
// the one part of the search that would show on a big map.
class Heap {
  private ids: number[] = [];
  private keys: number[] = [];

  get size(): number {
    return this.ids.length;
  }

  push(id: number, key: number) {
    this.ids.push(id);
    this.keys.push(key);
    let i = this.ids.length - 1;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (this.keys[up] <= this.keys[i]) break;
      this.swap(up, i);
      i = up;
    }
  }

  pop(): number {
    const top = this.ids[0];
    const lastId = this.ids.pop() as number;
    const lastKey = this.keys.pop() as number;
    if (this.ids.length) {
      this.ids[0] = lastId;
      this.keys[0] = lastKey;
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        const right = left + 1;
        let small = i;
        if (left < this.ids.length && this.keys[left] < this.keys[small]) small = left;
        if (right < this.ids.length && this.keys[right] < this.keys[small]) small = right;
        if (small === i) break;
        this.swap(small, i);
        i = small;
      }
    }
    return top;
  }

  private swap(a: number, b: number) {
    const id = this.ids[a];
    this.ids[a] = this.ids[b];
    this.ids[b] = id;
    const key = this.keys[a];
    this.keys[a] = this.keys[b];
    this.keys[b] = key;
  }
}

// Follower is the route one walker is on: the waypoints still to come, the one
// being walked to now, and the place the guest asked to end up. A tap, a script
// that walks a guest and a re-plan each hand it a fresh route.
export class Follower {
  private points: Point[] = [];
  private index = 0;
  // goal is the place the route leads to, which is what a re-plan asks for when
  // the walk has been shoved off the line it planned.
  goal: Point | null = null;

  // start takes a planned route. An empty one ends the walk, so no caller has to
  // test the points first.
  start(points: Point[], goal: Point | null) {
    this.points = points && points.length ? points.slice() : [];
    this.goal = this.points.length ? goal : null;
    this.index = 0;
  }

  stop() {
    this.points = [];
    this.goal = null;
    this.index = 0;
  }

  get on(): boolean {
    return this.index < this.points.length;
  }

  get left(): number {
    return Math.max(0, this.points.length - this.index);
  }

  // at is the waypoint being walked to now, and null when the route is done.
  at(): Point | null {
    return this.on ? this.points[this.index] : null;
  }

  // advance takes every waypoint the walker already stands on and answers the
  // one it walks to now. It is the one place a route is consumed, so a route is
  // never walked past its end and never rewound.
  advance(x: number, y: number, within = 1): Point | null {
    while (this.on) {
      const w = this.points[this.index] as Point;
      if (Math.hypot(w.x - x, w.y - y) > within) break;
      this.index++;
    }
    return this.at();
  }
}
