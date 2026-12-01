/*
 The world of a room: join it after the mesh is up, walk it, send positions on
 the files channel, and hand the conversation set to the presence layer.

 One room is one conversation and one or more maps. A zone with an exitUrl is the
 one thing that moves a guest, and it only ever swaps the map under the guest's
 feet: `part:<map>` says so, and so does a WorkAdventure spelling that names a map
 (`conference.tmj#from-office`). The call is untouched either way.
*/

import { $ } from '../state/dom.js';
import { state } from '../state/state.js';
import {
  Above,
  Avatar,
  avatarIndex,
  CharSheet,
  loadSheets,
  loadWorld,
  rollAvatar,
  sheetFor,
  Walker,
  WorldView,
} from './world.js';
import { Guest, Point, Proximity } from '../worky/proximity.js';
import { onPodium } from '../worky/megaphone.js';
import { TILE_COST, TILE_DESK, TILE_EXIT, TILE_MEETING, aim, cellAt, free } from '../worky/path.js';
import { Follow, noteLine } from './follow.js';
import { Zone, ZoneGrid, ZoneWatch, audienceZone, inside, quietZone } from '../worky/zones.js';
import { ScriptHost, startScript } from '../worky/scripthost.js';
import { place, playerReset, playerSink, playerTags } from '../worky/playerapi.js';
import { armedNow, navBindPaint, navReset, navSink, navStats, openArmed } from '../worky/navapi.js';
import { uiBindHost, uiReset, uiSink } from '../worky/uiapi.js';
import { roomReset, roomSink } from '../worky/roomapi.js';
import { pageClose, pageCloseAll, pageOpen, pageWire, pageZoneIds } from '../ui/sidepanel.js';
import { NPC_KEY, npcCell, npcSpots } from '../worky/npcs.js';
import { eventBind, eventSend, eventStats } from '../worky/events.js';
import { pvSet, stBind, stReset, stSeed, stSet } from '../worky/mapstate.js';
import { has, placeDropRoom, placeKeeper, placeRead } from '../state/prefs.js';
import {
  acrossWord,
  doorTarget,
  spawnFor,
  mapStem,
  partMapPath,
  partStep,
  samePlace,
  shouldRollAvatar,
} from '../worky/part.js';
import type { Place } from '../worky/part.js';
import { addChatLine, chatOnHeard } from '../ui/chat.js';
import { roomIsCall, roomModeSettled } from './roommode.js';
import {
  posAt,
  posDrops,
  posForgetPlaces,
  posDropReset,
  posFrame,
  posForget,
  posReset,
  posSend,
  shouldSend,
  remoteDir,
  remoteMoving,
  remotePoints,
  remotePart,
  remoteSheet,
  statusFlags,
} from '../state/positions.js';
import { layoutStage, ownTile, paintRowPart, paintStatusFor, rowOf } from '../video/tiles.js';
import { setMicPlace, setQuietPlace } from '../audio/devices.js';
import { updateCount } from './host.js';
import { statusMark, statusOf } from '../state/status.js';
import {
  elsewhere,
  forgetVoiceReach,
  hearsOnly,
  isRouted,
  paintPresence,
  proxNote,
  setPodium,
  setRouted,
  setHerePart,
  setVoiceReach,
  stageLayoutSoon,
  statusHook,
} from './presence.js';
import { sealedSend } from '../state/sealed.js';
import { peerName, reachable } from '../state/sealed.js';
// A fed place is held to the map, and the band is the page's `clamp` in
// `util.ts` rather than a second spelling of the arithmetic here.
import { clamp } from '../state/util.js';

// The nodes of the world, built on demand and kept across a call: a view that
// is torn down and rebuilt on every join would leave listeners behind.
let view: WorldView | null = null;
let walker: Walker | null = null;
let proximity: Proximity | null = null;
let zones: ZoneGrid | null = null;
let watch: ZoneWatch | null = null;
let sheets: CharSheet[] = [];
// follow is this page's follow of one guest (#18): whom, and the budget its
// plans are held to. It is the one place a follow exists, and it steers the
// walker from the world tick. Following is movement only: nothing here reaches
// the media, and the guest a page follows is this page's own choice, carried on
// no frame.
const follow = new Follow();
// followNote is the line last painted under the map about the follow, so the
// tick writes the word once on a change and not five times a second.
let followNote = '';

// quietHere is whether the guest stands in a no-audio area right now: the tick's
// own hit test, kept for the walk note so it can say so in red.
let quietHere = false;
// host is the script of the map in this room, or the inert host of a map that
// names none: every read answers nothing, so the tick needs no branch.
let host: ScriptHost | null = null;
let raf = 0;
// partOn is the map this page stands on, by the name its file answers to, and
// baseOn is the map this call joined on. Both are the stem of a map file and
// nothing else: `office.tmj` is `office` whoever asked for it.
//
// Two of them, because a frame has to say "this is not the map we all joined on"
// and a page that has never walked through a door must send the frame it always
// sent. `partOn === baseOn` is that page, and `samePlace` is the comparison the
// receiver makes against its own `partOn`.
let partOn = '';
let baseOn = '';
// roomPlace is the map this call joined on, as the door and the user list read
// it: the room a guest is in is its `state.room`, and the map it stands on is
// this word. It is one object and not a copy per call, so the row a guest reads
// is always the map of the room the page is in and never a stale string.
const roomPlace: Place = { here: '' };
// partFrom is the part the guest arrived from, and it is set only while the guest
// is still standing in the door that carried it. A landing area that sits inside
// another door would otherwise bounce the guest back one cool window after every
// move; the way back is refused until the guest steps out of the door it came
// through, and then it is an ordinary door again.
let partFrom = '';
// leaveRoom is what a door that names a room calls: room.ts hands it in, because
// this file moves a guest between rooms without importing the room flow back into
// itself (`room.ts` already imports `worldEnter`/`worldLeave` from here). It takes
// the room and the start area the door named.
let leaveRoom: ((room: string, start: string) => void) | null = null;

// setWorldLeave hands the world the room flow's move. A door that names a room
// (a WorkAdventure map's `exitUrl`) fires it; a `part:` door never does.
export function setWorldLeave(fn: ((room: string, start: string) => void) | null) {
  leaveRoom = fn;
}
// doorOn is the door zone the guest stood in on the last tick, and doorCool is
// the moment the next door may fire. A door fires on the step in, once, and a
// guest that leaves it clears it: leaving is not instant, and a second tick on
// the same threshold must not send two.
let doorOn = '';
let doorCool = 0;
// DOOR_COOL_MS is how long a door stays shut after it fired.
const DOOR_COOL_MS = 3000;
// lastPosAt is the time of the last position frame, and lastPosX/Y/Dir/Moving
// are the walker as that frame saw it, so a stop or a turn is an edge the clock
// cannot swallow. The tick length itself comes from the position frames.
let lastPosAt = 0;
// lastJudgeAt is the world tick, which never slows down: only the send does.
let lastJudgeAt = 0;
// lastHoldLeft is the milliseconds of a walk-key hold the page last painted, so a
// tick of a hold that has not moved a whole second costs one comparison and a
// repaint happens on the second and on the end and on nothing else.
let lastHoldLeft = 0;
let lastPosX = 0;
let lastPosY = 0;
let lastPosDir = 0;
let lastPosMoving = false;
// lastPosFlags is the availability byte as the last frame carried it, so a
// change of the guest's own status is an edge the idle clock cannot hold back.
let lastPosFlags = 0;
// lastOwnX and lastOwnY are the walker as the last tick saw it: the tick's own
// memory and not `lastPosX/Y`, the position frame's, because a still guest sends
// once a second and a tick reading the send's copy would miss a step. A step
// resets the idle clock, so it has to be seen on the tick it happens.
let lastOwnX = Number.NaN;
let lastOwnY = Number.NaN;
// placeOf is this page's writer of the stored place (#254): the room, map and cell
// it last wrote, so a walk writes once per tile and a still guest writes nothing.
// Every landing seeds it, which is also how a leave forgets what it held.
const placeOf = placeKeeper();
let generation = 0;
// The conversation set of the last tick: the list and its ids as a Set.
let near: string[] = [];
let nearSet: ReadonlySet<string> = new Set();
// worldStats counts the maps that loaded and the frames that went and came, so
// a browser test can prove the world drew before it walks.
const worldStats = {
  loaded: 0,
  sent: 0,
  recv: 0,
  frames: 0,
  near: 0,
  zones: [] as string[],
  doors: 0,
  lastDoor: '',
  // npcs is how many figures a map's script asked for are on the map this tick,
  // after the bounds. A map with no script reports 0.
  npcs: 0,
  lastSentAt: 0, // the clock of the last frame out, for a test of the stop edge
};

// worldAvatar is the pick of the own avatar: the boot raises it when the menu
// changes, and the view redraws with the new sheet.
export function worldAvatar() {
  if (!view || !sheets.length) return;
  const self = view.avatars.get('self') as any;
  if (self) self.sheet = sheetFor('self', sheets, true);
  lastPosAt = 0; // a new sheet is news: the next frame goes out at once
  view.mark();
}

// isWorld answers whether the world view is the one this room has. The mode is
// the room's, not the visitor's: a call room is never a world whatever this
// browser asked for last time, and there is no stored value left to consult.
export function isWorld(): boolean {
  return !roomIsCall();
}

// worldPainted tells the page that the view in front has changed, so the
// button that names it is painted from the state and not from the click.
function worldPainted() {
  document.dispatchEvent(new CustomEvent('worldview'));
}

// paintNav is the one place a map's offer and a map's hold reach the document:
// the link as a button carrying its host, and a hold as a line counting down.
// Both are written with textContent and neither is ever innerHTML, so a host a
// map named can not be markup. A map that offers nothing hides the button, and a
// hold that has ended hides the line, so the map of a room that uses neither of
// these members looks exactly as it did before.
//
// The button is wired once, here, to `openArmed`: the tab of a map's link opens
// on the guest's click and on nothing else, which is the promise
// `navapi.ts` `armTab` makes and can not keep by itself.
let navWired = false;
function paintNav(link: { url: string; host: string } | null) {
  const button = $('world-link') as HTMLButtonElement | null;
  const host = $('world-link-host');
  if (!button || !host) return;
  if (!navWired) {
    navWired = true;
    button.addEventListener('click', () => {
      // The one handler of the one link this page can open: `openArmed` takes
      // no url, so the button can not be made to point anywhere but where
      // `armTab` armed it.
      openArmed();
      button.hidden = true;
    });
  }
  button.hidden = !link;
  host.textContent = link ? link.host : '';
  button.title = link ? link.url : '';
}

// uiHost is the one object `uiapi.ts` draws through: the two containers the
// boxes and the rows live in, and the two clicks that go back into the frame. It
// is built lazily and rebuilt on every bind, because the containers are in the
// document from the start and a page that never binds a map's script never hands
// this module anything.
//
// A map that registers nothing leaves both containers empty: the row slot stays
// hidden and the box container draws nothing, so the menu bar and the map look
// exactly as they did before this member existed. That is the "no visible change"
// half of the issue, and it is why the slot ships hidden in the markup.
function paintUi() {
  const box = $('world-box');
  const list = $('menu-map-list');
  const slot = $('menu-map-slot');
  if (box) box.hidden = !box.children.length;
  if (slot && list) slot.hidden = !list.children.length;
}

