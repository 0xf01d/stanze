/*
 The world: a Tiled map drawn on canvas, its collision grid, its zones, the
 spawn of a guest, the walking avatar of this page, and the canvas view that
 draws all of it. Every guest picks one of the sheets the
 asset folder ships, and the page draws an avatar for that sheet. The fallback
 face is drawn in the page, so a tree without a sheet still walks.

 What a key means, which key walks which way and how fast a step goes is not
 here: that is `keys.ts`. This file reads a binding through it and walks with it.
*/

import { ROOM_RE } from './config.js';
// What a key means and how fast it walks is `keys.ts`. This file calls the walk
// half of it; keys.ts imports `prefs.ts` and never this file, so the edge runs
// one way and there is no cycle.
import {
  isMoveKey,
  makePad,
  moveAxis,
  moveLabel,
  normalizeMoveKey,
  RUN_KEY,
  typing,
  WALK_SPEED,
  walkSpeed,
} from './keys.js';
// Every name below was exported from this file before the key module moved out,
// so each stays exported under the same name and from the same path. `boot.ts`
// reads the binding API from `world.js`, and `tools/move-test.mjs` and
// `tools/walk-speed-test.mjs` bundle this file by path and read its symbols out
// of the bundle rather than out of any one module.
export {
  formatMoveKeys,
  isMoveKey,
  legalMoveKey,
  MOVE_ARROWS,
  MOVE_AXES,
  MOVE_DEFAULT,
  MOVE_KEY_SLOTS,
  moveAxis,
  moveKeys,
  moveLabel,
  normalizeMoveKey,
  parseMoveKeys,
  RUN_MULTIPLIER,
  RUN_KEY,
  RUN_SPEED,
  setMoveKeys,
  WALK_SPEED,
  walkSpeed,
} from './keys.js';
export type { MoveKeys } from './keys.js';
import { load, store } from './prefs.js';
import * as zonesMod from './zones.js';
import { Zone, ZONE_CLASS, zoneList } from './zones.js';

// The geometry of the shipped art: the sheet on disk wins over any report
// written about it. A cell is 32 px, and the sheet's rows and columns are fixed
// by the art itself rather than by a table somewhere else.
export const TILE = 32;
// One avatar cell, and where its feet are drawn: the bottom of the cell.
export const CHAR_W = 32;
export const CHAR_H = 32;
export const CHAR_ORIGIN_Y = 32;
// The sheet is 4 rows top to bottom: S (front), W (side), E (side), N (back).
// A runtime direction is 0=down, 1=left, 2=right, 3=up.
const SHEET_ROW = [0, 1, 2, 3];
// Columns left to right are walk 0, walk 1, walk 2, idle. The walk ping-pongs,
// because 0,1,2 is a hobble.
const IDLE_FRAME = 3;
const WALK_ORDER = [0, 1, 2, 1];
const CHAR_FPS = 10;
export const CHAR_MOVE_MS = 1000 / CHAR_FPS;
// MAX_STEP is the longest a single collision probe may travel: half a tile, so
// a wall of one tile can never be jumped over by a fast frame.
const MAX_STEP = 16;
// ARRIVE_PX is how close a place a script asked for has to be before the walk
// calls it reached. It is under a pixel because the body's lower half is what
// the collision grid tests: a walk that stops a whole pixel short is a walk
// that never arrives, and one that overshoots to reach the exact number would
// be a position written rather than walked.
const ARRIVE_PX = 0.5;
// An avatar's depth is its foot, and two avatars are told apart by it.
export const AVATAR_SORT_OFFSET = 0;
// The halo under a guest is an ellipse this wide and this tall, and its rim is
// the lowest pixel the guest draws: the depth rule reads it so the halo can
// never be painted over the row the guest stands in.
export const HALO_RX = 10;
export const HALO_RY = 4;
// The hit box of an avatar: its lower half, so a head overlaps the wall behind
// it and a wall stops a footstep at the foot, not at the scalp.
const BODY_W = 20;
const BODY_H = 16;
const BODY_BASE = 2;

// An animated tile plays on the delay its tileset gives it. WorkAdventure
// refreshes on the same delay and clamps it to at least 16 ms with a fallback
// of 100 ms (docs/WA_PORT_NOTES.md §7), so a map can not ask the paint loop for
// a frame every millisecond and a missing duration is a slow blink and not a
// stall.
const ANIM_MIN_MS = 16;
const ANIM_FALLBACK_MS = 100;

// The four facings, in the order a position frame carries them.
export const DIR = ['down', 'left', 'right', 'up'];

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
  // anim is the frame list of a tile that carries one, keyed by the tile's id
  // inside this sheet (never by gid): the same sheet under a second firstgid
  // would otherwise need the table twice. A tile with no list never animates.
  anim: Map<number, { tileid: number; duration: number }[]>;
};

// One character sheet: the cell size, and per facing the column of the idle
// cell and the columns of the walk cycle, in the sheet's own row order or in
// the runtime order, depending on who filled it.
export type CharSheet = {
  image: HTMLImageElement;
  cellW: number;
  cellH: number;
  idle: Record<string, number>;
  walk: Record<string, number[]>;
  columns: number;
};

