/*
 The script host: the JS file a map names in its `script` property, run in a
 frame of its own origin with no access to this page's DOM, this page's keys or
 this page's sealed channel.

 The frame is sandboxed to `allow-scripts` alone, so its origin is opaque: it
 cannot read a cookie, a storage key, the room id, or anything else this page
 holds, and it cannot reach the DOM of the page that made it. Everything a script
 can do to the room crosses this file as a message, and every message is a small
 closed shape this file checks before it acts on it.

 A map with no script keeps a null host, and the page runs nothing.

 The channel runs both ways. A script talks to the room with `say` and `npc` and
 broadcasts with `emit`; the room hands it the lines other guests say with
 `chat` and the events they broadcast with `event`. A script never hears the
 lines of its own page, because the feed is written where another guest's line
 lands in the room log and nowhere else: a script that answers every line it
 hears can not answer itself into a loop.

 A map script may also broadcast a named event, which WorkAdventure hands to
 every other guest running the same map. That crosses between guests, so both
 the name and the payload are bounded here before they leave this file and
 again when an event comes back in from another page: a script is untrusted
 code and so is every guest that speaks to it.

 A map script may also keep variables: WA.state, which is a value with a current
 value and therefore crosses between guests in a way an event does not, and
 WA.player.state, which is this page's own and crosses nothing. The frame sends
 a write as `sv` or `pv` and the page sends an adopted value back as `state`, so
 a script reads a shared value that another guest wrote. Every field is bounded
 here on both sides, and the page bounds it again: the key alphabet and length,
 a scalar value, and a cap on how many keys one frame may name at once.

 A map script may also ask about its own guest. It reads where it stands and
 listens for a change of place, asks it to walk somewhere, and reads the tags the
 room's own claim gave it; `WA.player.setProperty` is the per-player table above
 under WorkAdventure's other spelling, because in WA they are one thing. The
 place a script reads is this page's walker, handed over as `pos` on the frame
 the walk happened; the place it asks for comes back as `mv` and is walked by the
 walker through the map's collision, never written. Both are bounded here and
 again by the page, and both directions are signed so a script can not hand a
 guest a place to be trusted with.

 A script may also point a guest somewhere: `WA.nav.openTab` offers one link, and
 `WA.nav.goToRoom` names a map of the room the guest is in. Neither is a fetch —
 a link is a string this file checks the scheme of and the page opens only on a
 click the guest makes, and a map is an id matched against the client's own
 alphabet and handed to the door the map already uses. A script never changes
 rooms: a room name is the page's counted refusal. `WA.controls` is one member: a hold on
 this guest's walk keys, which the page caps and ends on its own clock. The
 members this tree refuses, and why, are in NAV_CONTROLS.md.

 A script may also put something on the page: `WA.ui.openPopup` asks for a
 message box and `WA.ui.registerMenuCommand` for a row in the menu bar. Both
 cross as text this file bounds and both are drawn by `uiapi.ts` from nodes it
 builds, never from markup a map wrote; a button is an id and a label, so a
 click on one is a message back into the frame and the map's own function runs
 there. Both die with the frame. The members this tree refuses, and why, are in
 WA_UI_INVENTORY.md.

 A script may also ask for a different room: `WA.room.load` names one and
 `WA.room.setTiles` repaints cells of the map it is standing on. Both are a
 message this file bounds, and neither is a new route out of this page: a load
 is handed to the same door a map's `exitUrl` goes through, which applies the
 same normalisation and the same allowlist, and a repaint is a small closed list
 of cells of the map in front of the guest, refused whole when one is outside it.
 Nothing a script sends here reaches the sealed pair channel or routes audio.
 The page's ends are `roomapi.ts`, and the wiring that hands them to this file is
 the spread `roomworld.ts` puts in the one `startScript` sink: this file calls a
 member only when the page provided it, so a page without that spread has two
 members that are published in the frame and dead in the page. That is what
 `client/tools/room-api-test.mjs` checks against `boot.ts`'s bundle.
*/

// HOST_PAGE is the document the frame loads: a file of this origin that hands
// its WA to whatever `src` names and nothing else. It is a real file rather than
// a srcdoc or a blob because the page's own policy refuses both: a srcdoc is a
// TrustedHTML assignment, which the strict policy blocks, and a blob: frame is
// outside the frame-src list. A same-origin file is the shape the existing CSP
// already allows, so the policy is not widened for this.
const HOST_PAGE = '/script-host.html';

// A script may ask for a handful of things; nothing else is acted on. The list
// is closed on purpose: a message a script invents is dropped, never guessed at.
// The bounds a script's message is held to before it is read live in `bounds.ts`
// with the rest of the page's: a script is a file a map names and can be wrong,
// so every field is clamped there and the rest of the page never sees an
// unbounded string. The frame's own copies are in static/script-host.js and are
// the one duplication left: an opaque origin can not import this module.
import {
  CHAT_NAME_MAX,
  CHAT_QUEUE_MAX,
  CHAT_TEXT_MAX,
  CONTROLS_HOLD_MS_DEFAULT,
  CONTROLS_HOLD_MS_MAX,
  CONTROLS_HOLD_MS_MIN,
  EVENTS_KEPT,
  EVENT_DATA_MAX,
  EVENT_NAME,
  NPC_MAX,
  npcCleanName,
  npcSlug,
  PLAYER_MOVES_KEPT,
  PLAYER_POS_MAX,
  PLAYER_SPEED_MAX,
  PLAYER_SPEED_MIN,
  navUrl,
  PLAYER_TAGS_MAX,
  PLAYER_TAG_MAX,
  ROOM_LOADS_KEPT,
  ROOM_TILES_KEPT,
  roomAsk,
  roomTiles,
  SAYS_KEPT,
  STATE_KEY,
  STATE_LIST_MAX,
  stateScalar,
  UI_BUTTONS_MAX,
  UI_TEXT_MAX,
  uiClass,
  uiId,
  uiLabel,
  uiText,
  ZONES_KEPT,
  type RoomCell,
} from '../state/bounds.js';
// A zone's id alphabet and display name size are the loader's own: an id a map
// is allowed to write must not be dropped after the trip into a frame, and the
// frame is held to the same two values in its own file. Imported, never copied.
import { ZONE_ID, ZONE_ID_MAX, ZONE_NAME_MAX } from './zones.js';
// A map id's alphabet is the page's own (`config.ts` ROOM_RE), imported rather
// than copied: a `goToRoom` id that the loader would refuse is a name this page
// must not hand a door either, and the frame's own copy is held to it by a Go
// test for the same reason the zone alphabet is.
import { ROOM_RE } from '../state/config.js';
// A script's place and its numbered fields are held to a band, and the band is
// the page's `clamp`, imported rather than spelled again here.
import { clamp } from '../state/util.js';