// bindUi hands `uiapi.ts` the containers and the two click paths. A click on a
// box's button or on a row posts one message into the frame and nothing else:
// the map's own function runs there, which is the whole reason a row is safe to
// put in this page's menu bar.
function bindUi() {
  const box = $('world-box');
  const list = $('menu-map-list');
  if (!box || !list) return;
  uiBindHost({
    boxes: box,
    rows: list,
    pick: (boxId, buttonId) => {
      if (host) host.pick(boxId, buttonId);
    },
    menu: (rowId) => {
      if (host) host.pick(rowId, '');
      // A row's click closes the panel it was in, so the guest is back on the
      // map: a menu that stayed open would be the one thing a script could put
      // between a guest and the room.
      const panel = $('menu-map');
      const btn = $('menu-map-btn');
      if (panel) panel.hidden = true;
      if (btn) btn.setAttribute('aria-expanded', 'false');
    },
    changed: paintUi,
  });
  paintUi();
}

// paintHold is what the view calls when a hold starts and when it ends, and the
// world tick calls it again while one is on so the countdown is the page's clock
// and not a timer: a guest reads the seconds they have left, and the line goes
// away by itself when the keys come back.
function paintHold(leftMs: number) {
  const line = $('world-hold');
  if (!line) return;
  if (leftMs <= 0) {
    line.hidden = true;
    line.textContent = '';
    return;
  }
  line.hidden = false;
  line.textContent = 'the map is holding your walk keys for ' + Math.ceil(leftMs / 1000) + 's';
}

// tapGuest is what a tap on a drawn guest asks (#18). The first tap on a guest
// starts following them; a tap on the same guest again lets them go. That second
// tap is the way to stop, and it is discoverable because the line under the map
// says it the moment a follow starts: a guest does not have to know a key or a
// menu to undo what a tap did. A walk key held by hand also ends a follow, for
// the reason a tap's route loses to a held key: the person at the keyboard is
// the guest, and a follow that kept re-routing under the keys would be a walker
// fighting its own guest.
//
// A tap on a guest who is not in this room, on a figure a map's script asked for,
// or on one whose place this page has no frame for yet, asks for nothing and is
// left to the tap's own rule: the view only offers keys it drew from a peer
// frame, so the last two can not reach here, and the first is refused by
// `Follow.start`'s own check on the id.
//
// Nothing here routes audio. A guest followed is a walker's destination, not a
// conversation: the pair rule (`proximity.ts`) has not heard of this and is not
// told, so a follower hears exactly whom it would have heard standing there.
function tapGuest(id: string): boolean {
  if (!walker) return false;
  if (follow.id === id) {
    follow.stop();
    paintFollow();
    return true;
  }
  if (!follow.start(id, state.self || 'self')) return false;
  // A follow begins where the guest is and not where a route was taking them: a
  // route a tap left running is a place the guest asked for before this one.
  walker.stop();
  paintFollow();
  return true;
}

// paintFollow is the one line about a follow, on the map's own note: the line a
// guest already reads for the walking keys. It says what a guest can not
// otherwise see — that the walk is no longer the guest's own, whom it follows,
// and the tap that ends it — so the way out is discoverable without a menu or a
// key a guest has to know. A page that follows nobody paints the walking line
// back and nothing else, which is the state every map starts and ends in.
//
// Both #251 sentences ride this line: a follow that ended says why, one out of
// earshot says that. Audio is not routed here.
//
// One node and no new markup: the note is where a page already speaks about the
// map, and a second line over it would fight it for the same corner.
const WALK_NOTE = 'walk with the arrow keys or w a s d; the room is on the presence line';

// QUIET_WORD is what the walk note appends while the guest stands in a no-audio
// area. It is a span on the line that is already there, in red, and not a row of
// its own: a second line in that corner moves the window and reads as a fault
// report. The place is a fact about where the guest is standing, so it belongs
// in the sentence that already says where the guest is.
const QUIET_WORD = 'no audio here, you hear nobody';

function paintFollow() {
  const peer = follow.on && state.peers ? state.peers.get(String(follow.id)) : null;
  const label = peer ? peerName(peer) : follow.on ? String(follow.id).slice(0, 6) : '';
  const word = noteLine(follow, label, WALK_NOTE);
  // The zone is the deafen now, so the note asks the deafen — plus whether the
  // guest is actually standing in a no-audio area, because a deafen the guest
  // pressed by hand is their own business and is not this word.
  const quiet = !!state.deaf && quietHere;
  const key = word + (quiet ? '|quiet' : '');
  if (key === followNote) return;
  followNote = key;
  const note = document.getElementById('world-note');
  if (!note) return;
  // The line is built as nodes so the added word carries its own colour: a
  // textContent write would flatten it back to one colour.
  note.textContent = word;
  if (quiet) {
    const flag = document.createElement('span');
    flag.className = 'world-quiet';
    flag.textContent = ' - ' + QUIET_WORD;
    note.appendChild(flag);
  }
  note.hidden = false;
}
// worldNode is the one node that holds the canvas and its status line.
function worldNode(): { box: HTMLElement; canvas: HTMLCanvasElement; note: HTMLElement } {
  const box = document.getElementById('world-view') as HTMLElement;
  const canvas = document.getElementById('world-canvas') as HTMLCanvasElement;
  const note = document.getElementById('world-note') as HTMLElement;
  return { box, canvas, note };
}

// loadRoom loads the map of the room this page is in and starts the view. A
// missing map is a word on the status line and the call grid, never a failed
// join: a room of a call is still a room.
//
// The map of a room that says it is a call is never fetched: the wait is on the
// room's own answer, which arrives on the `joined` frame a moment after the
// socket opens. A page that has not heard yet waits rather than guessing, so a
// call room does not flash a map on its way to the grid.
//
// `part` names another map of the same room, for a door inside the room: the
// socket, the pairs, the role claim, the chat log and every media track are the
// room's and are untouched, and what this rebuilds is the map and everything drawn
// from it. `join` says whether this is the first mount of the call, which is the
// only mount that may roll the character: a door is not a join.
// onWalkLine moves a landing onto its cell's planned walking line, which is
// `aim` of the cell — four pixels above the tile's bottom. A stored place keeps
// the CELL the guest stood in and takes the pixel from the map, because a foot
// line saved at the very bottom of a tile is the one place a 28 px body does not
// fit under a ceiling, and the office's garden corridor is exactly that.
function onWalkLine(nav: any, at: { x: number; y: number }): { x: number; y: number } {
  if (!nav) return at;
  const cell = cellAt(nav, at.x, at.y);
  if (!free(nav, cell.cx, cell.cy)) return at;
  return aim(nav, cell.cx, cell.cy);
}

