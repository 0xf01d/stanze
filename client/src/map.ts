/*
 The map: a Tiled file read into the world the page walks on - its tilesets and
 layers, its collision grid, its zones, the spawn of a guest and the script URL
 a map's properties name.

 It reads a map and answers a `World`. It knows nothing of the canvas that draws
 one, of the walker that walks one or of the camera over it: a loader is nearly
 a pure function over JSON, which is also the part that could one day run off
 the thread. `world.ts` walks and draws what this module loads.
*/

import { ROOM_RE } from './config.js';
import { clamp } from './util.js';
import { ROOM_GID_MAX } from './bounds.js';
import { mapStem, partMapPath } from './part.js';
// The zone list and its point lookup are read through the namespace as well as
// by name: the annotation of `zoneGrid` is the import type, so the rest of the
// file names no value of zones.ts.
import * as zonesMod from './zones.js';
import { inside, Zone, ZONE_CLASS, zoneList } from './zones.js';
import { buildNav, Nav, TILE_DESK, TILE_EXIT, TILE_MEETING, TILE_WALKABLE } from './path.js';

// The geometry of the shipped art: the sheet on disk wins over any report
// written about it. A cell is 32 px, and the sheet's rows and columns are fixed
// by the art itself rather than by a table somewhere else.
export const TILE = 32;

// The hit box of an avatar: its lower half, so a head overlaps the wall behind
// it and a wall stops a footstep at the foot, not at the scalp.
const BODY_W = 20;
const BODY_H = 16;
const BODY_BASE = 2;

// AIM_FOOT is how far below a cell's middle the foot line sits on a route
// waypoint. The body above the foot is BODY_H + BODY_BASE = 18 px and 20 px
// wide, so the foot line of a cell's middle puts the top corners one pixel into
// the row above and makes a free cell read as blocked; four pixels above the
// cell's bottom keeps the whole box inside the one tile, which is the margin
// WorkAdventure fits a path's end point with (`fitBodyWithinTile`).
const AIM_FOOT = 4;

// An animated tile plays on the delay its tileset gives it. WorkAdventure
// refreshes on the same delay and clamps it to at least 16 ms with a fallback
// of 100 ms (docs/WA_PORT_NOTES.md §7), so a map can not ask the paint loop for
// a frame every millisecond and a missing duration is a slow blink and not a
// stall.
const ANIM_MIN_MS = 16;
const ANIM_FALLBACK_MS = 100;

// One prerendered canvas of the map and the scroll factor it is copied at. A
// layer with no parallax property lands in the canvas with factor 1, which is
// every layer of a map that names none.
export type Paint = {
  canvas: HTMLCanvasElement;
  // sx and sy are the screen offset of one map pixel of this canvas, so 1 is the
  // map's own speed and 0 is a backdrop that never moves.
  sx: number;
  sy: number;
};

export type World = {
  room: string;
  // map is the file that was actually loaded, resolved: the room's own map, the
  // default office of a room that ships none, or the part a door named. `room`
  // stays the room id, which is what every table keyed by a room reads; `map` is
  // the geometry, and its stem is the part identity two pages compare.
  map: string;
  widthPx: number;
  heightPx: number;
  // tiles is the map in paint order, one canvas per distinct scroll factor: a
  // layer with no parallaxx/y is factor 1 and shares the first canvas, so a map
  // that names none is one canvas and costs what it always did.
  tiles: Paint[];
  collision(x: number, y: number): boolean;
  zones: Zone[];
  zoneAt(x: number, y: number): Zone[];
  startPoint(zoneId?: string | null): { x: number; y: number };
  images: Map<string, HTMLImageElement>;
  // above is the overhead paint of the map, cut into one band per map row: a
  // guest is drawn between the band of the row it stands in and the band
  // below it. A map with no overhead layer holds null and costs nothing.
  above: Above | null;
  // anim is the tile animation of the map, already painted on its first frame.
  // A map whose tilesets carry no animation holds null and costs nothing.
  anim: Anim | null;
  // script is the URL a map's `script` property names, resolved against the
  // map's own folder the way its tilesets are. A map with no script holds an
  // empty string and the page runs nothing.
  script: string;
  // nav is the grid a click to walk is planned on: which cells a body fits in,
  // and what kind of ground each one is. It is built here, beside the collision
  // grid and out of the same layer data, so a route can never disagree with the
  // wall that stops a footstep.
  nav: Nav;
  // cols and rows are the map in cells, the grid a script's `setTiles` coords are
  // in; a cell at or past one is outside the map.
  cols: number;
  rows: number;
  // repaint draws an already-checked list of cells on the canvas of the layer
  // they name, and answers how many it drew (a gid this map has no picture for
  // is not drawn and not counted, and a layer the map does not have answers 0).
  // `''` is the map's own floor, the canvas of scroll factor 1. It is a draw and
  // nothing else: no collision changes, no zone moves and no guest is touched,
  // and a cell of the same canvas under the new one is covered rather than
  // cleared, because the layers of one scroll factor share a canvas and
  // clearing would punch the floor out from under the tile that was replaced.
  repaint(layer: string, cells: { x: number; y: number; gid: number }[]): number;
};

// Above is the overhead paint, cut into one band per map row. A guest is drawn
// before every band its sprite reaches into and after every band below it, so
// a plant covers the guest behind it and nothing of the guest is left painted
// over a leaf. A band goes between two guests only when neither reaches into
// it.
export type Above = {
  rows: HTMLCanvasElement;
  band: number;
  heightPx: number;
  // sx and sy are the scroll factor of the overhead paint itself, which is the
  // factor of the widest of its layers: a map that puts a factor on an above
  // layer would otherwise drift it against the floor it stands on.
  sx: number;
  sy: number;
  // row is the index of the band that holds a foot line.
  row(x: number, y: number): number;
  // cover is the index of the band that holds the last pixel a guest draws,
  // halo included: the guest goes down after every band up to and including it,
  // so nothing of the guest is left painted over a leaf of the row it stands
  // in. A guest never reaches below that band, so cover is never below the last
  // band of the map.
  cover(x: number, y: number, h: number, halo: number): number;
};

// OVERHEAD names a layer that is drawn over a guest: WorkAdventure's own
// convention is a group or a layer whose name says above or overhead, or a
// layer whose property above says true. A map that names none of them draws
// every guest on top, as before.
export function isOverhead(layer: any): boolean {
  if (!layer || (layer.type !== 'tilelayer' && layer.type !== 'group')) return false;
  const props = Array.isArray(layer.properties) ? layer.properties : [];
  if (props.some((p: any) => p && p.name === 'above' && (p.value === true || p.value === 'true')))
    return true;
  return /above|overhead/i.test(String(layer.name || ''));
}

// FLOOR_LAYER is WorkAdventure's other spelling of the same split, and the one
// a map ported from its editor carries: an object layer of that name marks the
// row of the map where the floor ends. Every tile layer before it is walked on,
// every tile layer after it is drawn over the guests. A map that names none of
// them keeps the name rule above.
const FLOOR_LAYER = /^floorlayer$/i;

function isFloorLayer(layer: any): boolean {
  return !!layer && layer.type === 'objectgroup' && FLOOR_LAYER.test(String(layer.name || ''));
}

// scrollOf is the scroll factor of one layer, WorkAdventure's setScrollFactor:
// parallaxx and parallaxy, a factor per axis, 1 being the map's own speed and 0
// a backdrop that never moves. A factor that is not a finite number in 0..4 is
// read as 1, because a typo in a map must not make a layer vanish off the edge
// of the window with no error.
function scrollOf(layer: any): { sx: number; sy: number } {
  const one = (raw: any): number => {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 4) return 1;
    return n;
  };
  return {
    sx: layer && layer.parallaxx !== undefined ? one(layer.parallaxx) : 1,
    sy: layer && layer.parallaxy !== undefined ? one(layer.parallaxy) : 1,
  };
}

