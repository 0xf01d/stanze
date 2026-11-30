/*
 The parts of one room: a map a door names inside the room the guest is already
 in, and the few decisions every page has to make the same way.

 A room is a call with one conversation in it. A part is one of the maps that
 conversation is held on: `office` and `conference` are two parts of one room, and
 walking from one to the other does not leave the call. The room id is the room's
 and never the map's, so the socket, the pairs, the role claim, the chat log and
 every media track are the same before and after a move. What changes is the map
 and everything drawn from it.

 **A part is a map file, and its identity is the file.** `office.tmj` is the part
 `office` whoever asked for it: the room that is named office, or a `part:` door of
 any other room. That is the one rule that makes two pages able to answer "are we
 standing on the same map" without agreeing on a room-wide naming scheme, and it
 is why the position frame carries the map's own name and nothing longer.

 Nothing here touches the page: no DOM, no socket, no map. Every decision below is
 a function of its arguments, so `client/tools/part-test.mjs` drives all of it
 without a browser, exactly as `zones.ts` and `proximity.ts` are driven.
*/

// The one grid a saved place is judged against: `free` is the map's own answer to
// "does a body fit in this cell", which is the same question the collision grid
// answers for a footstep, and `cellAt` names the cell a map point is in. Both are
// `path.ts`'s and are imported here rather than respelled, because a second
// spelling of "walkable" is a second answer to a question the walk itself asks.
import { STEPS, aim, cellAt, free } from './path.js';
import type { Nav, Point } from './path.js';

// PART_PREFIX is this tree's spelling of a part of the room: `part:<map>`. It is
// read before the WorkAdventure spellings, which name the same thing another way
// ('conference.tmj#from-office', a full address), and every one of them is read
// here as the map it names. Nothing on this page leaves a room for another, so a
// map ported from WorkAdventure keeps its doors and the call it is held in.
const PART_PREFIX = 'part:';

// MAP_IN_LINK is the last path segment of a WorkAdventure exitUrl that names a
// map: a stem, a map suffix and nothing else. The start area of the door is the
// fragment, and it is read apart from the segment, so neither pattern has to be
// nested. A link that names a page ('/rooms') or a world ('/_/global/...') has no
// map in it and is no door.
const MAP_IN_LINK = /([A-Za-z0-9_-]{1,64})\.(?:tmj|json)$/i;

// PART_RE is the shape of a part name: a plain slug, no scheme, no query, no
// fragment, no dot and no slash that could climb, and nothing that is not a map of
// this tree's own world folder. It is stricter than ROOM_RE on purpose — a part is
// resolved under `/world/maps/` and nowhere else, and a name with a folder in it is
// the one way out of that folder.
const PART_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

// PART_MAX is the longest part name PART_RE accepts, as a number. The part field of
// a position frame is bounded by it, so a page that names a part longer than this
// can not make every receiver hold a string of its choosing.
export const PART_MAX = 64;

// START_RE is the shape of the fragment a part door may carry: the id of a start
// zone of the target map, which is the same alphabet a zone id has.
const START_RE = /^[a-z0-9-]{1,32}$/;

// partName answers a part name this tree will resolve, or an empty string for
// anything else. It never trims, never lower cases and never repairs: a name that
// is not exactly a part is not a part, because a guessed name would open a map
// nobody asked for.
export function partName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return PART_RE.test(raw) ? raw : '';
}

// partMapPath is the one file a part can be: a map beside this tree's own maps. It
// answers an empty string for a name that is not a part, so a caller that forgot
// partName fetches nothing rather than something outside `/world/maps/`.
export function partMapPath(part: unknown): string {
  const name = partName(part);
  return name ? '/world/maps/' + name + '.tmj' : '';
}

// mapStem is the name a map file answers to: its last path segment without the
// suffix. It is the part identity of a page, so `office.tmj` and the room `office`
// are one name and two pages on one file agree whatever word they arrived with.
export function mapStem(path: unknown): string {
  const text = typeof path === 'string' ? path : '';
  const last = text.slice(text.lastIndexOf('/') + 1);
  return partName(last.replace(/\.[A-Za-z0-9]+$/, ''));
}