export async function worldEnter(room: string, start?: string, part = '', join = false) {
  const gen = ++generation;
  await roomModeSettled();
  // The leave that happened while the wait was on has already bumped the
  // generation, and a map of the room being left must not land in the next one.
  if (gen !== generation || state.leaving) return;
  if (!isWorld()) {
    worldSet(false);
    route([...state.peers.values()]);
    return;
  }
  const { box, canvas, note } = worldNode();
  box.hidden = false;
  note.hidden = true;
  try {
    // The map is public content over HTTP and never a sealed frame; /world/ is
    // its own folder in the archive. A part is a map of this same room, resolved
    // beside this tree's own maps and nowhere else.
    //
    // A join (`join` true) is the lobby: the map is the room's own `.wam` or the
    // default, and NEVER a shipped map that happens to share the room's name. The
    // old rule let a room id pick a map, so a guest who joined a room called
    // "conference" walked the conference map for that reason alone. A door and
    // the map picker both come through with `part` set, so they still choose.
    const world = await loadWorld(room, undefined, part, !join);
    if (gen !== generation || state.leaving) return;
    sheets = await loadSheets();
    if (gen !== generation || state.leaving) return;
    // The map that landed is the part this page stands on, by the name its file
    // answers to. It is read off the world and not off the door, so a room whose
    // own map is `office.tmj` and a door that named `part:office` are one place,
    // and a page on a fallback map knows which one it stands on. Written only
    // here, after every wait that can decide the load is stale.
    partOn = mapStem(world.map);
    setHerePart(partOn);
    // The join is the map everything else is measured against: the room's own map,
    // which every guest of this call arrived on and the one a frame with no part
    // field is standing on.
    if (join || !baseOn) {
      baseOn = partOn;
      roomPlace.here = partOn;
    }
    // The character is rolled on the join of a call, and only for a browser that
    // has never picked a sheet: a door reloads this map and keeps the guest, so a
    // door may not roll over the sheet the guest chose, and a second join of the
    // same call is the same guest holding the same choice. The stored sheet stays
    // the one source of truth — `avatarIndex` reads it on every frame this page
    // sends — so this only ever writes what a guest never wrote.
    if (shouldRollAvatar(has('avatar'), join)) rollAvatar();
    const pick = document.getElementById('avatar-pick') as HTMLSelectElement | null;
    if (pick) pick.value = String(avatarIndex());
    if (view) view.destroy();
    view = new WorldView(canvas, world);
    // A hold the map takes is painted from the view's own clock, so the line the
    // guest reads and the keys the guest presses can not disagree.
    view.onHold = paintHold;
    // A tap that lands on a drawn guest is a tap on that guest (#18): it starts
    // following them, and a second tap on the same guest lets them go. The view
    // only resolves the pointer to a guest; what following means, and who may be
    // followed, is this file's (`tapGuest`), because the follow itself is
    // `follow.ts`'s and is driven from the world tick beside the zone test.
    view.onTapGuest = (id) => tapGuest(id);
    // The landing (#254), stepped aside for the guests already there and for the
    // slot this page's own id reserves (`spawnFor`).
    const saved = start ? null : placeRead(room, partOn);
    // A landing is never nudged onto a door: `entered` is the same hit test the
    // zone watch makes, so a slot reserved by this page's own peer id cannot put
    // the guest inside an exit and fire it on the first tick.
    const doorAt = (x: number, y: number) =>
      (world.zones || []).some((zone) => !!zone.exit && inside(zone, x, y));
    walker = new Walker(
      world,
      spawnFor({ nav: world.nav, startPoint: (id) => world.startPoint(id), entered: doorAt }, start, saved, remotePoints().values(), state.self),
    );
    placeOf.seed(room, partOn, walker.x, walker.y);
    proximity = new Proximity();
    zones = new ZoneGrid(world.zones);
    watch = new ZoneWatch(zones);
    view.avatars.set('self', {
      id: 'self',
      name: state.name || 'you',
      x: walker.x,
      y: walker.y,
      dir: walker.dir,
      moving: false,
      sheet: sheetFor('self', sheets, true),
      local: true,
      walker,
    } as any);
    worldStats.loaded++;
    worldStats.frames = 0;
    worldStats.npcs = 0;
    // The script of the map, if it names one. It runs in its own frame with an
    // opaque origin and reaches this page only through the host's one channel,
    // so a map that ships a script cannot read this page, this room, or its
    // sealed pair. A line it asks the room to say is drawn here, as the map's
    // script, never as a guest.
    if (host) host.close();
    host = startScript('');
    playerReset();
    // The link a map offered and the hold it took belong to the map it offered
    // them on: a guest who has walked into another room must not find a button
    // for the last one, and must not be walking with keys a map they have left
    // took away. Both are re-bound to this room's nodes before the script starts.
    navBindPaint(paintNav);
    navReset();
    // The boxes and the rows a map asks for belong to that map too: both go
    // with the room, and both containers are re-bound to this room's nodes
    // before the script starts. A map that asks for neither leaves the menu bar
    // and the map exactly as they were.
    bindUi();
    uiReset();
    // A room move a script asked for and a repaint it asked for are the map's
    // and not the page's: both rate windows and both counters belong to the room
    // that spent them, so a map that asked once can not spend the next map's
    // allowance and a guest who walked into a room is not refused by a script of
    // the room they left.
    roomReset();
    // The page a zone names belongs to the map that named it: the panel is
    // emptied and re-wired to this room's nodes before the first tick, so a
    // guest who walked out of a map is not left reading a page from it. A map
    // that names none leaves the panel hidden and costs one lookup.
    pageWire();
    pageCloseAll();
    chatOnHeard(null);
    // A map that names a script the tree does not hold stays an inert map: the
    // shipped office map is WorkAdventure's own and names src/main.ts, which
    // nothing here serves, so the file is checked before a frame is made for it.
    // A miss costs one HEAD and no console line.
    if (world.script) {
      host = startScript(world.script, {
        // A line the script asks the room to say is drawn as the map's script,
        // never as a guest.
        say: (text) => addChatLine('map script', text, Date.now()),
        // An event the script broadcasts goes to the room as a sealed frame on
        // every pair. A map with no script never reaches this, so a room that
        // names none pays for no framing at all.
        emit: (name, data) => {
          eventSend(name, data);
        },
        // WA.state: a shared write goes to every proved pair as a sealed frame,
        // and a per-player write never leaves this page. Both were bounded in
        // the host before they got here.
        state: (name, value) => {
          stSet(name, value);
        },
        playerState: (name, value) => {
          pvSet(name, value);
        },
        // WA.player.moveTo: a place the script asked this guest to walk to. The
        // rig is read at the moment of the call, so a map that has been left
        // answers null instead of moving the walker of a map that is gone. The
        // walk itself is `Walker.step`'s, through the map's own collision: this
        // is a goal and never an assignment, so a script can not put a guest
        // through a wall.
        move: playerSink(() => (walker ? { walker, world: view ? view.world : null } : null)).move,
        // WA.nav and WA.controls: the two ways a map points a guest somewhere and
        // the one control it may take. `tab` arms a link this page paints and
        // opens nothing; `room` is a script's `goToRoom`, walked as a part of the
        // room the guest is in and never a room, so a script can not make a page
        // leave the call. `hold` and `release` are the view's clock: it is the one
        // place a held key is spent, so it is the one place a hold can be believed,
        // and a map still loading has no view and answers null, which holds
        // nothing.
        ...navSink(
          (id) => walkToPart(id, 'goToRoom'),
          () => view,
        ),
        // WA.ui: the boxes and the rows a map asks this page to draw. Both are
        // drawn by `uiapi.ts` from nodes it builds, both are bounded in the host
        // before they arrive, and a map that asks for neither costs this page
        // nothing: no node, no console line and no visible change.
        ...uiSink(),
        // WA.room: the two members a script uses on the map it stands on. `load`
        // is a part move — `doorTarget` reads the text, and a name that is not a
        // `part:` is a refusal — so a map a script names is another map of this
        // room and never another room, and a refusal is one line from `proxNote`
        // and no navigation. `tiles` is a bounded repaint of one layer of the map
        // in front of this guest, drawn on the map's own canvas: read at the moment
        // of the call, so a map that has been left answers null and paints nothing
        // rather than writing on the canvas of a map the guest has walked out of.
        ...roomSink(
          (exit) => walkToPart(exit, 'room.load'),
          () => {
            const map = view ? view.world : null;
            if (!map) return null;
            return {
              width: map.cols,
              height: map.rows,
              draw: (paint) => map.repaint(paint.layer, paint.cells),
            };
          },
          proxNote,
        ),
      });
      const hold = document.getElementById('world-view');
      if (hold && host.frame) hold.appendChild(host.frame);
      // The lines other guests say are the script's chat feed. The sink is set
      // only where a script exists, and it reads `host` at the moment a line
      // arrives, so a room that has moved on feeds the script of the room it is
      // in and never the one before it.
      chatOnHeard((name, text) => {
        if (host) host.chat(name, text);
      });
    }
    // Only a map with a frame hears events; a null binding is a room where an
    // incoming event costs one check and no delivery.
    eventBind(host.frame ? host : null);
    // The variables: a value another guest wrote is delivered to this frame, a
    // seed hands the frame what this page already holds, and a per-player write
    // is kept here. A map with no script binds null and seeds nothing, so it
    // holds no table and answers no stq.
    stBind(host.frame ? host : null);
    stSeed();
    lastPosAt = 0;
    lastJudgeAt = 0;
    lastPosX = walker.x;
    lastPosY = walker.y;
    lastPosDir = walker.dir;
    lastPosMoving = false;
    // The map is the room's kind, and the room has already said so: a world
    // takes the frame here and a call room never reached this branch.
    const on = isWorld();
    if (on) {
      worldSet(true);
      note.textContent = WALK_NOTE;
      followNote = WALK_NOTE;
    }
    note.hidden = !on;
    // The own tile exists by now in a room with others, and the world took
    // the frame: one layout puts the pictures where they belong.
    layoutStage();
    startLoop();
  } catch (err) {
    if (gen !== generation) return;
    // A room with no map is a call, not a broken page: the grid stays and the
    // note says where the map should have been.
    worldSet(false);
    route([...state.peers.values()]);
    const why = err && (err as Error).message ? (err as Error).message : String(err);
    note.hidden = false;
    note.textContent = 'no world for this room (' + why + '), the call grid is shown instead';
    try {
      (window as any).__worldError = String(err && (err as any).stack ? (err as any).stack : err);
    } catch {
      /* the probe is a debug aid */
    }
  }
}

// worldLeave stops the loop and drops every remote of the old room. The map
// itself goes with the view: a second room may have a different one.
//
// `keep` is a move inside the room — a door that names a part — and the one table
// it spares is `WA.state`: a guest who walks through a door is the same guest in
// the same room, and a script that counted something must not lose its count on a
// step. It does not leak one map's variables into another, because a part is a map
// of the same room and a `WA.state` table is the room's: the table is keyed by the
// room the socket joined, every peer that holds it is still paired, and the new
// map's script is seeded from the table this page already has (stSeed). A room
// that is genuinely left still clears both tables, which is the rule the room's
// own teardown is for.
export function worldLeave(keep = false) {
  generation++;
  stopLoop();
  if (view) view.destroy();
  view = null;
  walker = null;
  proximity = null;
  // A follow belongs to the map it was begun on: the guest it followed is a
  // guest of this room, and the walker that was walking after them is gone.
  follow.stop();
  followNote = '';
  zones = null;
  watch = null;
  near = [];
  nearSet = new Set();
  // The script of the old room goes with the map: a second room's script is a
  // different file and must not inherit the first one's frame. The event
  // binding and the chat feed go with it, so an event or a line that arrives
  // for the old map finds nobody.
  if (host) host.close();
  host = null;
  // The stage of the old map goes with it: a voice reachable there must not still
  // be reachable in the next room.
  forgetVoiceReach();
  // A place that held the microphone is a place this page is no longer standing
  // in, so the hold goes with the map: the guest's own choice is what is left.
  // A move inside the room keeps the flag, because the guest is still a guest of
  // the same room and the next tick judges the new map's areas from scratch.
  if (!keep) setMicPlace(false);
  playerReset();
  // A hold and an offer belong to the map that took them: the keys come back and
  // the button goes away with the room, so a guest who walks out of a map is not
  // walking out of it with their keyboard still held. `view` is already gone by
  // now, so the deadline is dropped rather than read: there is nothing left that
  // could spend the keys.
  navBindPaint(null);
  navReset();
  // The boxes and the rows go with the map that asked for them: a guest who has
  // walked out of a room must not be left with a row that calls a script which is
  // gone, or a box over a map they are no longer standing on.
  uiReset();
  // The room's own allowance goes with the map: a rate window and a count of what
  // a script did are the map's, and a page outlives a map.
  roomReset();
  // The page a zone named belongs to that map: the panel is emptied, so a guest
  // who walked out of a map is not left reading its board.
  pageCloseAll();
  lastHoldLeft = 0;
  paintHold(0);
  eventBind(null);
  chatOnHeard(null);
  // The variables go with the room: a second room's script is a different map
  // and must not inherit the first one's values. A page that stays drops its
  // table and seeds itself again from the pairs it proves next. A move between
  // parts of one room is not a second room, so it keeps the table: the room is
  // the same room and so is every peer that holds a value in it.
  if (!keep) {
    stReset();
    // The drop counters are the call's: a page that leaves a room starts again
    // on a new one's frames. A part move keeps them, because it is the same call.
    posDropReset();
  }
  // Every remote place is forgotten either way. A place is a pixel of one map and
  // means nothing on another: (900, 700) is a corner of the office and a wall of
  // the conference room, so the only honest answer for the frames that arrived
  // before the move is to forget them and wait for the next one.
  //
  // The places go; the stream does not. `seqIn`/`seqOut` are the pair's and a move
  // between maps of one room is not a new pair: clearing them made the next frame
  // of every peer fail `posFresh`, so the room under the guest was empty until
  // each stream restarted, and a guest that walked back was missing for as long.
  if (keep) posForgetPlaces();
  else posReset();
  lastOwnX = Number.NaN;
  lastOwnY = Number.NaN;
  // The place this browser holds for the room goes with the room, on every map of
  // it, and only when the guest is really leaving: a door that names another part
  // of the same room keeps the place of the map it steps off, so a guest that walks
  // back the way it came lands where it stood. The room id is read before `room.ts`
  // clears it.
  if (!keep) placeDropRoom(state.room);
  sheets = [];
  // A door id belongs to the map that drew it: the zone that fired is on the map
  // being left, and a second map may name its own door the same word. Forgetting
  // it here is what lets a guest walk back the way it came — `doorCool` is the
  // rule that stops a ping-pong, and `partStep` refuses the part already stood on,
  // so neither job depends on a stale id.
  doorOn = '';
  // The part goes with the map: a page that leaves a room stands on no part, and
  // the next join writes the one its map answers to. A move between parts keeps
  // `baseOn`, which is the map the call joined on and not the one in front.
  partOn = '';
  setHerePart('');
  if (!keep) {
    baseOn = '';
    roomPlace.here = '';
    partFrom = '';
  }
  worldStats.npcs = 0;

  lastPosFlags = 0;
  paintPresence();
  const box = document.getElementById('world-view');
  if (box) box.hidden = true;
}