export { NPC_MAX };

// One message held for a frame that has not said hello yet.
type Held = { k: string; name?: string; text?: string; side?: string; id?: string; data?: unknown };

export type ScriptHost = {
  // url is the script the map named, or an empty string for a map that named
  // none.
  url: string;
  // frame is the element to put on the page; null when the map has no script.
  frame: HTMLIFrameElement | null;
  // phase says what the host is doing: idle (no script), loading, ready (the
  // script said hello), or failed.
  phase(): string;
  // says is every line a script has asked the room to say, oldest first, with
  // the count capped so a runaway script cannot grow this page's memory.
  says(): string[];
  // first is the first line the script said, or an empty string. It is the
  // observable the browser suite reads.
  first(): string;
  // npcs is the avatars a script asked to be drawn, as it named them. The map
  // draws them; this file only carries the request.
  npcs(): { id: string; name: string; x: number; y: number }[];
  // moves is every place a script asked this guest to walk to, oldest first,
  // after the page's bounds: the observable a test reads to prove a move was
  // accepted, refused or clamped, and capped so a loop cannot grow it.
  moves(): { x: number; y: number; speed: number }[];
  // offers is every link a script asked the guest to follow, oldest first, after
  // this file's scheme check: the observable a test reads to prove a `data:` or a
  // `javascript:` link was refused before the page ever saw it, and capped so a
  // loop cannot grow it.
  offers(): { url: string }[];
  // rooms is every room a script asked this guest to enter, oldest first, after
  // this file's check: the observable a test reads to prove a repaired id never
  // reached the door, and capped the same way.
  rooms(): { id: string }[];
  // loads is every room a script asked to walk to with `WA.room.load`, oldest
  // first, as this file bounded it: the observable a test reads to prove a
  // `javascript:` string or an address of another host never reached the door.
  roomLoads(): { room: string }[];
  // paints is every repaint a script asked for with `WA.room.setTiles`, oldest
  // first, after this file's check: the layer, the cells and how many of them
  // this file passed on. A refused list never appears here at all.
  roomPaints(): { layer: string; cells: RoomCell[] }[];
  // holds is every walk-key hold a script asked for, oldest first: what it asked
  // for and what this file passed on, so a test can prove a huge request was
  // clamped rather than granted, and capped like the rest.
  holds(): { ms: number }[];
  // events is every event this page has handed to the script, oldest first: the
  // name and the JSON text as the script received them. It is the observable the
  // browser suite reads, and it is capped so a busy room cannot grow it.
  events(): { name: string; data: string }[];
  // event posts one event into the frame, so the handler the script registered
  // runs. It answers false when there is no frame to deliver to.
  event(name: string, data: string): boolean;
  // state hands the frame one shared value another guest wrote, or its own
  // written back after a seed. It is called by mapstate and never by the
  // script, so a value the page adopted is the only one that arrives. It
  // answers false when there is no frame to deliver to.
  state(name: string, value: string | number | boolean): boolean;
  // playerState hands the frame the per-player table it owned before the map
  // was reloaded, so a reload does not read as a fresh guest. Values that break
  // a bound are dropped one by one and the rest still arrive.
  playerState(entries: { n: string; v: string | number | boolean }[]): boolean;
  // pos hands the script where this guest stands, after the page's own bounds.
  // It is called from the walk's own frame with the walker and from nowhere
  // else: a position a script receives is always this page's own, never a place
  // a script sent and never one a sealed frame carried. The message is posted
  // only when the place changed, so a still guest costs one comparison a frame
  // and no framing, and a turn costs nothing at all: a facing is not a place and
  // `WA.player` publishes none.
  pos(x: number, y: number): boolean;
  // tags hands the frame the tags this guest carries, as the page derived them
  // (`admin` from the sealed claim). A tag is never taken from a script: the
  // list only ever travels this way, so a map can not grant itself a role.
  tags(list: string[]): boolean;
  // zone hands the script one zone boundary: `enter` or `leave`, the zone's id
  // and its display name. It is called by the world tick and never by the
  // script, and it answers false when there is no frame to deliver to.
  zone(side: string, id: string, name: string): boolean;
  // zones is every boundary this page has handed to the script, oldest first:
  // the side, the id and the name as the frame received them. It is the
  // observable a test reads, and it is capped.
  zones(): { side: string; id: string; name: string }[];
  // chat hands the script one line another guest said. It is called by the room
  // log and never by the script, so the feed can not be turned into an echo. A
  // line that arrives before the frame says ready waits in a short queue and
  // goes out when it does; a frame that never answers keeps the tail and no more.
  chat(name: string, text: string): void;
  // What this page holds of a box or a row is the drawing module's to answer
  // (`uiapi.ts` `uiBoxes` and `uiRows`): one record of one thing, so a host that
  // also kept a list would be a second answer to "what does the guest see". This
  // file records only the picks it posted, because a click leaves it and nothing
  // else here could say whether it arrived.
  //
  // picked is every click on a box button or a menu row this page has posted
  // back into the frame, oldest first: the pair the frame received. It is the
  // observable a test reads to prove a click left the page at all, and a click
  // the page dropped never appears here.
  picked(): { id: string; button: string }[];
  // pick posts one click back into the frame: the id of the box or the row, and
  // for a box the button within it. It is called by the page's one click
  // handler and never by a script, and it answers false when there is no frame
  // to deliver to. It is the only way a map's function ever runs after a click,
  // and it runs in the frame, where the map's code already lives.
  pick(id: string, button: string): boolean;
  // close takes the frame out of the page and stops listening.
  close(): void;
};

// inert is the host of a map that names no script: every read answers nothing,
// so a caller needs no branch of its own.
function inert(reason: string): ScriptHost {
  return {
    url: '',
    frame: null,
    phase: () => reason,
    says: () => [],
    first: () => '',
    npcs: () => [],
    moves: () => [],
    offers: () => [],
    rooms: () => [],
    roomLoads: () => [],
    roomPaints: () => [],
    holds: () => [],
    events: () => [],
    event: () => false,
    state: () => false,
    playerState: () => false,
    pos: () => false,
    tags: () => false,
    zone: () => false,
    zones: () => [],
    chat: () => {},
    picked: () => [],
    pick: () => false,
    close: () => {},
  };
}

