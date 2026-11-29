/*
 What a browser keeps between loads: name, room, devices, volume,
 quality, camera look, each room's own chat log, and the place a guest stands
 on each map of each room.
*/

// The cell a place is in: `path.ts`'s, because a place is judged against the map's
// own grid and a second spelling of "which cell" is a second answer to a question
// the walk itself asks.
import { cellAt } from './path.js';
import type { Nav } from './path.js';

// ---------------------------------------------------------------- preferences
// Small strings under a rooms. prefix: name, room, devices, denoise, and
// each peer's volume under its key fingerprint. A storage that throws keeps nothing.
export function store(key, value) {
  if (!window.localStorage) return;
  try {
    localStorage.setItem('rooms.' + key, String(value));
  } catch {
    /* private mode */
  }
}

export function load(key) {
  if (!window.localStorage) return '';
  try {
    return localStorage.getItem('rooms.' + key) || '';
  } catch {
    return '';
  }
}

// has answers whether this browser ever stored a value under `key`, which is not
// the same question as what the value is: a stored `0` and a key that was never
// written both read as falsy through `load`, and a guest who picked the first
// sheet of a list is a guest who picked. The read is written this way because the
// avatar roll asks it: a sheet is rolled only for a browser that never chose.
export function has(key) {
  if (!window.localStorage) return false;
  try {
    return localStorage.getItem('rooms.' + key) !== null;
  } catch {
    return false;
  }
}

// drop removes one stored value. It is the write that makes a clear a clear: a
// value that is only forgotten in the page comes back on the next load.
export function drop(key) {
  if (!window.localStorage) return;
  try {
    localStorage.removeItem('rooms.' + key);
  } catch {
    /* private mode, or a storage that has gone away */
  }
}

// keys lists the stored keys that start with `prefix`, without the rooms. prefix
// and without the query, so a caller that keeps one entry per room can count and
// bound them. A storage that throws is an empty list.
export function keys(prefix) {
  if (!window.localStorage) return [];
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (key.startsWith('rooms.' + prefix)) out.push(key.slice('rooms.'.length));
    }
  } catch {
    return [];
  }
  return out;
}

// --------------------------------------------------------------- the place
// Where a guest stands is kept here, under `rooms.place.<room>.<part>`: one
// place per room and per map of it, because a part is a different map with its
// own coordinates and a place saved on one means nothing on the other.
//
// A place is this browser's own, like the follow target and the walk keys: it is
// read back into a walker and never into a frame. `worldEnter` reads it, the world
// tick writes it while the guest stands somewhere, and `worldLeave` clears the
// room it happened in. The two strings are a room id and a map stem, both already
// matched by their own rules upstream, but the key is checked again here: a key is
// a place in a store, and a store is not where a rule is enforced.
const PLACE_PREFIX = 'place.';

// placeKey is the one spelling of a stored place: the room, the map of that
// room, and nothing else. It answers an empty string for anything that could not
// be one of the two names, so a caller that forgot a test writes nowhere.
export function placeKey(room: unknown, part: unknown): string {
  const id = typeof room === 'string' ? room : '';
  const stem = typeof part === 'string' ? part : '';
  if (!id || !stem) return '';
  if (!/^[a-z0-9._-]{1,64}$/.test(id) || !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(stem)) return '';
  return PLACE_PREFIX + id + '.' + stem;
}

// placeLimit is the largest pixel a stored place may name: the bound a position
// frame carries (bounds.ts PLAYER_POS_MAX), because a place is a position this
// browser will hand a walker.
const PLACE_MAX = 65535;

// placeOf parses what `store` was handed: two whole, non-negative pixel
// coordinates, or null. It never repairs a field: a torn or hostile value reads as
// no place at all, and the guest lands where the map says, which is the same place
// a browser that has never been here lands.
export function placeOf(raw: unknown): { x: number; y: number } | null {
  const text = typeof raw === 'string' ? raw : '';
  const at = text.indexOf(',');
  if (at <= 0) return null;
  const x = Number(text.slice(0, at));
  const y = Number(text.slice(at + 1));
  if (!placeCell(x, y)) return null;
  return { x, y };
}

// placeCell is the one bound a stored place obeys, in both directions: a whole,
// non-negative pixel inside PLACE_MAX.
function placeCell(x: unknown, y: unknown): boolean {
  return (
    Number.isInteger(x) && Number.isInteger(y) && (x as number) >= 0 && (y as number) >= 0 &&
    (x as number) <= PLACE_MAX && (y as number) <= PLACE_MAX
  );
}

// placeText is the other half: the one string `placeOf` reads back.
export function placeText(x: unknown, y: unknown): string {
  const px = Math.round(Number(x));
  const py = Math.round(Number(y));
  if (!placeCell(px, py)) return '';
  return px + ',' + py;
}

// placeSave writes the place a guest stands at in one room of one map. A place
// that is not a whole, in-range pixel pair writes nothing rather than a value the
// next load would have to throw away.
export function placeSave(room: unknown, part: unknown, x: unknown, y: unknown) {
  const key = placeKey(room, part);
  const text = placeText(x, y);
  if (!key || !text) return;
  store(key, text);
}

// placeRead answers the place stored for one room of one map, or null for a room
// and map this browser has no place in.
export function placeRead(room: unknown, part: unknown): { x: number; y: number } | null {
  const key = placeKey(room, part);
  if (!key || !has(key)) return null;
  return placeOf(load(key));
}

// placeDrop forgets the place of one room on one map: a guest that walked out of
// that map is not standing on it any more, and a guest that left the room on
// purpose is not owed a place in it.
export function placeDrop(room: unknown, part: unknown) {
  const key = placeKey(room, part);
  if (key) drop(key);
}

// placeDropRoom forgets every place stored for one room, on every map of it. It is
// the write `leave()` makes: a place kept for a room the guest walked out of is a
// place kept for a stranger's room id they once typed.
export function placeDropRoom(room: unknown) {
  const id = typeof room === 'string' ? room : '';
  if (!id) return;
  for (const key of keys(PLACE_PREFIX + id + '.'))
    placeDrop(id, key.slice(PLACE_PREFIX.length + id.length + 1));
}

// PlaceKeeper is the writer of one page's place: the room, map and cell it last
// wrote, and the two calls the landing and the world tick make. It is an object and
// not module state so a caller holds the only copy.
export type PlaceKeeper = {
  save(room: unknown, part: unknown, nav: Nav | null, x: number, y: number): void;
  seed(room: unknown, part: unknown, x: number, y: number): void;
};

// placeKeeper is the one writer of the stored place. A save is compared by cell and
// not by pixel: a walk is 30 frames a second, and the place a reload needs is the
// cell the guest stands in, so a guest that crosses a tile writes once and a guest
// that stands still writes nothing at all. `seed` is the write a fresh map owes, and
// it forgets the last one first: a page that lands a guest owns the place it landed
// on, whether that is the spawn, the saved place or the fallback from a wall drawn
// over it, and the map under its feet is a new one either way.
export function placeKeeper(): PlaceKeeper {
  let key = '';
  let cx = Number.NaN;
  let cy = Number.NaN;
  return {
    save(room, part, nav, x, y) {
      if (!nav) return;
      const at = cellAt(nav, x, y);
      const next = placeKey(room, part);
      if (!next) return;
      if (next === key && at.cx === cx && at.cy === cy) return;
      key = next;
      cx = at.cx;
      cy = at.cy;
      placeSave(room, part, x, y);
    },
    seed(room, part, x, y) {
      key = '';
      cx = Number.NaN;
      cy = Number.NaN;
      placeSave(room, part, x, y);
    },
  };
}