// worldSet puts the world or the call grid in front of the visitor. The grid
// keeps its tiles and its listeners either way; only its place changes.
export function worldSet(on: boolean) {
  const { box } = worldNode();
  const grid = $('stage-main');
  box.hidden = !on;
  // The call grid leaves the frame while the world holds it, so the pictures
  // do not take the height of a map nobody is looking at.
  grid.hidden = on || grid.children.length === 0;
  if (view && on) view.mark();
  layoutStage();
  if (!on) updateCount();
  worldPainted();
}

// worldToggle is gone. A room is one kind or the other, decided when it was made
// and carried by its record, so there is no second view to toggle into: the map
// of a world and the grid of a call are the room's, not a preference of the
// visitor. boot.ts paints the switch disabled, with the room's kind on it.

// JUDGE_DELAY is the world tick: five a second, the rate the zone test, the
// conversation judgement and the drawing of remotes run at. The position send
// is gated separately, at the walker's own cadence, so a still room still
// routes the media the moment somebody walks into earshot.
const JUDGE_DELAY = 200;

// ---------------------------------------------------------------- the loop
// startLoop runs three clocks on one animation frame. The position send goes out
// at the walker's own cadence. The remotes are moved on every frame, because a
// slide is measured in animation frames and a 5 Hz move would hold a 30 Hz send
// down to five drawn steps a second: that is the hop the send was raised to
// remove. The world tick at JUDGE_DELAY is the slow one and stays slow: it judges
// the pairs, tests the zones and repaints the presence line.
function startLoop() {
  stopLoop();
  const run = () => {
    if (!view || !walker || state.leaving) return;
    const now = performance.now();
    sendPos(now);
    // The script's view of its own guest goes out on the walk's own clock, which
    // is this frame: a step is a new place and a still guest is no message.
    playerToScript();
    syncPeers();
    if (now - lastJudgeAt >= JUDGE_DELAY) {
      lastJudgeAt = now;
      step();
    }
    raf = requestAnimationFrame(run);
  };
  raf = requestAnimationFrame(run);
}

// sendPos is the position cadence on its own: the frame goes out at the walker's
// rate, not the world's, so a walking guest is not held to five a second. A
// stop or a turn is an edge and goes at once, so the last step of a walk and a
// new facing are never swallowed by the clock. A change of the availability
// byte is an edge too: the guest picked a word about itself and the room should
// see it on the next frame rather than on the next second.
function sendPos(now: number) {
  if (!walker) return;
  const moved = walker.x !== lastPosX || walker.y !== lastPosY;
  const turned = walker.dir !== lastPosDir;
  const flags = statusFlags();
  const edge =
    (moved && !walker.moving) ||
    turned ||
    walker.moving !== lastPosMoving ||
    flags !== lastPosFlags;
  if (!shouldSend(now, lastPosAt, walker.moving, edge)) return;
  lastPosAt = now;
  lastPosX = walker.x;
  lastPosY = walker.y;
  lastPosDir = walker.dir;
  lastPosMoving = walker.moving;
  lastPosFlags = flags;
  // The sheet and the status byte ride every frame: a menu change of either is
  // seen at once. The part rides it too, and only when it is not the map the room
  // is named after: a room whose map has no parts sends the frame it always sent.
  posSend(
    state.peers.values(),
    posFrame(walker.x, walker.y, walker.dir, avatarIndex(), flags, sendPart()),
  );
  // The place the guest stands at is this browser's own (#254) and rides the same
  // clock the frame just did: a reload of the room puts the guest back here. The
  // keeper compares by cell, so a still guest's heartbeat writes nothing and a walk
  // writes once per tile crossed. A page with no map under it passes no grid.
  placeOf.save(state.room, partOn, view ? view.world.nav : null, walker.x, walker.y);
  worldStats.sent++;
  worldStats.lastSentAt = now;
}

// sendPart is the part field of this page's frames: the map it stands on, named
// only when that is not the map the room is named after. A room whose map is its
// own sends no field at all, so a receiver that knows nothing of parts reads the
// frames it always did.
function sendPart(): string {
  if (!view || !partOn || partOn === baseOn) return '';
  return partOn;
}

function stopLoop() {
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
}

// The status byte is the guest's own word, and a word that changed is an edge
// the idle clock must not hold back. The presence layer owns the byte and this
// file owns the clock, so the presence calls in here and nothing is imported
// back into it: one press of the menu puts a frame on the wire at once.
statusHook(() => {
  lastPosAt = 0;
});

export function worldZones(): Zone[] {
  return view ? [...view.world.zones] : [];
}

// guestOf is what the pair rule needs to know about one avatar: where it stands
// and which areas that place is in. Occupancy is counted here, on this page,
// from the same exact places: an area over its capacity holds nobody new.
function guestOf(x: number, y: number, load: Map<string, number>): Guest {
  const list: Guest['zones'] = [];
  let full = '';
  if (zones) {
    for (const zone of zones.at(x, y)) {
      list.push({ id: zone.id, kind: zone.kind, proximity: zone.proximity });
      const n = load.get(zone.id) || 0;
      if (zone.capacity && n >= zone.capacity) full = zone.id;
    }
  }
  return { at: { x, y }, zones: list, full };
}

// walkToPart is the door's move for a map a script named, without the door's
// zone: a script may name a **part** (`part:<map>`), and only a part, so a map's
// script can not take the guest out of the call it is in. A WorkAdventure map
// spelling in a script changes no map and no room: it is a counted refusal, one
// line from `proxNote`, and the guest stays where it stands. It answers whether a
// move was started.
function walkToPart(text: string, doorId: string): boolean {
  if (!view) return false;
  const to = doorTarget(text);
  if (to.kind === 'none') {
    proxNote('script door ' + doorId + ' ' + to.why);
    return false;
  }
  if (to.kind === 'room') {
    // A script does not move a page between rooms: the socket, the pairs and the
    // guest's media are the room's, and only a person walking through a door (or
    // the guest's own link) may change them.
    proxNote('script door ' + doorId + ' names a room; a script may only name a part: ' + text);
    return false;
  }
  const step = partStep(to.part, partHere(), partFrom);
  if (!step.move) {
    proxNote('script door ' + doorId + ' ' + step.why);
    return false;
  }
  // A script's own map is the one its code runs on. A `part:` door is an
  // explicit "move the guest to that map", and it is the only spelling a script
  // may use. A `.tmj` spelling is a MAP DOOR — a person walks through it — and it
  // now resolves to a part like any other, but a script that called it would
  // tear down the map its own code is running on and every later call it makes
  // would land on a canvas that no longer exists. So the map spelling is
  // refused from here, and the refusal says which spelling to use.
  if (to.kind === 'part' && !to.explicit) {
    proxNote('script door ' + doorId + ' names a map; a script may only name a part: ' + text);
    return false;
  }
  worldStats.doors++;
  worldStats.lastDoor = step.part;
  movePart(doorId, step.part, to.start);
  return true;
}

// openDoor is one door, by hand: the browser test stands a guest in a zone and
// the same code a step runs fires. Nothing else in the page calls it.
function openDoor(zone: Zone | null): boolean {
  if (!zone || !zone.exit) return false;
  door([zone], []);
  return true;
}

// door is what a zone with an exitUrl does when a guest steps into it. Two kinds
// of door, and the spelling in the exitUrl is what tells them apart:
//
// - `part:<map>` names another map of **this** room. The guest stays in the call
//   and only the map under its feet changes: `worldLeave(true)` tears down the old
//   map with its zones, its script frame and its NPCs, `worldEnter` builds the new
//   one, and the socket, the pairs, the role claim, the chat log and every media
//   track are exactly what they were. `WA.state` is kept by the same flag.
// - the WorkAdventure spelling of a map ('conference.tmj#from-office') names a
//   **room**: the guest leaves this call and joins that one, landing on the start
//   area the fragment names (or on the map's own spawn when it names none). That
//   is what a ported map expects, and it is the room flow's move rather than this
//   file's: `leaveRoom`, handed in by `room.ts`.
//
// A door naming a part that is not there, or a text this page can not read, is one
// note and no move.
function door(enter: Zone[], leave: Zone[]) {
  const now = Date.now();
  for (const zone of leave) if (zone.id === doorOn) doorOn = '';
  const zone = enter.find((one) => one && one.exit && one.id !== doorOn) || null;
  if (!zone || !view || !state.room) return;
  if (now < doorCool) return;
  doorOn = zone.id;
  const to = doorTarget(zone.exit);
  if (to.kind === 'none') {
    proxNote('door ' + zone.id + ' ' + to.why);
    return;
  }
  doorCool = now + DOOR_COOL_MS;
  worldStats.doors++;
  if (to.kind === 'room') {
    worldStats.lastDoor = to.room;
    proxNote('door ' + zone.id + ' to room ' + to.room);
    // A page drawn on its own has no room flow to move it: the door names a room
    // this page can not join, and it says so rather than navigating, because the
    // room flow is the one place a room's kind, its passphrase and its link are
    // decided.
    if (!leaveRoom) {
      proxNote('door ' + zone.id + ' has no room flow to join ' + to.room);
      return;
    }
    leaveRoom(to.room, to.start);
    return;
  }
  // A door onto the map the guest already stands on moves nobody, and the cool
  // window is not spent on it: the guest is still in the zone and a second tick
  // would otherwise fire the same refusal again.
  const step = partStep(to.part, partHere(), partFrom);
  if (!step.move) {
    proxNote('door ' + zone.id + ' ' + step.why);
    return;
  }
  worldStats.lastDoor = step.part;
  // The part is asked for before the map under the guest is torn down. A door
  // naming a map this tree does not serve is a note and the guest stays where it
  // stands: leaving it on a map that never arrives is the one outcome worse than
  // not opening the door.
  movePart(zone.id, step.part, to.start);
}

// partHere is the map this page stands on by the name its file answers to, and it
// is the one word a door compares against. A part that is still loading counts as
// the part being stood on, so a second tick of the same door waits for the map
// rather than tearing down one that is not there yet.
function partHere(): string {
  return view ? mapStem(view.world.map) : partOn;
}

// partExists asks whether a part is a map this tree serves, before anything is torn
// down. It is one HEAD on a path `partMapPath` built itself, so it can not be made
// to ask for a file outside `/world/maps/`; a transport that fails answers false,
// which leaves the guest standing rather than dropping it on a map that never
// lands. The real load that follows finds the file in the browser's cache and
// revalidates it to a 304, so the probe costs no second download.
async function partExists(part: string): Promise<boolean> {
  const at = partMapPath(part);
  if (!at) return false;
  try {
    const res = await fetch(at, { method: 'HEAD', credentials: 'same-origin' });
    return !!res && res.ok;
  } catch {
    return false;
  }
}