// eventText answers the JSON text of one event payload, or an empty string when
// it can not cross this channel: too long, not serialisable, or not even JSON
// when a script handed over text. The length is counted while the walk runs, so
// a script that passes a deep or huge object costs the cap and no more.
function eventText(data: unknown): string {
  if (typeof data === 'string') {
    if (!data.length || data.length > EVENT_DATA_MAX) return '';
    try {
      JSON.parse(data);
    } catch {
      return '';
    }
    return data;
  }
  let size = 0;
  let text: string;
  try {
    text = JSON.stringify(data, (_key, value) => {
      size += typeof value === 'string' ? value.length : 1;
      if (size > EVENT_DATA_MAX) throw new Error('over the cap');
      return value;
    });
  } catch {
    return '';
  }
  return typeof text === 'string' && text.length <= EVENT_DATA_MAX ? text : '';
}

// stateEntries bounds one `state`/`pstate` list: a key that does not match the
// alphabet and a value that is not a scalar are dropped one by one, so one bad
// entry does not cost the frame the rest of the table.
function stateEntries(raw: unknown): { n: string; v: string | number | boolean }[] {
  if (!Array.isArray(raw)) return [];
  const out: { n: string; v: string | number | boolean }[] = [];
  for (const one of raw) {
    if (out.length >= STATE_LIST_MAX) break;
    if (!one || typeof one !== 'object') continue;
    const key = (one as Record<string, unknown>)['n'];
    if (typeof key !== 'string' || !STATE_KEY.test(key)) continue;
    const v = stateScalar((one as Record<string, unknown>)['v']);
    if (v === undefined) continue;
    out.push({ n: key, v });
  }
  return out;
}

// The page's end of the one channel, as an object rather than a parameter list.
// A bridge member that the page acts on is one member here: a line the script
// says, an event it broadcasts, and the two halves of WA.state. Every member is
// called with a value this file has already bounded, so a sink never has to
// defend itself, and a member the page did not provide is a message that goes
// nowhere. The object is the point: the next bridge member is one property at
// the call site, not a sixth positional argument that every caller of
// `startScript` has to be taught and every reader has to count.
export type ScriptSink = {
  // say is called for every line the script asks the room to say, so the room
  // log is written by the page and never by the frame.
  say?: (text: string) => void;
  // emit is called for every event the script broadcasts, already bounded: what
  // the page does with it is its own decision, and a map that names no script
  // never runs this at all.
  emit?: (name: string, data: string) => void;
  // state and playerState are the two halves of WA.state, already bounded the
  // same way: a shared write is the page's to send on every pair, and a
  // per-player write never leaves the page at all.
  state?: (name: string, value: string | number | boolean) => void;
  playerState?: (name: string, value: string | number | boolean) => void;
  // move is a place the script asked this guest to walk to, already bounded: a
  // whole map pixel inside PLAYER_POS_MAX and a speed inside this tree's walk
  // and run. The page walks it through the same collision a held key goes
  // through and may still refuse it on the move rate; this is a request and
  // never a place the guest is at.
  move?: (x: number, y: number, speed: number) => void;
  // tab is a link the script asked the guest to follow, already checked to be an
  // `http`/`https` URL inside NAV_URL_MAX. The page arms it and paints it and
  // opens nothing: the tab appears on the guest's click. This is the one member
  // that carries a destination out of this origin, so it carries a checked one.
  tab?: (url: string) => boolean;
  // room is a map the script asked this guest to walk onto, already matched
  // against the client's own alphabet. The page hands it to the door as a part
  // of the room the guest is in; a name it reads as a room is a refusal, and
  // nothing is repaired into an id.
  room?: (id: string) => boolean;
  // load is `WA.room.load`: the text of a map a script asked to walk to, held
  // to a length and to printable characters by this file. The page hands it to
  // the door, which applies the same `doorTarget` classification a map's
  // `exitUrl` goes through, and answers whether it walked. Nothing here resolves
  // a URL and nothing here remembers one.
  load?: (text: string) => boolean;
  // tiles is `WA.room.setTiles`: one layer name and a closed list of whole
  // cells, all bounded by this file. The page paints them on the map it is
  // showing and refuses the whole list when a cell is outside it; the answer is
  // how many cells it changed, and 0 for a refusal.
  tiles?: (layer: string, cells: RoomCell[]) => number;
  // hold is a pause on this guest's walk keys, already clamped into the band the
  // page allows. It answers how many milliseconds were granted, and 0 for a
  // refusal: the page caps how many holds a map may take, so a script that
  // re-arms on every lapse still hands the keys back.
  hold?: (ms: number) => number;
  // release ends a hold early. It is a courtesy: the page's own deadline ends one
  // whether a script asks or not.
  release?: () => boolean;
  // popup is a message box a script asked this page to draw, already bounded:
  // an id, the words, up to UI_BUTTONS_MAX buttons of an id and a label, and the
  // one link this tree adds, already through `navUrl` so it is an `http`/`https`
  // URL or an empty string. The page paints it from nodes it builds and answers
  // the id it holds, or an empty string when it could not draw one.
  popup?: (
    id: string,
    text: string,
    buttons: { id: string; label: string; cls: string }[],
    link: string,
  ) => string;
  // closePopup is a box a script asked to take down, by the id it opened it
  // under. It answers whether there was one.
  closePopup?: (id: string) => boolean;
  // menu is one row a script registered, already bounded: an id, the words, and
  // nothing that runs code. The page draws the row and answers the id it holds,
  // or an empty string when it could not add one.
  menu?: (id: string, text: string) => string;
  // unmenu is the row's unregister handle: the id a script wants gone, answered
  // true when there was one.
  unmenu?: (id: string) => boolean;
};

// One message as far as this file trusts it: an object out of a frame whose
// fields are read one at a time and bounded where they are read, never a shape
// this page assumes.
type Inbound = Record<string, unknown>;

// The bag every step of `startScript` is handed: what this file holds while one
// map's script is alive, and the frame it lives in. It is one object rather than
// a dozen parameters because the steps share all of it, and it is the only
// state there is: the split below changed the shape of the code, not of the
// state, so a message is still recorded in the same array in the same order.
type Box = {
  // url is the script the map named, already resolved and bounded by the loader.
  url: string;
  // link is the page's end of the channel, copied once: the members are read
  // here and never looked up again, so a page that hands this file half of one
  // object and half of another is a page this file does not follow.
  link: ScriptSink;
  // frame is the one iframe this host made and the only window it listens to.
  frame: HTMLIFrameElement;
  // phase is idle, loading, ready or failed; it is what `phase()` answers.
  phase: string;
  // The records the read side copies out, oldest first and capped: what a
  // script asked for, and what this page has already handed it.
  said: string[];
  npcs: { id: string; name: string; x: number; y: number }[];
  events: { name: string; data: string }[];
  zonesSent: { side: string; id: string; name: string }[];
  moves: { x: number; y: number; speed: number }[];
  offers: { url: string }[];
  roomsAsked: { id: string }[];
  holdsAsked: { ms: number }[];
  roomLoadsAsked: { room: string }[];
  roomPaintsAsked: { layer: string; cells: RoomCell[] }[];
  picksHeld: { id: string; button: string }[];
  // The conversation, a boundary, and a value the page adopted, as the frame
  // has not taken them yet: a line that arrives before `ready` waits in
  // `pending` with the boundaries it missed, and a seeded value waits in
  // `pendingState`, one entry per key.
  pending: Held[];
  pendingState: Seed[];
  // The last place and tag list handed over, so a still guest posts nothing and
  // a guest whose role did not change costs one comparison.
  lastPos: string;
  lastTags: string;
};

