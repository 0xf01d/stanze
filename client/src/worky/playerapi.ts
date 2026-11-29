/*
 The page's half of WA.player: the place this guest stands, the place a map
 script may ask it to walk to, the variables it keeps and the tags it carries.

 Four rules, and each one is about a field a script chose:

 - **A place is this page's own.** `place` reads the walker and nothing else, so
   a place a script sends never becomes one this page reports, and `getPosition`
   can never hand a script a place another guest said.
 - **A move is a walk.** `moveTo` sets a goal on the walker; `Walker.step`
   walks it through the map's `collision` in the same `MAX_STEP` slices a held
   key goes through. Nothing here assigns `walker.x` or `walker.y`. A wall stops
   a scripted walk exactly where it stops a person, and the goal is dropped the
   step that makes no progress, so a script can not hold the walk (and the 30 Hz
   position send that follows it) open against a wall.
 - **A move is bounded and rationed.** The place is clamped to the map and to
   PLAYER_POS_MAX, the speed into this tree's walk and run, and the page hands
   its walker at most PLAYER_MOVES_PER_SEC goals through the one rate window
   (`util.ts` rateWindow) the event and state channels already spend from.
 - **`WA.player.state` and `WA.player.setProperty` are one table.** In
   WorkAdventure they are one thing under two spellings: the player's own
   variables, no wire, no counter, no peer. So both spellings in the frame are
   the frame's one `perPlayer` map, and both land on this page through the one
   sink member `playerState` into `mapstate.ts` `pvSet`. There is no second table
   to disagree about what this guest's score is, and a map that mixes the
   spellings reads one value back. This module is not involved in a variable at
   all: it is the place and the tags.

 A tag is the page's own word about this guest too: `admin` comes from the
 sealed claim (`state.admins`), which is decided by the room's own rule and not
 by anything a map ships. A script reads the list and never writes one.
*/

import {
  PLAYER_MOVES_PER_SEC,
  PLAYER_POS_MAX,
  PLAYER_SPEED_MAX,
  PLAYER_SPEED_MIN,
  PLAYER_TAG_MAX,
  PLAYER_TAGS_MAX,
} from '../state/bounds.js';
// The default speed of a move is this tree's walk, which `keys.ts` owns: a
// script that names no speed gets the same step a person's key gives it.
import { WALK_SPEED } from '../audio/keys.js';
import { clamp, rateWindow, type RateCounter } from '../state/util.js';

// The two facts a move is bounded by. The world is the map's own size, so a
// place past the far corner lands on the corner instead of off the map; a
// caller with no map passes null and gets only PLAYER_POS_MAX.
export type PlayerWorld = { widthPx: number; heightPx: number };

// The walker as this module uses it: a place to read and a place to walk to.
// It is the real `Walker` of `world.ts`; the shape is written out so this
// module can be bundled and tested on its own.
export type PlayerWalker = {
  x: number;
  y: number;
  moveTo(x: number, y: number, speed: number): void;
};

export type PlayerPlace = { x: number; y: number };

// playerStats is what a page did with what a script asked: the moves it walked,
// and the ones it refused on the rate or on a field outside its bounds. It is
// the observable a test reads for the rate, the way mapStateStats is for a
// shared variable.
export const playerStats = { moves: 0, refused: 0 };

let moveWindow: RateCounter = { start: 0, count: 0 };

// playerReset drops the move window. It is called when a room is entered or
// left, so the first move of a second room is not refused because the first one
// spent the window; the window is one page's, and a page outlives a map.
export function playerReset() {
  moveWindow = { start: 0, count: 0 };
  playerStats.moves = 0;
  playerStats.refused = 0;
}

