/*
 Zones: the named rectangles of a map, which of them hold a point, and whether
 one of them is full.

 WorkAdventure has two area classes, "zone" and "area", and both are a rectangle
 with a name, an occupancy cap and a bubble radius. A zone here is that, and it
 is where guests talk; a zone that names an exitUrl carries a guest to the room
 the map names, and a zone marked start is where that room lands one. A speaker
 zone is the podium: the guest standing in it is heard by the whole room, which
 is `megaphone.ts`'s rule and the one kind that reaches past the bubble. An
 author property this file does not name is ignored, never guessed at.

 A zone may also name a web page (`openWebsite`): the page is what the panel
 beside the map stands on, and the URL is held to the one allowlist the rest of
 the scripting channel crosses by (`bounds.ts` `navUrl`), so a URL this tree
 will not open is a zone with no page and not a zone that failed.
*/

import { navUrl } from '../state/bounds.js';

// ZONE_CLASS is the one class a map object may carry to become a zone.
export const ZONE_CLASS = 'zone';

// The zone kinds WorkAdventure names, and which of them are a conversation
// room rather than a way through. A meeting room is talk at any distance and a
// silent zone is no talk at all. A start or an exit is not a kind: it is the
// start and exit fields of a zone, so it works with any kind. A desk is
// WorkAdventure's personal area: it is not a talk rule at all (the proximity
// judge knows meeting and silent and treats a desk like any other area), it is
// here because a route pays to cross one (issue #17). A speaker zone is the
// podium, and its rule is not a distance at all: a guest standing in one is
// heard across the map, one way, which is the megaphone of `megaphone.ts`. An
// audience zone is the other half of that pair: a guest standing in one is
// listen-only, it hears the podium from any distance and its own microphone is
// not sent while it stands there. A kind the table does not know is a plain
// area.
export const SPEAKER_KIND = 'speaker';
export const AUDIENCE_KIND = 'audience';
export const ZONE_KINDS = ['meeting', 'silent', 'desk', SPEAKER_KIND, AUDIENCE_KIND] as const;

// speakerZone is the one predicate the megaphone rule reads. It takes the kind
// of a zone and not a word a page sent: the kind comes off the map, through
// `map.ts`, and is checked against ZONE_KINDS above before it survives.
export function speakerZone(zone: { kind: string }): boolean {
  return !!zone && zone.kind === SPEAKER_KIND;
}

// audienceZone is the same question for the other half of a podium: this zone
// is a place whose guests listen and do not speak. The rule that reads it is
// `megaphone.ts` `hearsAudience`; this file only says the word is a kind, so a
// map can not reach either rule with a spelling the table does not carry.
export function audienceZone(zone: { kind: string }): boolean {
  return !!zone && zone.kind === AUDIENCE_KIND;
}

// quietZone is the no-audio area: a place whose guests hear nobody. WorkAdventure
// spells it `silent`, and it is a kind a map may set on a rect. It is one-sided
// on purpose — a quiet corner of an office is somewhere to take a call away from
// the room, not a place that takes the microphone off the guest standing in it.
export function quietZone(zone: { kind: string }): boolean {
  return !!zone && zone.kind === 'silent';
}

// DEFAULT_PROXIMITY is the bubble of a zone that names none: WorkAdventure's
// own conversation bubble.
const DEFAULT_PROXIMITY = 96;

// A rect is axis aligned map pixels. A zone holds a flat list of them, so a
// polygon or an L shape is several rects and nothing downstream sees a polygon.
export type Rect = { x: number; y: number; w: number; h: number };

export type Zone = {
  id: string;
  name: string;
  // The zone kind, or an empty word for a plain area.
  kind: string;
  capacity: number;
  proximity: number;
  rects: Rect[];
  // exit names a room the zone carries a guest to, and start names the zone
  // that room lands a guest on: WorkAdventure's exitUrl and start properties.
  // Both are placed by the map loader and never by the wire.
  exit?: string;
  start?: boolean;
  // page is a web page the zone names (WorkAdventure's `openWebsite`), already
  // read through the one allowlist `bounds.ts` `navUrl` holds a link to, so what
  // is here is canonical and opens; a URL that allowlist refuses is no page and
  // the zone is a plain area. pageTrigger says when the map asked for it: on
  // entering the zone (the default, and the only one this build opens on) or on
  // a press (`openWebsiteTrigger: onaction`), which keeps its URL and opens
  // nothing by itself.
  page?: string;
  pageTrigger?: 'enter' | 'action';
};

// ZONE_ID is the shape of a zone id: it names a hash fragment, so it is checked
// before a map's ids are believed. It is exported because a zone id also crosses
// into a map's script, and the frame is held to this same alphabet rather than
// to a second copy of it that could drift.
export const ZONE_ID = /^[a-z0-9-]{1,32}$/;

// ZONE_ID_MAX is the length ZONE_ID accepts, as a number. The quantifier above is
// a literal because the page builds no regexp from a string, so this is the copy
// a `.slice()` uses and the two are read together.
export const ZONE_ID_MAX = 32;

// ZONE_NAME_MAX is how long a zone's display name may be. It is exported because
// the name crosses into a map's script and the frame cuts it to the same size, so
// a name a map is allowed to write is never dropped after the trip.
export const ZONE_NAME_MAX = 64;

// zoneCleanId makes a legal id out of whatever an author typed.
function zoneCleanId(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, ZONE_ID_MAX);
}

// zoneCleanName keeps the display name printable and short, cut where the frame
// cuts it (zones.ts ZONE_NAME_MAX, which is the frame's size too), so a name is
// never shortened after the trip into a map's script.
function zoneCleanName(raw: string): string {
  return String(raw || '')
    .replace(/[^\p{L}\p{N}\p{P}\p{Zs}]+/gu, ' ')
    .trim()
    .slice(0, ZONE_NAME_MAX);
}