// Seed is one message held for a frame that has not said hello yet: a shared
// value, the per-player table, a place or a tag list, as this file bounded it.
type Seed = {
  k: string;
  n?: string;
  v?: string | number | boolean;
  d?: unknown;
  x?: number;
  y?: number;
};

// seedHold keeps a message for the moment the frame says hello: the newest of
// one key wins the slot it already holds, and the queue is capped, so a page
// that seeds in a loop costs the cap and no more. `same` is the kind, and for a
// shared value the key as well, because two keys are two values.
function seedHold(box: Box, msg: Seed, same: (one: Seed) => boolean): void {
  const at = box.pendingState.findIndex(same);
  if (at >= 0) box.pendingState.splice(at, 1);
  if (box.pendingState.length < STATE_LIST_MAX * 2) box.pendingState.push(msg);
}

// The host's read side: the records as they stand, copied out so a caller can
// not write back into them, and the phase as the status line reads it.
type Reads = Pick<
  ScriptHost,
  | 'phase'
  | 'says'
  | 'first'
  | 'npcs'
  | 'events'
  | 'zones'
  | 'moves'
  | 'offers'
  | 'rooms'
  | 'roomLoads'
  | 'roomPaints'
  | 'holds'
  | 'picked'
>;

// openBox is the state and the sink and the frame, in that order: the records
// first, then the one iframe the script runs in, then the page's end of the
// channel read once. The frame is built here and nowhere else, before any
// message can be listened for and before the bridge document is named.
function openBox(url: string, sink: ScriptSink): Box {
  const phase = 'loading';
  const said: string[] = [];
  const npcs: { id: string; name: string; x: number; y: number }[] = [];
  const events: { name: string; data: string }[] = [];
  const zonesSent: { side: string; id: string; name: string }[] = [];
  // The conversation as the frame has not taken it yet. A line that arrives
  // while the frame is still loading is held here for the moment it says hello;
  // past CHAT_QUEUE_MAX the oldest goes, because the frame that is not reading
  // is not a reason to keep a room's whole history on this page. A zone
  // boundary waits in the same queue: it is the same news, and the same cap.
  const pending: Held[] = [];
  // The variables the page adopted before the frame said hello. A seed is written
  // by mapstate at the moment the script starts, which is before the frame has
  // run its body, so without this queue a joiner would read an empty table: one
  // entry per key, capped, and only the newest of one key survives.
  const pendingState: { k: string; n?: string; v?: string | number | boolean; d?: unknown }[] = [];
  // What a script asked for about this guest, as this page bounded it: the
  // places it asked to walk to. The list is this page's record for a test, not a
  // buffer a script writes into, and a request past PLAYER_MOVES_KEPT is walked
  // and forgotten.
  const moves: { x: number; y: number; speed: number }[] = [];
  // The links, rooms and holds a script asked for, as this file bounded them: one
  // record per kind, capped the same way the moves are, because a script is a
  // loop away from growing any of them without bound.
  const offers: { url: string }[] = [];
  const roomsAsked: { id: string }[] = [];
  const holdsAsked: { ms: number }[] = [];
  // What `WA.room.load` and `WA.room.setTiles` asked for, as this file bounded
  // it. Two records rather than one, because a load is a string and a repaint is
  // a list, and both are capped: a script that asks in a loop is acted on and
  // forgotten past the cap, never accumulated.
  const roomLoadsAsked: { room: string }[] = [];
  const roomPaintsAsked: { layer: string; cells: RoomCell[] }[] = [];
  // Every click on a box button or a menu row this host has posted back into the
  // frame, oldest first and capped like the rest. It is the one record here: the
  // boxes and the rows themselves are the drawing module's ("uiapi.ts"), so
  // there is one answer to what a guest sees and this is only the traffic.
  const picksHeld: { id: string; button: string }[] = [];
  // The frame is the script's whole world. allow-scripts alone keeps it on an
  // opaque origin: no same-origin access to this page, no storage, no forms.
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', 'the script of this map');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.position = 'absolute';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  frame.style.visibility = 'hidden';
  // The sink's members, read once: a message kind calls the one member the page
  // named for it, and a member the page left out is a message that goes nowhere.
  const link: ScriptSink = { ...sink };
  // The last place and tag list the tick handed the frame, so a still guest
  // posts nothing and a guest whose role did not change costs one comparison.
  return {
    url,
    link,
    frame,
    phase,
    said,
    npcs,
    events,
    zonesSent,
    moves,
    offers,
    roomsAsked,
    holdsAsked,
    roomLoadsAsked,
    roomPaintsAsked,
    picksHeld,
    pending,
    pendingState,
    lastPos: '',
    lastTags: '',
  };
}

// The message pump's table, as far as one step is about one kind of message:
// the ladder in `static/script-host.js` mirrors it kind for kind, and a kind not
// named here is dropped by the pump, never guessed at. The bodies are the ones
// the single table had; the only edit is that the phase and the sink's members
// now come off the box, so a group reads the same state the whole host does.

// ready is the one message that opens the channel: the script has run its whole
// body, so what arrived while it was loading is handed over, oldest first.
function scriptReady(box: Box): MessageHandlers {
  const { frame, pending, pendingState } = box;
  return {
    ready() {
      box.phase = 'ready';
      // The script has run its whole body, so its handlers exist: the lines that
      // arrived while it was loading are handed over now, oldest first.
      while (pending.length) {
        const one = pending.shift();
        if (one && frame.contentWindow) frame.contentWindow.postMessage(one, '*');
      }
      // The table comes next, so a script's own body has run and its reads see
      // the values this page already held. One state message replaces an older
      // one of the same key, so a queue of twenty-one writes costs twenty-one
      // entries at most.
      const held = pendingState.slice();
      pendingState.length = 0;
      for (const one of held) if (frame.contentWindow) frame.contentWindow.postMessage(one, '*');
    },
  };
}