// clampPoint answers a place this page will walk to: a whole map pixel, never
// negative, never past the map's own size, and never past PLAYER_POS_MAX even
// for a map that claims to be larger. Every field came off a frame, so a value
// that is not a finite number is answered as the nearest edge and never
// trusted to be arithmetic.
function clampPoint(world: PlayerWorld | null, x: number, y: number): PlayerPlace {
  const width =
    world && Number.isFinite(world.widthPx) && world.widthPx > 0
      ? Math.min(world.widthPx, PLAYER_POS_MAX)
      : PLAYER_POS_MAX;
  const height =
    world && Number.isFinite(world.heightPx) && world.heightPx > 0
      ? Math.min(world.heightPx, PLAYER_POS_MAX)
      : PLAYER_POS_MAX;
  const nx = Number.isFinite(x) ? x : 0;
  const ny = Number.isFinite(y) ? y : 0;
  return {
    x: Math.round(clamp(nx, 0, width)),
    y: Math.round(clamp(ny, 0, height)),
  };
}

// place answers where this page's own walker stands, after the same clamp a
// goal is held to. It is the only source of a position this page reports: a
// `pos` message is built from it and never from a number a script sent.
export function place(walker: PlayerWalker | null, world: PlayerWorld | null): PlayerPlace | null {
  if (!walker) return null;
  return clampPoint(world, walker.x, walker.y);
}

// speedOf bounds the speed of a move: this tree's walk at the floor of anything
// usable, this tree's run at the ceiling, and the walk itself when the script
// named no number at all. A speed of zero or a negative one is a walk and not a
// teleport, and a huge one is this tree's run and not a slide.
export function speedOf(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return WALK_SPEED;
  return clamp(n, PLAYER_SPEED_MIN, PLAYER_SPEED_MAX);
}

// moveTo asks this page's walker to walk to a place. It answers whether the
// walk was asked for: false for a field that is not a number, and false for a
// page past its move rate. The walker is never told a place it can not walk to
// and is never told one more often than the rate allows.
//
// The goal is a goal, not a place: the walker walks toward it on its own frames,
// so the guest arrives at the walk's speed over the walk's own collision, and a
// guest who presses a key cancels it (`Walker.step` drops the goal the moment a
// direction is held).
export function moveTo(
  walker: PlayerWalker | null,
  world: PlayerWorld | null,
  x: unknown,
  y: unknown,
  speed?: unknown,
  now: number = Date.now(),
): boolean {
  if (!walker) return false;
  const nx = Number(x);
  const ny = Number(y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
    playerStats.refused++;
    return false;
  }
  const gate = rateWindow(moveWindow.start, moveWindow.count, PLAYER_MOVES_PER_SEC, now);
  moveWindow = gate;
  if (!gate.ok) {
    playerStats.refused++;
    return false;
  }
  const at = clampPoint(world, nx, ny);
  walker.moveTo(at.x, at.y, speedOf(speed));
  playerStats.moves++;
  return true;
}

// playerTags answers the tags this guest carries, as the page decided them.
// `admin` is the sealed claim's role and nothing else: a map can not grant one,
// a script can not write one, and a guest who is not in the role list carries
// no tag at all. The list is capped and each word is cut where the frame cuts
// it, so a role list that arrives from a peer costs a bounded message.
export function playerTags(admins: unknown, self: unknown): string[] {
  const tags: string[] = [];
  if (typeof self === 'string' && admins instanceof Set && admins.has(self)) tags.push('admin');
  return tags.slice(0, PLAYER_TAGS_MAX).map((tag) => tag.slice(0, PLAYER_TAG_MAX));
}

// The rig is what a move needs at the moment a script asks for one: the walker
// of this page and the map it walks. It is a getter rather than two objects so
// a caller reads the room it is in now, and a room that has moved on answers
// null instead of walking the walker of a map that is gone.
export type PlayerRig = { walker: PlayerWalker; world: PlayerWorld | null };

// playerSink is the page's end of WA.player exactly as `startScript` takes it:
// one member, because a move is the one thing a script asks the page to do
// about this guest. It is written here rather than inline in `roomworld.ts` so
// that the wiring a browser runs is the wiring a headless test runs
// (`client/tools/player-api-test.mjs`), instead of a second copy of it.
export function playerSink(rig: () => PlayerRig | null) {
  return {
    move(x: number, y: number, speed: number): void {
      const at = rig();
      if (!at) return;
      moveTo(at.walker, at.world, x, y, speed);
    },
  };
}