// ---------------------------------------------------------------- loading
function loadImage(src: string, signal?: AbortSignal): Promise<HTMLImageElement> {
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

// zoneObjects turns the object layers into the zone list: an object whose
// class is zone (or area, the older word) and its property bag. The shipped
// map writes label and maxUsers; the runtime reads name and capacity, so the
// author words are mapped here and nowhere else. A property with no WorkAdventure
// equivalent is ignored.
function zoneObjects(objects: any[]): any[] {
  const out: any[] = [];
  for (const layer of objects) {
    for (const obj of layer.objects) {
      if (!obj) continue;
      // The bag is read by its author words, never by a property: Tiled writes
      // an area as a rectangle beside an L, so a word of this code is also a
      // property name of a map.
      const props: Record<string, any> = {};
      for (const p of obj.properties || []) if (p && p.name) props[p.name] = p.value;
      const bag = props;
      // A WorkAdventure area is a plain object: what it is lives in its
      // properties (silent, jitsiRoom, exitUrl, start), and one whose properties
      // say nothing about a zone is a decoration with a name and is left out.
      // Tiled writes the class of an area as type and an older file writes
      // class, so both spellings are read; "area" is a class the zone reader
      // accepts, so it counts as no class here and the property bag is read.
      const classOf = obj.class !== undefined ? obj.class : obj.type;
      const classWord = String(classOf || '').toLowerCase();
      const wa =
        (!classWord || classWord === 'area') &&
        (typeof bag['silent'] === 'boolean' ||
          bag['silent'] === 'true' ||
          bag['jitsiRoom'] !== undefined ||
          bag['jitsiRoomProperty'] !== undefined ||
          bag['exitUrl'] !== undefined ||
          bag['start'] !== undefined);
      if (!wa && classWord !== ZONE_CLASS && classWord !== 'area') continue;
      // The two WorkAdventure names that mean what this tree means, and nothing
      // else: silent is a zone without a word, a jitsiRoom is a meeting room, and
      // an area that says neither is a plain area, never a place where a silent
      // tone mutes a guest by accident.
      let kind = String(bag['kind'] || '');
      if (wa && !kind && (typeof bag['silent'] === 'boolean' || bag['silent'] === 'true')) {
        kind = 'silent';
      }
      if (
        wa &&
        !kind &&
        (bag['jitsiRoom'] !== undefined || bag['jitsiRoomProperty'] !== undefined)
      ) {
        kind = 'meeting';
      }
      let rects: { x: number; y: number; w: number; h: number }[];
      const shape = obj.polygon || obj.polyline;
      if (obj.ellipse === true) rects = ellipseRects(obj);
      else if (Array.isArray(shape) && shape.length > 1) rects = polygonRects(obj, shape);
      else
        rects = [
          {
            x: Math.round(obj.x),
            y: Math.round(obj.y),
            w: Math.round(obj.width),
            h: Math.round(obj.height),
          },
        ];
      // WorkAdventure's own door and landing: a zone with an exitUrl carries a
      // guest to the room it names, and a zone marked start is where that room
      // puts them down. Both travel through the runtime zone and never through
      // a position frame.
      const exitUrl = bag['exitUrl'] !== undefined ? bag['exitUrl'] : bag['exiturl'];
      const exit = typeof exitUrl === 'string' ? exitUrl.trim() : '';
      const start = bag['start'] === true || bag['start'] === 'true';
      out.push({
        id: obj.name,
        name: bag['label'] || bag['name'] || obj.name,
        // The property bag of a Tiled zone is {kind, proximity, maxUsers}; the
        // runtime form is {kind, proximity, capacity}, and without these lines
        // a meeting room is a plain area that carries no talk.
        kind,
        proximity: bag['proximity'],
        capacity: bag['maxUsers'] !== undefined ? bag['maxUsers'] : bag['capacity'],
        rects,
        exit,
        start,
      });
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
// the broadcast on purpose.
const OWN_MAPS = /^(office|conference|floorlayer|anim|ellipse|parallax|scripted|evtshare|evtbad)$/;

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
// ones whose meaning is not in doubt, silent true and a jitsiRoom. A property
// with no equivalent here is ignored, as everywhere else.
function wamZones(doc: any): any[] {
  const out: any[] = [];
  for (const area of Array.isArray(doc.areas) ? doc.areas : []) {
    if (!area || typeof area !== 'object') continue;
    const props: Record<string, any> = {};
    for (const p of Array.isArray(area.properties) ? area.properties : [])
      if (p && p.name) props[p.name] = p.value;
    const bag = props;
    let kind = String(bag['kind'] || '');
    if (!kind && (bag['silent'] === true || bag['silent'] === 'true')) kind = 'silent';
    if (!kind && (bag['jitsiRoom'] !== undefined || bag['jitsiRoomProperty'] !== undefined))
      kind = 'meeting';
    const users = bag['maxUsersInAreaPropertyData'];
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
export async function loadWorld(room: string, signal?: AbortSignal): Promise<World> {
  if (!ROOM_RE.test(room)) throw new Error('bad room name');
  const base = '/world/';
  const own = mapPath(room);
  let map: any = null;
  // The .wam a room answered, when it answered one: its areas become zones and
  // its start area may be the spawn.
  let wam: any = null;
  let mapPathUsed = own;
  for (const path of mapCandidates(room)) {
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
  if (!map && own !== DEFAULT_MAP) {
    mapPathUsed = DEFAULT_MAP;
    map = await loadJSON(DEFAULT_MAP, signal);
  }
  if (!map || typeof map !== 'object') throw new Error('no map for ' + room);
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
    mapPathUsed !== DEFAULT_MAP && !OWN_MAPS.test(room)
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

  const paint = (target: CanvasRenderingContext2D, layer: any, data: number[]) => {
    const opacity = layer.opacity === undefined ? 1 : Number(layer.opacity);
    const alpha = Number.isFinite(opacity) ? Math.max(0, Math.min(1, opacity)) : 1;
    const count = Math.min(data.length, width * height);
    for (let i = 0; i < count; i++) {
      const gid = gidOf(Number(data[i]) || 0);
      if (!gid) continue;
      const dx = (i % width) * tw;
      const dy = Math.floor(i / width) * th;
      target.globalAlpha = alpha;
      const hit = lookup(gid);
      if (!hit) continue;
      const { frame, set } = hit;
      let op: AnimOp | null = null;
      if (frame) {
        op = {
          image: atlasImage as HTMLImageElement,
          sx: frame.x,
          sy: frame.y,
          w: frame.w,
          h: frame.h,
          alpha,
        };
        target.drawImage(op.image, op.sx, op.sy, op.w, op.h, dx, dy, tw, th);
      } else if (set) {
        const index = gid - set.firstgid;
        const sx = set.margin + (index % set.columns) * (set.tileWidth + set.spacing);
        const sy = set.margin + Math.floor(index / set.columns) * (set.tileHeight + set.spacing);
        op = { image: set.image, sx, sy, w: set.tileWidth, h: set.tileHeight, alpha };
        target.drawImage(set.image, sx, sy, set.tileWidth, set.tileHeight, dx, dy, tw, th);
        // The gid animates: its cell is marked and this paint is the op the
        // clock keeps replacing. The frame list is resolved here, so a repaint
        // is a drawImage and never a second read of the tileset.
        const list = set.anim.get(index);
        if (list) {
          const frames: { sx: number; sy: number }[] = [];
          const runs: number[] = [];
          let at = 0;
          for (const one of list) {
            frames.push({
              sx: set.margin + (one.tileid % set.columns) * (set.tileWidth + set.spacing),
              sy:
                set.margin + Math.floor(one.tileid / set.columns) * (set.tileHeight + set.spacing),
            });
            at += one.duration;
            runs.push(at);
          }
          op.frames = frames;
          op.runs = runs;
          animated.add(cellKey(target, i));
        }
      }
      if (!op || !animates) continue;
      const at = cellKey(target, i);
      const cell = cells.get(at);
      if (cell) cell.ops.push(op);
      else cells.set(at, { ctx: target, x: dx, y: dy, ops: [op] });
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
    paint(paintFor(scrollOf(layer)).ctx, layer, data);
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
          return Math.max(0, Math.min(height - 1, Math.floor(y / th)));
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
          return Math.max(0, Math.min(height - 1, Math.floor(bottom / th)));
        },
      };
    }
  }

  const grid = zoneGrid(zones);
  return {
    room,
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

// AVATARS is the pick WorkAdventure offers before a guest walks: a small list
// of sheets, and the one the page keeps under index. The list is what the
// asset folder ships, so a tree with more sheets needs only this row.
export const AVATARS = [
  { name: 'pipoya 1', image: '/world/avatars/player-1.png' },
  { name: 'pipoya 2', image: '/world/avatars/player-2.png' },
  { name: 'pipoya 3', image: '/world/avatars/player-3.png' },
  { name: 'pipoya 4', image: '/world/avatars/player-4.png' },
] as const;

// avatarIndex is the sheet this page picked, kept between visits.
export function avatarIndex(): number {
  const raw = parseInt(load('avatar') || '0', 10);
  return Number.isInteger(raw) && raw >= 0 && raw < AVATARS.length ? raw : 0;
}

export function setAvatar(index: number) {
  const n = Math.max(0, Math.min(AVATARS.length - 1, Math.floor(Number(index) || 0)));
  store('avatar', String(n));
}

// rollAvatar picks a sheet at random, once per join: the character is the
// sender's and travels with the frames. The menu overrides it, and travels too.
export function rollAvatar(): number {
  const n = Math.floor(Math.random() * AVATARS.length) || 0;
  store('avatar', String(n));
  return n;
}

// sheetOf reads one 96 x 128 sheet: three walk cells and no idle cell, four
// rows top to bottom. The idle is the first cell of the row and the walk is the
// three in a ping pong, so the sheet needs no padded column.
function sheetOf(image: HTMLImageElement): CharSheet {
  const idle: Record<string, number> = {};
  const walk: Record<string, number[]> = {};
  for (const dir of DIR) {
    idle[dir] = 0;
    walk[dir] = [0, 1, 2, 1];
  }
  return { image, cellW: CHAR_W, cellH: CHAR_H, idle, walk, columns: 3 };
}

// loadSheets reads every sheet of the pick once. A sheet that does not load is
// left out of the pick, so a guest is never given a blank avatar.
export async function loadSheets(signal?: AbortSignal): Promise<CharSheet[]> {
  const out: CharSheet[] = [];
  for (const one of AVATARS) {
    try {
      out.push(sheetOf(await loadImage(one.image, signal)));
    } catch {
      // The next sheet of the list is the fallback.
    }
  }
  if (!out.length) out.push(defaultSheet());
  return out;
}

// sheetFor answers the sheet of one guest: the own pick, or the sheet a remote
// sent with its frames, clamped to this list. The peer id hash is the fallback
// before the first frame lands.
export function sheetFor(id: string, sheets: CharSheet[], mine: boolean, index = -1): CharSheet {
  if (!mine && index < 0) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0;
    index = Math.abs(h);
  }
  const n = Math.max(
    0,
    Math.min(sheets.length - 1, Math.floor(Number(mine ? avatarIndex() : index) || 0)),
  );
  return sheets[n];
}

// defaultSheet is the character of a page whose sheet did not load: it is
// drawn here, so the fallback costs no request and no file.
function defaultSheet(): CharSheet {
  const cols = 4;
  const canvas = document.createElement('canvas');
  canvas.width = CHAR_W * cols;
  canvas.height = CHAR_H * SHEET_ROW.length;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#4a6fa5';
    for (let row = 0; row < SHEET_ROW.length; row++) {
      for (let col = 0; col < cols; col++) {
        ctx.fillRect(col * CHAR_W + 8, row * CHAR_H + 6, 16, 22);
      }
    }
  }
  const idle: Record<string, number> = {};
  const walk: Record<string, number[]> = {};
  for (const dir of DIR) {
    idle[dir] = IDLE_FRAME;
    walk[dir] = [...WALK_ORDER];
  }
  return {
    image: canvas as unknown as HTMLImageElement,
    cellW: CHAR_W,
    cellH: CHAR_H,
    idle,
    walk,
    columns: cols,
  };
}

// ---------------------------------------------------------------- walking
// Walker is the local avatar: its position, its facing, its walk frame, and
// the one rule that a wall stops a footstep.
export class Walker {
  x: number;
  y: number;
  dir = 0;
  moving = false;
  // running is true while the modifier and a direction are held. The walk clock
  // is scaled by the speed, so the sheet frames of a run follow without it; it
  // is kept for the tests and for anything that wants to say "running".
  running = false;
  // goal is a place a map script asked this guest to walk to, and goalSpeed the
  // pixels per second it asked to walk there at. A goal is walked, never
  // written: the step below drives it through the same collision and the same
  // MAX_STEP slices a held key goes through, one axis at a time, so a script can
  // not put a guest through a wall. A held direction cancels it, which is what
  // makes the controls the guest's: the person at the keyboard wins.
  private goal: { x: number; y: number } | null = null;
  private goalSpeed = WALK_SPEED;
  private frame = 0;
  private clock = 0;
  private world: World;

  constructor(world: World, start: { x: number; y: number }) {
    this.world = world;
    this.x = start.x;
    this.y = start.y;
  }

  // moveTo sets the place a script asked this guest to walk to. The place is
  // already clamped to the map by the caller (`playerapi.ts`), and the walk
  // itself is this class's: nothing here assigns x or y, so a goal is not a
  // teleport and the goal is dropped by `step` the moment it can not advance.
  moveTo(x: number, y: number, speed: number) {
    this.goal = { x, y };
    this.goalSpeed = speed > 0 && Number.isFinite(speed) ? speed : WALK_SPEED;
  }

  // goalAt is the place a move is walking to, for the tests and for anything
  // that wants to say whether a guest is on its way somewhere.
  get goalAt(): { x: number; y: number } | null {
    return this.goal ? { ...this.goal } : null;
  }

  // step advances the avatar by one frame of time with the keys held now. A
  // diagonal is normalised, so a corner is not walked twice as fast, and each
  // axis is tried alone, so a wall on one side still lets the other slide. The
  // run modifier multiplies the speed and the walk clock by the same factor, so
  // the feet keep pace with the ground under them.
  //
  // A direction held cancels a script's goal before anything else, so the guest
  // always has the last word about where it walks. With no key held and a goal
  // set, the goal is the direction and the speed is the one the script asked
  // for, bounded by the caller.
  step(dt: number, keys: Set<string>) {
    const { dx, dy } = moveAxis(keys);
    if (dx !== 0 || dy !== 0) this.goal = null;
    const aim = dx !== 0 || dy !== 0 ? { dx, dy } : this.goalAxis();
    this.moving = aim.dx !== 0 || aim.dy !== 0;
    this.running = this.moving && (this.goal ? false : keys.has(RUN_KEY));
    if (!this.moving) {
      this.clock = 0;
      this.frame = 0;
      return;
    }
    const { dx: ax, dy: ay } = aim;
    // A single axis decides the facing; a diagonal keeps the last one, so the
    // sprite does not flicker between two rows every frame.
    if (ax !== 0 && ay === 0) this.dir = ax < 0 ? 1 : 2;
    else if (ay !== 0 && ax === 0) this.dir = ay < 0 ? 3 : 0;
    const ms = Math.min(Math.max(dt, 0), 100);
    const speed = this.goal ? this.goalSpeed : walkSpeed(this.running);
    const len = Math.hypot(ax, ay) || 1;
    let moveX = (ax / len) * speed * (ms / 1000);
    let moveY = (ay / len) * speed * (ms / 1000);
    // A goal is landed on, never overshot. A frame at the run speed covers 50 px
    // and a goal can be four pixels away: without this the walker would step
    // past it, turn round on the next frame and oscillate for ever around a place
    // it was asked to stand on. The step is therefore cut to the gap on each
    // axis, so the last frame of a scripted walk is short and the guest stops on
    // the place the script named.
    if (this.goal) {
      moveX = Math.sign(moveX) * Math.min(Math.abs(moveX), Math.abs(this.goal.x - this.x));
      moveY = Math.sign(moveY) * Math.min(Math.abs(moveY), Math.abs(this.goal.y - this.y));
    }
    // A running frame covers up to 60 px, which is most of two tiles, and one
    // collision probe at the far end of it would walk through a one tile wall.
    // The step is therefore cut into pieces no longer than half a tile, and each
    // piece is tried alone on each axis, so a corner still slides.
    const pieces = Math.max(1, Math.ceil(Math.max(Math.abs(moveX), Math.abs(moveY)) / MAX_STEP));
    let moved = false;
    for (let i = 0; i < pieces; i++) {
      const stepX = moveX / pieces;
      const stepY = moveY / pieces;
      if (stepX && !this.world.collision(this.x + stepX, this.y)) {
        this.x += stepX;
        moved = true;
      }
      if (stepY && !this.world.collision(this.x, this.y + stepY)) {
        this.y += stepY;
        moved = true;
      }
    }
    this.clock += ms * (speed / WALK_SPEED);
    // A run fills the walk clock 2.5 times as fast, so one frame of the screen
    // can be two frames of the sheet. The loop is bounded by the clamped dt.
    while (this.clock >= CHAR_MOVE_MS) {
      this.clock -= CHAR_MOVE_MS;
      this.frame++;
    }
    this.arrive(moved);
  }

  // goalAxis turns the goal into one step of the walk: the sign of each axis,
  // and zero on an axis already within a pixel of the goal. A walk to a corner
  // is therefore still a walk, and it arrives on both axes rather than
  // oscillating around one of them.
  private goalAxis(): { dx: number; dy: number } {
    const goal = this.goal;
    if (!goal) return { dx: 0, dy: 0 };
    const gapX = goal.x - this.x;
    const gapY = goal.y - this.y;
    if (Math.abs(gapX) <= ARRIVE_PX && Math.abs(gapY) <= ARRIVE_PX) {
      this.goal = null;
      return { dx: 0, dy: 0 };
    }
    const dx = Math.abs(gapX) > ARRIVE_PX ? Math.sign(gapX) : 0;
    const dy = Math.abs(gapY) > ARRIVE_PX ? Math.sign(gapY) : 0;
    return { dx, dy };
  }

  // arrive ends the walk when it reached the goal, and ends it when the last
  // frame could not move: a wall, or the edge of the map. Both are the script's
  // goal being satisfied as far as the map allows, and neither is an error a
  // script has to hear about. A person's walk holds no goal and pays one branch.
  private arrive(moved: boolean) {
    const goal = this.goal;
    if (!goal) return;
    if (Math.abs(goal.x - this.x) <= ARRIVE_PX && Math.abs(goal.y - this.y) <= ARRIVE_PX) {
      this.goal = null;
      return;
    }
    // The walk was cut short by a wall or by the map's own edge: the goal is as
    // far as this map allows and pressing on would keep the walker `moving`
    // against a wall for ever, which is a position frame every 30 ms and a
    // guest's sheet playing a walk it is not walking.
    if (!moved) this.goal = null;
  }

  // cell is the sheet cell of the current facing and step: the row of the
  // facing, the idle column when still, the walk cycle when moving.
  cell(sheet: CharSheet): { col: number; row: number } {
    const name = DIR[this.dir] || DIR[0];
    const row = SHEET_ROW[this.dir] ?? 0;
    if (!this.moving) return { col: sheet.idle[name] ?? IDLE_FRAME, row };
    const walk = sheet.walk[name] && sheet.walk[name].length ? sheet.walk[name] : WALK_ORDER;
    return { col: walk[this.frame % walk.length], row };
  }
}

// ---------------------------------------------------------------- the view
// One drawn avatar: where it is, which way it faces, and its name. The local
// one carries its walker, so the view and the input agree on every pixel. A
// guest out of this page's conversation is drawn grey, so a look at the map
// says exactly who is being heard, and a guest whose camera is on carries the
// camera mark beside its name.
export type Avatar = {
  id: string;
  name: string;
  x: number;
  y: number;
  dir: number;
  moving: boolean;
  sheet: CharSheet;
  local?: boolean;
  heard?: boolean;
  camera?: boolean;
};

// panClamp keeps a dragged window on the map. The camera is the follow camera
// (`follow`) plus the pan, and it never leaves [0, max], where max is the map's
// pixel size minus the window. The answer is whole pixels, for the same reason
// the camera is: half a pixel of shift would blur every edge of a pixel art
// map. A window wider than the map has one place, so the pan there only moves
// the camera to zero and no further.
export function panClamp(
  panX: number,
  panY: number,
  followX: number,
  followY: number,
  maxX: number,
  maxY: number,
): { x: number; y: number } {
  return {
    x: Math.round(Math.max(-followX, Math.min(maxX - followX, panX))),
    y: Math.round(Math.max(-followY, Math.min(maxY - followY, panY))),
  };
}

// panStarts decides whether a pointer press on `target` is a drag of the map.
// A press on a control is the control's: the walk pad and its keys are buttons
// over the map, and a press that became a pan would take the finger off the
// button it was meant to hold. The canvas itself, and anything that is neither
// a control nor over one, starts a drag.
const CONTROL = 'button, a, input, select, textarea, .world-pad';
export function panStarts(target: EventTarget | null, canvas: EventTarget | null): boolean {
  if (target === null) return false;
  if (target === canvas) return true;
  const node = target as { closest?: (selector: string) => unknown };
  if (typeof node.closest !== 'function') return false;
  return !node.closest(CONTROL);
}

// WorldView draws the map and the avatars on one canvas: one pre-blitted floor,
// a window of it, the avatars sorted by their feet, and every pixel on a whole
// step of the map pixel. A hidden page draws no frame at all.
export class WorldView {
  readonly canvas: HTMLCanvasElement;
  readonly world: World;
  avatars = new Map<string, Avatar>();
  // frames is read by the browser test: a map that never drew is a map that
  // failed.
  frames = 0;
  // near is the bubble set of the proximity layer, drawn beside the name of a
  // guest that hears this page.
  near = new Set<string>();
  // ctx, scale and the camera are read by the browser test, which judges a
  // pixel of this canvas against the map under it; nothing else reads them.
  ctx: CanvasRenderingContext2D;
  private held = new Set<string>();
  private dirty = true;
  private raf = 0;
  scale = 1;
  camX = 0;
  camY = 0;
  // panX and panY are how far a drag has pulled the window away from the camera
  // that follows the avatar, in screen pixels. The camera is the follow camera
  // minus these, the clamp keeps them inside the map, and a walk key or a step
  // puts them back to zero. Read by the browser test, like camX.
  panX = 0;
  panY = 0;
  // panFrom is the pointer that has hold of the map: its id and where the drag
  // started, so a move is measured from the press and not accumulated frame by
  // frame.
  private panFrom: { id: number; x: number; y: number; panX: number; panY: number } | null = null;
  // walker keys can be held by a map for a while (WA.controls
  // disablePlayerControls, `navapi.ts`). The hold is a clock this view reads on
  // every frame it draws and on every key it is handed, never a timer: a tab that
  // is hidden pays nothing, and a key pressed while a hold is on is dropped
  // rather than queued, so the guest is not walked the moment it lapses. The
  // deadline is the page's and the page enforces it: this is the one place the
  // keys are spent, so it is the one place a hold has to be asked.
  private holdUntil = 0;
  // onHold is what the page binds to draw the banner and to hear that a hold
  // ended, so the countdown is painted from the same clock the keys are read
  // from. It takes the milliseconds left, and 0 for "walking again".
  onHold: ((leftMs: number) => void) | null = null;
  private onPointerDown = (event: PointerEvent) => this.startPan(event);
  private onPointerMove = (event: PointerEvent) => this.movePan(event);
  private onPointerUp = (event: PointerEvent) => this.endPan(event);
  private last = 0;
  // pad is the four arrow buttons a touch screen walks with; a mouse never
  // sees it.
  private pad: HTMLElement | null = null;
  private observer: ResizeObserver | null = null;
  private onKeyDown = (event: KeyboardEvent) => this.key(event, true);
  private onKeyUp = (event: KeyboardEvent) => this.key(event, false);
  // A tab that loses the focus while Shift is down never sees the keyup, and a
  // stuck modifier is a guest that runs to the next wall. The walk keys are
  // dropped with it, for the same reason.
  private onBlur = () => {
    if (!this.held.size) return;
    this.held.clear();
    this.dirty = true;
  };

  constructor(canvas: HTMLCanvasElement, world: World) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('no 2d context');
    this.ctx = ctx;
    this.world = world;
    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', moveLabel());
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.pad = makePad(canvas, (key, down) => this.touch(key, down));
    // A drag of the map to look around. The listeners live on the canvas, so a
    // press on the pad (a sibling over the canvas) never reaches them; the
    // control test is the belt for a press that lands on a control drawn inside
    // the canvas box.
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    if (typeof ResizeObserver === 'function') {
      const observe = new ResizeObserver(() => {
        this.dirty = true;
      });
      observe.observe(canvas);
      this.observer = observe;
    }
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  // holdKeys takes the walk keys away for `ms` and answers how long it took them,
  // 0 when a hold is already on. It clears the keys held now, so a guest walking
  // when the hold lands stops where they stand rather than at the next release,
  // and it refuses to extend a live hold: a script that calls this in a loop gets
  // a pause and never a leash.
  holdKeys(ms: number, now: number = Date.now()): number {
    if (this.holdUntil > now) return 0;
    this.held.clear();
    this.dirty = true;
    this.holdUntil = now + (Number.isFinite(ms) && ms > 0 ? ms : 0);
    this.onHold?.(this.holdLeft(now));
    return this.holdUntil - now;
  }

  // releaseKeys ends a hold early. It is a courtesy to a map that called restore
  // and not the thing a hold depends on: `heldKeys` ends one at its deadline even
  // when nobody calls this.
  releaseKeys(now: number = Date.now()): boolean {
    if (this.holdUntil <= now) return false;
    this.holdUntil = 0;
    this.dirty = true;
    this.onHold?.(0);
    return true;
  }

  // holdLeft is how many milliseconds of hold are left, on this page's clock. It
  // is arithmetic and not a counter, so a hidden tab, a throttled frame and a
  // clock that jumped all agree with the deadline rather than with a timer that
  // had to fire.
  holdLeft(now: number = Date.now()): number {
    const left = this.holdUntil - now;
    return left > 0 ? left : 0;
  }

  // heldKeys answers whether the walk keys are off right now. `touch` and `key`
  // ask it before they add a key and `tick` asks it to end a hold that has run
  // out, so the one clock is read in the one place the keys are decided.
  heldKeys(now: number = Date.now()): boolean {
    return this.holdUntil > now;
  }

  // touch is one arrow button of the pad: it holds the same key a finger on a
  // keyboard would, so the walker needs no second path. The pad walks only; a
  // run on a touch screen would need a second thumb, so it is not offered.
  private touch(key: string, down: boolean) {
    if (!isMoveKey(key)) return;
    // A hold is a pause on the walk and not on the pad: the button that holds a
    // key is dropped with the keyboard's, so a guest can not walk with a thumb
    // through a hold that stopped their fingers.
    if (down && this.heldKeys()) return;
    if (down) {
      if (document.visibilityState === 'visible') this.held.add(key);
      // A pad press is a walk: the same snap back the keyboard gets.
      this.panBack();
    } else {
      this.held.delete(key);
    }
    this.dirty = true;
  }

  // startPan begins a drag of the map. It never walks the avatar: a press on a
  // control (the pad, a link, a field) is that control's, and the map is left
  // alone. The pointer is captured so a drag that leaves the canvas keeps
  // arriving, which is what makes a fast flick work over the pad as well.
  private startPan(event: PointerEvent) {
    if (this.panFrom) return;
    // A right button or a middle one is not a drag of the map.
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (!panStarts(event.target, this.canvas)) return;
    const size = this.panMax();
    if (size.x <= 0 && size.y <= 0) return;
    // The press is not swallowed: a click on the canvas still focuses it. The
    // drag itself is what needs the pointer, and `movePan` prevents the default
    // there, where the browser would start a scroll of the page instead.
    this.panFrom = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      panX: this.panX,
      panY: this.panY,
    };
    try {
      this.canvas.setPointerCapture(event.pointerId);
    } catch {
      // A pointer that cannot be captured still pans: the events arrive while
      // it is over the canvas, which is where a drag happens.
    }
  }

  // movePan follows the pointer: the window moves the other way, the way a map
  // is dragged under a hand, and the clamp keeps it on the map. A drag that is
  // already at the edge marks nothing, so the canvas is not repainted for a
  // hand that is only rubbing the border.
  private movePan(event: PointerEvent) {
    const from = this.panFrom;
    if (!from || from.id !== event.pointerId) return;
    event.preventDefault();
    this.panTo(from.panX - (event.clientX - from.x), from.panY - (event.clientY - from.y));
  }

  // endPan lets the map go. The offset stays where the hand left it, so a guest
  // can look around and then walk: the next key or step is what brings the
  // camera back.
  private endPan(event: PointerEvent) {
    const from = this.panFrom;
    if (!from || from.id !== event.pointerId) return;
    this.panFrom = null;
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      // Already released, or never captured: nothing to let go of.
    }
  }

  // panMax is how far the window can travel from the map's own edge: the map in
  // screen pixels minus the canvas, and nothing when the map is smaller than the
  // window (one place, no pan).
  private panMax(): { x: number; y: number } {
    const width = this.canvas.width || 0;
    const height = this.canvas.height || 0;
    // A canvas that has not been fitted yet has no window, so it has no travel:
    // the first drag of a view that has never drawn is a drag of nothing.
    if (!width || !height) return { x: 0, y: 0 };
    return {
      x: Math.max(0, Math.round(this.world.widthPx * this.scale - width)),
      y: Math.max(0, Math.round(this.world.heightPx * this.scale - height)),
    };
  }

  // panTo sets the drag offset and asks for the frame it changes. The offset is
  // in screen pixels and is clamped against the camera that follows the avatar,
  // which is where it is applied: the camera is that follow camera minus this.
  panTo(x: number, y: number) {
    const follow = this.followCamera();
    const max = this.panMax();
    const at = panClamp(x, y, follow.x, follow.y, max.x, max.y);
    if (at.x === this.panX && at.y === this.panY) return;
    this.panX = at.x;
    this.panY = at.y;
    this.dirty = true;
  }

  // panBack drops the drag offset, so the camera follows the avatar again. It is
  // what a walk key and a step call; it is a no-op once the offset is zero, so a
  // held key does not repaint a map that is already under the camera.
  panBack() {
    if (!this.panX && !this.panY) return;
    this.panX = 0;
    this.panY = 0;
    this.dirty = true;
  }

  // followCamera is where the camera would sit with no drag: the avatar at the
  // centre of the window, on whole pixels, kept on the map. It is the one place
  // the follow camera is worked out, so a drag and a walk agree on it.
  private followCamera(): { x: number; y: number } {
    const width = this.canvas.width;
    const height = this.canvas.height;
    const local = this.local;
    const max = this.panMax();
    if (!local) return { x: 0, y: 0 };
    // The camera has no sub pixel: half a pixel of shift would blur every edge
    // of a pixel art map.
    const wantX = local.x * this.scale - width / 2;
    const wantY = local.y * this.scale - height / 2;
    return {
      x: Math.round(Math.max(0, Math.min(max.x, wantX))),
      y: Math.round(Math.max(0, Math.min(max.y, wantY))),
    };
  }

  // keys is the set of keys held now, for the walker of this page.
  get keys(): Set<string> {
    return this.held;
  }

  destroy() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.panFrom = null;
    // A view is rebuilt on every join: a connected observer keeps the old canvas.
    if (this.observer) this.observer.disconnect();
    this.observer = null;
    if (this.pad && this.pad.parentNode) this.pad.parentNode.removeChild(this.pad);
    this.pad = null;
    this.avatars.clear();
    this.held.clear();
  }

  private key(event: KeyboardEvent, down: boolean) {
    // A key is normalised before it is compared: a run holds Shift, and a held
    // Shift turns `d` into `D` in the event. The stored binding is lowercase, so
    // the shift of a run would otherwise stop the walk it was meant to quicken.
    const key = normalizeMoveKey(event.key);
    if (!isMoveKey(key) || typing(event)) return;
    // Only the page the visitor is looking at walks: two tabs of one room
    // must not walk together.
    if (down && document.visibilityState !== 'visible') return;
    // A map may hold the walk keys for a while (`WA.controls`
    // disablePlayerControls). A key pressed during the hold is dropped, not
    // queued, so the guest does not start walking the instant it lapses, and the
    // preventDefault still runs: the arrow keys must not scroll the page either
    // while the map is talking.
    if (down && this.heldKeys()) {
      event.preventDefault();
      return;
    }
    if (down) {
      this.held.add(key);
      // A walk key is a walk: the map comes back under the avatar.
      this.panBack();
      event.preventDefault();
    } else {
      this.held.delete(key);
    }
    this.dirty = true;
  }

  // mark asks for a frame: a change from outside the loop (a peer appeared, a
  // name arrived) is neither a key press nor a walker step.
  mark() {
    this.dirty = true;
  }

  // local is the avatar of this page.
  get local(): Avatar | undefined {
    for (const one of this.avatars.values()) if (one.local) return one;
    return undefined;
  }

  // fit sizes the canvas to its box and picks the zoom. A whole number of
  // pixels per map pixel keeps pixel art crisp; a narrow window takes the
  // largest fraction that still shows two tiles of the map.
  fit() {
    const width = this.canvas.clientWidth || 0;
    const height = this.canvas.clientHeight || 0;
    if (!width || !height) return;
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    const want = Math.floor(width / 320);
    this.scale = want >= 1 ? Math.min(3, want) : Math.max(0.5, width / 320);
  }

  private tick(time: number) {
    const dt = this.last ? time - this.last : 16;
    this.last = time;
    // The clock of the map's tile animation runs before the walker: a cell that
    // moved frame is a stale window, so the frame is drawn on this pass instead
    // of one requestAnimationFrame later. A map with no animation answers false
    // and costs one property read.
    if (document.visibilityState === 'visible' && this.world.anim && this.world.anim.tick(time))
      this.dirty = true;
    // A hold on the walk keys is ended here, on the frame the page draws, from
    // the clock the hold was set with. This is the whole self-restoring half of
    // WA.controls: a script that asked once and threw on the next line has
    // already had its effect, and the keys come back anyway because the page
    // asks this clock and not the script that set it.
    if (this.holdUntil && this.holdUntil <= Date.now()) {
      this.holdUntil = 0;
      this.dirty = true;
      this.onHold?.(0);
    }
    const local = this.local as (Avatar & { walker?: Walker }) | undefined;
    if (local && local.walker && document.visibilityState === 'visible') {
      const walker = local.walker;
      walker.step(dt, this.held);
      if (
        walker.x !== local.x ||
        walker.y !== local.y ||
        walker.dir !== local.dir ||
        walker.moving !== local.moving
      ) {
        local.x = walker.x;
        local.y = walker.y;
        local.dir = walker.dir;
        local.moving = walker.moving;
        // A step is the guest walking: the map comes back under the avatar,
        // the same way a key does. A still walker leaves the drag where it is.
        if (walker.moving) this.panBack();
        this.dirty = true;
      }
    }
    if (this.dirty) {
      this.dirty = false;
      this.draw();
    }
    this.raf = requestAnimationFrame((t) => this.tick(t));
  }

  // draw paints one frame: the visible window of the floor, then every avatar
  // in the window with its feet sorted, then its name.
  draw() {
    this.fit();
    const ctx = this.ctx;
    const width = this.canvas.width;
    const height = this.canvas.height;
    if (!width || !height) return;
    const local = this.local;
    if (local) {
      // The camera is the follow camera plus the drag offset, on whole pixels:
      // half a pixel of shift would blur every edge of a pixel art map. The
      // offset is clamped here as well as in panTo, because a resize can shrink
      // the map's travel under an offset that was legal when the drag ended.
      const follow = this.followCamera();
      const max = this.panMax();
      const pan = panClamp(this.panX, this.panY, follow.x, follow.y, max.x, max.y);
      this.panX = pan.x;
      this.panY = pan.y;
      this.camX = follow.x + pan.x;
      this.camY = follow.y + pan.y;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = this.scale % 1 !== 0;
    ctx.fillStyle = '#1d1d20';
    ctx.fillRect(0, 0, width, height);
    // Only the window the camera holds is copied out of each canvas, so a big
    // map costs what the window costs and not what the map costs. A canvas with
    // a scroll factor below 1 moves slower than the camera, so its own window is
    // its own: the factor times the camera, clamped to the map it holds. A
    // factor 1 layer is the camera itself, which is the one copy this used to
    // make.
    const x0 = Math.max(0, Math.floor(this.camX / this.scale));
    const y0 = Math.max(0, Math.floor(this.camY / this.scale));
    const x1 = Math.min(this.world.widthPx, Math.ceil((this.camX + width) / this.scale) + 1);
    const y1 = Math.min(this.world.heightPx, Math.ceil((this.camY + height) / this.scale) + 1);
    const view = { x0, y0, x1, y1 };
    for (const one of this.world.tiles) {
      // sx of 1 is the map, and it is copied at the camera exactly so the edge
      // test that follows (and the pixel reader of the browser suite) sees the
      // map where it has always been.
      const ox = one.sx === 1 ? this.camX : Math.round(this.camX * one.sx);
      const oy = one.sy === 1 ? this.camY : Math.round(this.camY * one.sy);
      const bx = Math.max(0, Math.floor(ox / this.scale));
      const by = Math.max(0, Math.floor(oy / this.scale));
      const ex = Math.min(this.world.widthPx, Math.ceil((ox + width) / this.scale) + 1);
      const ey = Math.min(this.world.heightPx, Math.ceil((oy + height) / this.scale) + 1);
      if (ex <= bx || ey <= by) continue;
      ctx.drawImage(
        one.canvas,
        bx,
        by,
        ex - bx,
        ey - by,
        bx * this.scale - ox,
        by * this.scale - oy,
        (ex - bx) * this.scale,
        (ey - by) * this.scale,
      );
    }
    ctx.setTransform(this.scale, 0, 0, this.scale, -this.camX, -this.camY);
    // The sort is by foot line, and the overhead paint goes between the guests:
    // the band of a map row is drawn before the first guest whose foot line has
    // left that row, so a plant covers the guest behind it and never the guest
    // standing in front of it. A guest's foot line is its `y`: that is the
    // bottom of the cell, which is where the feet are drawn (CHAR_ORIGIN_Y).
    // With no overhead layer one plain loop runs.
    const list = [...this.avatars.values()]
      .filter(
        (one) =>
          one.x + CHAR_W >= view.x0 &&
          one.x - CHAR_W <= view.x1 &&
          one.y >= view.y0 &&
          one.y - CHAR_H <= view.y1,
      )
      .sort((a, b) => a.y - b.y || (a.id < b.id ? -1 : 1));
    const above = this.world.above;
    if (!above) {
      for (const one of list) this.drawAvatar(one);
    } else {
      const w = this.world.widthPx;
      let band = 0;
      // A band of an above layer with a scroll factor is copied at that factor,
      // the same way the floor canvas is: without it the overhead paint would
      // drift against the floor under it as the camera moves.
      const ox = above.sx === 1 ? this.camX : Math.round(this.camX * above.sx);
      const oy = above.sy === 1 ? this.camY : Math.round(this.camY * above.sy);
      const flush = (row: number) => {
        while (band < row) {
          const y = band * above.band;
          // The transform is already the camera, so a band is moved by the
          // difference between the camera and the factor's own offset: at
          // factor 1 the two are one number and the band lands where it always
          // did.
          ctx.drawImage(
            above.rows,
            0,
            y,
            w,
            above.band,
            (this.camX - ox) / this.scale,
            y + (this.camY - oy) / this.scale,
            w,
            above.band,
          );
          band++;
        }
      };
      // A guest is drawn before the band its sprite ends in, so the overhead
      // paint goes down first and the guest lands on top of whatever it stands
      // in front of. Sorting by the foot cannot say this: two guests in one band
      // at different foot lines still have to be on the same side of the band
      // between them. Band by band, then by foot line, is what a guest sees.
      const where = new Map<Avatar, number>();
      for (const one of list) where.set(one, above.cover(one.x, one.y, CHAR_H, HALO_RY));
      const ordered = [...list].sort(
        (a, b) =>
          (where.get(a) as number) - (where.get(b) as number) ||
          a.y - b.y ||
          (a.id < b.id ? -1 : 1),
      );
      for (const one of ordered) {
        flush(where.get(one) as number);
        this.drawAvatar(one);
      }
      flush(above.row(0, above.heightPx) + 1);
      flush(height);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.frames++;
  }

  private drawAvatar(one: Avatar) {
    const ctx = this.ctx;
    const sheet = one.sheet;
    const name = DIR[one.dir] || DIR[0];
    const walk = sheet.walk[name] && sheet.walk[name].length ? sheet.walk[name] : WALK_ORDER;
    // This page's avatar draws from its walker, which counts its own frames: a
    // run advances them 2.5 times as fast, so the feet keep pace with the ground.
    // A guest draws from the clock, because its frames arrive and its walk does
    // not exist on this page.
    const mine = one.local ? (one as Avatar & { walker?: Walker }).walker : undefined;
    const at = mine ? mine.cell(sheet) : null;
    const col = at
      ? at.col
      : one.moving
        ? walk[Math.floor(performance.now() / CHAR_MOVE_MS) % walk.length]
        : (sheet.idle[name] ?? IDLE_FRAME);
    const row = at ? at.row : (SHEET_ROW[one.dir] ?? 0);
    const dx = Math.round(one.x - CHAR_W / 2);
    const dy = Math.round(one.y - CHAR_ORIGIN_Y);
    // A guest this page is not in a conversation with is drawn grey: the media
    // is not routed and the map says so without a word.
    const heard = one.local || this.near.has(one.id);
    if (!heard) ctx.filter = 'grayscale(1) brightness(0.72)';
    if (one.local) {
      // A soft disc under the foot: this one is you.
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.ellipse(Math.round(one.x), Math.round(one.y), HALO_RX, HALO_RY, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(
      sheet.image,
      col * sheet.cellW,
      row * sheet.cellH,
      sheet.cellW,
      sheet.cellH,
      dx,
      dy,
      sheet.cellW,
      sheet.cellH,
    );
    ctx.filter = 'none';
    // The name is drawn in map pixels, so it scales with the avatar and never
    // blurs differently from it.
    const label = String(one.name || '').trim() || String(one.id || '').slice(0, 6);
    ctx.font = '8px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const top = dy - 2;
    const wide = Math.ceil(ctx.measureText(label).width) + 4;
    ctx.globalAlpha = 0.6;
    ctx.fillStyle = '#000000';
    ctx.fillRect(Math.round(one.x - wide / 2), top - 9, wide, 9);
    ctx.globalAlpha = 1;
    ctx.fillStyle = one.local ? '#9fe3ff' : '#ffffff';
    ctx.fillText(label, Math.round(one.x), top);
    if (!one.local && this.near.has(one.id)) {
      ctx.fillStyle = '#57d957';
      ctx.beginPath();
      ctx.arc(Math.round(one.x + wide / 2) + 1, top - 5, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    // The camera mark: a small lens beside the name of a guest whose own flags
    // say its camera is on.
    if (!one.local && one.camera) {
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(Math.round(one.x - wide / 2) - 6, top - 8, 4, 3);
      ctx.fillRect(Math.round(one.x - wide / 2) - 1, top - 7, 1, 1);
    }
  }

  // debug hands the map and the view to the browser test, so a pixel of the
  // canvas can be judged against what the map holds there. It reads; it never
  // changes a draw.
  debug(): { map: World; view: WorldView } {
    return { map: this.world, view: this };
  }

  // marks takes the camera flag of every remote, so a name tag says when a
  // guest holds a camera. It repaints only on a change.
  marks(cams: Map<string, boolean>) {
    let dirty = false;
    for (const one of this.avatars.values()) {
      if (one.local) continue;
      const cam = !!cams.get(one.id);
      if (!!one.camera !== cam) {
        one.camera = cam;
        dirty = true;
      }
    }
    if (dirty) this.dirty = true;
  }

  // paintNear takes the conversation set of this tick and repaints only on a
  // change.
  paintNear(ids: string[]) {
    const next = new Set(ids);
    if (next.size !== this.near.size || ids.some((id) => !this.near.has(id))) {
      this.near = next;
      this.dirty = true;
    }
  }
}