// say and emit are the frame speaking to the room, sv and pv are the two halves
// of WA.state, and mv is a place it asked this guest to walk to. Every one of
// them bounds its fields before the page sees them.
function scriptWrites(box: Box): MessageHandlers {
  const { said, moves, link } = box;
  const {
    say: onSay,
    emit: onEmit,
    state: onState,
    playerState: onPlayerState,
    move: onMove,
  } = link;
  return {
    say(data) {
      const text =
        typeof data['text'] === 'string' ? data['text'].slice(0, CHAT_TEXT_MAX).trim() : '';
      if (!text) return;
      said.push(text);
      // A script that keeps talking is bounded: the oldest line goes.
      if (said.length > SAYS_KEPT) said.shift();
      if (onSay) onSay(text);
    },
    emit(data) {
      // A broadcast the script asked for. The name is matched and the payload is
      // bounded before anything is sent, so a script can not choose what a peer
      // spends on the frame. A refused event is dropped in silence: a script is
      // untrusted code and its complaint belongs in its own frame.
      const name = typeof data['name'] === 'string' ? data['name'] : '';
      if (!EVENT_NAME.test(name)) return;
      const payload = eventText(data['data']);
      if (!payload) return;
      if (onEmit) onEmit(name, payload);
    },
    sv(data) {
      // A write the script asked to share. The key is matched and the value is
      // bounded before the page sees either, so a script can not make a peer
      // hold a key outside the alphabet or a value that is not a scalar.
      const key = typeof data['name'] === 'string' ? data['name'] : '';
      if (!STATE_KEY.test(key)) return;
      const v = stateScalar(data['value']);
      if (v === undefined) return;
      if (onState) onState(key, v);
    },
    pv(data) {
      // A write the script keeps for itself. The same bounds, and the page holds
      // it in its own table: this one never crosses a pair at all.
      const key = typeof data['name'] === 'string' ? data['name'] : '';
      if (!STATE_KEY.test(key)) return;
      const v = stateScalar(data['value']);
      if (v === undefined) return;
      if (onPlayerState) onPlayerState(key, v);
    },
    mv(data) {
      // A place the script asked this guest to walk to. It is bounded here to the
      // same ceiling a position frame carries and to this tree's walk and run,
      // and it is recorded as a request, never as a place: the page's own walker
      // is the only thing that decides where the guest ends up, and `pos` is the
      // only way a place goes back the other way. A field that is not a finite
      // number is a move this page drops rather than guesses at.
      const x = Number(data['x']);
      const y = Number(data['y']);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      // A speed the script did not name crosses as 0 and means "the walk", which
      // is the one thing both ends can agree on without a shared module: a map
      // that calls `moveTo(x, y)` is asking for a walk, and 0 is not a speed
      // this tree walks at, so it can not be mistaken for one.
      const raw = Number(data['speed']);
      const speed =
        Number.isFinite(raw) && raw > 0 ? clamp(raw, PLAYER_SPEED_MIN, PLAYER_SPEED_MAX) : 0;
      const spot = {
        x: Math.round(clamp(x, 0, PLAYER_POS_MAX)),
        y: Math.round(clamp(y, 0, PLAYER_POS_MAX)),
        speed,
      };
      moves.push(spot);
      if (moves.length > PLAYER_MOVES_KEPT) moves.shift();
      if (onMove) onMove(spot.x, spot.y, spot.speed);
    },
  };
}

// tab, room, rdl, rtl, hold and pri are what a script asks the page to do with
// this guest: a link, a room, a walk to a room, a repaint, a hold on the walk
// keys, and a hold ended early. Each is bounded here, and the page bounds it
// again at its own end.
function scriptAsks(box: Box): MessageHandlers {
  const { offers, roomsAsked, holdsAsked, roomLoadsAsked, roomPaintsAsked, link } = box;
  const {
    tab: onTab,
    room: onRoom,
    load: onLoad,
    tiles: onTiles,
    hold: onHold,
    release: onRelease,
  } = link;
  return {
    tab(data) {
      // A link the script asked this guest to follow. The scheme is matched here
      // and never repaired, so a `javascript:`, a `data:`, a `file:` or a
      // `blob:` URL is dropped inside this file and the page never sees it. The
      // page checks again (`navapi.ts` navUrl) because this frame's copy is not
      // the only writer on the channel in a page with a bug, and because the
      // page is the end that opens a window.
      const url = navUrl(data['url']);
      if (!url) return;
      offers.push({ url });
      if (offers.length > PLAYER_MOVES_KEPT) offers.shift();
      if (onTab) onTab(url);
    },
    room(data) {
      // A room the script asked this guest to enter. The id is matched against
      // the client's alphabet and a value that is not one is dropped, never
      // cleaned into one: a repaired id would take a guest to a room the author
      // did not name. The page matches it again, because the door is its call.
      const id = typeof data['id'] === 'string' ? data['id'] : '';
      if (!ROOM_RE.test(id)) return;
      roomsAsked.push({ id });
      if (roomsAsked.length > PLAYER_MOVES_KEPT) roomsAsked.shift();
      if (onRoom) onRoom(id);
    },
    rdl(data) {
      // `WA.room.load`: a map a script asked this guest to walk to. The text is
      // bounded here to a short printable string and nothing else is decided:
      // the map it names is the door's rule (`worky/part.ts` doorTarget), which
      // applies the same classification a map's `exitUrl` goes through. That is
      // deliberate — a script must not be able to name a URL this page then
      // walks to, and a second normalisation here would be a second router that
      // could disagree with the door's.
      const text = roomAsk(data['room']);
      if (!text) return;
      roomLoadsAsked.push({ room: text });
      if (roomLoadsAsked.length > ROOM_LOADS_KEPT) roomLoadsAsked.shift();
      if (onLoad) onLoad(text);
    },
    rtl(data) {
      // `WA.room.setTiles`: a layer and a list of cells the script wants
      // repainted. `roomTiles` refuses the whole list for one bad entry, one
      // tile id past ROOM_GID_MAX, or more than ROOM_TILES_MAX entries, so a
      // page never sees a request it has to bound again to be safe — it bounds
      // it again anyway, because the map it holds is what decides which cells
      // are inside it. Nothing here allocates more than the cap, and the record
      // keeps the newest few.
      const paint = roomTiles(data['cells'], data['layer']);
      if (!paint) return;
      roomPaintsAsked.push({ layer: paint.layer, cells: paint.cells });
      if (roomPaintsAsked.length > ROOM_TILES_KEPT) roomPaintsAsked.shift();
      if (onTiles) onTiles(paint.layer, paint.cells);
    },
    hold(data) {
      // A pause on this guest's walk keys. It is clamped here into the band the
      // page allows, so a script asking for an hour gets the ceiling and a
      // script asking for nothing gets the default; the page clamps again and is
      // the end that counts how many holds a map has taken.
      const raw = Number(data['ms']);
      const ms =
        Number.isFinite(raw) && raw > 0
          ? clamp(raw, CONTROLS_HOLD_MS_MIN, CONTROLS_HOLD_MS_MAX)
          : CONTROLS_HOLD_MS_DEFAULT;
      holdsAsked.push({ ms });
      if (holdsAsked.length > PLAYER_MOVES_KEPT) holdsAsked.shift();
      if (onHold) onHold(ms);
    },
    pri() {
      // `WA.controls.restorePlayerControls`, which carries no field: the message
      // is the whole of it. It ends a hold early and does not extend one, because
      // the page refuses a hold inside a live hold, so this is a courtesy to a map
      // that calls restore and never the thing a hold depends on.
      if (onRelease) onRelease();
    },
  };
}

