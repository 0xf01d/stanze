/*
 The page's half of WA.room: the two members a map script uses to change the
 room it is standing in. The third member, `onEnterZone`/`onLeaveZone`, has no
 page half at all: the boundary is `zones.ts` `ZoneWatch`, the tick that runs it
 hands it to the host (`roomworld.ts` `zonesToScript`), and the host posts it
 into the frame. That delivery was already true; what this file adds is the two
 members a script can only ask for.

 Three rules, and each one is about a decision a map should not get to make:

 - **A room is the door's move, through the door's rule.** `load` does not
   resolve a room itself and never sees a URL: the text a script wrote is held
   to a length and a control-character check here (`bounds.ts` `roomAsk`), then
   handed to the page's door, which applies the same `doorTarget` classification
   a map's own `exitUrl` goes through. A value that is not a map of this room is
   refused with one line and no move. There is no second router in this tree and
   a script can not name a URL.
 - **A repaint is a bounded list of cells in one layer of the map in front of
   this guest.** `setTiles` takes up to `ROOM_TILES_MAX` cells, all of them whole
   and non-negative, each a tile id inside `ROOM_GID_MAX`, and it refuses the
   whole request when one cell is outside the map the page holds. It is all or
   nothing, so a bad entry can not leave a map half painted, and the list is the
   only thing this page copies: the memory a script can cost is one array of
   thirty-two cells per call, at most `ROOM_TILES_PER_SEC` calls a second.
 - **Neither is a way out of the sandbox.** A repaint is a draw on the map's own
   canvas and a load is the door this page already had: nothing here reaches the
   sealed pair channel, nothing writes a frame a peer reads, and nothing routes
   audio. A script that repaints every cell it can does not change what a guest
   hears or whom they hear.

 What this module does *not* do is the point of the rest of the room API: an NPC
 is `npcs.ts`, `addArea` and the map's own geometry are the loader's, and a
 script can not move a zone, take a room's capacity away or write a cell outside
 the map it was handed. `docs/WORLD_CONTRACT.md` names the subset and why.

 The two members are handed to the host by one spread in `roomworld.ts`, at the
 one `startScript` sink, beside `navSink` and `uiSink`; the `RoomCanvas` a repaint
 reaches is the map's own (`map.ts` `World.repaint`, the loader's `blit`). A page
 that imports nothing from here has neither: that was this module's state for a
 wave, and `client/tools/room-api-test.mjs` now bundles `boot.ts` and fails if the
 shipped script does not carry `roomSink`.
*/

import {
  ROOM_LOADS_PER_SEC,
  ROOM_TILES_PER_SEC,
  roomAsk,
  roomTiles,
  type RoomPaint,
} from '../state/bounds.js';
import { rateWindow, type RateCounter } from '../state/util.js';

// RoomCanvas is what a repaint needs at the moment a script asks for one: the
// cell grid of the one layer this tree repaints, and the one call that draws.
// It is written out rather than imported so this module can be bundled and
// tested on its own, the way `playerapi.ts` writes out `PlayerWalker` and
// `navapi.ts` writes out `NavKeyHold`; the real one belongs to `map.ts` and is
// handed over by `roomworld.ts`.
export type RoomCanvas = {
  // width and height are the map in cells. A cell at or past either is outside
  // the map, and the whole request that names one is refused: that is the check
  // that keeps a write off the end of the map's own buffers.
  width: number;
  height: number;
  // draw paints one already-checked request and answers how many cells it
  // changed. It is the map's own painter, so a repaint a browser runs is the
  // same paint the loader used, and a layer a map does not have answers 0.
  draw(paint: RoomPaint): number;
};

// roomStats is what this page did with what a script asked: the loads it
// granted and refused, and the repaints and cells it drew and dropped. It is
// the observable a test reads, the way `navStats` and `playerStats` are.
export const roomStats = { loads: 0, refused: 0, repaints: 0, cells: 0 };

let loadWindow: RateCounter = { start: 0, count: 0 };
let tileWindow: RateCounter = { start: 0, count: 0 };

// roomReset drops both windows and the counters. It is called when a room is
// entered or left, for the same reason `navReset` and `playerReset` are: a rate
// window and a hold belong to the map that spent them, and a page outlives a
// map.
export function roomReset() {
  loadWindow = { start: 0, count: 0 };
  tileWindow = { start: 0, count: 0 };
  roomStats.loads = 0;
  roomStats.refused = 0;
  roomStats.repaints = 0;
  roomStats.cells = 0;
}

