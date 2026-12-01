/*
 The world on screen: the character sheets a guest is drawn from, the walking
 avatar of this page, and the canvas view that draws all of it over the map it
 loaded. Every guest picks one of the sheets the asset folder ships, and the page
 draws an avatar for that sheet. The fallback face is drawn in the page, so a
 tree without a sheet still walks.

 What a key means, which key walks which way and how fast a step goes is not
 here: that is `keys.ts`. This file reads a binding through it and walks with it.

 The map itself is not here either: the Tiled JSON, its tilesets and layers, the
 collision grid, the spawn and the script URL are `map.ts`. This file imports
 what it needs from it and re-exports the whole surface the loader used to have
 here, so every import of `world.js` is unchanged.
*/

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
} from '../audio/keys.js';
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
} from '../audio/keys.js';
export type { MoveKeys } from '../audio/keys.js';
import { load, store } from '../state/prefs.js';
import { loadImage } from './map.js';
import { legalPeerId } from '../state/config.js';
import { clamp } from '../state/util.js';
import { cellAt, Follower, findPath, free } from '../worky/path.js';
import { statusColour, statusLive } from '../state/status.js';
// The loader left this file for `map.js`, and every name it exported from here
// is exported from here again, under the same name and from the same path:
// `boot.ts`, `roomworld.ts` and the test tools that bundle this file by path
// keep their imports and read the same symbols out of the bundle.
export type { Above, Anim, Paint, World } from './map.js';
export { bodyBlocked, isOverhead, loadWorld, mapPath, TILE } from './map.js';
// The router a tap is planned with, exported beside the map it plans on, for the
// same reason: a test tool bundles this file by path and finds one surface.
export { buildNav, Follower, findPath, TILE_COST } from '../worky/path.js';
import type { World } from './map.js';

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
// WAYPOINT_PX is how close a route's mark has to be before the follower takes it
// and walks on to the next. It is wider than ARRIVE_PX because a waypoint is a
// rounding of a cell's foot line, not a place a person asked for: a step clamped
// to the mark lands exactly on it, and a step that was blocked one pixel short
// must not leave the guest grinding at a mark it can never reach. It is far
// narrower than a tile, so the guest is still inside the cell the mark names.
const WAYPOINT_PX = 1;
// The halo under a guest is an ellipse this wide and this tall, and its rim is
// the lowest pixel the guest draws: the depth rule reads it so the halo can
// never be painted over the row the guest stands in.
export const HALO_RX = 10;
export const HALO_RY = 4;

// The four facings, in the order a position frame carries them.
export const DIR = ['down', 'left', 'right', 'up'];
// The name tag's font, and the one `measureText` is asked with. It is a
// constant, so a label's width is a property of the label and not of the frame
// (#173): `labelWidth` below keeps it.
const LABEL_FONT = '8px sans-serif';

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

// AVATARS is the pick WorkAdventure offers before a guest walks: a small list
// of sheets, and the one the page keeps under index. The list is what the
// asset folder ships, so a tree with more sheets needs only this row.
export const AVATARS = [
  { name: 'pipoya 1', image: '/world/avatars/player-1.png' },
  { name: 'pipoya 2', image: '/world/avatars/player-2.png' },
  { name: 'pipoya 3', image: '/world/avatars/player-3.png' },
  { name: 'pipoya 4', image: '/world/avatars/player-4.png' },
  { name: 'clown', image: '/world/avatars/clown.png' },
] as const;

// avatarIndex is the sheet this page picked, kept between visits.
export function avatarIndex(): number {
  const raw = parseInt(load('avatar') || '0', 10);
  return Number.isInteger(raw) && raw >= 0 && raw < AVATARS.length ? raw : 0;
}