// animTable reads the animation of every tile of a tileset: Tiled writes it as
// tiles[].animation, a list of {tileid, duration} inside the same tileset, so
// the tile id is relative to the sheet's own firstgid and one table per sheet
// serves every gid the map can name. A frame naming a tile the sheet does not
// hold, or one with no duration, breaks the chain: a half-read cycle would
// show a still frame of a list that looked whole.
function animTable(raw: any): Map<number, { tileid: number; duration: number }[]> {
  const out = new Map<number, { tileid: number; duration: number }[]>();
  const tiles = Array.isArray(raw && raw.tiles) ? raw.tiles : [];
  for (const tile of tiles) {
    if (!tile || !Array.isArray(tile.animation)) continue;
    const id = Math.floor(Number(tile.id));
    if (!Number.isSafeInteger(id) || id < 0) continue;
    const frames: { tileid: number; duration: number }[] = [];
    for (const one of tile.animation) {
      if (!one || typeof one !== 'object') continue;
      const tileid = Math.floor(Number(one.tileid));
      const ms = Number(one.duration);
      if (!Number.isSafeInteger(tileid) || tileid < 0) continue;
      frames.push({
        tileid,
        duration: Number.isFinite(ms) && ms > 0 ? Math.max(ANIM_MIN_MS, ms) : ANIM_FALLBACK_MS,
      });
    }
    if (frames.length > 1) out.set(id, frames);
  }
  return out;
}

// AnimOp is one paint of one cell: the rectangle of a sheet it copies, the alpha
// it copies it at, and, when the gid animates, the cycle of rectangles the cell
// moves through. A cell that changes is repaired by clearing it and replaying
// every op of its stack in paint order, so the floor under an animated tile is
// not punched out of the map.
type AnimOp = {
  image: HTMLImageElement;
  sx: number;
  sy: number;
  w: number;
  h: number;
  alpha: number;
  frames?: { sx: number; sy: number }[];
  // runs is the end of each frame in ms; its last entry is the cycle length.
  runs?: number[];
};

// AnimCell is one map cell that changes: where it is, on which canvas, and the
// stack of paints that made it, in map order.
type AnimCell = {
  ctx: CanvasRenderingContext2D;
  x: number;
  y: number;
  ops: AnimOp[];
};

// Anim is the clock of a map's tile animation. The loader has already painted
// the first frame of every animated cell and kept the stack that made it; the
// view asks this once a frame and a cell is repaired only when its frame moved.
export type Anim = {
  // cells is how many cells of the map animate, which is what a browser test
  // reads to prove the tileset's frames were found at all.
  cells: number;
  // tick advances the clock to a time in ms and repairs every cell whose frame
  // moved. True means the map changed and the window on screen is stale.
  tick(time: number): boolean;
};

type TileSet = {
  firstgid: number;
  columns: number;
  tileWidth: number;
  tileHeight: number;
  margin: number;
  spacing: number;
  image: HTMLImageElement;
  // tiles is how many tiles the sheet holds; a gid past it has no picture.
  tiles: number;
  // anim is the frame list of a tile that carries one, keyed by the tile's id
  // inside this sheet (never by gid): the same sheet under a second firstgid
  // would otherwise need the table twice. A tile with no list never animates.
  anim: Map<number, { tileid: number; duration: number }[]>;
};

// ---------------------------------------------------------------- loading
export function loadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => (signal && signal.aborted ? reject(new Error('aborted')) : resolve(image));
    image.onerror = () => reject(new Error('image failed: ' + src));
    image.src = src;
  });
}

// loadJSON reads one JSON file. optional says a miss is an answer and not a
// fault.
async function loadJSON(src: string, signal?: AbortSignal, optional = false): Promise<any> {
  let res: Response;
  try {
    res = await fetch(src, { signal, credentials: 'same-origin' });
  } catch {
    if (optional) return null;
    throw new Error('fetch failed: ' + src);
  }
  if (!res.ok) {
    if (optional && res.status === 404) return null;
    throw new Error(res.status + ': ' + src);
  }
  return res.json();
}

// gidOf is the tile id of one map cell: the flip bits live in the top three
// bits and are not part of the tileset index.
function gidOf(cell: number): number {
  return cell & 0x1fffffff;
}

// tileCount is how many tiles a tileset holds. Tiled states it; a sheet that does
// not is counted off its own picture and its own tile size. A sheet with neither
// answers 0, which means "no end known" and is read as no limit by `blit` — the
// one place that would otherwise draw past the picture.
function tileCount(raw: any, pic: HTMLImageElement, tw: number, th: number): number {
  const stated = Math.floor(Number(raw.tilecount));
  if (Number.isSafeInteger(stated) && stated > 0) return stated;
  const gap = Math.max(0, Math.floor(Number(raw.spacing)) || 0);
  const cw = Math.max(1, Math.floor(Number(raw.tilewidth)) || tw) + gap;
  const ch = Math.max(1, Math.floor(Number(raw.tileheight)) || th) + gap;
  const w = Number(pic.naturalWidth || pic.width) || 0;
  const h = Number(pic.naturalHeight || pic.height) || 0;
  if (!w || !h) return 0;
  const cols = Math.max(1, Math.floor(Number(raw.columns)) || 1);
  return Math.min(Math.floor((w + gap) / cw), cols) * Math.floor((h + gap) / ch);
}

// isWallLayer names the layers that collide: the README of the assets says
// which one is the walls layer. It decides what stops a body, never what is
// drawn: a wall layer is painted with every other layer, in map order, over
// the floor it stands on. Drawing it into a canvas of its own painted the
// walls nowhere, so a surrounded floor showed through as a gap.
function isWallLayer(layer: any): boolean {
  return (
    layer && layer.type === 'tilelayer' && /wall|collide|block/i.test(String(layer.name || ''))
  );
}

// walkLayers flattens the layer tree in the order the map wrote it: a group
// recurses in place, so its layers keep the row they were drawn in. split is
// the index of the first tile layer that comes after a floorLayer object layer,
// or -1 when the map names none, which is WorkAdventure's own behind/above line
// (docs/WA_PORT_NOTES.md §7).
function walkLayers(list: any[], tiles: any[], objects: any[], at = { split: -1 }): number {
  for (const layer of list || []) {
    if (!layer) continue;
    if (layer.type === 'group' && Array.isArray(layer.layers)) {
      walkLayers(layer.layers, tiles, objects, at);
      continue;
    }
    if (layer.type === 'tilelayer' && (Array.isArray(layer.data) || typeof layer.data === 'string'))
      tiles.push(layer);
    if (layer.type === 'objectgroup' && Array.isArray(layer.objects)) {
      objects.push(layer);
      // The first floorLayer wins: a second one has no row of its own to name.
      if (at.split < 0 && isFloorLayer(layer)) at.split = tiles.length;
    }
  }
  return at.split;
}

// layerData is the gid array of one tile layer. Tiled saves a layer as a list
// of gids or, which is its default, as base64 of gzip, zlib or raw bytes; both
// forms are read, and a layer whose bytes do not open is empty rather than a
// failed join.
async function layerData(layer: any): Promise<number[]> {
  if (Array.isArray(layer.data)) return layer.data;
  const raw = typeof layer.data === 'string' ? layer.data : '';
  const enc = String(layer.encoding || 'base64');
  const comp = String(layer.compression || '');
  if (!raw || enc !== 'base64') return [];
  let plain: Uint8Array;
  try {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    plain = comp ? await inflate(bytes, comp) : bytes;
  } catch {
    return [];
  }
  const out: number[] = [];
  for (let i = 0; i + 3 < plain.length; i += 4) {
    out.push((plain[i] | (plain[i + 1] << 8) | (plain[i + 2] << 16) | (plain[i + 3] << 24)) >>> 0);
  }
  return out;
}