// movePart is the only move a door has: the map changes and nothing else does. It
// is the one place the teardown is called with `keep`, and the sentence a reader
// should be able to check is that the room flow — `leave` and `enterRoom` — is
// not on this path at all.
//
// `posReset` has just forgotten every remote place, and `posSend` is what fills
// them again. The move asks for that frame at once instead of waiting for the next
// frame's cadence, because a still guest sends once a second (IDLE_DELAY) and a
// second of an empty map is a second of the room looking empty.
async function movePart(doorId: string, to: string, start: string) {
  if (!(await partExists(to))) {
    proxNote('door ' + doorId + ' names a part this tree does not serve: ' + to);
    return;
  }
  const was = partHere();
  stopLoop();
  worldLeave(true);
  const landed = await worldEnter(String(state.room || ''), start, to, false).then(
    () => true,
    () => false,
  );
  if (!landed || !view) {
    // The map did not arrive after all. The guest is not left on nothing: the room
    // it was in is put back under it, from the map this call joined on.
    proxNote('door ' + doorId + ' could not load part ' + to);
    await worldEnter(String(state.room || ''), '', '', false).catch(() => {});
    return;
  }
  proxNote('door ' + doorId + ' to part ' + to);
  // The way back is shut while the guest stands in the door it just came through,
  // and the first tick that finds it out of every door opens it again.
  partFrom = was;
  // The map is loaded and the loop is running: one frame goes out now, so every
  // peer learns the map this guest stands on before the second is up.
  lastPosAt = 0;
  sendPos(performance.now());
}

// pagesOn is what a zone that names a web page does when a guest steps into it:
// the page opens in the panel beside the map, and leaving the zone closes it.
// The reader of the URL is `sidepanel.ts` and the boundary is the one `door`
// already hangs on, so nothing here parses a map or a URL a second time.
//
// `door` runs first, and a zone with an exitUrl may have begun moving the guest
// to another map by the time this runs; a page belongs to the map the guest is
// standing on, so a zone that also names a map is a door and its page is left
// unopened rather than painted for a map about to be left.
function pagesOn(enter: Zone[], leave: Zone[]) {
  for (const zone of leave) pageClose(zone.id);
  for (const zone of enter) {
    if (zone.exit && zone.id === doorOn) continue;
    pageOpen(zone);
  }
}

// zonesToScript is the one line the script of the map hears from the walk: the
// boundaries ZoneWatch just reported, each as its own message. It is called from
// the tick that already computed them and it reads `host` at the moment of the
// call, so a room that has moved on feeds the script of the room it is in. A map
// with no script has an inert host, whose zone answers false and costs one call.
//
// `door` runs first, and a zone with an exitUrl may have begun leaving the room
// by the time this runs; the boundary still goes to this map's script in the
// same tick, because the frame is only closed once the room is actually left.
// Nothing here fires a door, moves a guest or decides anything: it reports what
// the zone test already decided.
function zonesToScript(enter: Zone[], leave: Zone[]) {
  if (!host) return;
  for (const zone of leave) host.zone('leave', zone.id, zone.name);
  for (const zone of enter) host.zone('enter', zone.id, zone.name);
}

// playerToScript is the one line the script of the map hears about this guest:
// where it stands and what it is. It is called from the frame the walker steps
// on, so a script that follows its guest sees the walk at its own rate and not at
// the world tick's fifth of a second; it reads
// `host` at the moment of the call, so a room that has moved on feeds the script
// of the room it is in. A map with no script has an inert host, whose `pos` and
// `tags` answer false and cost one call each.
//
// The place comes from `playerapi.ts` `place`, which reads the walker this page
// walks and nothing else: a position a script is told is always this page's own,
// never one a frame carried, and never one a script sent. The host posts nothing
// when the rounded place and the tag list are unchanged, so a guest standing
// still costs one string comparison a frame and no message at all.
function playerToScript() {
  if (!host) return;
  const at = place(walker, view ? view.world : null);
  if (at) host.pos(at.x, at.y);
  host.tags(playerTags(state.admins, state.self));
}

// syncOwn copies the walker into the drawn local avatar and resets the idle guess
// on a step, because a step is a person at the page. The own avatar is drawn from
// the walker, which the view's own tick copies too; here it is copied for the pair
// rule, and a tick that finds it already in step marks nothing — the comparison is
// what keeps this tick from asking for a frame every fifth of a second on a guest
// that stands still.
//
// The idle comparison is against this tick's own memory and not the avatar the
// view copied, because that copy runs on every frame and would hide the step from
// a tick that runs five times a second: a guest back at the keyboard reads
// online on this tick, and the peers are told on the same one.
function syncOwn(v: WorldView, w: Walker) {
  const local = v.local as any;
  const { x, y, dir, moving } = w;
  if (local && (local.x !== x || local.y !== y || local.dir !== dir || local.moving !== moving)) {
    Object.assign(local, { x, y, dir, moving });
    v.mark();
  }
  if (x === lastOwnX && y === lastOwnY) return;
  lastOwnX = x;
  lastOwnY = y;
  statusMark();
}

// tickHold counts a hold the map took down from the view's clock, once per tick,
// so the line a guest reads is the time they actually have left and not the
// number the script asked for. A room with no hold pays one comparison.
function tickHold(v: WorldView) {
  const left = v.holdLeft();
  if (left === lastHoldLeft) return;
  lastHoldLeft = left;
  paintHold(left);
}

// tickFollow re-routes the follow here and only here (#18), beside the zone test
// and at the same fifth of a second: one call site, no second loop. The place it
// aims at is the place the followed guest is *drawn* at, not the place its last
// frame named, so a follower closes on the avatar a guest sees rather than on a
// sample a burst of frames left behind. A follow that ends here — the guest gone,
// too far, a place this map can not route to, or a hand on the keys — stops the
// walker with it and puts the map's note back, so nothing is left grinding at a
// wall and the line stops claiming a follow that is over.
//
// The line is painted after the follow ran and after it may have ended, on every
// tick: its own comparison keeps a still follow from writing the same text five
// times a second, and puts the walking line back on the tick a follow ended.
//
// The radius the pair is judged by is read from `proximity` and handed in, never
// worked out here or in `follow.ts` (issue #251): `reachOf` answers the number
// `judge` measured the last pair against, so where a follower stops and whether
// it hears are one rule read once. That judgement runs a few lines below, so the
// number is a tick old — a fifth of a second, 40 px of a walking guest — which
// `parkGap`'s slack and the next tick's plan cover.
function tickFollow(v: WorldView, w: Walker) {
  if (!follow.on) {
    paintFollow();
    return;
  }
  const drawn = v.avatars.get(String(follow.id));
  follow.tick(
    performance.now(),
    drawn ? { x: drawn.x, y: drawn.y } : null,
    { x: w.x, y: w.y },
    w,
    v.world.nav,
    v.keys.size > 0,
    proximity ? proximity.reachOf(String(follow.id)) : Number.POSITIVE_INFINITY,
  );
  paintFollow();
}

// tickZones walks the zone test once per tick and reports only a change, so a
// guest standing still costs nothing and a boundary says enter once. A door, a
// page and the map's script all hang on the same boundary, in that order.
//
// The audience area's own half: a guest standing in one is listen-only, so the
// place holds its microphone off and gives it back when it walks out. It is read
// here, from the same hit test the walk just made, and not from a stored flag,
// because it is a place and not a preference — a map may be reloaded under the
// guest's feet and the next tick is the truth.
function tickZones(v: WorldView, w: Walker) {
  const walked = watch ? watch.update(w.x, w.y) : { enter: [], leave: [] };
  door(walked.enter, walked.leave);
  pagesOn(walked.enter, walked.leave);
  zonesToScript(walked.enter, walked.leave);
  const zoneIds = watch ? watch.ids() : [];
  if (worldStats.zones.join(',') !== zoneIds.join(',')) worldStats.zones = zoneIds;
  setMicPlace(!!zones && zones.at(w.x, w.y).some((zone) => audienceZone(zone)));
  // A no-audio area silences what this guest hears, and the button says so. The
  // hit test is the one above: `zones.at` is answered from a cache keyed on the
  // cell, so asking twice on one tick is one walk, and the two rules read the
  // same list. It is a place and not a preference, so the next tick is the truth.
  const quietNow = !!zones && zones.at(w.x, w.y).some((zone) => quietZone(zone));
  const wasQuiet = quietHere;
  quietHere = quietNow;
  setQuietPlace(quietNow);
  // The note reads `quietHere`, so it is repainted when the place changes even
  // though the deafen it now asks may already have been on.
  if (wasQuiet !== quietNow) followNote = '';
  // The walk note carries the no-audio word, and this tick is the only thing
  // that knows the guest entered or left the area: `paintFollow` runs on follow
  // changes and on layout, not on a walk into a zone.
  paintFollow();
}

// zoneLoad counts, per area id, how many of the judged guests stand in it: this
// page once and every remote place once. It is the `load` the pair rule reads, so
// a capacity of a meeting room is a count of people and not of frames.
function zoneLoad(w: Walker, points: ReadonlyMap<string, Point>): Map<string, number> {
  const load = new Map<string, number>();
  if (!zones) return load;
  for (const zone of zones.at(w.x, w.y)) load.set(zone.id, 1);
  for (const at of points.values()) {
    for (const zone of zones.at(at.x, at.y)) load.set(zone.id, (load.get(zone.id) || 0) + 1);
  }
  return load;
}

// judgePairs is the judgement, on the exact places: this page and every remote at
// the place its last frame named, with every area counted once. A peer on another
// part of the room is not among them: its place is a pixel of a different map, so
// the distance between the two numbers is not a distance between two people, and
// routing audio over it would put a floor between this guest and a listener the
// map never put them beside.
//
// It answers the conversation set it routed and the guests it built it from, so
// the stage and the log line read the same judgement rather than making a second
// one.
function judgePairs(
  prox: Proximity,
  w: Walker,
  points: ReadonlyMap<string, Point>,
  peers: any[],
): { next: string[]; changed: boolean; guests: Map<string, Guest> } {
  const guests = new Map<string, Guest>();
  const selfId = state.self || 'self';
  const load = zoneLoad(w, points);
  guests.set(selfId, guestOf(w.x, w.y, load));
  for (const [id, at] of points) guests.set(id, guestOf(at.x, at.y, load));
  const next = prox.build(selfId, guests);
  const changed = next.length !== near.length || next.some((id, i) => id !== near[i]);
  near = next;
  nearSet = new Set(next);
  worldStats.near = next.length;
  // The stage is written after the route, and that order is the fix: `route` is
  // what opens a pair, and a guest who steps onto a speaker zone while a listener
  // is still in the earshot bubble is routed two-way by it, which takes the track
  // off the pair. `setVoiceReach` only moves a sender whose answer changed, so
  // called first it had nothing to put back. After the route it puts the
  // microphone on the pair the route just closed — a talk heard and not seen.
  route(peers, next, (id: string) => prox.reason(id));
  setVoiceReach(prox.voiceIds());
  return { next, changed, guests };
}

