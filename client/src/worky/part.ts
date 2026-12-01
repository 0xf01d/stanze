/*
 The parts of one room, the two kinds of door, and the few decisions every page has
 to make the same way.

 A room is a call with one conversation in it. A part is one of the maps that
 conversation is held on: `office` and `conference` are two parts of one room, and a
 `part:` door moves the guest from one to the other without leaving the call. The
 room id is the room's and never the map's, so the socket, the pairs, the role
 claim, the chat log and every media track are the same before and after a part
 move. What changes is the map and everything drawn from it.

 A door has two kinds, and the spelling is what tells them apart. `part:<map>`
 keeps the call and changes the map under the guest. The WorkAdventure spelling of
 a map (`conference.tmj#from-office`, a full address, a `#r=<room>` page link)
 names a **room**: the guest leaves this call and joins that one, landing on the
 start area the fragment names. That is the room the map is the map of, and it is
 the move every ported map expects. A map script may name a part and never a room
 (`WA.room.load`, `WA.nav.goToRoom`): a room name in a script is a counted refusal,
 because only a person's step through a door changes the room.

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
// read before the WorkAdventure spellings, which name a room another way
// ('conference.tmj#from-office', a full address): a `part:` door keeps the guest
// in the call it is in, and the WorkAdventure spellings names the room the guest
// joins, as they always did.
const PART_PREFIX = 'part:';

// MAP_IN_LINK is the last path segment of a WorkAdventure exitUrl that names a
// map: a stem, a map suffix and nothing else. The start area of the door is the
// fragment, and it is read apart from the segment, so neither pattern has to be
// nested. A link that names a page ('/rooms') or a world ('/_/global/...') has no
// map in it and is no map door.
const MAP_IN_LINK = /([A-Za-z0-9_-]{1,64})\.(?:tmj|json)$/i;

// ROOM_RE is the shape of a room id, respelled here rather than imported so this
// file stays a set of pure decisions with no page behind it (`config.ts` reads a
// page's storage on import). It is the same expression the client holds a room
// id to, and a door that names a room must not be looser than the join is.
const ROOM_RE = /^[a-z0-9._-]{1,64}$/;

// Place is the map this page joined on, which is what a frame with no part field
// stands on: it is the `base` `acrossWord` needs and `samePlace` is written to take
// as a plain string. It is a piece of this page's own state, so a page passes it in
// rather than the word travelling bare through the UI as it used to.
export type Place = { here: string };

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
// this room, another room, or nothing this page can walk to. `why` is the
// sentence a door with nothing to do hands to the note printer, and it is empty
// for the two kinds that do move a guest. `start` is the start area the door
// named, and both kinds carry it: a guest carried to another room lands in the
// doorway that led there, not on the map's own spawn.
export type DoorTarget =
  | { kind: 'part'; part: string; start: string }
  | { kind: 'room'; room: string; start: string }
  | { kind: 'none'; why: string };

// doorTarget classifies one exitUrl. Two kinds of destination, and the spelling
// is what tells them apart:
//
// - `part:<name>` with an optional `#<start zone>` is a map of **this** room: the
//   guest stays in the call and only the map under its feet changes. It is the
//   one spelling this tree writes and the only one read as a part.
// - the WorkAdventure spelling of a map ('conference.tmj#from-office', the same
//   map as a full address, or a `#r=<room>` page link) names a **room**: the
//   guest joins that room, as every ported map has always expected. The room is
//   the map's stem, which is the name `roomOfExit` used to read.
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
    // `explicit` is the `part:` spelling. A `.tmj` map door resolves to a part
    // too, but only this spelling may be asked for by a script: a map door is a
    // person walking, and a script that took one would tear down its own map.
    return { kind: 'part', part, start, explicit: true };
  }
  // WorkAdventure names a room three ways: a map beside this one, a page of this
  // site, and a full address. A fragment carrying r= wins; otherwise the last
  // path segment is the room. That is `roomOfExit`'s rule, kept here so the door
  // has one classifier and this file has no `location` to ask.
  const named = roomOf(linkPath(text));
  if (!named) return { kind: 'none', why: 'names no room this page can walk to: ' + text };
  if (named.map) {
    // A map file names a part of this room. The guest stays: same socket, same
    // pairs, same call, and only the map under its feet is swapped.
    if (named.start && !START_RE.test(named.start)) {
      return { kind: 'none', why: 'a map door names a start zone or nothing: ' + text };
    }
    return { kind: 'part', part: named.map, start: named.start, explicit: false };
  }
  const { room, start } = named;
  // A `.` is a room's to have (`my.room`), and a name that is only dots is a path.
  if (!ROOM_RE.test(room) || !/[a-z0-9_-]/.test(room)) {
    return { kind: 'none', why: 'names no room this page can walk to: ' + text };
  }
  if (start && !START_RE.test(start)) {
    return { kind: 'none', why: 'a map door names a start zone or nothing: ' + text };
  }
  return { kind: 'room', room, start };
}

// roomOf reads a link's path and fragment as the room it names and the start area
// it lands on, or null. A path's last segment is the room only when it is a map
// file (a page or a world names no room of this kind), with the suffix taken off
// so a map file and the room it draws read as one name; a `#r=` fragment names
// the room on its own, as a page link always did, and then there is no start
// area to honour. A door left as its own text answers null: it is not a link.
function roomOf(path: string): { room: string; map?: string; start: string } | null {
  if (!path) return null;
  const hash = path.indexOf('#');
  const before = hash < 0 ? path : path.slice(0, hash);
  const start = hash < 0 ? '' : path.slice(hash + 1);
  const named = /(?:^|[#&])r=([^&\s]+)/.exec(hash < 0 ? '' : path.slice(hash));
  if (named) {
    try {
      return { room: decodeURIComponent(named[1]).toLowerCase(), start: '' };
    } catch {
      return null;
    }
  }
  const seg = before.split('/').filter(Boolean).pop() || '';
  if (!MAP_IN_LINK.test(seg)) return null;
  // A map file is a MAP OF THIS ROOM, not a room of its own.
  //
  // This used to return the file's stem as a room name, so a door spelled
  // `conference.tmj#from-office` — the form every ported map carries, and the
  // form this tree's own maps carry — joined the room "conference": the hash and
  // `state.room` were rewritten and the guest was carried into a different call.
  // A room is a conversation; a map is a place inside it. Only a `#r=` link
  // names a room, and only a person following one changes the room.
  return { room: '', map: seg.replace(/\.(tmj|json)$/i, '').toLowerCase(), start };
}

// linkPath is the path and fragment of a door's spelling, without a query: a
// full address contributes its path and hash, and a relative one is read as it
// stands. A scheme the page can not resolve is no door at all.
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
// took. A caller with no map in front (a room whose map failed, a guest between
// maps) passes nothing and only the door's own bounce is refused.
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
  here: unknown = '',
  from = '',
): { move: boolean; part: string; why: string } {
  const part = partName(next);
  if (!part) return { move: false, part: '', why: 'not a part of this room: ' + String(next) };
  const at = mapStem(here);
  if (at && part === at) {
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
// while it stands where this page does, and the map it is on otherwise. It is the
// honest answer to "where is that guest" when the answer is a different map, and it
// is a word and not a place, so the row can never be read as a position.
//
// `mine` is this page's map and `place.here` is the map this call joined on, so the
// comparison is the one the drawing makes: a guest that named no part stands on the
// room's own map, and this page is somewhere else only after a part move. The word
// is the map's stem, which is the word the user list and the rail both print.
//
// A null is a peer with no frame this page can read — one that has not sent its
// first yet, or one whose frame named a map this tree does not know — and it says
// nothing: a guest that has just joined is not a guest on another map, and a list
// that guessed would label every joining guest as away until its first frame.
// `samePlace` draws nothing for the same null, so the row and the map agree.
export function acrossWord(mine: string, theirs: string | null, place: Place): string {
  if (theirs === null) return '';
  return samePlace(mine, theirs, place && place.here)
    ? ''
    : 'in ' + (theirs || partName(place && place.here) || 'another room');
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
function asideFrom(nav: Nav, at: Point, taken: Point[], allow?: (p: Point) => boolean): Point {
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
      // A place a guest may be put is not only a place a body fits: a door is
      // not a landing, or the first tick fires it and the guest is carried off
      // this map without having walked anywhere.
      if (allow && !allow(spot)) continue;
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
  world: {
    nav: Nav;
    startPoint(zoneId?: string | null): Point;
    // A landing a guest must never be nudged onto: an exit. Optional because a
    // map with no doors has none, and a world built by a test may not offer it.
    entered?: (x: number, y: number) => boolean;
  },
  start: string | null | undefined,
  saved: Point | null,
  taken: Iterable<Point>,
  self: unknown,
): Point {
  const nav = world.nav;
  const at = landingAt(nav, world.startPoint(start), saved);
  // A door is not a place to stand, so a landing is never moved onto one.
  //
  // This is not cosmetic: the office map's spawn is the cell beside
  // `to-conference`, and `nudgeRing` walks south, east, north, west — so the
  // slots that step WEST put the guest inside the door zone. The first tick then
  // enters the zone and the door fires, and the guest is dropped on the
  // conference map without ever having walked: the map changed under it for no
  // reason it could see. Which slot did it depended on the first two bytes of
  // the peer id, so roughly one join in three teleported.
  const entered = world.entered || (() => false);
  const doorFree = (p: Point) => !entered(p.x, p.y);
  // A peer id is six random bytes the room minted, and the slot is its first two:
  // two tabs that join at the same instant have no frames to read yet, so the id
  // is the only thing that tells them apart.
  const slot = /^[0-9a-f]{4}/i.test(String(self || ''))
    ? parseInt(String(self).slice(0, 4), 16) % 5
    : 0;
  const nudge = nudgeRing(nav, at, slot, doorFree);
  const landed = asideFrom(nav, at, [...taken, ...nudge], doorFree);
  // `asideFrom` is free to answer a taken-adjacent cell; it must not answer a
  // door either, and neither may the spawn itself when every slot is a door.
  return doorFree(landed) ? landed : at;
}

// nudgeRing is the places a guest's own id reserves around a landing: the first
// `nudge` free cells of the walker's ring, in the same order every page walks it,
// so two pages that are handed different numbers pick different cells without
// having to agree on anything but the ring.
function nudgeRing(nav: Nav, at: Point, nudge: number, allow?: (p: Point) => boolean): Point[] {
  const base = cellAt(nav, at.x, at.y);
  const out: Point[] = [];
  for (let ring = 1; out.length < nudge && ring <= 6; ring++) {
    for (const [dx, dy] of STEPS) {
      if (out.length >= nudge) break;
      const cx = base.cx + dx * ring;
      const cy = base.cy + dy * ring;
      if (!free(nav, cx, cy)) continue;
      const spot = { x: cx * nav.tileW, y: cy * nav.tileH };
      // A reserved slot is a place a guest may be put, and a door is not one.
      if (allow && !allow(spot)) continue;
      out.push(spot);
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