// loadRoom is `WA.room.load`: it asks the door to move this guest onto another
// map of the room it is in, and answers whether the door took it. The text is
// bounded here and the door is the page's (`roomworld.ts` `walkToPart`, through
// `doorTarget`), so a `javascript:` string, a page link, a world link, a map the
// page reads as a room and a value that names no map of this room all stop at the
// same place a bad `exitUrl` stops: no move, one refusal counted. A script names
// a part and never a room.
//
// The rate is one a second because the move leaves the map and closes the frame
// that asked; a second load in the same second is a bug in a script and not a
// guest's choice, and it is refused rather than queued.
export function loadRoom(
  enter: (text: string) => boolean,
  raw: unknown,
  now: number = Date.now(),
  note?: (line: string) => void,
): boolean {
  const text = roomAsk(raw);
  if (!text) {
    roomStats.refused++;
    if (note) note('WA.room.load refused: not a room this page can walk to');
    return false;
  }
  const gate = rateWindow(loadWindow.start, loadWindow.count, ROOM_LOADS_PER_SEC, now);
  loadWindow = gate;
  if (!gate.ok) {
    roomStats.refused++;
    if (note) note('WA.room.load refused: one room move a second');
    return false;
  }
  // The door answers whether it walked: a text its own rule reads as no room on
  // this host is the door's refusal, and this page reports it as one. That is
  // the one line an author sees for a bad id, and nothing navigates.
  if (!enter(text)) {
    roomStats.refused++;
    if (note) note('WA.room.load refused: the door read no room in it');
    return false;
  }
  roomStats.loads++;
  return true;
}

// setTiles is `WA.room.setTiles`: it repaints up to `ROOM_TILES_MAX` cells of
// one layer of the map in front of this guest, and answers how many cells it
// changed (0 for a refusal, so a caller can tell "drawn" from "dropped" without
// a second call).
//
// The request is refused whole, never in part, for each of: a layer name
// outside the alphabet, a list that is empty or past the cap, a cell that is not
// a whole non-negative number, a tile id outside `ROOM_GID_MAX`, and a cell at
// or past the map's own width or height. The last one is the bound that matters:
// the map's cells are its canvases, and a write past them is a write outside the
// map. Nothing is clamped into range, because a clamped cell is a cell the
// author did not name, and a map that asked for a cell off its edge has a bug
// that should read as one.
export function setTiles(
  canvas: RoomCanvas | null,
  raw: unknown,
  layer: unknown,
  now: number = Date.now(),
): number {
  const paint = roomTiles(raw, layer);
  if (!paint || !canvas) {
    roomStats.refused++;
    return 0;
  }
  const width = Number(canvas.width);
  const height = Number(canvas.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    roomStats.refused++;
    return 0;
  }
  // Every cell is checked before one is drawn: a list is one request, and half
  // a request is a map a script painted by accident.
  for (const cell of paint.cells) {
    if (cell.x >= width || cell.y >= height) {
      roomStats.refused++;
      return 0;
    }
  }
  const gate = rateWindow(tileWindow.start, tileWindow.count, ROOM_TILES_PER_SEC, now);
  tileWindow = gate;
  if (!gate.ok) {
    roomStats.refused++;
    return 0;
  }
  const drawn = canvas.draw(paint);
  const cells = Number.isFinite(drawn) && drawn > 0 ? Math.floor(drawn) : 0;
  roomStats.repaints++;
  roomStats.cells += cells;
  return cells;
}

// The rig is what a repaint needs at the moment a script asks for one: the map
// this page is showing, read now rather than held, so a map that has been left
// answers null instead of painting the canvas of a room the guest has walked
// out of. It is a getter for the same reason `playerSink`'s is.
export type RoomRig = () => RoomCanvas | null;

// roomSink is the page's end of `WA.room` exactly as `startScript` takes it:
// two members, so the wiring a browser runs is the wiring a headless test runs
// (`client/tools/room-api-test.mjs`) instead of a second copy of it. `enter` is
// the door's move, handed in for the same reason `navSink`'s is: this module
// must not import the room flow back into itself, and the door's rule
// (`doorTarget`) is the one the page already applies to a map's `exitUrl`. That
// rule has two kinds, and `enter` is the part one: a script never changes rooms.
// `note` is the page's one line printer (`roomworld.ts` proxNote): a refused
// load says so in one line and walks nowhere, which is what the issue asks for
// and what an author needs in order to see that their id was wrong.
export function roomSink(
  enter: (text: string) => boolean,
  rig: RoomRig,
  note?: (line: string) => void,
) {
  return {
    // load is `WA.room.load`: a room the script asked to walk to, already
    // bounded to a short printable string, handed to the door and its rule.
    load(text: string): boolean {
      return loadRoom(enter, text, Date.now(), note);
    },
    // tiles is `WA.room.setTiles`: a layer and a bounded list of cells, drawn on
    // the map this page is showing and on nothing else.
    tiles(layer: string, cells: unknown): number {
      return setTiles(rig(), cells, layer);
    },
  };
}