// pop, unpop, menu and unmenu are what a script puts on the page: a box and its
// rows, drawn by `uiapi.ts` from nodes it builds. Every field is read and cut
// here, so the drawing module is handed values it can trust.
function scriptUi(box: Box): MessageHandlers {
  const { popup: onPopup, closePopup: onClosePopup, menu: onMenu, unmenu: onUnmenu } = box.link;
  return {
    pop(data) {
      // A message box a script asked this page to draw. Every field is read here
      // and bounded here, so `uiapi.ts` is handed values it can trust and never
      // a shape it has to guess at: the id is matched against the same alphabet
      // a shared variable uses, the words and every label are printed and cut,
      // each button is one id and one label with a class word from WA's own six,
      // and the one link goes through `navUrl` — the allowlist `WA.nav.openTab`
      // uses, imported rather than written again — so a `javascript:` in a
      // message is dropped before a node exists for it and the box still draws
      // its words. A refused link is not an error: it is a box with no link.
      const id = uiId(data['id']);
      if (!id) return;
      const text = uiText(data['text'], UI_TEXT_MAX);
      if (!text) return;
      const buttons: { id: string; label: string; cls: string }[] = [];
      for (const one of Array.isArray(data['buttons']) ? data['buttons'] : []) {
        if (buttons.length >= UI_BUTTONS_MAX) break;
        if (!one || typeof one !== 'object') continue;
        const bag = one as Record<string, unknown>;
        const label = uiLabel(bag['label']);
        if (!label) continue;
        buttons.push({
          id: uiId(bag['id']) || 'b' + (buttons.length + 1),
          label,
          cls: uiClass(bag['className']),
        });
      }
      const link = navUrl(data['link']);
      if (onPopup) onPopup(id, text, buttons, link);
    },
    unpop(data) {
      // `WA.ui.closePopup`, which carries one id: a box the page is holding goes
      // down, and one it never drew is a close that does nothing rather than an
      // error. A script that closes a box twice is a script with its own bug,
      // and its complaint belongs in its own frame.
      const id = uiId(data['id']);
      if (!id) return;
      if (onClosePopup) onClosePopup(id);
    },
    menu(data) {
      // One row a script asked to add to the menu bar. The id and the words are
      // bounded the same way a box's are; the row carries no code, so the click
      // that follows is a message back into the frame and the map's own
      // function is what runs. A row the page refuses to add (over its cap) is a
      // row a later `unmenu` finds nothing for, which is honest silence.
      const id = uiId(data['id']);
      const text = uiLabel(data['text']);
      if (!id || !text) return;
      if (onMenu) onMenu(id, text);
    },
    unmenu(data) {
      // The unregister handle: the id a script wants gone. It is the same call
      // WA's `Menu.remove()` makes, carried as one message.
      const id = uiId(data['id']);
      if (!id) return;
      if (onUnmenu) onUnmenu(id);
    },
  };
}

// npc is a figure a script asked the map to draw: the map draws it, and this
// file only carries the request, under the one id-and-name rule in `bounds.ts`.
function scriptNpcs(box: Box): MessageHandlers {
  const { npcs } = box;
  return {
    npc(data) {
      const x = Number(data['x']);
      const y = Number(data['y']);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      // The id is slugged and the name cleaned by the one rule in `bounds.ts`,
      // the same functions `npcs.ts` draws with: the record this page keeps is
      // the figure the map draws, with no second copy to agree by inspection.
      // A missing id is numbered rather than dropped, so a script that asks for
      // a figure without naming it still gets one.
      const id = npcSlug(data['id'] || 'npc-' + npcs.length);
      if (!id) return;
      const name = npcCleanName(data['name'] || id, id);
      // A second request under an id this page already holds is the figure
      // moving or being renamed, not a new figure: a script that steers one on a
      // timer must not spend the cap on the same name. The cap counts figures.
      const at = npcs.findIndex((one) => one.id === id);
      const spot = { id, name: name || id, x: Math.round(x), y: Math.round(y) };
      if (at >= 0) npcs[at] = spot;
      else if (npcs.length < NPC_MAX) npcs.push(spot);
    },
  };
}

// The one table, assembled from the groups above: one entry per kind, so a new
// kind is one line in one of them instead of another arm in a chain of them.
function scriptHandlers(box: Box): MessageHandlers {
  return {
    ...scriptReady(box),
    ...scriptWrites(box),
    ...scriptAsks(box),
    ...scriptUi(box),
    ...scriptNpcs(box),
  };
}

// The frame's ladder, one entry per kind. `Object.hasOwn` in the pump is the
// guard and not a truthy read: a kind that spells a prototype member must be no
// kind at all rather than a handler this page never wrote.
type MessageHandlers = Record<string, (data: Inbound) => void>;

// Pump is the two handles a closed host needs to stop cleanly: the listener it
// added, and the clock that turns a frame that never answers into a failed
// script.
type Pump = { onMessage: (event: MessageEvent) => void; timer: ReturnType<typeof setTimeout> };