// DoorTarget is what an exitUrl names, decided before anything moves: a part of
// this room, or nothing this page can walk to. `why` is the sentence a door with
// nothing to do hands to the note printer, and it is empty for the kind that does
// move a guest.
export type DoorTarget =
  { kind: 'part'; part: string; start: string } | { kind: 'none'; why: string };

// doorTarget classifies one exitUrl. There is one kind of destination and it is a
// part: the map this room holds the guest on, never another room.
//
// Two spellings name a part. `part:<name>` with an optional `#<start zone>` is the
// one this tree writes, and the WorkAdventure spelling of a map beside this one
// ('conference.tmj#from-office') is read as the map it names: the stem is the
// part, the fragment is the start area. A link that names a page, a world or
// another host has no map in it and is no part.
//
// A door whose fragment is not a zone id is refused whole: landing on the map's
// own spawn instead would be this page guessing where an author meant to put a
// guest.
export function doorTarget(exit: unknown): DoorTarget {
  const raw = typeof exit === 'string' ? exit : '';
  const text = raw.trim();
  if (!text) return { kind: 'none', why: 'names nothing' };
  if (text.toLowerCase().startsWith(PART_PREFIX)) {
    const rest = text.slice(PART_PREFIX.length);
    const hash = rest.indexOf('#');
    const part = partName(hash < 0 ? rest : rest.slice(0, hash));
    if (!part) {
      return { kind: 'none', why: 'a part is a plain map name, not a link: ' + text };
    }
    const start = hash < 0 ? '' : rest.slice(hash + 1);
    if (start && !START_RE.test(start)) {
      return { kind: 'none', why: 'a part door names a start zone or nothing: ' + text };
    }
    return { kind: 'part', part, start };
  }
  // A WorkAdventure link to a map: the last segment, whose stem is the part. A
  // same-host absolute address is the same parser, because the map is the tail of
  // it whatever host names it, and a map is a file of this tree either way.
  const path = linkPath(text);
  const hash = path.indexOf('#');
  const found = MAP_IN_LINK.exec(hash < 0 ? path : path.slice(0, hash));
  if (!found) return { kind: 'none', why: 'names no map this room holds: ' + text };
  const part = partName(found[1].toLowerCase());
  if (!part) return { kind: 'none', why: 'names no map this room holds: ' + text };
  const start = hash < 0 ? '' : path.slice(hash + 1);
  if (start && !START_RE.test(start)) {
    return { kind: 'none', why: 'a map door names a start zone or nothing: ' + text };
  }
  return { kind: 'part', part, start };
}

// linkPath is the path and fragment of a door's spelling, without a query: a
// full address contributes its path and hash, and a relative one is read as it
// stands. A scheme the page can not resolve is left as its own text, which then
// matches no map.
function linkPath(text: string): string {
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:|^\/\//.test(text)) return text;
  try {
    const url = new URL(text, 'https://link.invalid/');
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.pathname + url.hash;
  } catch {
    return '';
  }
}

// partStep is whether a door may move this guest onto the part it names, and the
// word to print when it may not.
//
// `here` is the map the guest stands on, by the name its file answers to, so a door
// naming the map already under the guest moves nobody: the two are one map, and
// re-entering it would drop the walk, the remotes and the script for a step nobody
// took.
//
// `from` is the part the guest arrived from, while it is still standing in the door
// that carried it there. A landing area that sits inside another door — the two
// maps of one building each have one at the end of a corridor — would otherwise
// carry the guest straight back, one bounce per cool window, and the room would
// watch a guest flicker between two maps for as long as it stood still. The way
// back is refused only until the guest has stepped out of that door, so a guest
// that walks away and comes back later takes the same door it always could.
export function partStep(
  next: unknown,
  here: unknown,
  from = '',
): { move: boolean; part: string; why: string } {
  const part = partName(next);
  if (!part) return { move: false, part: '', why: 'not a part of this room: ' + String(next) };
  if (part === mapStem(here)) {
    return { move: false, part, why: 'already standing on ' + part };
  }
  if (from && part === mapStem(from)) {
    return { move: false, part, why: 'just came from ' + part };
  }
  return { move: true, part, why: '' };
}