export function setAvatar(index: number) {
  const n = clamp(Math.floor(Number(index) || 0), 0, AVATARS.length - 1);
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
  const n = clamp(Math.floor(Number(mine ? avatarIndex() : index) || 0), 0, sheets.length - 1);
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
// Walker is the local avatar: its position, its facing, its walk frame, the
// route a tap put it on, and the one rule that a wall stops a footstep.
export class Walker {
  x: number;
  y: number;
  dir = 0;
  moving = false;
  // running is true while the modifier and a direction are held. The walk clock
  // is scaled by the speed, so the sheet frames of a run follow without it; it
  // is kept for the tests and for anything that wants to say "running".
  running = false;
  // route is the way to the place a tap asked for, and the empty route when
  // nobody asked. It is one route at a time and it loses to a held key, because
  // the person at the keyboard is the guest.
  route = new Follower();
  // stalls counts the frames of a route that made no ground. A walker shoved
  // off its line, or one that reached a corner the plan did not expect, is
  // re-planned from where it really is rather than left grinding at a wall.
  private stalls = 0;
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

  // walkTo plans a route to one map point and takes it, which is what a tap on
  // the map does once the pointer handler has turned the tap into a place. It
  // answers whether the walk started: a tap on a cell no route reaches leaves
  // the guest standing where it is, so a guest is never left walking at a wall
  // for ever. A tap on the cell the guest already stands in answers true and
  // walks nowhere, because it asked for nothing.
  //
  // The route replaces a script's goal: a guest that tapped somewhere meant it,
  // and two loops driving one walker is a walker that fights itself.
  walkTo(x: number, y: number): boolean {
    const points = findPath(this.world.nav, { x: this.x, y: this.y }, { x, y });
    if (!points) return false;
    this.goal = null;
    this.stalls = 0;
    this.route.start(points, { x, y });
    // A route of no waypoints is a tap on the tile the guest stands in: the
    // follower is empty and the walk is already over.
    return true;
  }

  // stop ends a route where the guest stands. A key press calls it, so the hand
  // always beats a pending tap.
  stop() {
    this.route.stop();
    this.stalls = 0;
  }

  // moveTo sets the place a script asked this guest to walk to. The place is
  // already clamped to the map by the caller (`playerapi.ts`), and the walk
  // itself is this class's: nothing here assigns x or y, so a goal is not a
  // teleport and the goal is dropped by `step` the moment it can not advance. A
  // script's ask is the latest ask, so it drops a tap's route: a guest walks to
  // one place at a time.
  moveTo(x: number, y: number, speed: number) {
    this.route.stop();
    this.goal = { x, y };
    this.goalSpeed = speed > 0 && Number.isFinite(speed) ? speed : WALK_SPEED;
  }

  // goalAt is the place a move is walking to, for the tests and for anything
  // that wants to say whether a guest is on its way somewhere.
  get goalAt(): { x: number; y: number } | null {
    return this.goal ? { ...this.goal } : null;
  }

  // step advances the avatar by one frame of time with the keys held now. A held
  // key walks it, and a route or a goal walks it when no key is held; the key
  // wins and drops both, so a guest who takes the controls is not dragged back.
  //
  // A diagonal is normalised, so a corner is not walked twice as fast, and each
  // axis is tried alone, so a wall on one side still lets the other slide. The
  // run modifier multiplies the speed and the walk clock by the same factor, so
  // the feet keep pace with the ground under them.
  step(dt: number, keys: Set<string>) {
    const aim = this.steer(keys);
    if (!aim) {
      this.clock = 0;
      this.frame = 0;
      return;
    }
    this.face(aim.dx, aim.dy);
    const { ms, speed } = this.pace(dt);
    const wasX = this.x;
    const wasY = this.y;
    this.slide(aim.dx, aim.dy, ms, speed);
    this.walkClock(ms, speed);
    this.settle(wasX, wasY);
  }

  // steer turns the keys held now into the direction of this frame, and answers
  // null when there is none: a guest standing still with no route and no goal.
  // A held key wins and drops both, so a guest who takes the controls is not
  // dragged back. A route or a goal is asked only when no key is held, so the
  // two never both steer.
  private steer(keys: Set<string>): { dx: number; dy: number } | null {
    const { dx, dy } = moveAxis(keys);
    const held = dx !== 0 || dy !== 0;
    if (held) {
      this.goal = null;
      this.route.stop();
      this.stalls = 0;
    }
    const aim = held ? { dx, dy } : this.autoAxis();
    this.moving = aim.dx !== 0 || aim.dy !== 0;
    // A goal and a route are a script's or a tap's pace, not a hand's, so the
    // run modifier only means anything on a walk the guest is driving.
    this.running = this.moving && (this.goal || this.route.on ? false : keys.has(RUN_KEY));
    return this.moving ? aim : null;
  }

  // face sets the sprite row from the direction of this frame. A single axis
  // decides the facing; a diagonal keeps the last one, so the sprite does not
  // flicker between two rows every frame.
  private face(ax: number, ay: number) {
    if (ax !== 0 && ay === 0) this.dir = ax < 0 ? 1 : 2;
    else if (ay !== 0 && ax === 0) this.dir = ay < 0 ? 3 : 0;
  }

  // pace is how long this frame was, clamped so a tab back from the background
  // does not walk the guest across the map, and how fast it walks: the speed a
  // script named for its goal, or the hand's speed with the run multiplier.
  private pace(dt: number): { ms: number; speed: number } {
    const ms = clamp(dt, 0, 100);
    const speed = this.goal ? this.goalSpeed : walkSpeed(this.running);
    return { ms, speed };
  }

  // slide moves the body along the aim, and is the whole of the collision and
  // the landing. A diagonal is normalised, so a corner is not walked twice as
  // fast, and each axis is tried alone, so a wall on one side still lets the
  // other slide.
  private slide(ax: number, ay: number, ms: number, speed: number) {
    const len = Math.hypot(ax, ay) || 1;
    let moveX = (ax / len) * speed * (ms / 1000);
    let moveY = (ay / len) * speed * (ms / 1000);
    // A walk toward a place is landed on, never overshot. A frame at the run
    // speed covers 50 px and a place can be four pixels away: without this the
    // walker would step past it, turn round on the next frame and oscillate for
    // ever around a point it was asked to stand on. The step is therefore cut to
    // the gap on each axis, so the last frame of a walk is short and the guest
    // stops on the place the route or the script named.
    const mark = this.mark();
    if (mark) {
      const gapX = mark.x - this.x;
      const gapY = mark.y - this.y;
      if (Math.abs(gapX) < Math.abs(moveX)) moveX = gapX;
      if (Math.abs(gapY) < Math.abs(moveY)) moveY = gapY;
    }
    // A running frame covers up to 60 px, which is most of two tiles, and one
    // collision probe at the far end of it would walk through a one tile wall.
    // The step is therefore cut into pieces no longer than half a tile, and each
    // piece is tried alone on each axis, so a corner still slides.
    const pieces = Math.max(1, Math.ceil(Math.max(Math.abs(moveX), Math.abs(moveY)) / MAX_STEP));
    for (let i = 0; i < pieces; i++) {
      const stepX = moveX / pieces;
      const stepY = moveY / pieces;
      if (stepX && !this.world.collision(this.x + stepX, this.y)) this.x += stepX;
      if (stepY && !this.world.collision(this.x, this.y + stepY)) this.y += stepY;
    }
  }

  // walkClock advances the sheet by the ground covered: the walk clock is scaled
  // by the speed, so the feet keep pace with the ground under them. A run fills
  // it 2.5 times as fast, so one frame of the screen can be two frames of the
  // sheet; the loop is bounded by the clamped dt.
  private walkClock(ms: number, speed: number) {
    this.clock += ms * (speed / WALK_SPEED);
    while (this.clock >= CHAR_MOVE_MS) {
      this.clock -= CHAR_MOVE_MS;
      this.frame++;
    }
  }

  // settle is what a frame that has already moved is left with: a route that
  // made no ground is re-planned from where the body really is, and the goal is
  // closed out if this frame reached it or was stopped short of it.
  //
  // A guest shoved off its line by a peer, or a step that met a corner the plan
  // did not expect, walks on from its own cell instead of grinding at a wall.
  // Three frames is short enough that a shove is not felt and long enough that
  // one blocked frame of a crowded door is not a re-plan.
  private settle(wasX: number, wasY: number) {
    if (this.route.on && this.x === wasX && this.y === wasY) {
      this.stalls++;
      if (this.stalls >= 3) {
        this.stalls = 0;
        const goal = this.route.goal;
        if (!goal || !this.walkTo(goal.x, goal.y)) this.route.stop();
      }
    } else {
      this.stalls = 0;
    }
    this.arrive(this.x !== wasX || this.y !== wasY);
  }

  // autoAxis is the step of a walker whose keys are still: the waypoint of a
  // tap's route, or the goal of a script's move. A route takes the follower's
  // next waypoint and gives up its turn when the route is done, and a goal is
  // asked only when there is no route, so the two never both steer.
  private autoAxis(): { dx: number; dy: number } {
    if (this.route.on) {
      const at = this.route.advance(this.x, this.y, WAYPOINT_PX);
      if (!at) return { dx: 0, dy: 0 };
      const gapX = at.x - this.x;
      const gapY = at.y - this.y;
      return {
        dx: Math.abs(gapX) > ARRIVE_PX ? Math.sign(gapX) : 0,
        dy: Math.abs(gapY) > ARRIVE_PX ? Math.sign(gapY) : 0,
      };
    }
    return this.goalAxis();
  }

  // mark is the point this frame of a walk must not pass: the waypoint on a
  // route, or the place a script named. Null is a hand's walk, which has
  // nothing to land on and is only stopped by a wall.
  private mark(): { x: number; y: number } | null {
    if (this.route.on) return this.route.at();
    return this.goal;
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
  // The availability word of this guest, drawn as a small square beside the
  // name: the same word its tile carries as a chip, in the same colour. Online
  // draws nothing at all.
  status?: string;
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
    x: Math.round(clamp(panX, -followX, maxX - followX)),
    y: Math.round(clamp(panY, -followY, maxY - followY)),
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

// TAP_SLOP is how far a press may travel and still be a tap rather than a drag
// of the map. A hand on a phone is not a mouse: a finger rolls a few pixels
// between touching and lifting, and a press that walked the guest would then be
// a press that also threw the camera about.
const TAP_SLOP = 6;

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
  near: ReadonlySet<string> = new Set<string>();
  // ctx, scale and the camera are read by the browser test, which judges a
  // pixel of this canvas against the map under it; nothing else reads them.
  ctx: CanvasRenderingContext2D;
  // widths is the name tag's cache: label -> the box width the last
  // `measureText` answered for it (#173). A width depends on the label and the
  // font, and the font is constant, so an entry only goes stale when its own
  // label changes — which is a new key, not an invalidation. A page that has
  // drew a name once asks the shaper nothing more for it, however many frames
  // go by.
  private widths = new Map<string, number>();
  private held = new Set<string>();
  private dirty = true;
  private raf = 0;
  // frame is the one callback of the loop. `requestAnimationFrame` is handed the
  // same function every frame, so the inner loop of the page allocates no closure
  // per frame; the field is initialised before the constructor runs and `start`
  // asks for the first frame with it.
  private frame = (time: number) => this.tick(time);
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
  // tapFrom is the pointer a press began with, kept so a release that stayed
  // near it can be told from a drag. A drag is a look at the map; a tap is the
  // guest asking to walk somewhere. One pointer at a time, like the drag.
  private tapFrom: { id: number; x: number; y: number } | null = null;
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
  // onTapGuest is what a tap that landed on a drawn guest asks, after the view
  // has resolved the tap to one avatar on the map: the guest's id. It answers
  // whether it took the tap. A tap on a person is not a tap on the floor — the
  // page decides what following a guest means, and this view only says which
  // guest the pointer was over, so the walk itself has one owner (`roomworld.ts`)
  // and this file has none of the rule (#18).
  //
  // A null hook, or a false answer, leaves the tap exactly what it was before:
  // a walk to the place the pointer named.
  onTapGuest: ((id: string) => boolean) | null = null;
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
    this.raf = requestAnimationFrame(this.frame);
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
      // A pad press takes the controls: a route a tap left pending ends here and
      // not on the next frame, so a press and release between two frames is
      // still a guest walking by hand.
      this.cancelRoute();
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
  //
  // The same press may turn out to be a tap, which is a walk: the release is
  // what decides, so a press that dragged the map has looked and a press that
  // stayed put has asked to go somewhere.
  private startPan(event: PointerEvent) {
    if (this.panFrom || this.tapFrom) return;
    // A right button or a middle one is not a drag of the map.
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (!panStarts(event.target, this.canvas)) return;
    // A hold on the walk keys is a hold on the walk, taps included: a map that
    // asked for the controls has the controls, so a tap during it asks nothing.
    if (this.heldKeys()) return;
    this.tapFrom = { id: event.pointerId, x: event.clientX, y: event.clientY };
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

  // endPan lets the map go. A release that stayed within TAP_SLOP of its press
  // is a tap and walks the avatar to that place; every other release is the end
  // of a drag, and the offset stays where the hand left it, so a guest can look
  // around and then walk: the next key or step is what brings the camera back.
  private endPan(event: PointerEvent) {
    const tap = this.tapFrom;
    if (tap && tap.id === event.pointerId) {
      this.tapFrom = null;
      // A cancelled pointer is not a tap: the gesture was taken from the page
      // by the browser (a scroll, a system gesture) and the guest asked nothing.
      if (
        event.type !== 'pointercancel' &&
        Math.hypot(event.clientX - tap.x, event.clientY - tap.y) <= TAP_SLOP
      )
        this.walkTap(event.clientX, event.clientY);
    }
    const from = this.panFrom;
    if (!from || from.id !== event.pointerId) return;
    this.panFrom = null;
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      // Already released, or never captured: nothing to let go of.
    }
  }

  // walkTap turns a screen point into a map point and asks the avatar to walk
  // there. The transform is read off the drawn frame, which is the only place
  // the camera and the zoom are already worked out, so a tap lands where the
  // guest saw the map: a canvas that has been dragged, zoomed by the window or
  // scrolled on the page is all the same arithmetic.
  //
  // Nothing here is sent anywhere. The destination is this page's, so two guests
  // on one room can not see where another asked to walk to, and a map that
  // arrives with no collision grid at all still gets the straight line because
  // every cell of it is free.
  private walkTap(clientX: number, clientY: number) {
    const walker = this.localWalker();
    if (!walker) return;
    const box = this.canvas.getBoundingClientRect
      ? this.canvas.getBoundingClientRect()
      : { left: 0, top: 0, width: this.canvas.clientWidth || 0 };
    // The canvas may be drawn at a different size than its box (a HiDPI one is
    // not), so the point is scaled into canvas pixels before the camera comes
    // off it: a floor, so a tap on a canvas with no size reads zero and the
    // walker refuses the route on its own.
    const sx = box.width ? this.canvas.width / box.width : 1;
    const cx = (clientX - box.left) * sx;
    const cy = (clientY - box.top) * sx;
    const x = cx / this.scale + this.camX / this.scale;
    const y = cy / this.scale + this.camY / this.scale;
    // A tap that landed on a drawn guest is a tap on that guest, and the page
    // decides what that means (#18: follow them, or let go of them). It is asked
    // first, because a guest standing between the pointer and the floor is what
    // the guest saw under their finger: a tap that walked to the tile behind a
    // person would be a tap that ignored the person. The guest's own avatar is
    // never offered, so a tap on yourself is still a tap on that place, and a
    // hook that answers false leaves the tap a walk to the floor.
    const who = this.guestAt(x, y);
    if (who && this.onTapGuest && this.onTapGuest(who)) {
      this.dirty = true;
      return;
    }
    // A click on a wall asks for nothing. The router answers the nearest cell a
    // body fits in, which is what a script naming a point wants, but a hand
    // pointing at a wall is a hand that missed: the guest stays where it stands
    // rather than setting off for a tile nobody asked for. A point off the map
    // is read the same way, because a cell off the edge is never free.
    const cell = cellAt(this.world.nav, x, y);
    if (!free(this.world.nav, cell.cx, cell.cy)) return;
    if (!walker.walkTo(x, y)) return;
    // A tap is a walk, so the map comes back under the avatar the way a key
    // does: a guest that looked around and then tapped meant to go there.
    this.panBack();
    this.dirty = true;
  }

  // cancelRoute ends a tap's route the moment a hand takes the controls. The
  // walker's own step would drop it too, on the next frame; doing it on the
  // input is what makes a key pressed and released between two frames count as
  // a guest walking by hand rather than as a tap that was quietly resumed.
  private cancelRoute() {
    const walker = this.localWalker();
    if (!walker || !walker.route.on) return;
    walker.stop();
    this.dirty = true;
  }

  // localWalker is this page's avatar as a walker, or null on a view that holds
  // no guest yet: a tap before the join draws nothing and asks for nothing.
  private localWalker(): Walker | null {
    const one = this.local as (Avatar & { walker?: Walker }) | undefined;
    return one && one.walker ? one.walker : null;
  }

  // guestAt names the guest drawn under one map point, or null. It is the sprite
  // box a guest is painted in, the same box a person sees, so the tap is judged
  // on what the guest looked at and not on a guess from the distance between
  // feet. The own avatar is not a guest a tap can pick (a tap on yourself is a
  // tap on that place), and neither is a figure a map's script asked for: a
  // figure has no walker, no frames and no one to follow. A drawn key that is a
  // guest is a peer id: NPC_KEY's `npc:` prefix and the own avatar's `self` both
  // fail `legalPeerId`, which is the same predicate the pair rules use.
  //
  // Two guests overlapping on a diagonal are both under the point; the one drawn
  // last is the one the pointer visually covers, which is the one with the lower
  // foot line (the draw sorts by it), so that is the answer.
  private guestAt(x: number, y: number): string | null {
    let best: string | null = null;
    let bestY = -Infinity;
    for (const one of this.avatars.values()) {
      if (!legalPeerId(one.id)) continue;
      // The sprite is drawn from CHAR_W/2 left of the foot to the same right, and
      // from CHAR_ORIGIN_Y above it down to the foot, the same arithmetic `draw`
      // uses.
      if (x < one.x - CHAR_W / 2 || x > one.x + CHAR_W / 2) continue;
      if (y < one.y - CHAR_ORIGIN_Y || y > one.y) continue;
      if (one.y > bestY) {
        bestY = one.y;
        best = one.id;
      }
    }
    return best;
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
      x: Math.round(clamp(wantX, 0, max.x)),
      y: Math.round(clamp(wantY, 0, max.y)),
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
    this.tapFrom = null;
    // A view is rebuilt on every join: a connected observer keeps the old canvas.
    if (this.observer) this.observer.disconnect();
    this.observer = null;
    if (this.pad && this.pad.parentNode) this.pad.parentNode.removeChild(this.pad);
    this.pad = null;
    this.avatars.clear();
    this.own = undefined;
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
      // A walk key takes the controls on the press and not on the next step: a
      // key tapped between two frames must not leave a tap's route to walk on
      // once both keys are up again.
      if (key !== RUN_KEY) this.cancelRoute();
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

  // local is the avatar of this page. The list is walked once: the own avatar is
  // put in the map before the loop starts and is never taken out again (the sweep
  // keeps the self key), so the answer is kept beside the view and found by a
  // walk only while it is not known.
  private own: Avatar | undefined = undefined;
  get local(): Avatar | undefined {
    if (this.own) return this.own;
    for (const one of this.avatars.values()) if (one.local) return (this.own = one);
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
    this.raf = requestAnimationFrame(this.frame);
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
    // The name tag's three context properties are the same for every guest on
    // every repaint — an 8 px sans label, centred, sitting on its baseline — so
    // they are written once here instead of once per avatar (#173). `font` is
    // also the one thing `measureText` reads, which is what makes the width
    // cache below valid across repaints.
    ctx.font = LABEL_FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    // The sort is by foot line, and the overhead paint goes between the guests:
    // the band of a map row is drawn before the first guest whose foot line has
    // left that row, so a plant covers the guest behind it and never the guest
    // standing in front of it. A guest's foot line is its `y`: that is the
    // bottom of the cell, which is where the feet are drawn (CHAR_ORIGIN_Y).
    // With no overhead layer one plain loop runs.
    const list = [...this.avatars.values()].filter(
      (one) =>
        one.x + CHAR_W >= view.x0 &&
        one.x - CHAR_W <= view.x1 &&
        one.y >= view.y0 &&
        one.y - CHAR_H <= view.y1,
    );
    const above = this.world.above;
    // One sort either way (#173). With no overhead layer the foot line is the
    // whole of the order. With one, the band is the first key and the foot line
    // the second: `cover` is monotone non-decreasing in `y` (a floor of an
    // increasing function, clamped to the map's last band), so this orders by
    // exactly the key (foot line, id) did — it just asks `cover` while it
    // compares instead of building a Map for a second, stable no-op sort over
    // the answer. The clamp only merges guests into the last band, where the
    // foot line and the id still decide. `bands-test.mjs` pins both orders
    // against the two-pass one this replaces, and that no Map is built.
    const cover = above ? (one: Avatar) => above.cover(one.x, one.y, CHAR_H, HALO_RY) : null;
    list.sort(
      cover
        ? (a, b) => cover(a) - cover(b) || a.y - b.y || (a.id < b.id ? -1 : 1)
        : (a, b) => a.y - b.y || (a.id < b.id ? -1 : 1),
    );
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
      // The list already arrives in the order a guest sees: band, foot line, id.
      // It used to be sorted twice — by foot line, then a Map of `cover` per
      // guest and a second sort by band over that Map — and both passes decided
      // the same order, so the second one could not change the picture (#173).
      // `flush` still walks a band at a time down the map: `cover` is
      // non-decreasing along the list, so the bands are copied in map order and
      // never twice.
      for (const one of list) {
        // A list with no overhead layer never reaches here, so `cover` is a
        // function at every step of this loop.
        flush((cover as (one: Avatar) => number)(one));
        this.drawAvatar(one);
      }
      // The bands of the map, and not one more. `above.row(0, heightPx) + 1` is
      // how many bands the band canvas holds — one per map row, 21 on the
      // office — and it is where the paint ends. It used to be followed by a
      // `flush(height)` meant to cover "the rest of the window": `height` is the
      // canvas height in device pixels, so a 1280x720 window asked for 720 bands
      // out of a canvas that holds 21, and every one past the last copied a
      // source row past the end of the canvas and drew nothing — 699 of 762
      // drawImage calls on one repaint, growing with the window and with HiDPI
      // (#171). A window does not own a band the map does not have: below the
      // last row there is nothing to put between two guests, so the loop ends
      // there. `bands-test.mjs` pins the count.
      flush(above.row(0, above.heightPx) + 1);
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
    // is not routed and the map says so without a word. Of the pass's four text
    // properties this is the only one that depends on the avatar, so it is not
    // hoisted with them — but the reset is: the tag under a grey sprite is drawn
    // unfiltered, so a grey guest writes the filter before its sprite and `none`
    // after it, and a guest this page can hear writes neither. The pass always
    // ends clear, so nothing is left for the next guest to reset (#173).
    const heard = one.local || this.near.has(one.id);
    const grey = !heard;
    if (grey) ctx.filter = 'grayscale(1) brightness(0.72)';
    if (one.local) {
      // A soft disc under the foot: this one is you.
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      // The halo is drawn ABOVE the foot line, not centred on it.
      //
      // Centred on the foot, the disc's lower half hangs into the next map row,
      // and that row's overhead band is painted after this guest — so a table in
      // front of it cut the shadow in half and the bottom of it read as lying on
      // the table. A shadow is the contact patch under a person: it belongs on
      // the floor the guest stands on, which is the half above the foot line and
      // the row the guest itself sorts into.
      ctx.ellipse(Math.round(one.x), Math.round(one.y - HALO_RY), HALO_RX, HALO_RY, 0, 0, Math.PI * 2);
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
    if (grey) ctx.filter = 'none';
    // The name is drawn in map pixels, so it scales with the avatar and never
    // blurs differently from it. The font, the alignment and the baseline were
    // set once for the whole pass in `draw`; the width is asked of the shaper
    // once per label and kept (#173).
    const label = String(one.name || '').trim() || String(one.id || '').slice(0, 6);
    const top = dy - 2;
    const wide = this.labelWidth(label);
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
    // The availability mark: a small square in the slot left of the camera mark,
    // in the colour of the word, for a guest that is not simply online. Online
    // draws nothing, so a map nobody set a word on is the map it was.
    if (one.status && one.status !== 'online') {
      ctx.fillStyle = statusColour(one.status);
      ctx.fillRect(Math.round(one.x - wide / 2) - 13, top - 8, 5, 5);
    }
  }

  // labelWidth is the width of a name tag's box: the shaper's answer for the
  // label, rounded up, plus the four pixels of padding on either side. `font` is
  // a constant set once per pass, so the width is a function of the label alone
  // and is kept the first time it is asked. A rename is a new label and so a new
  // key; nothing has to invalidate an old one, and a guest that walks off the
  // map keeps its four bytes.
  private labelWidth(label: string): number {
    const known = this.widths.get(label);
    if (known !== undefined) return known;
    const wide = Math.ceil(this.ctx.measureText(label).width) + 4;
    this.widths.set(label, wide);
    return wide;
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

  // paintStatus takes the availability word of every remote, so the tag on the
  // map carries the same mark the tile does. It is fed on the tick beside
  // `marks`, reads the same one decision, and repaints only on a change: a word
  // that is not there reads online, which draws nothing.
  //
  // This page's own avatar takes the word this page says about itself, idle
  // guess and all, from the same `statusLive` the own tile reads. A guest that
  // reads itself `away` in the rail and `online` over its own head would be
  // looking at two pages' worth of disagreement in one room, and the whole point
  // of the word is that every surface in it says one thing.
  paintStatus(words: Map<string, string>) {
    let dirty = false;
    for (const one of this.avatars.values()) {
      const next = one.local ? statusLive() : words.get(one.id) || 'online';
      if ((one.status || 'online') !== next) {
        one.status = next;
        dirty = true;
      }
    }
    if (dirty) this.dirty = true;
  }

  // paintNear takes the conversation set of this tick and repaints only on a
  // change. The page hands in the Set it already built for this tick, so a tick
  // that changed nothing copies nothing.
  paintNear(next: ReadonlySet<string>) {
    if (next.size !== this.near.size || [...next].some((id) => !this.near.has(id))) {
      this.near = next;
      this.dirty = true;
    }
  }
}