// stageOf names and marks the stage, from the same places the judge just used: a
// guest `megaphone.ts` `onPodium` answers true for is the podium, and the panel
// and its tile say so. It is the display half of the megaphone and decides
// nothing — the route above already opened the pair one way, and this only writes
// the word beside the name.
function stageOf(guests: Map<string, Guest>) {
  const stage: string[] = [];
  for (const [id, guest] of guests) if (onPodium(guest)) stage.push(id);
  setPodium(stage);
}

// proxLine is the proximity decision as one log line, at most every 1.5 s: the own
// place, every remote place, the area the own guest stands in, and the pairs the
// rule routed. A guest reading "hearing: nobody" here sees the distance.
//
// A guest that has stepped out of the door it came through is an ordinary guest
// again: the way back is open, and the guard costs one check per new map cell.
function proxLine(
  w: Walker,
  peers: any[],
  points: ReadonlyMap<string, Point>,
  next: string[],
): string {
  const hereZones = zones ? zones.at(w.x, w.y) : [];
  if (partFrom && !hereZones.some((z) => !!z.exit)) partFrom = '';
  const ownZones = hereZones.map((z) => z.id).join('+');
  const heard = next.length ? next.map((id) => String(id).slice(0, 6)).join(',') : 'nobody';
  const where = Math.round(w.x) + ',' + Math.round(w.y) + (ownZones ? ' [' + ownZones + ']' : '');
  const seen = ' | peers ' + peers.length + ' | seen ' + points.size;
  return 'prox self ' + where + seen + ' | near ' + heard;
}

// tellTalks is the one word of this page about its own conversation, sealed to
// each pair: the set of guests this page can hear, cut to the sixteen a frame
// carries, and sent only to a pair whose copy disagrees.
function tellTalks(peers: any[], next: string[]) {
  const mine = next.slice(0, 16);
  for (const peer of peers) {
    if (!peer.talks || peer.talks.join(',') !== mine.join(',')) {
      peer.talks = mine.slice();
      sendTalks(peer, mine);
    }
  }
}

// paintTick writes the two per-guest words the map does not carry: the camera
// mark of each peer and its availability word, both compared per guest so a still
// room pays one comparison and no repaint. The remotes are where this tick judged
// them: syncPeers runs on the frame, so the picture and the rule agree within one.
function paintTick(v: WorldView, peers: any[]) {
  const cams = new Map<string, boolean>();
  const words = new Map<string, string>();
  for (const peer of peers) {
    cams.set(peer.id, peer.camOn !== false);
    words.set(peer.id, statusOf(peer));
  }
  v.marks(cams);
  v.paintStatus(words);
  paintStatusMarks(peers);
}

// step is one world tick: walk the zones, send the position frame when its own
// clock says so, judge the pairs, and route the media.
//
// The order below is the tick's whole contract: the own copy, the idle guess, the
// hold, the follow, the zones, the judgement, the stage, the log line, the sealed
// word per pair, the figures, and the two marks. Each step is one named function
// and nothing below writes a field an earlier step owns.
export function step() {
  if (!view || !walker || !proximity) return;
  const v = view;
  const w = walker;
  const prox = proximity;
  syncOwn(v, w);
  tickHold(v);
  tickFollow(v, w);
  tickZones(v, w);
  const peers = [...state.peers.values()];
  // The tick runs on the frame that just built `hereView`, so its own copy of the
  // places is a slice of it and the remotes are not walked a second time. The
  // slice is new because the tick hands it on across its awaits.
  const points = new Map(hereView);
  const { next, changed, guests } = judgePairs(prox, w, points, peers);
  stageOf(guests);
  proxNote(proxLine(w, peers, points, next));
  tellTalks(peers, next);
  if (changed) v.paintNear(nearSet);
  // The figures the map's script asked for are placed on the same tick and
  // against the same exact guest places the pair rule just judged, so a figure
  // can never appear on a square somebody is standing on. A figure that was
  // added, moved, renamed or swept is the only thing this tick draws by hand:
  // the camera mark and the conversation set each mark themselves, and the
  // availability words are tiles and rows, not pixels of the map.
  if (syncNpcs(points)) v.mark();
  paintTick(v, peers);
}

// paintStatusMarks writes the availability marks of every tile and row: this
// page's own status from its own byte, and a call grid row is not part of the
// world so the stage is `stageTiles` and not the view's avatars. The marks are
// painted on the world tick (five a second) and only where they changed, so a
// still room pays one comparison per guest.
//
// The two words are the guest's own: the word it picked, carried on its position
// byte and its sealed state frame, and `idle` is measured here, on this page's
// clock, from the last frame in which that guest changed place.
function paintStatusMarks(peers: any[]) {
  paintStatusFor(ownTile(), '');
  for (const peer of peers) {
    if (!peer.tile) continue;
    paintStatusFor(peer.tile, peer.id);
  }
  paintRowParts(peers);
}

// route turns the strands on and off and keeps the presence line true. A pair
// whose media is routed is a pair the line names. The whole batch asks for one
// stage layout, on the next frame, and not one per pair.
//
// A pair the judge called `speaker` is opened as a *listening* pair: this page is
// the audience for that guest and gives nothing back across the room. Every other
// pair keeps the two-way route it always had. That is the whole of the difference
// between a talk and a conversation, and it is read from the one answer `judge`
// gave rather than worked out a second time here.
//
// It answers whether any pairing changed, and a stage layout is asked for only
// when one did (#173): this runs five times a second forever, and a room where
// nobody walks and no media changes used to lay the whole stage out — two
// hundred-odd DOM writes, every one of them the value that was already there —
// on every tick of a still picture. The presence line is still painted every
// tick, because it carries the idle word this page measures on its own clock and
// nothing else would notice a guest going quiet.
export function route(
  peers: any[],
  nearIds: string[] = peers.map((one) => one.id),
  reason: (id: string) => string = () => '',
): boolean {
  // With no list every peer is in the conversation: a room with no map has no
  // walker to judge a distance with.
  const on = new Set(nearIds);
  let changed = false;
  for (const peer of peers) {
    const wanted = on.has(peer.id);
    const dir = wanted && reason(peer.id) === 'speaker' ? 'hear' : 'both';
    if (isRouted(peer.id) !== wanted || (wanted && hearsOnly(peer.id) !== (dir === 'hear'))) {
      setRouted(peer.id, wanted, dir);
      changed = true;
    }
  }
  paintPresence();
  paintRowParts(peers);
  if (changed) stageLayoutSoon();
  return changed;
}

// paintRowParts writes the part word of every row whose guest is on another map
// of the room. It hangs here, on the gate every tick and every no-map route calls
// and not on `step`, because the word has to read with no map: a call room, a map
// that failed to load and the first seconds of a join have no view and no tick,
// and the row is the only place a guest learns where somebody went then.
//
// `paintRowPart` compares the word per row and writes nothing when it has not
// changed, so a still room of forty guests costs forty comparisons and no DOM
// write. `paintStatusMarks` writes the same word from the tick; it is the same
// comparison, so the two callers can not disagree or double-write.
function paintRowParts(peers: any[]) {
  for (const peer of peers) {
    if (!peer.tile) continue;
    paintRowPart(rowOf.get(peer.tile), acrossWord(partOn, remotePart(peer.id), roomPlace));
  }
}

// worldOnPos is the one entry the files channel calls for a position frame. The
// avatar list is kept in step by `syncPeers` on the frame, which compares before
// it marks; all this adds is the availability word, a tile and a row and not a
// pixel of the map, so a still guest's heartbeat paints no map at all.
export function worldOnPos(peer: any) {
  // The availability a guest declared travels in this frame, so this is where it
  // is painted — before the view is checked, because a room with no map still
  // has tiles and a guest that sets `busy` should read busy there too.
  paintStatusFor(peer && peer.tile, peer ? peer.id : '');
  if (!view || !peer) return;
  worldStats.recv++;
}

// awayPart is the part a peer stands on when it is not this page's, and the empty
// string when it is on this page's map: the one answer `syncAvatars` and the rail
// both read. A frame that named no part is a page of a build without parts, which
// is on the map this call joined on, so it is here when this page is too.
function awayPart(id: string): string {
  const theirs = remotePart(id);
  if (samePlace(partOn, theirs, baseOn)) return '';
  return theirs || baseOn;
}

// hereView is the frame's copy of the remote places: `syncPeers` draws its
// avatars from it and the world tick slices it later in the same frame.
const hereView = new Map<string, Point>();

// herePoints is `remotePoints` with the guests of another part taken out: the
// places the pair rule is judged on and the avatars are drawn from, so the two
// can never disagree about who is on this map. It refills `hereView`.
function herePoints(): ReadonlyMap<string, Point> {
  const all = remotePoints();
  for (const id of hereView.keys()) if (!all.has(id)) hereView.delete(id);
  for (const [id, at] of all) {
    const away = awayPart(id);
    const one = away ? null : hereView.get(id);
    if (away) hereView.delete(id);
    else if (!one) hereView.set(id, { x: at.x, y: at.y });
    else if (one.x !== at.x || one.y !== at.y) {
      one.x = at.x;
      one.y = at.y;
    }
  }
  return hereView;
}

// syncPeers adds, moves and removes the remote avatars from the peer map and the
// frames that arrived. It runs on every frame, because a slide is measured in
// frames, and repaints only when something it draws changed.
export function syncPeers() {
  if (!view) return;
  const points = herePoints();
  if (syncAvatars(view.avatars, state.peers, nearSet, sheets, performance.now(), points, awayPart))
    view.mark();
}