// shouldRollAvatar is the one decision about the character a guest is drawn as: the
// sheet is rolled on the join, and only when this browser has never stored a
// choice. A door is not a join — a part move reloads the map and keeps the guest,
// and a move between rooms is one page's second join of a browser that already
// holds the character it picked — so neither may roll over a choice.
//
// `picked` is whether a sheet was ever stored, which is not the same question as
// which sheet is stored: sheet 0 is a real choice and its absence alike, and a
// truthiness test on the stored value can not tell them apart. `join` is whether
// this mount is the first of the call, because a browser whose storage is blocked
// (a private window) stores nothing and would otherwise roll on every door.
export function shouldRollAvatar(picked: boolean, join: boolean): boolean {
  return !!join && !picked;
}

// posPartOf reads the part field of a position frame as a receiver may trust it:
// the empty string for a frame that carries none, a map name, and null for a field
// that is there and is not a map name. The empty string is not "no map": it is a
// page of a build that has no parts, standing on the map its room joined on. Null is
// a field this page will not draw from at all.
export function posPartOf(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') return '';
  return partName(raw) || null;
}

// samePlace answers whether a peer whose frame named `theirs` stands on the map
// under this page's feet. `mine` is this page's map name, and `base` is the map
// this call joined on, which is where a frame with no part field stands: a build
// without parts can only be on the map its room opened.
//
// A false here is the whole of the rule that keeps an avatar out of a wall. Two
// maps of one room share an origin and nothing else, so (900, 700) is a place on
// one and a wall on the other; the only honest answer for a guest on another part
// is to draw it nowhere.
export function samePlace(mine: string, theirs: string | null, base: string): boolean {
  if (theirs === null) return false;
  const at = theirs === '' ? partName(base) : theirs;
  const here = mapStem(mine);
  return !!at && !!here && at === here;
}

// acrossWord is the word a row carries about a peer this page can not draw: nothing
// while it stands where this page does, and the part it is in otherwise. It is the
// honest answer to "where is that guest" when the answer is a different map, and it
// is a word and not a place, so the row can never be read as a position.
export function acrossWord(mine: string, theirs: string | null, base: string): string {
  const here = mapStem(mine);
  if (theirs === null || (theirs === '' ? partName(base) : theirs) === here) return '';
  return 'in ' + (theirs || partName(base) || 'another room');
}