// inflate opens the bytes of a compressed layer with the browser's own
// decompressor. An unknown compression throws, and the layer reads empty.
async function inflate(bytes: Uint8Array, comp: string): Promise<Uint8Array> {
  if (comp !== 'gzip' && comp !== 'zlib') throw new Error('compression ' + comp);
  const DS = (globalThis as any).DecompressionStream;
  if (!DS) throw new Error('no decompressor');
  const stream = new Blob([bytes as any])
    .stream()
    .pipeThrough(new DS(comp === 'gzip' ? 'gzip' : 'deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// polygonRects rasterises a Tiled polygon into axis aligned rows of one tile
// height. It runs once per load.
function polygonRects(obj: any, points: any[]): { x: number; y: number; w: number; h: number }[] {
  const xs = points.map((p) => Number(p.x)).filter(Number.isFinite);
  const ys = points.map((p) => Number(p.y)).filter(Number.isFinite);
  if (!xs.length || !ys.length) return [];
  const ox = Number(obj.x) || 0;
  const oy = Number(obj.y) || 0;
  const y0 = Math.floor(Math.min(...ys) + oy);
  const y1 = Math.ceil(Math.max(...ys) + oy);
  const rects: { x: number; y: number; w: number; h: number }[] = [];
  for (let y = y0; y < y1; y += TILE) {
    const h = Math.min(TILE, y1 - y);
    const mid = y + h / 2;
    const hits: number[] = [];
    for (let i = 0; i < points.length; i++) {
      const a = points[i];
      const b = points[(i + 1) % points.length];
      const ya = Number(a.y) + oy;
      const yb = Number(b.y) + oy;
      if (ya === yb) continue;
      if ((mid >= ya && mid < yb) || (mid >= yb && mid < ya)) {
        const xa = Number(a.x) + ox;
        const xb = Number(b.x) + ox;
        hits.push(xa + ((mid - ya) / (yb - ya)) * (xb - xa));
      }
    }
    hits.sort((p, q) => p - q);
    for (let i = 0; i + 1 < hits.length; i += 2) {
      const x = Math.round(hits[i]);
      const w = Math.round(hits[i + 1]) - x;
      if (w > 0) rects.push({ x, y, w, h });
    }
  }
  return rects;
}

// ellipseRects rasterises a Tiled ellipse into the same rows of rects a polygon
// becomes, by sampling its rim: the ellipse is the object's own width and height
// around its x and y, so its bounding box is 0..w by 0..h. An ellipse read as
// its box is the wrong shape at every corner: an author who draws a silent
// ellipse around a stage mutes a guest standing in the corner of the box, and a
// meeting ellipse lets talk reach a guest who never stepped inside it.
//
// The rim is sampled at 64 points whatever the size, and the samples are
// closed as a polygon: the rasteriser above then answers the rows every zone
// consumer already reads, so Zone.rects, ZoneGrid, ZoneWatch and the position
// frame learn nothing new. A box too small to close is the box.
const ELLIPSE_POINTS = 64;

function ellipseRects(obj: any): { x: number; y: number; w: number; h: number }[] {
  const w = Math.round(Number(obj.width) || 0);
  const h = Math.round(Number(obj.height) || 0);
  if (w <= 0 || h <= 0) return [];
  const rx = w / 2;
  const ry = h / 2;
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i < ELLIPSE_POINTS; i++) {
    const angle = (i / ELLIPSE_POINTS) * Math.PI * 2;
    points.push({ x: rx + Math.cos(angle) * rx, y: ry + Math.sin(angle) * ry });
  }
  // The rects come back in the object's own frame, so the origin is added back
  // the way polygonRects adds it for a polygon.
  const rects = polygonRects(obj, points);
  if (!rects.length)
    return [{ x: Math.round(Number(obj.x) || 0), y: Math.round(Number(obj.y) || 0), w, h }];
  // The rows are put middle first, then outward. A hit test does not care about
  // the order, but a spawn does: startPoint lands on the centre of rects[0], and
  // the widest row is the only one whose centre is the centre of the ellipse.
  // Reading the rows top down would put a guest marked start on the top rim.
  const mid = (Number(obj.y) || 0) + ry;
  return rects.sort(
    (a, b) => Math.abs(a.y + a.h / 2 - mid) - Math.abs(b.y + b.h / 2 - mid) || a.y - b.y,
  );
}

// propertyBag reads the property bag of one map object by its author words,
// never by a property: Tiled writes an area as a rectangle beside an L, so a
// word of this code is also a property name of a map. `personal` is the one bit
// WorkAdventure marks by the type of its property rather than by a name, so the
// type is the only place a desk is written.
function propertyBag(obj: any): { bag: Record<string, any>; personal: boolean } {
  const bag: Record<string, any> = {};
  let personal = false;
  for (const p of obj.properties || []) {
    if (!p || !p.name) continue;
    bag[p.name] = p.value;
    if (p.type === 'personalAreaPropertyData') personal = true;
  }
  return { bag, personal };
}

// isWaZone is the test for a plain WorkAdventure area: an object with no class
// of its own (or the class `area`) whose property bag says something about a
// zone. One whose bag says nothing is a decoration with a name and is left out.
function isWaZone(classWord: string, bag: Record<string, any>, personal: boolean): boolean {
  if (classWord && classWord !== 'area') return false;
  return (
    typeof bag['silent'] === 'boolean' ||
    bag['silent'] === 'true' ||
    bag['jitsiRoom'] !== undefined ||
    bag['jitsiRoomProperty'] !== undefined ||
    bag['exitUrl'] !== undefined ||
    bag['start'] !== undefined ||
    bag['openWebsite'] !== undefined ||
    bag['openwebsite'] !== undefined ||
    personal
  );
}

// zoneKindOf is the two WorkAdventure names that mean what this tree means, and
// nothing else: silent is a zone without a word, a jitsiRoom is a meeting room,
// and an area that says neither is a plain area, never a place where a silent
// tone mutes a guest by accident. A personal area is a desk, which is not a
// talk rule: it is one because a route pays to cross one (issue #17). An
// author's own `kind` wins over all of them, and an object that is not a
// WorkAdventure area keeps whatever it said.
function zoneKindOf(bag: Record<string, any>, wa: boolean, personal: boolean): string {
  let kind = String(bag['kind'] || '');
  if (!wa || kind) return kind;
  if (personal) kind = 'desk';
  else if (typeof bag['silent'] === 'boolean' || bag['silent'] === 'true') kind = 'silent';
  else if (bag['jitsiRoom'] !== undefined || bag['jitsiRoomProperty'] !== undefined) {
    kind = 'meeting';
  }
  return kind;
}

// zoneRectsOf turns the shape of one object into the axis-aligned rows every
// zone consumer reads: an ellipse is sampled and rasterised, a polygon or a
// polyline is rasterised, and anything else is its own box.
function zoneRectsOf(obj: any): { x: number; y: number; w: number; h: number }[] {
  const shape = obj.polygon || obj.polyline;
  if (obj.ellipse === true) return ellipseRects(obj);
  if (Array.isArray(shape) && shape.length > 1) return polygonRects(obj, shape);
  return [
    {
      x: Math.round(obj.x),
      y: Math.round(obj.y),
      w: Math.round(obj.width),
      h: Math.round(obj.height),
    },
  ];
}

// authorText is one string an author wrote, under the two spellings a map may
// use for it, trimmed, and empty when the author wrote neither.
function authorText(bag: Record<string, any>, name: string, lower: string): string {
  const said = bag[name] !== undefined ? bag[name] : bag[lower];
  return typeof said === 'string' ? said.trim() : '';
}

// zoneFromObject is one object of an object layer as a zone, or null for a
// decoration. Every author word to runtime field mapping of §7 is here and
// nowhere else; a property with no WorkAdventure equivalent is ignored.
function zoneFromObject(obj: any): any | null {
  if (!obj) return null;
  const { bag, personal } = propertyBag(obj);
  // Tiled writes the class of an area as type and an older file writes class,
  // so both spellings are read; "area" is a class the zone reader accepts, so
  // it counts as no class here and the property bag is read.
  const classOf = obj.class !== undefined ? obj.class : obj.type;
  const classWord = String(classOf || '').toLowerCase();
  const wa = isWaZone(classWord, bag, personal);
  if (!wa && classWord !== ZONE_CLASS && classWord !== 'area') return null;
  // WorkAdventure's own door and landing: a zone with an exitUrl carries a guest
  // to the room it names, and a zone marked start is where that room puts them
  // down. Both travel through the runtime zone and never through a position
  // frame. A web page on an area is carried as the author words and cleaned
  // into the runtime form by `zones.ts` `zoneFromObject`, which is where the one
  // URL allowlist is applied; nothing here decides what a legal URL is.
  return {
    id: obj.name,
    name: bag['label'] || bag['name'] || obj.name,
    // The property bag of a Tiled zone is {kind, proximity, maxUsers}; the
    // runtime form is {kind, proximity, capacity}, and without this line a
    // meeting room is a plain area that carries no talk.
    kind: zoneKindOf(bag, wa, personal),
    proximity: bag['proximity'],
    capacity: bag['maxUsers'] !== undefined ? bag['maxUsers'] : bag['capacity'],
    rects: zoneRectsOf(obj),
    exit: authorText(bag, 'exitUrl', 'exiturl'),
    start: bag['start'] === true || bag['start'] === 'true',
    page: authorText(bag, 'openWebsite', 'openwebsite'),
    pageTrigger: authorText(bag, 'openWebsiteTrigger', 'openwebsitetrigger'),
  };
}

// zoneObjects turns the object layers into the zone list: one zone per object
// of every layer, in map order.
function zoneObjects(objects: any[]): any[] {
  const out: any[] = [];
  for (const layer of objects) {
    for (const obj of layer.objects) {
      const zone = zoneFromObject(obj);
      if (zone) out.push(zone);
    }
  }
  return out;
}

// spawn is the WorkAdventure ladder: the start object of the map, with ten
// random draws inside its rect that avoid the walls; then the centre of the
// map, then tile (1,1).
function spawn(
  start: { x: number; y: number; w: number; h: number } | null,
  blocked: Uint8Array,
  w: number,
  h: number,
  tw: number,
  th: number,
): { x: number; y: number } {
  const free = (x: number, y: number) => !bodyBlocked(blocked, w, h, tw, th, x, y);
  if (start && start.w > 0 && start.h > 0) {
    for (let draw = 0; draw < 10; draw++) {
      const x = start.x + 8 + Math.random() * Math.max(1, start.w - 16);
      const y = start.y + 8 + Math.random() * Math.max(1, start.h - 16);
      if (free(x, y)) return { x: Math.round(x), y: Math.round(y) };
    }
  }
  const centre = { x: Math.round((w * tw) / 2), y: Math.round((h * th) / 2) };
  if (free(centre.x, centre.y)) return centre;
  return { x: Math.round(tw * 1.5), y: Math.round(th * 1.5) };
}

// spawnObject is the point object this tree authors: an object of any layer
// whose name is spawn. WorkAdventure has no such object; it is ours and it
// stays first so the shipped map keeps spawning where it did.
function spawnObject(objects: any[]): { x: number; y: number; w: number; h: number } | null {
  for (const layer of objects) {
    for (const obj of layer.objects || []) {
      if (!obj || String(obj.name || '').toLowerCase() !== 'spawn') continue;
      return {
        x: Math.round(Number(obj.x) || 0),
        y: Math.round(Number(obj.y) || 0),
        w: Math.round(Number(obj.width) || 0),
        h: Math.round(Number(obj.height) || 0),
      };
    }
  }
  return null;
}

// startLayerRect is WorkAdventure's documented start: a tile layer named
// start, else a layer whose property bag says startLayer true (the older
// spelling of the same thing). The rect is the bounding box of the non-empty
// cells plus one tile of slack, so spawn()'s ten draws land on or beside a
// start tile and a lone start tile still spawns on that tile's centre, as
// WorkAdventure's own tile-centre rule does.
async function startLayerRect(
  tiles: any[],
  width: number,
  height: number,
  tw: number,
  th: number,
): Promise<{ x: number; y: number; w: number; h: number } | null> {
  const list = tiles.filter((layer) => layer && layer.type === 'tilelayer');
  const named = list.find((layer) => String(layer.name || '').toLowerCase() === 'start');
  const flagged = list.find((layer) => {
    const props = Array.isArray(layer.properties) ? layer.properties : [];
    return props.some(
      (p) =>
        p &&
        (p.name === 'startLayer' || p.name === 'start') &&
        (p.value === true || p.value === 'true'),
    );
  });
  const pick = named || flagged || null;
  if (!pick) return null;
  const data = await layerData(pick);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const cells = Math.min(data.length, width * height);
  for (let i = 0; i < cells; i++) {
    if (!gidOf(Number(data[i]) || 0)) continue;
    const x = (i % width) * tw;
    const y = Math.floor(i / width) * th;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: Math.max(tw, maxX - minX + tw), h: Math.max(th, maxY - minY + th) };
}

// scriptUrl resolves the `script` property of a map to the file beside it. A
// WorkAdventure map names the path relative to the map file (./script.js) or to
// the world folder (/world/script.js); anything else, and anything that climbs
// out of the folder with .., is refused rather than fetched. A refused script is
// an inert map, not a broken join: the page says nothing and draws the map.
function scriptUrl(raw: string, roomBase: string): string {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.length > 512) return '';
  // A query or a fragment is not a file this tree serves, and a URL with a
  // scheme is another host: neither is a map's own script.
  if (/[:?#\\]/.test(text)) return '';
  const path = text.startsWith('/') ? text : roomBase + text.replace(/^\.\//, '');
  if (!path.startsWith('/world/')) return '';
  // A segment of .. would read a file outside the folder the server lists.
  if (path.split('/').some((one) => one === '..')) return '';
  // Only a JS module is a script this tree can run. WorkAdventure's own maps
  // name their TypeScript source (`src/main.ts`) because the editor compiles it
  // upstream; stanze serves plain JS and has no compiler in the loop, so a .ts
  // path is a map with no script rather than a 404 in every join.
  if (!/\.m?js$/i.test(path)) return '';
  return path;
}

// The maps this tree ships are WorkAdventure's own .tmj files, byte for byte,
// and they keep that suffix: the file on disk is the map, and a room called
// office opens office.tmj. One room per file and no probing: a miss would be a
// 404 in the console of every join, which a person reads as a broken room.
// floorlayer, anim, parallax and ellipse are the fixture rooms of
// tools/map-e2e.js: one small map per map behaviour, so a case can walk the
// thing it names instead of hunting for it on a room somebody plays in.
// evtshare and evtbad are its two scripted rooms: one map script that
// broadcasts an event the other guests hear, and one that breaks every bound of
// the broadcast on purpose. sidepanel is the web page on an area (openWebsite):
// six areas of one small room, so a case can walk into one and read the panel.
// roomfixture is the room-api room: a shipped small map whose script calls
// `WA.room.load` and `WA.room.setTiles`, so a test drives those two members
// through the page's own `worldEnter` and not through a sink built by hand.
const OWN_MAPS =
  /^(office|conference|floorlayer|anim|ellipse|parallax|scripted|evtshare|evtbad|sidepanel|roomfixture)$/;

// mapPath is the one room to one map rule of §5: a room with a map of its own
// gets it, and every other room walks the default office, the way a WorkAdventure
// deployment serves its one world to every room. A map is geometry and zones;
// it carries no guest and no position, so two rooms on one map leak nothing.
export function mapPath(room: string): string {
  if (OWN_MAPS.test(room)) return '/world/maps/' + room + '.tmj';
  return '/world/maps/' + room + '.json';
}

// mapCandidates is the one file of a room: the .tmj of a room this tree ships
// a map for, or the default office for every other room. There is no probing: a
// miss would be a 404 in the console of every join, which a person reads as a
// broken room.
function mapCandidates(room: string): string[] {
  return OWN_MAPS.test(room) ? [mapPath(room)] : [DEFAULT_MAP];
}

// isWam tells a WorkAdventure world from a Tiled map: a world names a mapUrl
// and carries its areas, a map carries its layers and no mapUrl.
function isWam(doc: any): boolean {
  return (
    !!doc && typeof doc === 'object' && typeof doc.mapUrl === 'string' && !Array.isArray(doc.layers)
  );
}

// loadWam follows a .wam world to the map it names: the mapUrl is resolved
// beside the .wam file, as WorkAdventure does, not beside /world/, and the .tmj
// is then loaded like any other map. It answers null when the world leads to no
// map, so a broken world is never a broken join: the caller tries its next
// candidate and then the default office, as it does for a missing file.
async function loadWam(path: string, doc: any, signal?: AbortSignal): Promise<any> {
  const url = String(doc.mapUrl || '').trim();
  if (!url) return null;
  const rel = url.replace(/^\.\//, '');
  const here = path.slice(0, path.lastIndexOf('/') + 1);
  const map = await loadJSON(rel.startsWith('/') ? rel : here + rel, signal, true);
  return map && typeof map === 'object' && Array.isArray(map.layers) ? map : null;
}

// areaRect is the rectangle of one .wam area, the way the editor saves it.
function areaRect(area: any): { x: number; y: number; w: number; h: number } {
  return {
    x: Math.round(Number(area.x) || 0),
    y: Math.round(Number(area.y) || 0),
    w: Math.round(Number(area.width) || 0),
    h: Math.round(Number(area.height) || 0),
  };
}

// wamZones turns the areas of a .wam into the zone shape zones.ts reads: the
// property names zoneObjects already takes, plus the two canonical WorkAdventure
// ones whose meaning is not in doubt, silent true and a jitsiRoom, and the
// personal area whose only meaning here is that a route pays to cross it. A
// property with no equivalent here is ignored, as everywhere else.
function wamZones(doc: any): any[] {
  const out: any[] = [];
  for (const area of Array.isArray(doc.areas) ? doc.areas : []) {
    if (!area || typeof area !== 'object') continue;
    const props: Record<string, any> = {};
    let personal = false;
    for (const p of Array.isArray(area.properties) ? area.properties : []) {
      if (!p || !p.name) continue;
      props[p.name] = p.value;
      // The editor writes a personal area as a property type, the same way the
      // Tiled object of an office map carries it.
      if (p.type === 'personalAreaPropertyData') personal = true;
    }
    const bag = props;
    let kind = String(bag['kind'] || '');
    if (!kind && personal) kind = 'desk';
    if (!kind && (bag['silent'] === true || bag['silent'] === 'true')) kind = 'silent';
    if (!kind && (bag['jitsiRoom'] !== undefined || bag['jitsiRoomProperty'] !== undefined))
      kind = 'meeting';
    const users = bag['maxUsersInAreaPropertyData'];
    // A `.wam` area carries the same web page an object layer does, and the
    // same two author words: the URL, and when it opens. `zones.ts` applies the
    // allowlist, so a placeholder or a refused scheme is a zone with no page.
    const website = bag['openWebsite'] !== undefined ? bag['openWebsite'] : bag['openwebsite'];
    const websiteTrigger =
      bag['openWebsiteTrigger'] !== undefined
        ? bag['openWebsiteTrigger']
        : bag['openwebsitetrigger'];
    out.push({
      id: area.id || area.name,
      name: bag['label'] || bag['name'] || area.name || area.id,
      kind,
      proximity: bag['proximity'],
      capacity:
        bag['maxUsers'] !== undefined
          ? bag['maxUsers']
          : bag['capacity'] !== undefined
            ? bag['capacity']
            : users && users.maxUsers,
      rects: [areaRect(area)],
      page: typeof website === 'string' ? website.trim() : '',
      pageTrigger: typeof websiteTrigger === 'string' ? websiteTrigger.trim() : '',
    });
  }
  return out;
}

// wamStart is the start area of a .wam, the rect spawn() draws in for a world
// whose map has no spawn of its own.
function wamStart(doc: any): { x: number; y: number; w: number; h: number } | null {
  for (const area of Array.isArray(doc.areas) ? doc.areas : []) {
    const props = area && Array.isArray(area.properties) ? area.properties : [];
    if (!props.some((p) => p && p.name === 'start')) continue;
    return areaRect(area);
  }
  return null;
}

// partStemOf is the part identity of a loaded world, by the name its file answers
// to: `office` for `/world/maps/office.tmj`. It is exported here so the loader's
// own answer and the drawing's comparison can not drift into two rules, and so a
// test can read the part a world landed on without parsing a path itself.
export const partStemOf = (mapPathUsed: string): string => mapStem(mapPathUsed);

// DEFAULT_MAP is the map of a room that ships none. It is the WorkAdventure
// office, the same file the room of that name opens: one world for every room
// that authored nothing, which is what a WorkAdventure deployment serves. The
// hand made 24x16 starter map that used to be the default is gone from the
// route: its art read as cut off plants and stray diagonal tiles at this zoom,
// and two rooms on one map leak nothing (a map is geometry, no guest, no
// position), so sharing the office costs nothing and looks like the room the
// map was drawn for.
const DEFAULT_MAP = '/world/maps/office.tmj';

// atlasFrames reads the shipped atlas.json: a named rectangle per tile, which
// is how a map whose gids are named cells is drawn. The file the assets ship
// keys its frames by tile name, and a Tiled export keys them by gid; both are
// read. A numeric key is its own gid. A name gets no gid at all: a map of a
// Tiled export carries numeric gids, and numbering a named atlas by position
// drew the first cell of that atlas under every gid 1, 2, 3 of the map, so the
// picture and the map disagreed and the floor came out as junk (the tiles that
// looked broken). A name is only usable by a map that names its cells, which
// is not the kind of map this tree ships, so the Tiled tileset path is the one
// that draws the export. It answers an empty map when the file is not there.
async function atlasFrames(
  signal?: AbortSignal,
): Promise<{ image: string; frames: Map<number, any> } | null> {
  const raw = await loadJSON('/world/atlas.json', signal, true);
  if (!raw || typeof raw !== 'object' || !raw.image) return null;
  const frames = new Map<number, any>();
  const list = raw.frames && typeof raw.frames === 'object' ? raw.frames : {};
  for (const [key, value] of Object.entries(list)) {
    if (!value || typeof value !== 'object') continue;
    const one: any = value;
    // Only a numeric key is a gid. A named cell has no gid this map could
    // name, and a position in the sheet is not an identity.
    const num = Number(key);
    if (key.trim() === '' || !Number.isSafeInteger(num) || num < 1) continue;
    // A cell may be given as a grid position, the way the sheet is built, or
    // as the pixel rect a Tiled export writes; the rect wins when both.
    let x = Math.floor(Number(one.x));
    let y = Math.floor(Number(one.y));
    if (
      (!Number.isFinite(x) || !Number.isFinite(y)) &&
      Number.isFinite(Number(one.col)) &&
      Number.isFinite(Number(one.row))
    ) {
      const g = Math.max(0, Math.floor(Number(raw.gutter)) || 0);
      x = g + Math.floor(Number(one.col)) * (TILE + g);
      y = g + Math.floor(Number(one.row)) * (TILE + g);
    }
    const w = Math.floor(Number(one.w)) || TILE;
    const h = Math.floor(Number(one.h)) || TILE;
    if (![x, y, w, h].every((n) => Number.isFinite(n)) || w <= 0 || h <= 0) continue;
    frames.set(num, { x, y, w, h });
  }
  return { image: String(raw.image), frames };
}

// loadWorld fetches the map of one room, its zone sidecar, every tileset it
// names and the atlas. The room is checked against ROOM_RE first, so a room id
// can never name a file outside /world/.
//
// `part` names another map of the same room, for a door that carries a guest
// between parts of one world: it is resolved to `/world/maps/<part>.tmj` and
// nothing else, and a name that is not a part of the world folder is a failed
// load rather than a guess. The room id is still the room's, so every table
// keyed by a room — the chat log, the map's own sidecar — reads the same room
// whichever part is in front.
export async function loadWorld(room: string, signal?: AbortSignal, part = ''): Promise<World> {
  if (!ROOM_RE.test(room)) throw new Error('bad room name');
  const partPath = part ? partMapPath(part) : '';
  if (part && !partPath) throw new Error('bad part name');
  const base = '/world/';
  const own = partPath || mapPath(room);
  let map: any = null;
  // The .wam a room answered, when it answered one: its areas become zones and
  // its start area may be the spawn.
  let wam: any = null;
  let mapPathUsed = own;
  for (const path of partPath ? [partPath] : mapCandidates(room)) {
    const doc = await loadJSON(path, signal, true);
    if (!doc) continue;
    // A world is followed to its map; a map is itself.
    if (isWam(doc)) {
      map = await loadWam(path, doc, signal);
      if (!map) continue;
      wam = doc;
    } else map = doc;
    mapPathUsed = path;
    break;
  }
  // A room that ships no map walks the default office. A part that is not there
  // does not: a door named that map and the guest stays where it stands, which is
  // `partStep`'s answer and not a silent landing on somebody else's floor.
  if (!map && !part && own !== DEFAULT_MAP) {
    mapPathUsed = DEFAULT_MAP;
    map = await loadJSON(DEFAULT_MAP, signal);
  }
  if (!map || typeof map !== 'object')
    throw new Error('no map for ' + room + (part ? ' part ' + part : ''));
  // A WorkAdventure map carries its behaviour in a `script` map property: the
  // path of a JS file, resolved beside the map file the way a tileset image is,
  // so a map moved from the editor keeps its script. The value is a path, never
  // inline code, so nothing here has to run a string a map chose.
  const scriptProp = (Array.isArray(map.properties) ? map.properties : []).find(
    (one: any) => one && one.name === 'script',
  );
  const scriptRaw =
    scriptProp && typeof scriptProp.value === 'string' ? scriptProp.value.trim() : '';
  const width = Math.max(1, Math.floor(Number(map.width)) || 1);
  const height = Math.max(1, Math.floor(Number(map.height)) || 1);
  const tw = Math.max(1, Math.floor(Number(map.tilewidth)) || TILE);
  const th = Math.max(1, Math.floor(Number(map.tileheight)) || TILE);

  const tiles: any[] = [];
  const objects: any[] = [];
  const floorSplit = walkLayers(Array.isArray(map.layers) ? map.layers : [], tiles, objects);

  // A Tiled map names its external tilesets relative to its own file, not to
  // the world folder: a map at /world/maps/room.json says tilesets/x.tsj and
  // means /world/maps/tilesets/x.tsj. Resolving against base 404s every
  // tileset, the layers then have no image to draw and the room comes up as a
  // black field the avatar walks on (the collision grid is built from layer
  // names, so walls still stop it). roomBase is the folder of the map file.
  const roomBase = mapPathUsed.slice(0, mapPathUsed.lastIndexOf('/') + 1);

  // The sidecar is the authored zone list; the object layer of the map is the
  // other legal source and comes second, and the areas of a .wam come after it,
  // so a world keeps both its object zones and its areas. A map of this tree's
  // own kind, a .wam, or the default office all carry theirs in the map, and a
  // request for a sidecar that cannot exist logs a 404 on every join; only a
  // room map asked for as <room>.json may have one beside it. The test is the
  // map that was actually used, not the name the room asked for: a room on the
  // default office has no sidecar of its own either.
  const sidecarPath = own.replace(/\.\w+$/, '') + '.zones.json';
  const sidecar =
    !partPath && mapPathUsed !== DEFAULT_MAP && !OWN_MAPS.test(room)
      ? await loadJSON(sidecarPath, signal, true)
      : null;
  const fromSidecar = sidecar && Array.isArray(sidecar.zones) ? sidecar.zones : [];
  const fromMap = fromSidecar.length ? fromSidecar : zoneObjects(objects);
  const zones = zoneList(wam ? fromMap.concat(wamZones(wam)) : fromMap);
  // The spawn, most specific first: a zone the map marks start (WorkAdventure's
  // own landing area, the one a door of another map hands a guest to), then the
  // point object named spawn (this tree's own authoring), then the
  // WorkAdventure start layer, then a layer flagged startLayer, then the start
  // area of a .wam. A map with none of them falls through to spawn()'s centre,
  // unchanged.
  const startZone = zones.find((zone) => zone.start);
  const startRect =
    (startZone && startZone.rects.length ? startZone.rects[0] : null) ||
    (await spawnObject(objects)) ||
    (await startLayerRect(tiles, width, height, tw, th)) ||
    (wam ? wamStart(wam) : null);

  // Every image is loaded once, keyed by its path, so two tilesets that share
  // one sheet cost one request.
  const images = new Map<string, HTMLImageElement>();
  const image = async (path: string) => {
    const src = path.startsWith('/') ? path : base + path.replace(/^\.\//, '');
    let found = images.get(src);
    if (!found) {
      found = await loadImage(src, signal);
      images.set(src, found);
    }
    return found;
  };
  // sheet loads one tileset image from the map's folder, and from the world
  // folder when that file is not there, the way a path the editor wrote beside
  // the world is meant. A sheet whose absolute path is dead is retried under
  // base once and then left out: one missing sheet must not cost a join.
  const sheet = async (abs: string) => {
    try {
      return await image(abs);
    } catch (err) {
      const at = abs.lastIndexOf('/');
      const plain = at >= 0 ? abs.slice(at + 1) : abs;
      if (!plain || abs === base + plain) throw err;
      return image(base + plain);
    }
  };

  // An external tileset is the normal Tiled authoring: the map names a .tsj or
  // a .tsx and the tiles live in that file. It is read here so the map draws
  // whatever an author saved, and a file that does not load leaves the map a
  // floor of nothing rather than a failed join.
  //
  // A WorkAdventure map carries its tilesets inline, which is why its source
  // names every sheet relative to the map, and one of them is spelled beside
  // the world the editor exported from, not beside the map: the sheet is then
  // looked for again beside the world folder before the load is given up.
  const tilesets: any[] = [];
  for (const raw of Array.isArray(map.tilesets) ? map.tilesets : []) {
    if (raw && raw.source) {
      const src = String(raw.source);
      const path = src.startsWith('/') ? src : roomBase + src.replace(/^\.\//, '');
      const body = await loadJSON(path, signal, true);
      if (body && typeof body === 'object') {
        // The image of the file is a path beside it, never beside the map.
        const here = path.slice(0, path.lastIndexOf('/') + 1);
        const pic = typeof body.image === 'string' ? body.image : '';
        const abs = !pic ? '' : pic.startsWith('/') ? pic : here + pic.replace(/^\.\//, '');
        tilesets.push({ ...body, firstgid: raw.firstgid, image: abs });
      }
      continue;
    }
    // A map states its tilesets inline, and the image it names is a path beside
    // the map, never beside the world folder: resolving it against base asked
    // every sheet with a folder in its path at /world/tilesets/ and lost them.
    const pic = raw && typeof raw.image === 'string' ? raw.image : '';
    const abs = !pic || pic.startsWith('/') ? pic : roomBase + pic.replace(/^\.\//, '');
    tilesets.push(raw && typeof raw === 'object' ? { ...raw, image: abs } : raw);
  }

  const sets = [] as TileSet[];
  // A sheet that cannot be loaded is left out and named, so a map draws every
  // sheet it has instead of one missing file costing the map its floor.
  const lost: string[] = [];
  for (const raw of tilesets) {
    if (!raw || !raw.image) continue;
    const firstgid = Math.floor(Number(raw.firstgid));
    if (!Number.isSafeInteger(firstgid) || firstgid < 1) continue;
    let pic: HTMLImageElement;
    try {
      // A tileset image is a path beside its own file, so an external file
      // keeps the folder it came from.
      pic = await sheet(String(raw.image));
    } catch {
      lost.push(String(raw.image));
      continue;
    }
    sets.push({
      firstgid,
      columns: Math.max(1, Math.floor(Number(raw.columns)) || 1),
      tileWidth: Math.max(1, Math.floor(Number(raw.tilewidth)) || tw),
      tileHeight: Math.max(1, Math.floor(Number(raw.tileheight)) || th),
      margin: Math.max(0, Math.floor(Number(raw.margin)) || 0),
      spacing: Math.max(0, Math.floor(Number(raw.spacing)) || 0),
      image: pic,
      // Tiled states the count; a sheet that does not is counted off its own
      // picture, so a gid past the end of either is a cell with no picture.
      tiles: tileCount(raw, pic, tw, th),
      anim: animTable(raw),
    });
  }
  if (lost.length) console.warn('tileset image missing: ' + lost.join(', '));

  // The named atlas is the shipped way to draw a cell: a gid is a small number
  // naming a frame, and the atlas says where that frame stands. A map without
  // a matching frame falls through to its Tiled tileset.
  const atlas = await atlasFrames(signal);
  let atlasImage: HTMLImageElement | null = null;
  if (atlas && atlas.frames.size) {
    try {
      atlasImage = await image(atlas.image);
    } catch {
      atlasImage = null;
    }
  }

  // The collides property is declared on a tileset tile, as a property or as
  // the newer class of the same name. Tiled renamed class to tileclass (and
  // objectclass for objects) in 1.9, so both spellings are read: a map saved
  // by an older Tiled says class and one saved by a newer says tileclass.
  const flags = new Set<number>();
  for (const set of tilesets) {
    const firstgid = Math.floor(Number(set && set.firstgid)) || 1;
    for (const tile of (set && Array.isArray(set.tiles) && set.tiles) || []) {
      if (!tile) continue;
      const props = Array.isArray(tile.properties) ? tile.properties : [];
      const hit =
        tile.class === 'collides' ||
        tile.tileclass === 'collides' ||
        props.some((p) => p && p.name === 'collides' && (p.value === true || p.value === 'true'));
      if (hit) flags.add(firstgid + Math.floor(Number(tile.id) || 0));
    }
  }

  const px = width * tw;
  const py = height * th;
  // One canvas per distinct scroll factor, the factor 1 canvas first. A map
  // that names no parallax layer asks for exactly one, so the usual map pays one
  // canvas and one copy. The canvases are padded to the whole map rather than to
  // the window: a factor below 1 moves slower than the camera, so a slow layer
  // runs out of paint at the far edge unless the paint is held at the map's own
  // size and the copy is clamped to it, so the edge of a slow layer never shows
  // a band the map does not have.
  const paints: {
    sx: number;
    sy: number;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
  }[] = [];
  const paintFor = (factor: { sx: number; sy: number }) => {
    let one = paints.find((p) => p.sx === factor.sx && p.sy === factor.sy);
    if (one) return one;
    const canvas = document.createElement('canvas');
    canvas.width = px;
    canvas.height = py;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.imageSmoothingEnabled = false;
    one = { sx: factor.sx, sy: factor.sy, canvas, ctx };
    paints.push(one);
    return one;
  };
  // The canvas of each named layer, so a script's repaint reaches the layer it
  // named and not whichever canvas happened to be the floor.
  const layerNames = new Map<string, { ctx: CanvasRenderingContext2D }>();
  // A canvas is made the first time a layer asks for it, so a map whose backdrop
  // comes first gets its canvases in that order and the backdrop is drawn under
  // the floor rather than over it.

  // The collision grid is built once: a wall layer collides whole, and a tile
  // on any layer collides when its tileset tile says so.
  const blocked = new Uint8Array(width * height);

  // One lookup per gid, built before the draw: the atlas frame of a cell, or the
  // tileset that holds it and its place in that sheet. A floor of a thousand
  // cells asks once per gid instead of scanning the atlas and the tilesets per
  // cell. A gid this map can not draw is left out of the table.
  const draw: { frame: any; set: TileSet | null }[] = [];
  const lookup = (gid: number) => {
    if (draw[gid]) return draw[gid];
    const frame = atlasImage && atlas ? atlas.frames.get(gid) || null : null;
    let set: TileSet | null = null;
    if (!frame)
      for (const one of sets)
        if (gid >= one.firstgid && (!set || one.firstgid > set.firstgid)) set = one;
    const hit = frame || set ? { frame, set } : null;
    draw[gid] = hit;
    return hit;
  };

  // Every painted cell of a canvas keeps the stack of paints that made it, in
  // paint order, and a cell some layer animates is marked. A repair clears the
  // cell and replays its stack with the animation's current frame, so the floor
  // under a torch comes back and a second animated layer over it is not lost.
  // The stack is built whether or not the map animates, because an animated
  // layer may be painted after a still one; only the marked cells are handed to
  // the clock, and an unmarked cell is dropped once the map is painted.
  // A map whose tilesets carry no animation is painted as it always was: the
  // table is only built when some gid of some sheet can change frame.
  const animates = sets.some((set) => set.anim.size > 0);
  const cells = new Map<string, AnimCell>();
  const animated = new Set<string>();
  // The key of a cell names its canvas, so a cell of the floor and a cell of the
  // overhead band are the same coordinates and never the same entry.
  const canvasName = new Map<CanvasRenderingContext2D, string>();
  const cellKey = (target: CanvasRenderingContext2D, i: number) => {
    let name = canvasName.get(target);
    if (!name) {
      name = 'c' + canvasName.size;
      canvasName.set(target, name);
    }
    return name + ':' + i;
  };

  // blit draws one cell at a pixel: the one copy of "what a tile looks like", used
  // by the whole-layer paint and by `repaint`, so a script's cell cannot be drawn
  // by a second renderer that disagrees.
  const blit = (
    target: CanvasRenderingContext2D,
    gid: number,
    dx: number,
    dy: number,
    alpha: number,
  ): AnimOp | null => {
    const { frame, set } = lookup(gid) || ({ frame: null, set: null } as any);
    if (!frame && !set) return null;
    target.globalAlpha = alpha;
    if (frame) {
      const op: AnimOp = { image: atlasImage as HTMLImageElement, ...frame, alpha };
      target.drawImage(op.image, op.sx, op.sy, op.w, op.h, dx, dy, tw, th);
      return op;
    }
    const index = gid - set.firstgid;
    // A gid past the end of the sheet has no picture; the loader has always drawn
    // one blank, and a repaint must not read past the tileset either.
    if (set.tiles && index >= set.tiles) return null;
    const sx = set.margin + (index % set.columns) * (set.tileWidth + set.spacing);
    const sy = set.margin + Math.floor(index / set.columns) * (set.tileHeight + set.spacing);
    const op: AnimOp = { image: set.image, sx, sy, w: set.tileWidth, h: set.tileHeight, alpha };
    target.drawImage(set.image, sx, sy, set.tileWidth, set.tileHeight, dx, dy, tw, th);
    const list = set.anim.get(index);
    if (list) {
      // The cycle of rectangles, resolved once, so a repair or a repaint is a
      // drawImage and never another read of the sheet.
      op.frames = list.map((one) => ({
        sx: set.margin + (one.tileid % set.columns) * (set.tileWidth + set.spacing),
        sy: set.margin + Math.floor(one.tileid / set.columns) * (set.tileHeight + set.spacing),
      }));
      op.runs = list.reduce((runs: number[], one) => {
        runs.push((runs[runs.length - 1] || 0) + one.duration);
        return runs;
      }, []);
    }
    return op;
  };

  const paint = (target: CanvasRenderingContext2D, layer: any, data: number[]) => {
    const opacity = layer.opacity === undefined ? 1 : Number(layer.opacity);
    const alpha = Number.isFinite(opacity) ? clamp(opacity, 0, 1) : 1;
    const count = Math.min(data.length, width * height);
    for (let i = 0; i < count; i++) {
      const gid = gidOf(Number(data[i]) || 0);
      if (!gid) continue;
      const dx = (i % width) * tw;
      const dy = Math.floor(i / width) * th;
      const op = blit(target, gid, dx, dy, alpha);
      target.globalAlpha = 1;
      if (!op || !animates) continue;
      const at = cellKey(target, i);
      const cell = cells.get(at);
      if (cell) cell.ops.push(op);
      else cells.set(at, { ctx: target, x: dx, y: dy, ops: [op] });
      // The gid animates: its cell is marked and this paint is the op the
      // clock keeps replacing. The frame list was resolved in `blit`, so a
      // repair is a drawImage and never a second read of the tileset.
      if (op.frames && op.runs) animated.add(at);
    }
    target.globalAlpha = 1;
  };

  for (const layer of tiles) {
    const data = await layerData(layer);
    const cells = Math.min(data.length, width * height);
    for (let i = 0; i < cells; i++) {
      const gid = gidOf(Number(data[i]) || 0);
      if (!gid) continue;
      if (isWallLayer(layer) || flags.has(gid)) blocked[i] = 1;
    }
    // A hidden layer collides like a shown one: it is the usual way a map
    // keeps an invisible collision layer.
    if (layer.visible === false) continue;
    // The order of the map is the order of the paint, the walls group
    // included: a wall stands on the floor it was drawn over. The layer goes to
    // the canvas of its own scroll factor, so map order holds inside one factor
    // and a factor 0.5 backdrop is painted below the floor it sits under.
    const at = paintFor(scrollOf(layer));
    // The name a script may use for this layer, with the canvas it painted on.
    const named = String(layer.name || '');
    if (named && !layerNames.has(named)) layerNames.set(named, at);
    paint(at.ctx, layer, data);
  }

  // The overhead paint, cut once into a band per map row, so the view can put a
  // guest between the rows above its feet and the rows below them. The map is
  // still painted whole above (a hidden row must not leave a hole in the
  // floor), so this is a second canvas and costs nothing when no layer is
  // named above.
  //
  // Which layers those are is decided once, here: a map that names a floorLayer
  // draws every tile layer after it over the guests, in map order, whatever the
  // names say; a map that names none keeps the name-and-property rule. A walls
  // layer after the split is drawn over the guests and still collides, which is
  // what WorkAdventure does for a tall wall, so isWallLayer is untouched.
  const over = tiles.filter(
    (layer, i) =>
      layer.visible !== false && (floorSplit >= 0 ? i >= floorSplit : isOverhead(layer)),
  );
  let above: Above | null = null;
  if (over.length) {
    const rows = document.createElement('canvas');
    rows.width = px;
    rows.height = py;
    const actx = rows.getContext('2d');
    if (actx) {
      actx.imageSmoothingEnabled = false;
      for (const layer of over) paint(actx, layer, await layerData(layer));
      // An above layer carries the scroll factor of the widest of its layers:
      // the band canvas is one canvas by design (a band is a band), so a factor
      // on one above layer moves the whole overhead paint with it rather than
      // letting it drift against the floor.
      let fsx = 1;
      let fsy = 1;
      for (const layer of over) {
        const one = scrollOf(layer);
        if (one.sx > fsx) fsx = one.sx;
        if (one.sy > fsy) fsy = one.sy;
      }
      above = {
        rows,
        band: th,
        heightPx: py,
        sx: fsx,
        sy: fsy,
        row(x: number, y: number) {
          if (!Number.isFinite(y)) return 0;
          return clamp(Math.floor(y / th), 0, height - 1);
        },
        // The bottom of a guest is the lowest pixel it draws, which is the foot
        // line plus the rim of the halo under it. A sprite reaches h pixels up
        // from the foot and that only matters to the top of a taller sheet, so
        // the band named here is the one that holds that lowest pixel: the guest
        // is drawn after the bands above it, and a plant in this band covers the
        // guest standing behind it. Reading the band of the foot line alone put
        // the guest under the row it was standing in, which is the one pixel of
        // the sprite and the halo that went over the thing that should cover it.
        cover(x: number, y: number, h: number, halo: number) {
          if (!Number.isFinite(y)) return 0;
          const bottom = Math.floor(y + Math.max(0, Math.round(halo)));
          return clamp(Math.floor(bottom / th), 0, height - 1);
        },
      };
    }
  }

  const grid = zoneGrid(zones);
  // The route grid is the collision grid read one cell at a time: a cell is free
  // when a body standing on the foot line of its middle fits there, which is the
  // same test the walk makes, and its kind comes from the areas, because a door
  // and a meeting room are what a route pays to cross. One grid, one answer: a
  // route can not name a cell the collision grid would stop a footstep in.
  const fit = new Uint8Array(width * height);
  const kind = new Uint8Array(width * height);
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const i = cy * width + cx;
      const x = cx * tw + Math.floor(tw / 2);
      const y = cy * th + Math.floor(th / 2) + AIM_FOOT;
      fit[i] = bodyBlocked(blocked, width, height, tw, th, x, y) ? 0 : 1;
      kind[i] = cellKind(zones, x, y);
    }
  }
  const nav = buildNav({
    cols: width,
    rows: height,
    tileW: tw,
    tileH: th,
    fit,
    kind,
    foot: AIM_FOOT,
    fits: (x: number, y: number) => !bodyBlocked(blocked, width, height, tw, th, x, y),
  });
  return {
    room,
    map: mapPathUsed,
    widthPx: px,
    heightPx: py,
    // The canvases in the order their first layer was painted, which is map
    // order: a factor 0.5 backdrop written before the floor is drawn under it,
    // and a map with no parallax hands the view a one-element list exactly as it
    // always drew.
    tiles: paints.map((one) => ({ canvas: one.canvas, sx: one.sx, sy: one.sy })),
    collision(x: number, y: number) {
      return bodyBlocked(blocked, width, height, tw, th, x, y);
    },
    zones,
    zoneAt(x: number, y: number) {
      return grid.at(x, y);
    },
    // startPoint is where a guest lands. The zone a door named comes first,
    // the way a WorkAdventure link carries a start area, then the map's own
    // spawn ladder.
    startPoint(zoneId?: string | null) {
      const named = zoneId ? grid.byId(zoneId) : null;
      const rect = named && named.rects.length ? named.rects[0] : null;
      return spawn(rect || startRect, blocked, width, height, tw, th);
    },
    images,
    above,
    nav,
    cols: width,
    rows: height,
    // repaint is the one draw `WA.room.setTiles` reaches, and it is the loader's
    // own blit, so a cell a script names is copied by the code that copied the
    // map. Nothing is cleared first: the layers of one scroll factor share a
    // canvas, and a clear would punch the floor out from under the replaced tile.
    repaint(layer: string, cells: { x: number; y: number; gid: number }[]) {
      // `''` is the map's own floor: the canvas of scroll factor 1.
      const target = layer ? layerNames.get(layer) : paints.find((p) => p.sx === 1 && p.sy === 1);
      if (!target || !Array.isArray(cells)) return 0;
      let drawn = 0;
      for (const cell of cells) {
        const x = Number(cell && cell.x);
        const y = Number(cell && cell.y);
        const gid = Number(cell && cell.gid);
        if (!Number.isInteger(x) || !Number.isInteger(y)) continue;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        if (!Number.isInteger(gid) || gid <= 0 || gid > ROOM_GID_MAX) continue;
        if (blit(target.ctx, gid, x * tw, y * th, 1)) drawn++;
      }
      target.ctx.globalAlpha = 1;
      return drawn;
    },
    // A script the map names is loaded from beside the map, never from a path
    // that leaves the world folder: a map is public content and its script is
    // one more file of it.
    script: scriptUrl(scriptRaw, roomBase),
    anim: animated.size
      ? animClock(
          [...animated].map((at) => cells.get(at)).filter((one) => !!one) as AnimCell[],
          tw,
          th,
        )
      : null,
  };
}

// animClock is the animation of one map: the cells that change, the frame each
// one showed last, and the cycle of the op that moves. A cell with a stacked
// still paint is replayed whole, so the repair never leaves a hole.
function animClock(cells: AnimCell[], drawW: number, drawH: number): Anim {
  const shown = new Map<AnimCell, number>();
  return {
    cells: cells.length,
    tick(time: number): boolean {
      if (!cells.length) return false;
      let moved = false;
      for (const cell of cells) {
        // The frame each animated op is on, and the cell's paint is the stack
        // with every animated op on its current frame.
        const ops = cell.ops;
        let frameOf = 0;
        for (const op of ops) {
          if (!op.runs) continue;
          const total = op.runs[op.runs.length - 1];
          const phase = ((time % total) + total) % total;
          let frame = 0;
          while (frame < op.runs.length - 1 && phase >= op.runs[frame]) frame++;
          frameOf = frameOf * 64 + frame;
        }
        if (shown.get(cell) === frameOf) continue;
        shown.set(cell, frameOf);
        cell.ctx.clearRect(cell.x, cell.y, drawW, drawH);
        for (const op of ops) {
          cell.ctx.globalAlpha = op.alpha;
          let sx = op.sx;
          let sy = op.sy;
          if (op.frames && op.runs) {
            const total = op.runs[op.runs.length - 1];
            const phase = ((time % total) + total) % total;
            let frame = 0;
            while (frame < op.runs.length - 1 && phase >= op.runs[frame]) frame++;
            sx = op.frames[frame].sx;
            sy = op.frames[frame].sy;
          }
          cell.ctx.drawImage(op.image, sx, sy, op.w, op.h, cell.x, cell.y, drawW, drawH);
        }
        cell.ctx.globalAlpha = 1;
        moved = true;
      }
      return moved;
    },
  };
}

// zoneGrid is the point lookup of the zones. It is reached through the
// namespace and not as a named import, so a browser test can import loadWorld
// and the view alone: esbuild then drops zones.ts, which reads localStorage at
// load time. The annotation is the import type, so no value name is in scope.
function zoneGrid(zones: Zone[]): import('./zones.js').ZoneGrid {
  return new zonesMod.ZoneGrid(zones);
}

// cellKind names the ground one map point stands on, as path.ts's cost table
// numbers it. A door is an area that carries a guest out of the room, so a route
// pays to cross it; a meeting room is where a crowd stands and a desk is a piece
// of furniture, so both are paid for too. Everything else, the start area
// included, is floor.
//
// The order is the one WorkAdventure's own weighting uses: a meeting area wins
// over a desk on a cell they share, because a crowd that a walk cuts through is
// worse than a chair it walks round. An exit is decided first and by the whole
// lookup, so a door whose rect overlaps both is a door.
function cellKind(zones: Zone[], x: number, y: number): number {
  let kind: number = TILE_WALKABLE;
  for (const zone of zones) {
    if (!inside(zone, x, y)) continue;
    if (zone.exit) return TILE_EXIT;
    if (zone.kind === 'meeting') kind = TILE_MEETING;
    else if (zone.kind === 'desk' && kind === TILE_WALKABLE) kind = TILE_DESK;
  }
  return kind;
}

// bodyBlocked tests the corners of an avatar's footer against the grid, so a
// wall stops a footstep and a corner of a wall is never walked into.
export function bodyBlocked(
  blocked: Uint8Array,
  width: number,
  height: number,
  tileW: number,
  tileH: number,
  x: number,
  y: number,
): boolean {
  const left = x - BODY_W / 2;
  const right = x + BODY_W / 2;
  const top = y - BODY_BASE - BODY_H;
  const bottom = y - BODY_BASE;
  const probe = (px: number, py: number) => {
    const cx = Math.floor(px / tileW);
    const cy = Math.floor(py / tileH);
    if (cx < 0 || cy < 0 || cx >= width || cy >= height) return true;
    return blocked[cy * width + cx] === 1;
  };
  return (
    probe(left, top) ||
    probe(right, top) ||
    probe(left, bottom) ||
    probe(right, bottom) ||
    probe(x, bottom)
  );
}