// syncAvatars is the bookkeeping of one peer frame: it adds, moves, renames and
// removes the remote avatars, and answers whether it changed one of them. It
// touches no canvas, so it is the whole decision of `syncPeers` driven without a
// browser (client/tools/dirty-test.mjs), and the list of fields below is
// therefore the list of things a repaint is owed.
//
// What is compared is everything `draw` reads off an avatar: the place, the
// facing, whether it walks, the sheet, the name and the id (the tie break of
// the foot sort). The place is the place that is *drawn*, the interpolated one,
// because a peer mid slide is a new pixel on every frame even when the frames
// that put it there had not changed. `near` is not compared: it is the smooth
// switch, and the conversation itself is drawn from `view.near`, which
// `paintNear` marks on its own.
//
// What is deliberately not here: the availability word and the idle mark are
// painted on the tiles and the rows, not on the map, by `paintStatusFor`, which
// remembers the last word per tile and repaints nothing when it did not change.
// The mark beside a name on the canvas is `WorldView.paintStatus`, which runs on
// the world tick with its own comparison and never through this function; volume,
// mute and the raised hand are rows and tiles of the stage as well. None of them
// is a reason for this path to repaint the map.
export function syncAvatars(
  avatars: Map<string, Avatar>,
  peers: Map<string, any>,
  // nearIds is the conversation set: the ids `posAt` may draw mid step. It is a
  // Set on the page, because a membership test made once per peer per frame is
  // what a growing room pays for, and a list is still accepted so a caller with
  // a list of its own needs no copy.
  nearIds: ReadonlySet<string> | readonly string[],
  sheetList: CharSheet[],
  now: number,
  points: ReadonlyMap<string, Point>,
  // place tells whether a peer's frames stand on the map under this page's feet,
  // and answers the part it is in when they do not. It is the whole of "what does a
  // guest on part A draw for a guest on part B": nothing, and the rail row says
  // which part. A peer with no answer at all is a peer on this map, which is what
  // every caller that never had parts means. A peer whose answer is a part is
  // removed from the drawn list, so the sweep below forgets its samples too: a
  // stale place is not clamped and not kept, it is gone.
  place: (id: string) => string = () => '',
): boolean {
  let dirty = false;
  // One shape for the membership test, outside the loop: `Array.includes` over a
  // forty-peer room is a scan per peer per frame, and a Set holds forty ids for
  // a few hundred bytes.
  const near = Array.isArray(nearIds) ? new Set(nearIds) : (nearIds as ReadonlySet<string>);
  for (const [id, peer] of peers) {
    const at = points.get(id);
    const one = avatars.get(id);
    // A peer on another part is drawn nowhere. This is not the same as a peer with
    // no frame yet: that one is simply absent until its first frame lands, and a
    // guest on another map never lands here at all.
    if (place(id)) {
      if (one) {
        avatars.delete(id);
        dirty = true;
      }
      continue;
    }
    if (!at) {
      if (one) {
        avatars.delete(id);
        dirty = true;
      }
      continue;
    }
    // A guest in the conversation is drawn mid step; one that is not is drawn
    // where its last frame put it, so a grey avatar never slides.
    const draw = posAt(id, now, near.has(id));
    // The sender's character; the id hash is the pre-frame fallback.
    const sheet = sheetFor(id, sheetList, false, remoteSheet(id));
    const dir = remoteDir(id);
    const moving = remoteMoving(id);
    if (!one) {
      avatars.set(id, { id, name: peerName(peer), x: draw.x, y: draw.y, dir, moving, sheet });
      dirty = true;
      continue;
    }
    // The drawn label is `one.name` trimmed, or the short id when it is empty:
    // a name that is set, cleared or trimmed to nothing is a new tag.
    const name = peerName(peer);
    if (one.x !== draw.x || one.y !== draw.y) {
      one.x = draw.x;
      one.y = draw.y;
      dirty = true;
    }
    if (one.dir !== dir) {
      one.dir = dir;
      dirty = true;
    }
    if (one.moving !== moving) {
      one.moving = moving;
      dirty = true;
    }
    if (one.sheet !== sheet) {
      one.sheet = sheet;
      dirty = true;
    }
    if (one.name !== name) {
      one.name = name;
      dirty = true;
    }
  }
  // The sweep walks the map itself: deleting a key while a Map is iterated is
  // defined and the entry is not revisited, so the every-frame call copies
  // nothing to look for a removal that is usually not there.
  for (const id of avatars.keys()) {
    if (id === 'self') continue;
    // A figure a map's script asked for is not a peer and has no frames: it is
    // kept by syncNpcs and never swept with the remotes.
    if (id.startsWith(NPC_KEY)) continue;
    if (!peers.has(id) || !points.has(id)) {
      avatars.delete(id);
      if (!peers.has(id)) posForget(id);
      dirty = true;
    }
  }
  return dirty;
}

// syncNpcs draws the figures the map's script asked for. The script only asks:
// where a figure stands, whether it is drawn at all, and the name over its head
// are decided here, from the map's own size and the squares the guests hold.
// A figure is an avatar with a fixed place — no walker, no frames, never in the
// conversation — so the view draws it with the code it already has and a map
// with no figures costs one empty list per tick. It answers whether it touched
// the avatar list, so a tick with no figures and no change asks for no frame.
function syncNpcs(points: ReadonlyMap<string, Point>): boolean {
  if (!view || !walker || !sheets.length) return false;
  const held = new Set<string>();
  held.add(npcCell(walker.x, walker.y));
  for (const at of points.values()) held.add(npcCell(at.x, at.y));
  const spots = npcSpots(
    host ? host.npcs() : [],
    { width: view.world.widthPx, height: view.world.heightPx },
    held,
  );
  const avatars = view.avatars;
  const keep = new Set<string>();
  let dirty = false;
  for (const spot of spots) {
    keep.add(spot.key);
    const one = avatars.get(spot.key);
    if (!one) {
      avatars.set(spot.key, {
        id: spot.key,
        name: spot.name,
        x: spot.x,
        y: spot.y,
        dir: 0,
        moving: false,
        sheet: sheetFor(spot.key, sheets, false),
      } as any);
      dirty = true;
      continue;
    }
    // A figure does not walk, so a change of place is a change of the script's
    // mind and the same avatar is moved rather than replaced.
    if (one.x !== spot.x || one.y !== spot.y || one.name !== spot.name) {
      one.x = spot.x;
      one.y = spot.y;
      one.name = spot.name;
      dirty = true;
    }
  }
  for (const id of [...avatars.keys()]) {
    if (id.startsWith(NPC_KEY) && !keep.has(id)) {
      avatars.delete(id);
      dirty = true;
    }
  }
  worldStats.npcs = keep.size;
  return dirty;
}

// worldDrop is the peer removal the mesh already does, seen by the world. The
// avatar is taken out here, before `syncPeers` could sweep it, so the frame it
// leaves behind is asked for here: a sweep that finds nothing to sweep is a
// removal this tick cannot see.
export function worldDrop(peerId: string) {
  if (view) {
    if (view.avatars.delete(peerId)) view.mark();
  }
  posForget(peerId);
}

// aboveFilled counts the map rows that the overhead paint puts pixels in: a
// map with the above layers of an office has some, and the browser test uses
// the count to prove the depth bands were cut.
function aboveFilled(above: Above): number {
  const ctx = above.rows.getContext('2d');
  if (!ctx) return 0;
  let filled = 0;
  const rows = Math.max(1, Math.round(above.heightPx / above.band));
  for (let r = 0; r < rows; r++) {
    const d = ctx.getImageData(0, r * above.band, above.rows.width, above.band).data;
    for (let i = 3; i < d.length; i += 4) {
      if (d[i]) {
        filled++;
        break;
      }
    }
  }
  return filled;
}