// ------------------------------------------------------------- the landing
// landingAt answers where the walker of a fresh map is built, and it is the one
// decision a reload of a world room turns on: the guest stands where this browser
// left it standing, on this room and this map, unless the map no longer lets a body
// stand there.
//
// The check is `free` on the cell the saved place names, and it is mandatory and
// not a nicety: a map is hot-reloaded (#207) and an author can redraw a wall over a
// cell a guest was standing in, so a place read back without it is a guest put
// inside a wall — no walk, no frames, a page that looks frozen. `free` also refuses
// a cell off the map, which is the same question asked at the edge: a saved place
// from a map that has since been made smaller lands on the spawn like any other
// stale one.
//
// `spawn` is the map's own answer (`startPoint`, with the door's start area if it
// named one), so the fallback is exactly where a guest with no stored place lands,
// and a browser that has never been here and one that has been here but can not
// stand here any more are the same guest.
// asideFrom is the landing rule of a page, whole: `landingAt` answers where the
// guest would stand, and this steps it aside when a guest already stands there.
// Two tabs of one browser share the stored place and the map's own spawn alike, so
// without it they land on one pixel and one figure is drawn underneath the other:
// present, heard, and not on the map.
//
// The step walks the walker's own ring, one cell at a time, and only a cell a body
// fits in is a candidate, so it can never put a guest in a wall the landing itself
// avoided. One cell is enough: a tile is 32 px and a sprite is drawn around its own
// foot, so a neighbour a cell away is beside the guest rather than on top of it. A
// spawn area with nowhere left to stand answers the place it was given, because a
// guest has to stand somewhere.
function asideFrom(nav: Nav, at: Point, taken: Point[]): Point {
  const near = (one: Point) =>
    Math.abs(cellAt(nav, one.x, one.y).cx - cellAt(nav, at.x, at.y).cx) <= 1 &&
    Math.abs(cellAt(nav, one.x, one.y).cy - cellAt(nav, at.x, at.y).cy) <= 1;
  if (!taken.length || !taken.some(near)) return at;
  const base = cellAt(nav, at.x, at.y);
  for (let ring = 1; ring <= 6; ring++) {
    for (const [dx, dy] of STEPS) {
      const cx = base.cx + dx * ring;
      const cy = base.cy + dy * ring;
      if (!free(nav, cx, cy)) continue;
      const spot = aim(nav, cx, cy);
      const cell = cellAt(nav, spot.x, spot.y);
      if (
        !taken.some(
          (one) =>
            Math.abs(cellAt(nav, one.x, one.y).cx - cell.cx) <= 1 &&
            Math.abs(cellAt(nav, one.x, one.y).cy - cell.cy) <= 1,
        )
      )
        return { x: Math.round(spot.x), y: Math.round(spot.y) };
    }
  }
  return at;
}

// spawnFor is the one call a world makes for a landing: the stored place when the
// map allows it, the spawn or a door's start area otherwise (#254), then a step
// aside for the guests already there.
//
// The step is asked of two things, and it needs both. `taken` is every place this
// page has a frame from, which separates a guest from the guests already drawn.
// `nudge` is the spread a page applies for its OWN peer id, which separates two
// tabs that join at the same instant and therefore have no frames to read: they
// are given different ids by the room, and the id is the only thing about them
// that differs before the first frame arrives. Without it they both land on the
// spawn pixel, and one figure is drawn underneath the other.
export function spawnFor(
  world: { nav: Nav; startPoint(zoneId?: string | null): Point },
  start: string | null | undefined,
  saved: Point | null,
  taken: Iterable<Point>,
  self: unknown,
): Point {
  const nav = world.nav;
  const at = landingAt(nav, world.startPoint(start), saved);
  // A peer id is six random bytes the room minted, and the slot is its first two:
  // two tabs that join at the same instant have no frames to read yet, so the id
  // is the only thing that tells them apart.
  const slot = /^[0-9a-f]{4}/i.test(String(self || ''))
    ? parseInt(String(self).slice(0, 4), 16) % 5
    : 0;
  return asideFrom(nav, at, [...taken, ...nudgeRing(nav, at, slot)]);
}

// nudgeRing is the places a guest's own id reserves around a landing: the first
// `nudge` free cells of the walker's ring, in the same order every page walks it,
// so two pages that are handed different numbers pick different cells without
// having to agree on anything but the ring.
function nudgeRing(nav: Nav, at: Point, nudge: number): Point[] {
  const base = cellAt(nav, at.x, at.y);
  const out: Point[] = [];
  for (let ring = 1; out.length < nudge && ring <= 6; ring++) {
    for (const [dx, dy] of STEPS) {
      if (out.length >= nudge) break;
      const cx = base.cx + dx * ring;
      const cy = base.cy + dy * ring;
      if (free(nav, cx, cy)) out.push({ x: cx * nav.tileW, y: cy * nav.tileH });
    }
  }
  return out;
}

export function landingAt(
  nav: Nav,
  spawn: { x: number; y: number },
  saved: { x: number; y: number } | null,
): { x: number; y: number } {
  if (!saved) return spawn;
  const at = cellAt(nav, saved.x, saved.y);
  if (!free(nav, at.cx, at.cy)) return spawn;
  return { x: saved.x, y: saved.y };
}
