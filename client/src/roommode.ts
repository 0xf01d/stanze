/*
 The kind of a room: a world (a walkable map) or a call (a grid of tiles).

 One mode per room, and the room decides it. A room's mode is written once, by
 the guest who makes the room, and carried by the room's own record on the
 server: the `joined` frame names it, so both guests of one room read the same
 answer and neither can pick a different app for itself. That is the whole point
 of the issue this file serves. Two people in one room used to be able to look
 at two different pages because the switch was a value in one browser's
 `localStorage`; nothing in this file reads storage, and there is no per-visitor
 switch left to fight the room.

 This module is deliberately small and touches no DOM, no loader and no
 storage, so a module that resolves a room's map (issue #98) can ask what kind
 of room it is looking at without importing `world.ts` or `roomworld.ts`.

 The vocabulary is two words and it is matched, never repaired: `World`,
 ` world`, `grid` and a number are not modes. The server applies the same rule on
 the way in and refuses a join that carries anything else, so a mode that arrives
 here and is not one of the two words came from something that is not this build
 and is dropped in favour of the default rather than turned into a guess.
*/

/** The two kinds of room, in the order the lobby offers them. */
export const ROOM_MODES = ['world', 'call'] as const;

export type RoomMode = (typeof ROOM_MODES)[number];

/**
 * The mode of a room nobody has said anything about. The office is the world a
 * room falls back to when it names none (#98 §5), so a room that predates the
 * mode, a room made by an older client and a page that has not heard from the
 * server yet all mean a world: an existing room keeps behaving exactly as it
 * did.
 */
export const ROOM_MODE_DEFAULT: RoomMode = 'world';

/**
 * legalRoomMode answers whether a value is one of the two words. It is the one
 * test used on both paths, the answer off the wire and the pick from the lobby,
 * so there is a single definition of what a mode is.
 */
export function legalRoomMode(v: unknown): v is RoomMode {
  return v === 'world' || v === 'call';
}

// The room this page is in, as the server last told it. It starts at the default
// and is replaced by the `joined` frame, which is the only thing that may set it.
let mode: RoomMode = ROOM_MODE_DEFAULT;

// wanted is what the lobby picked for a room this page is about to make. It
// lives only between the submit and the first `joined`, and it is cleared by
// that answer: after it, the room decides. It is never stored, the same way the
// start area of a door is never stored, so it cannot outlive the step that set
// it and a stale value cannot outlive the room it named.
let wanted: RoomMode | null = null;

// waiters are the calls parked on the first answer about the current room. A
// world is loaded only once the mode is known, so a call room never flashes a
// map on its way to the grid.
let waiters: Array<() => void> = [];
let settled = false;
let settleTimer: ReturnType<typeof setTimeout> | null = null;

// ROOM_MODE_WAIT is how long a page waits for the room to say what it is before
// it walks on with the default. A socket that never answers (an unreachable
// server, a proxy that eats the frame) must not leave the map unloaded forever;
// a page in that state has lost the call anyway, and the default is the world
// this tree has always shown.
export const ROOM_MODE_WAIT = 8000;

/** roomMode is the kind of room this page is in, as the room decided it. */
export function roomMode(): RoomMode {
  return mode;
}

/** roomIsCall answers whether the room is a grid and not a map. */
export function roomIsCall(): boolean {
  return mode === 'call';
}

/**
 * roomModeWanted is what this page asks a room to be when it makes one: the
 * lobby's pick while it stands, and the room's own mode after that. It is what
 * the join frame carries, so the creator's choice reaches the room and every
 * later join asks for what it already believes instead of inventing a kind.
 */
export function roomModeWanted(): RoomMode {
  return wanted === null ? mode : wanted;
}

/**
 * requestRoomMode records the lobby's pick for the room about to be made. It
 * takes an unknown value because a `select` hands back a string, and a value
 * that is not one of the two words asks for nothing at all rather than being
 * coerced into one.
 */
export function requestRoomMode(v: unknown) {
  wanted = legalRoomMode(v) ? v : null;
  // A pick that is not a mode is a room asked for with no kind, which the
  // server answers with the default. The page expects the same thing rather
  // than walking on with whatever mode was left in the module, so a bad pick
  // cannot leave a call's grid under a room that is about to be a world.
  mode = wanted === null ? ROOM_MODE_DEFAULT : wanted;
}

/**
 * adoptRoomMode takes the room's answer off the `joined` frame. An absent field
 * is an older server and means the default; a field that is not one of the two
 * words is dropped and the default stands. Either way the answer ends the wait,
 * because what happens next (a map, or a grid) must not hang on a value this
 * build does not understand.
 *
 * It touches no DOM: the page hears about the answer through `roommode` on the
 * document, fired by the caller that owns the frame, the same way `worldview` is
 * fired by the module that changed the view.
 */
export function adoptRoomMode(v: unknown) {
  mode = legalRoomMode(v) ? v : ROOM_MODE_DEFAULT;
  wanted = null;
  settle();
}

/**
 * roomModeSettled answers once the room has said what it is, or after
 * ROOM_MODE_WAIT, whichever comes first. It answers at once when the mode is
 * already known, so a room joined twice costs nothing.
 */
export function roomModeSettled(): Promise<void> {
  if (settled) return Promise.resolve();
  return new Promise<void>((resolve) => {
    waiters.push(resolve);
    if (settleTimer === null) {
      settleTimer = setTimeout(settle, ROOM_MODE_WAIT);
    }
  });
}

// clearWait stops the one timer and lets every parked call go. It is the whole of
// both ends of a room's wait — the answer that arrived and the reset that says it
// is not coming — so neither can leave a timer or a waiter behind.
function clearWait() {
  if (settleTimer !== null) {
    clearTimeout(settleTimer);
    settleTimer = null;
  }
  const waiting = waiters;
  waiters = [];
  for (const resolve of waiting) resolve();
}

function settle() {
  settled = true;
  clearWait();
}

/**
 * roomModeReset forgets the room, for a leave. The next room asks again: its
 * mode is its own, and a page that carried the last room's kind into a second
 * room would be the per-visitor switch again with a different name.
 */
export function roomModeReset() {
  mode = ROOM_MODE_DEFAULT;
  wanted = null;
  settled = false;
  // Anyone parked on the previous room's answer is let go: it is not coming, and
  // a stale promise would hold the next room's map until the timeout.
  clearWait();
}