function rectOf(raw: any): Rect | null {
  if (!raw) return null;
  const x = Number(raw.x);
  const y = Number(raw.y);
  const w = Number(raw.w);
  const h = Number(raw.h);
  if (![x, y, w, h].every((n) => Number.isFinite(n))) return null;
  if (w <= 0 || h <= 0) return null;
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

// zoneFromObject accepts one entry of a zone list: the runtime form the
// sidecar carries and the form a Tiled object is converted to at load. It
// answers null for anything it cannot use, so one bad object never empties a
// map.
export function zoneFromObject(raw: any, index: number): Zone | null {
  if (!raw || typeof raw !== 'object') return null;
  const fromName = zoneCleanId(raw.name);
  const id = zoneCleanId(raw.id) || fromName || 'zone-' + index;
  if (!ZONE_ID.test(id)) return null;
  const name = zoneCleanName(raw.name) || id;
  const capacity = Number(raw.capacity);
  const proximity = Number(raw.proximity);
  const kind = String(raw.kind || '');
  // A kind the runtime names survives; any other word is a plain area. The
  // check reads the list directly, never through a lookup by a word, because
  // a word of the code is also a property name an author may choose.
  const call = Array.isArray(raw.rects) ? raw.rects : [raw];
  const rects: Rect[] = [];
  for (const one of call) {
    const rect = rectOf(one);
    if (rect) rects.push(rect);
  }
  if (!rects.length) return null;
  const exit = typeof raw.exit === 'string' ? raw.exit.trim().slice(0, 128) : '';
  // A page is a URL this tree will open, and `navUrl` is the only rule that
  // says which: it matches http and https and refuses the rest by match, so a
  // `{{{ variable }}}` placeholder, a `javascript:` line or a page behind a
  // scheme this build does not have is simply no page. Nothing is logged and
  // nothing is repaired, which is what keeps a map ported from WorkAdventure
  // loading the same way whether its URL was one this tree can show or not.
  const page = navUrl(raw.page);
  // The trigger is a word the map chose: `onaction` means a press opens it, and
  // every other spelling (including none) is the enter this build implements.
  const pageTrigger =
    String(raw.pageTrigger || '').toLowerCase() === 'onaction' ? 'action' : 'enter';
  return {
    id,
    name,
    kind: ZONE_KINDS.indexOf(kind as (typeof ZONE_KINDS)[number]) >= 0 ? kind : '',
    capacity: Number.isFinite(capacity) && capacity > 0 ? Math.floor(capacity) : 0,
    proximity:
      Number.isFinite(proximity) && proximity > 0 ? Math.round(proximity) : DEFAULT_PROXIMITY,
    rects,
    ...(exit ? { exit } : {}),
    ...(raw.start === true ? { start: true } : {}),
    ...(page ? { page, pageTrigger: pageTrigger as 'enter' | 'action' } : {}),
  };
}

// zoneList builds the flat list from a sidecar body or an object layer. Two
// zones with one id is a load error: entering that id would name two places.
export function zoneList(raw: any[]): Zone[] {
  const out: Zone[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const zone = zoneFromObject(raw[i], i);
    if (!zone) continue;
    if (seen.has(zone.id)) throw new Error('duplicate zone id: ' + zone.id);
    seen.add(zone.id);
    out.push(zone);
  }
  return out;
}

// inside answers whether a point is in one rect of a zone, the way the area
// body of WorkAdventure is a rectangle around its object.
export function inside(zone: Zone, x: number, y: number): boolean {
  for (const rect of zone.rects) {
    if (x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h) return true;
  }
  return false;
}

// ZoneGrid is the loader's flat list with the one check that costs anything: a
// point is tested against every zone only when its map cell changed. At a few
// dozen rects an index is more code than it saves.
export class ZoneGrid {
  readonly zones: Zone[];
  private key = Number.NaN;
  private here: Zone[] = [];

  constructor(zones: Zone[]) {
    this.zones = zones;
  }

  // at answers every zone holding the point. The cached answer is only reused
  // for the same map cell, so a zone edge inside one 32 px cell still updates
  // at walking speed.
  at(x: number, y: number, cell = 32): Zone[] {
    const key = Math.floor(x / cell) * 65536 + Math.floor(y / cell);
    if (key === this.key) return this.here;
    this.key = key;
    const found: Zone[] = [];
    for (const zone of this.zones) if (inside(zone, x, y)) found.push(zone);
    this.here = found;
    return found;
  }

  byId(id: string): Zone | null {
    for (const zone of this.zones) if (zone.id === id) return zone;
    return null;
  }
}

// ZoneWatch turns the cached hit test into enter and leave events: it keeps the
// ids of the last call, so walking over a boundary says which zones were left
// and which were entered once per change, never once per frame.
export class ZoneWatch {
  private inside = new Set<string>();
  private grid: ZoneGrid;

  constructor(grid: ZoneGrid) {
    this.grid = grid;
  }

  // update returns the zones entered and left since the last call.
  update(x: number, y: number, cell = 32): { enter: Zone[]; leave: Zone[] } {
    const now = this.grid.at(x, y, cell);
    const next = new Set<string>();
    for (const zone of now) next.add(zone.id);
    const enter: Zone[] = [];
    const leave: Zone[] = [];
    for (const zone of now) if (!this.inside.has(zone.id)) enter.push(zone);
    for (const id of this.inside) {
      if (next.has(id)) continue;
      const zone = this.grid.byId(id);
      if (zone) leave.push(zone);
    }
    this.inside = next;
    return { enter, leave };
  }

  ids(): string[] {
    return [...this.inside];
  }

  reset() {
    this.inside = new Set();
  }
}