// startPump is the message pump: one listener, one lookup, and the clock. It is
// called after the table is complete and before the bridge document is named,
// so the first message the frame can send is one this page can already answer.
function startPump(box: Box, handlers: MessageHandlers): Pump {
  const { frame } = box;
  const onMessage = (event: MessageEvent) => {
    // Only the frame this host made may speak, and only from its own window:
    // the origin of a sandboxed frame is opaque, so the source is the check.
    if (!frame.contentWindow || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    const kind = typeof data.k === 'string' ? data.k : '';
    if (!Object.hasOwn(handlers, kind)) return;
    handlers[kind](data as Inbound);
  };
  window.addEventListener('message', onMessage);

  // A frame that never answers is a failed script, not a page that waits
  // forever: the phase is read by the status line.
  const timer = setTimeout(() => {
    if (box.phase === 'loading') box.phase = 'failed';
  }, 8000);
  return { onMessage, timer };
}

// The page's side of the channel, in groups: the reads (`Reads`), the event
// this page posts into the frame, the two halves of WA.state, a place and a tag
// list, the conversation and a boundary, and the one click that runs a map's
// own function. Every group is a handful of messages, and the host's shape is
// assembled from them below.

// The event this page posts into the frame, as a parsed value the frame parses
// again: nothing here hands the frame text it would have to eval.
function portEvent(box: Box): Pick<ScriptHost, 'event'> {
  const { frame, events, pending } = box;
  return {
    // The payload is passed as a parsed value, never as text a script could
    // make the frame eval: the frame parses it itself and calls the handlers.
    event(name: string, data: string) {
      const win = frame.contentWindow;
      if (!win) return false;
      let payload: unknown;
      try {
        payload = JSON.parse(data);
      } catch {
        return false;
      }
      // A frame that has not said hello has no handler yet, so the event waits in
      // the conversation's queue and goes out with its other late news.
      if (box.phase !== 'ready') pending.push({ k: 'event', name, data: payload });
      else win.postMessage({ k: 'event', name, data: payload }, '*');
      if (pending.length > CHAT_QUEUE_MAX) pending.shift();
      events.push({ name, data });
      if (events.length > EVENTS_KEPT) events.shift();
      return true;
    },
  };
}

// The two halves of WA.state, as the page adopted them: a shared value crosses
// every pair, a per-player value never leaves this page, and both wait for the
// frame to say hello rather than being dropped on a joiner.
function portState(box: Box): Pick<ScriptHost, 'state' | 'playerState'> {
  const { frame } = box;
  return {
    // A shared value the page adopted, handed to the frame as text or a number
    // it already holds. A value the page would not hold never reaches here, and
    // the frame checks it once more: two bounds, because the frame has no way
    // to know the page was the one that bounded it.
    state(name: string, value: string | number | boolean) {
      const win = frame.contentWindow;
      if (!win) return false;
      const key = typeof name === 'string' ? name : '';
      if (!STATE_KEY.test(key)) return false;
      const v = stateScalar(value);
      if (v === undefined) return false;
      const msg = { k: 'state', n: key, v };
      // A value adopted while the script is still loading waits for `ready`:
      // the frame has no table yet and a dropped seed is a joiner that reads
      // empty. The newest of one key is the only one worth keeping.
      if (box.phase !== 'ready') {
        seedHold(box, msg, (one) => one.k === 'state' && one.n === key);
        return true;
      }
      win.postMessage(msg, '*');
      return true;
    },
    // The per-player table, handed over in one message when the frame starts:
    // one message rather than one per key, because a reload of the map is one
    // moment and the table is already capped at STATE_LIST_MAX entries.
    playerState(entries: { n: string; v: string | number | boolean }[]) {
      const win = frame.contentWindow;
      if (!win) return false;
      const list = stateEntries(entries);
      if (!list.length) return false;
      const msg = { k: 'pstate', d: list };
      // The whole table is one message, so it waits as one and replaces any
      // earlier one: a second seed of the same table is the same table.
      if (box.phase !== 'ready') {
        seedHold(box, msg, (one) => one.k === 'pstate');
        return true;
      }
      win.postMessage(msg, '*');
      return true;
    },
  };
}

// A place and a tag list: both are this page's own, both go out only when they
// changed, and both are re-bounded here before they reach a script.
function portPlace(box: Box): Pick<ScriptHost, 'pos' | 'tags'> {
  const { frame } = box;
  return {
    // A place this page's own walker is at, handed to the frame so a script's
    // `getPosition` is this guest and never a number off a wire. The message goes
    // out only when the rounded place changed: a still guest costs one string
    // comparison a tick, and a walking guest one small message, which is the
    // cadence a script's `onPositionChange` runs at.
    pos(x: number, y: number) {
      const win = frame.contentWindow;
      if (!win) return false;
      const px = Number(x);
      const py = Number(y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
      const spot = {
        x: Math.round(clamp(px, 0, PLAYER_POS_MAX)),
        y: Math.round(clamp(py, 0, PLAYER_POS_MAX)),
      };
      const key = spot.x + ',' + spot.y;
      if (key === box.lastPos) return false;
      box.lastPos = key;
      const msg = { k: 'pos', x: spot.x, y: spot.y };
      if (box.phase !== 'ready') {
        seedHold(box, msg, (one) => one.k === 'pos');
        return true;
      }
      win.postMessage(msg, '*');
      return true;
    },
    // The tags this guest carries, as the page decided them. A tag is a short word
    // out of a closed set the page derives (`admin` from the sealed claim), so a
    // list is re-bounded here by count and by length and a word that is not a
    // string is dropped: the frame then hands a script an array of strings.
    tags(list: string[]) {
      const win = frame.contentWindow;
      if (!win) return false;
      const clean: string[] = [];
      for (const one of Array.isArray(list) ? list : []) {
        if (clean.length >= PLAYER_TAGS_MAX) break;
        if (typeof one !== 'string') continue;
        const tag = one.slice(0, PLAYER_TAG_MAX);
        if (tag) clean.push(tag);
      }
      const key = clean.join(',');
      if (key === box.lastTags) return false;
      box.lastTags = key;
      const msg = { k: 'tags', d: clean };
      if (box.phase !== 'ready') {
        seedHold(box, msg, (one) => one.k === 'tags');
        return true;
      }
      win.postMessage(msg, '*');
      return true;
    },
  };
}

// The conversation and a boundary: two kinds of news the tick and the room log
// hand over, both bounded here, and both held for `ready` when they are early.
function portNews(box: Box): Pick<ScriptHost, 'zone' | 'chat'> {
  const { frame, pending, zonesSent } = box;
  return {
    // A boundary is decided by the tick that already knows the map and this
    // guest's own place: nothing here trusts the id or the name, and both are
    // re-bounded to the loader's own sizes before they go near the frame. A
    // boundary that arrives before the frame said hello waits with the chat
    // lines it missed, so a script that sets its handlers on the first tick
    // still hears where the guest is standing.
    zone(side: string, id: string, name: string) {
      const dir = side === 'leave' ? 'leave' : side === 'enter' ? 'enter' : '';
      if (!dir || typeof id !== 'string') return false;
      const zoneId = id.slice(0, ZONE_ID_MAX);
      if (!ZONE_ID.test(zoneId)) return false;
      const clean =
        typeof name === 'string' ? name.replace(/\p{C}/gu, '').slice(0, ZONE_NAME_MAX).trim() : '';
      const shown = clean || zoneId;
      const msg: Held = { k: 'zone', side: dir, id: zoneId, name: shown };
      zonesSent.push({ side: dir, id: zoneId, name: shown });
      if (zonesSent.length > ZONES_KEPT) zonesSent.shift();
      if (box.phase !== 'ready') {
        pending.push(msg);
        if (pending.length > CHAT_QUEUE_MAX) pending.shift();
        return false;
      }
      if (!frame.contentWindow) return false;
      frame.contentWindow.postMessage(msg, '*');
      return true;
    },
    chat(name: string, text: string) {
      const who = typeof name === 'string' ? name.slice(0, CHAT_NAME_MAX).trim() : '';
      const line = typeof text === 'string' ? text.slice(0, CHAT_TEXT_MAX) : '';
      if (!line.trim()) return;
      const msg: Held = { k: 'chat', name: who, text: line };
      // A frame that has said hello holds the handlers; one that has not is
      // still loading, and the line waits with the others it missed.
      if (box.phase !== 'ready') {
        pending.push(msg);
        if (pending.length > CHAT_QUEUE_MAX) pending.shift();
        return;
      }
      if (!frame.contentWindow) return;
      frame.contentWindow.postMessage(msg, '*');
    },
  };
}

// A click on a box button or a menu row, posted back into the frame so the
// map's own function is what runs, and the close that takes the frame down.
function portGuest(box: Box, pump: Pump): Pick<ScriptHost, 'pick' | 'close'> {
  const { frame, picksHeld } = box;
  return {
    // One click on one box button or one row, posted into the frame so the map's
    // own function is what runs. The message is the pair as the page recorded it,
    // and a frame that has gone answers false instead of costing a delivery.
    pick(id: string, button: string) {
      const at = uiId(id);
      const which = typeof button === 'string' ? uiId(button) : '';
      if (!at) return false;
      picksHeld.push({ id: at, button: which });
      if (picksHeld.length > PLAYER_MOVES_KEPT) picksHeld.shift();
      const win = frame.contentWindow;
      if (!win) return false;
      win.postMessage({ k: 'pick', id: at, b: which }, '*');
      return true;
    },
    close() {
      clearTimeout(pump.timer);
      window.removeEventListener('message', pump.onMessage);
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      box.pending.length = 0;
      box.pendingState.length = 0;
      box.moves.length = 0;
      box.offers.length = 0;
      box.roomsAsked.length = 0;
      box.roomLoadsAsked.length = 0;
      box.roomPaintsAsked.length = 0;
      box.holdsAsked.length = 0;
      box.picksHeld.length = 0;
      box.lastPos = '';
      box.lastTags = '';
      box.phase = 'idle';
    },
  };
}

// portReads is the read side as one object: every record copied out, and the
// phase as the status line reads it.
function portReads(box: Box): Reads {
  const { said, npcs, events, zonesSent, moves, offers, roomsAsked, roomLoadsAsked } = box;
  const { roomPaintsAsked, holdsAsked, picksHeld } = box;
  return {
    phase: () => box.phase,
    says: () => said.slice(),
    first: () => said[0] || '',
    npcs: () => npcs.map((one) => ({ ...one })),
    events: () => events.map((one) => ({ ...one })),
    zones: () => zonesSent.map((one) => ({ ...one })),
    moves: () => moves.map((one) => ({ ...one })),
    offers: () => offers.map((one) => ({ ...one })),
    rooms: () => roomsAsked.map((one) => ({ ...one })),
    roomLoads: () => roomLoadsAsked.map((one) => ({ ...one })),
    roomPaints: () =>
      roomPaintsAsked.map((one) => ({ layer: one.layer, cells: one.cells.map((c) => ({ ...c })) })),
    holds: () => holdsAsked.map((one) => ({ ...one })),
    picked: () => picksHeld.map((one) => ({ ...one })),
  };
}

// scriptPorts is the host the page is handed: the frame it may put on the page,
// the script it named, and every step above joined into the one interface
// `ScriptHost` declares.
function scriptPorts(box: Box, pump: Pump): ScriptHost {
  return {
    url: box.url,
    frame: box.frame,
    ...portReads(box),
    ...portEvent(box),
    ...portState(box),
    ...portPlace(box),
    ...portNews(box),
    ...portGuest(box, pump),
  };
}

// scriptTarget is the one file the frame may run: the loader's `/world/` path,
// resolved against this origin, and refused otherwise. The segments are walked
// under /world/ (no empty or `..` segment, a js suffix) as the frame does it;
// another host, a scheme or a climb out of the folder is not a script this
// tree serves, and the map is inert rather than a frame made for somebody
// else's address. The frame repeats the rule (`static/script-host.js`): it is
// reachable on its own.
function scriptTarget(url: string): string {
  let target: URL;
  try {
    target = new URL(url, location.origin);
  } catch {
    return '';
  }
  if (target.origin !== location.origin) return '';
  const parts = target.pathname.split('/');
  if (parts[1] !== 'world' || parts.length < 3) return '';
  const file = parts[parts.length - 1];
  for (const one of parts.slice(2)) {
    if (!one || one === '.' || one === '..' || !/^[A-Za-z0-9_.-]+$/.test(one)) return '';
  }
  if (!file.endsWith('.js') && !file.endsWith('.mjs')) return '';
  return target.origin + target.pathname;
}

// start builds the frame of one map's script and wires the one channel it has.
// The sink is what the page wants done with the messages the frame sends; a map
// that names no script, or a page with no document, gets the inert host and
// never builds a frame at all.
//
// The order is the security shape of this file and does not move: the guards
// first, then the frame and the sink (so the channel exists), then the table
// (so every kind is settled before a message can arrive), then the listener,
// then the clock, and only then the document the frame loads. A message that
// arrives before the listener is not a message this page hears; a handler that
// is not in the table is a message this page drops.
export function startScript(url: string, sink: ScriptSink = {}): ScriptHost {
  if (!url) return inert('idle');
  if (typeof document === 'undefined') return inert('idle');
  const target = scriptTarget(url);
  if (!target) return inert('outside');
  const box = openBox(url, sink);
  const handlers = scriptHandlers(box);
  const pump = startPump(box, handlers);
  // The frame loads the bridge document and is told which script to run, one
  // of this origin's own files under /world/ and never a URL a map chose.
  box.frame.src = HOST_PAGE + '?src=' + encodeURIComponent(target);

  return scriptPorts(box, pump);
}