// worldHook is the object the browser test drives. It never changes what the
// world does: it reads and it walks.
export function worldHook() {
  return {
    // bands is the depth rule itself, read from the map that is loaded: the
    // height of one overhead band, how many there are, and the two indices a
    // guest at a foot line is drawn against. A guest is drawn after every band
    // up to `cover` and before every band above it, so furniture in a row north
    // of the guest covers it. A browser test asks this with a foot line.
    bands: (x = NaN, y = NaN, h = 0, halo = 0) => {
      const above = view ? view.world.above : null;
      if (!above) return null;
      return {
        band: above.band,
        heightPx: above.heightPx,
        rows: Math.max(1, Math.round(above.heightPx / above.band)),
        row: Number.isFinite(y) ? above.row(x, y) : -1,
        cover: Number.isFinite(y) ? above.cover(x, y, h, halo) : -1,
      };
    },
    // drops is the frames this page refused, by reason (`positions.ts`
    // `posDrops`), so a pair whose frames never open reads as one and not as a
    // guest that stood still: `recv` counts what was accepted. It is a copy, so
    // a test reads a number and never a live object.
    stats: () => ({
      ...worldStats,
      frames: view ? view.frames : 0,
      eventsSent: eventStats.sent,
      drops: { ...posDrops },
    }),
    pos: () =>
      view && view.local
        ? {
            x: Math.round(view.local.x),
            y: Math.round(view.local.y),
            dir: view.local.dir,
            moving: !!view.local.moving,
          }
        : null,
    // sheetOf and mySheet let a browser test prove the character a guest picked
    // is the character every window draws.
    sheetOf: (id: string) =>
      view?.avatars.get(id) ? sheets.indexOf(view.avatars.get(id)!.sheet) : -1,
    mySheet: () => avatarIndex(),
    // player is what WA.player reads on this page: the place the walker is at
    // (the same one a script is told), the tags it carries, and the goal a move
    // is walking toward. It is the observable a test reads for a script's walk:
    // a goal that is still set is a guest still on its way.
    player: () => {
      const at = place(walker, view ? view.world : null);
      return {
        at,
        dir: walker ? walker.dir : 0,
        goal: walker ? walker.goalAt : null,
        tags: playerTags(state.admins, state.self),
      };
    },
    // drawn is the place a remote avatar is painted at this frame, which is the
    // slide and not the last frame received. The position rate is the rate this
    // number changes at, so a browser test has to read it and not the samples.
    drawn: (id: string) => {
      const one = view?.avatars.get(id);
      return one ? { x: Math.round(one.x * 100) / 100, y: Math.round(one.y * 100) / 100 } : null;
    },
    map: () => {
      if (!view) return null;
      const world = view.world;
      return {
        room: world.room,
        // part is the map under the guest, by the stem of its file, and base is
        // the map this call joined on. A browser test reads them to prove a door
        // moved the map and not the room.
        part: partOn,
        base: baseOn,
        mapFile: world.map,
        // name is the readable name the map gives itself (`mapName`), empty for
        // a map that names none: a word for a person, never an identity.
        name: world.name,
        widthPx: world.widthPx,
        heightPx: world.heightPx,
        // The map in cells, which is the grid a script's `WA.room.setTiles`
        // coordinates are in and the one a repaint is bounded by.
        cols: world.cols,
        rows: world.rows,
        zones: world.zones.length,
        // The zone list itself, so a browser test can judge a place against
        // the rect a map draws.
        list: world.zones.map((zone) => ({
          id: zone.id,
          kind: zone.kind,
          rects: zone.rects.map((rect) => ({ ...rect })),
          exit: zone.exit || '',
          start: !!zone.start,
          // page is the URL a zone named, canonical form, empty for a zone with
          // no page this tree will open. It is what a test reads to prove the
          // allowlist was applied at load and not at the click.
          page: zone.page || '',
          pageTrigger: zone.pageTrigger || '',
        })),
        avatars: view.avatars.size,
    // aboveRows counts the map rows the overhead paint fills, and
        // aboveBand is the height of one of them:
        // the browser test reads them to prove the depth bands exist.
        aboveRows: world.above ? aboveFilled(world.above) : 0,
        aboveBand: world.above ? world.above.band : 0,
        // animCells counts the map cells whose tileset tile animates, so a
        // browser test can prove the frames were read and not only drawn.
        animCells: world.anim ? world.anim.cells : 0,
        // script is the file the map named, empty for a map that named none.
        script: world.script,
      };
    },
    // pages is the zones whose page is open in the panel, in the order they were
    // walked into. A map that names no page answers an empty list.
    pages: () => pageZoneIds(),
    // step is one position tick by hand: the place was set, this makes the
    // pair rule and the frame that carries it run now instead of up to a fifth
    // of a second later.
    step: () => {
      step();
      return view && view.local
        ? { x: Math.round(view.local.x), y: Math.round(view.local.y) }
        : null;
    },
    // walk holds one key for a number of milliseconds, the way a person holds
    // it, so the walker takes real steps through real collision.
    walk: async (key: string, ms = 400) => {
      const held = view ? view.keys : null;
      if (!held || !walker) return null;
      held.add(key);
      view?.mark();
      await new Promise((done) => setTimeout(done, ms));
      held.delete(key);
      view?.mark();
      return view && view.local
        ? { x: Math.round(view.local.x), y: Math.round(view.local.y) }
        : null;
    },
    // goTo puts this page at a place the way a teleport would: it is for the
    // browser test to stand two pages on a known spot, never a person's move.
    goTo: (x: number, y: number) => {
      if (!walker) return null;
      // A teleport ends the walk that was planned to somewhere else: a route
      // that began before the jump is no longer a route from where the body is.
      walker.stop();
      walker.x = clamp(Number(x) || 0, 0, view ? view.world.widthPx : x);
      walker.y = clamp(Number(y) || 0, 0, view ? view.world.heightPx : y);
      view?.mark();
      return { x: Math.round(walker.x), y: Math.round(walker.y) };
    },
    // route is the walk this page is on, as a browser test reads it: the
    // waypoint being walked to now, how many are left, and the place the guest
    // asked for. A tap, a script's move and a re-plan each start one, and a held
    // key ends it.
    route: () => {
      if (!walker) return null;
      const at = walker.route.at();
      const goal = walker.route.goal;
      return {
        on: walker.route.on,
        left: walker.route.left,
        at: at ? { x: Math.round(at.x), y: Math.round(at.y) } : null,
        goal: goal ? { x: Math.round(goal.x), y: Math.round(goal.y) } : null,
      };
    },
    // follow is the follow of issue #18 as a browser test reads it: whom this
    // page follows, how many routes it has planned, and whether it is on. `gap` is
    // the distance it is parking at — the pair's own, not a constant (#251) — and
    // `out`/`end` are what the note line says. The two writers are the two a guest
    // has: `follow` is the tap on a guest, and `unfollow` the way out.
    follow: () => ({
      id: follow.id,
      on: follow.on,
      plans: follow.plans,
      note: followNote,
      gap: follow.stopGap,
    }),
    followGuest: (id: string) => tapGuest(String(id || '')),
    unfollow: () => {
      if (!follow.on) return false;
      follow.stop();
      paintFollow();
      return true;
    },
    // walkTo plans a route to one map point and takes it, the way a tap on the
    // map does once the pointer handler has turned the press into a place. It
    // answers the route that was planned, so a test can see the way round a wall
    // without walking it.
    walkTo: (x: number, y: number) => {
      if (!walker) return null;
      const ok = walker.walkTo(Number(x) || 0, Number(y) || 0);
      view?.mark();
      if (!ok) return null;
      const at = walker.route.at();
      const goal = walker.route.goal;
      return {
        on: walker.route.on,
        left: walker.route.left,
        at: at ? { x: Math.round(at.x), y: Math.round(at.y) } : null,
        goal: goal ? { x: Math.round(goal.x), y: Math.round(goal.y) } : null,
      };
    },
    // grid is the route grid of the map: its cells, how many of them a body fits
    // in, and the priced kinds, so a browser test can see that a walled map was
    // read as walled and a door as a door instead of guessing where a room's
    // walls are. It is not `nav`, which is WA.nav's own record.
    grid: () => {
      if (!view) return null;
      const nav = view.world.nav;
      let free = 0;
      for (const cell of nav.fit) if (cell) free++;
      let exits = 0;
      let meetings = 0;
      let desks = 0;
      for (const kind of nav.kind) {
        if (kind === TILE_EXIT) exits++;
        else if (kind === TILE_MEETING) meetings++;
        else if (kind === TILE_DESK) desks++;
      }
      return {
        cols: nav.cols,
        rows: nav.rows,
        tileW: nav.tileW,
        tileH: nav.tileH,
        foot: nav.foot,
        free,
        exits,
        meetings,
        desks,
        costs: TILE_COST.slice(),
        // cell is one cell as the router reads it: free when a body fits, and
        // its priced kind. A test scans the map with this rather than guessing.
        cell: (cx: number, cy: number) => {
          if (cx < 0 || cy < 0 || cx >= nav.cols || cy >= nav.rows) return null;
          const i = cy * nav.cols + cx;
          return { free: nav.fit[i] === 1, kind: nav.kind[i] };
        },
      };
    },
    // debug hands the map and the view to a browser test that judges a pixel of
    // the canvas against the map under it. It reads and never draws.
    debug: () => (view ? view.debug() : null),
    // door fires the door of a zone by name, the way a step into it does, so a
    // browser test can walk a guest to another map without a pixel hunt.
    door: (id: string) => {
      if (!view) return 'no world';
      const zone = view.world.zones.find((one) => one.id === id) || null;
      return openDoor(zone) ? 'fired' : 'no door named ' + id;
    },
    // nav is what a map's WA.nav and WA.controls have done in this room: the
    // links it offered and the rooms it asked for, as the host recorded them, the
    // link armed on the page now, and how long a walk-key hold has left. It is the
    // observable a browser test reads, and it answers zeros for a map with no
    // script.
    nav: () => ({
      offers: host ? host.offers() : [],
      rooms: host ? host.rooms() : [],
      holds: host ? host.holds() : [],
      armed: armedNow(),
      holdLeft: view ? view.holdLeft() : 0,
      stats: { ...navStats },
    }),
    // here is the place of every guest the drawing and the pair rule see: the
    // remotes standing on this page's own map, and nobody else. It is the list a
    // browser test reads to prove a guest on another part is drawn nowhere, which
    // `points()` can not say — that one is every frame that arrived.
    here: () => [...herePoints().entries()].map(([id, at]) => ({ id, x: at.x, y: at.y })),
    // me is this page's own foot line, the one the collision box is built on.
    // A browser test needs it to ask what the guest can reach: `here` is the
    // remote guests only, and the walker is the one place the local place lives.
    me: () => (walker ? { x: walker.x, y: walker.y } : null),
    // blocked answers whether a body standing at this foot line would be
    // stopped, using the same test the walk makes. It is how a test proves the
    // guest cannot stand inside a table instead of hunting for a pixel.
    blocked: (x: number, y: number) => {
      if (!view) return null;
      return view.world.collision(x, y);
    },
    // away is the word about every guest that is not on this page's map: the
    // rows as a browser test reads them, and the user list's own `in <map>`
    // groups, so a case can prove the one page that can not draw a guest still
    // says which map it is on. A guest on this map is not in the list at all, and
    // a guest whose map this page can not name yet reads as the room's own map.
    list: () => elsewhere(),
    away: () => {
      const out: { id: string; word: string; row: string }[] = [];
      for (const peer of state.peers.values()) {
        const word = acrossWord(partOn, remotePart(peer.id), roomPlace);
        if (!word) continue;
        const row = rowOf.get(peer.tile);
        const tag = row && row.querySelector('.row-part');
        out.push({ id: peer.id, word, row: tag ? tag.textContent || '' : '' });
      }
      return out;
    },
    // doors is every door zone of this map with what it names: `part` for the map
    // it moves the guest to, and `why` for one this page will not walk through.
    doors: () => {
      if (!view) return [];
      const out: any[] = [];
      for (const zone of view.world.zones) {
        if (!zone.exit) continue;
        const to = doorTarget(zone.exit);
        out.push({
          id: zone.id,
          exit: zone.exit,
          room: to.kind === 'room' ? to.room : null,
          part: to.kind === 'part' ? to.part : '',
          start: to.kind === 'part' || to.kind === 'room' ? to.start : '',
          why: to.kind === 'none' ? to.why : '',
        });
      }
      return out;
    },
    // script is the map's script as the page sees it: the file it named, whether
    // the frame answered, the lines it asked the room to say, and the events it
    // received. A map with no script reports an empty url and the idle phase.
    script: () => ({
      url: view ? view.world.script : '',
      phase: host ? host.phase() : 'idle',
      said: host ? host.says() : [],
      npcs: host ? host.npcs() : [],
      events: host ? host.events() : [],
      // zones is every boundary the tick handed to the script, so a test can
      // prove a walk crossed a zone without a browser reading the frame.
      zones: host ? host.zones() : [],
      // moves is every place a script asked this guest to walk to, as the host
      // bounded it: the observable for a move that was clamped or rate-limited.
      moves: host ? host.moves() : [],
    }),
    // figures is what the map actually draws for the script's npc requests: the
    // avatar key, the place after the clamp, and the name after the clean. It is
    // the observable for a browser test that wants the drawn figure and not the
    // request, and it answers an empty list for a map with no script.
    figures: () => {
      const out: { key: string; name: string; x: number; y: number }[] = [];
      if (!view) return out;
      for (const one of view.avatars.values()) {
        if (!String(one.id).startsWith(NPC_KEY)) continue;
        out.push({ key: one.id, name: one.name, x: Math.round(one.x), y: Math.round(one.y) });
      }
      return out.sort((a, b) => (a.key < b.key ? -1 : 1));
    },
    // start is the zone this room lands a guest on, if the map names one.
    start: () => (view ? view.world.zones.filter((one) => one.start).map((one) => one.id) : []),
    near: () => (view ? [...near] : []),
    // reason names the way a pair was judged: meeting, near, bubble, silent,
    // full or far. It is the proximity word and nothing more.
    reason: (id: string) => (view && proximity ? proximity.reason(id) : ''),
    // points is the exact place of every remote frame, which is what the pair
    // rule is judged on, and the zones of each place.
    points: () => {
      const out: any[] = [];
      for (const [id, at] of remotePoints()) {
        out.push({
          id,
          x: at.x,
          y: at.y,
          zones: zones ? zones.at(at.x, at.y).map((z) => z.id + ':' + z.kind) : [],
        });
      }
      return out;
    },
    // presence is the line as a person reads it, and the facts behind it: the
    // pairs this page routes, and the pairs each of them says it talks to.
    presence: () => ({
      room: (document.getElementById('presence-room') || {}).textContent || '',
      near: (document.getElementById('presence-near') || {}).textContent || '',
      via: (document.getElementById('presence-via') || {}).textContent || '',
      routed: (view ? [...near] : []).filter((id) => isRouted(id)),
    }),
    // set is the test hook's paint and nothing more. A room's kind is its own,
    // so this cannot turn a call room into a map: it honours `on` only when the
    // room is a world, and it stores nothing. It is here because a browser test
    // may want to repaint the view it is already in.
    set: (on: boolean) => {
      worldSet(on && isWorld());
    },
    // mode is the kind of room this page is in, as the room decided it. It is
    // what a browser test reads to prove two guests agree.
    mode: () => (isWorld() ? 'world' : 'call'),
  };
}

// talksFrame is the app frame a guest sends about its own conversation: the ids
// it talks to, sealed to the pair that receives it. It never routes media; the
// receiver's own rule decides that.
function talksFrame(ids: string[]): { k: 'talks'; ids: string[] } {
  return { k: 'talks', ids };
}

function sendTalks(peer: any, ids: string[]) {
  if (!reachable(peer)) return;
  sealedSend(peer, talksFrame(ids));
}
