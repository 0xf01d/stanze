/*
 The bridge a map's script runs through. It is a file rather than an inline
 script because the page's own policy refuses inline code: script-src is 'self'
 with no unsafe-inline and no nonce, and widening that for a script host would
 be widening it for every page of the tree.

 It publishes WA, the members this tree implements and nothing else, and it
 loads whatever the frame was told to run. A member that is not here is a
 TypeError inside this frame, which is this frame's console and never the
 page's.

 The channel is the frame's only company. The script says a line in the room by
 sending `say`, and the page hands it the lines of the other guests as `chat`;
 the script's own lines never come back, because the page writes `chat` where a
 line from another guest lands and nowhere else.

 WA.state and WA.player.state are the two halves of WorkAdventure's variables.
 A shared variable has a value now, so the page holds the table and hands a
 value back as `state` when another guest's write wins; a per-player variable
 never leaves the page at all and comes back as one `pstate`. Both tables live
 here too, so a script's read is its own table and not a round trip.

WA.player is this guest and nothing else. `getPosition` and `onPositionChange`
read a copy of what the page's own walker last handed over (`pos`), so a script
can not make its place read as somewhere it is not; `moveTo` posts `mv` and the
page walks the goal through the map's collision, so a script can ask a guest to
walk and can not put it through a wall; `tags` is the page's own word from the
sealed claim; and `setProperty`/`getProperty` are `WA.player.state` under the
other spelling WorkAdventure gives it, one table and not two.

WA.room is the map this guest is standing on. `onEnterZone`/`onLeaveZone` keep
the handlers a boundary is delivered to; `load` asks the page to walk to another
room and posts the text a script wrote, which the page's door reads through the
same rule a map's own exitUrl goes through — this frame resolves no URL and
names no room; `setTiles` posts a bounded list of whole cells of one layer, which
the page paints on the map it holds and refuses whole when one cell is outside
it. Nothing a script sends from here reaches a sealed pair or routes audio.
*/

const send = (msg) => parent.postMessage(msg, '*');
const clean = (text) => String(text ?? '').slice(0, 500);

// bounds is the same bound the page applies on both sides of the channel: a
// name is 32 characters and a line is 500. A script is a file a map names and
// can be wrong about the types it is handed, so nothing here trusts a field.
const BOUNDS = { name: 32, text: 500 };

// The bounds WA.event is held to inside this frame. They match the page's own,
// because a script that stays inside them is never dropped after the trip.
const EVENT_NAME = /^[a-z0-9._-]{1,32}$/i;
const EVENT_MAX = 1024;
const HANDLERS_MAX = 32;

// The bounds a variable is held to inside this frame, the same ones the page
// applies: a key of 32 characters out of one alphabet, a value that is one
// scalar of 256 characters or a finite number within 1e9, and at most 64 keys in
// a table. A key is matched and never repaired, so two scripts that spell one
// differently never meet half way.
const STATE_KEY = /^[A-Za-z0-9_.-]{1,32}$/;
const STATE_TEXT_MAX = 256;
const STATE_NUM_MAX = 1e9;
const STATE_MAX = 64;

// The bound on a zone id and on the name handed to a handler. A zone id is the
// same alphabet the page's loader uses (`client/src/zones.ts` `ZONE_ID`), so a
// script that stays inside it is never dropped after the trip; the name is the
// printable display name and is cut to the same 64 the loader cuts it to. A
// map that registers more listeners than ZONE_HANDLERS for one side gets no
// more registrations rather than growing this frame without bound.
const ZONE_ID = /^[a-z0-9-]{1,32}$/;
const ZONE_NAME_MAX = 64;
const ZONE_HANDLERS = 8;

// The bounds WA.player is held to inside this frame, the same ones the page
// applies (`client/src/bounds.ts`): a place inside the ceiling a position frame
// carries, a speed between this tree's walk floor and its run, a handful of
// position listeners, and a short list of short tags. A script can not make the
// page walk to a place outside the map or at a speed that is a slide: the page
// clamps again, and this copy is what a script sees refused before it is sent at
// all. mapstate_bounds_test.go proves the numbers agree.

// The bounds WA.nav and WA.controls are held to inside this frame, the same ones
// the page applies (`client/src/bounds.ts`). A link is two schemes and a length;
// a room id is the client's own alphabet; a hold is a band. All three are matched
// and never repaired, so a script that asks for a `javascript:` link or an hour's
// hold sees its own call refused here, before the page is asked at all. The two
// copies are held to each other by nav_bounds_test.go.
const PLAYER_POS_MAX = 65535;
const PLAYER_SPEED_MIN = 1;
const PLAYER_SPEED_MAX = 500;
const PLAYER_HANDLERS = 8;
const PLAYER_TAGS_MAX = 4;
const PLAYER_TAG_MAX = 16;

// The bounds WA.nav and WA.controls are held to inside this frame. The page's own
// declarations are in `client/src/bounds.ts` and `client/src/config.ts`, and
// nav_bounds_test.go compares the two: a link scheme that one end accepts and the
// other refuses is a call that vanishes between them.
const NAV_URL_MAX = 2048;
const NAV_SCHEMES = /^https?:\/\//i;
const NAV_ROOM = /^[a-z0-9._-]{1,64}$/;
const CONTROLS_HOLD_MS_MIN = 1000;
const CONTROLS_HOLD_MS_MAX = 30000;
const CONTROLS_HOLD_MS_DEFAULT = 10000;

// The bounds WA.ui is held to inside this frame, the same ones the page applies
// (`client/src/bounds.ts`): one message box or one menu row carries at most this
// much text, a row or a button label at most this much, a box at most this many
// buttons, and a map at most this many boxes and rows at once. The id alphabet is
// the page's own, so an id a script writes is never dropped after the trip.
// ui_bounds_test.go holds these to the page's declarations.
const UI_TEXT_MAX = 500;
const UI_LABEL_MAX = 40;
const UI_BUTTONS_MAX = 4;
const UI_PANELS_MAX = 3;
const UI_ROWS_MAX = 5;
const UI_ID = /^[A-Za-z0-9_.-]{1,32}$/;

// The bounds WA.room.load and WA.room.setTiles are held to inside this frame,
// the same ones the page applies (`client/src/bounds.ts`): a room ask is a short
// printable string, a layer name is matched against one alphabet, and a repaint
// is at most ROOM_TILES_MAX whole cells whose tile ids stay inside
// ROOM_GID_MAX. The page's numbers and these are held to each other by
// room_bounds_test.go, so a request this frame accepts is never refused after
// the trip and one it refuses is a refusal the script can see.
const ROOM_LOAD_MAX = 256;
const ROOM_TILES_MAX = 32;
const ROOM_GID_MAX = 0x1fffffff;
const ROOM_LAYER = /^[A-Za-z0-9 _-]{1,32}$/;

// The chat listeners this frame holds, in registration order, and the event
// listeners by name. Two tables because a line and an event are two kinds of
// news: every chat listener hears every line, while an event listener hears
// only its own name. A map that registers more distinct event names than
// HANDLERS_MAX gets no more registrations rather than growing this frame
// without bound.
const chatHandlers = [];
const eventHandlers = new Map();
// The two variable tables and the listeners each one calls. A shared write goes
// out as `sv` and comes back as `state`; a per-player write stays here and goes
// out as `pv` so the page can keep it for a reload. The listener lists are the
// WA shape: one table of listeners per table of values.
const shared = new Map();
const perPlayer = new Map();
const sharedHandlers = [];
const playerHandlers = [];
// One listener may be registered per table per registration; a script that
// registers a thousand of them is capped like the event handlers are.
const STATE_HANDLERS_MAX = 8;

// stateValue answers a value this frame may send or hold, or undefined for one
// it may not: the exact rule the page applies, so a value accepted here is never
// dropped after the trip.
const stateValue = (raw) => {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && Math.abs(raw) <= STATE_NUM_MAX ? raw : undefined;
  }
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw.length <= STATE_TEXT_MAX ? raw : undefined;
  return undefined;
};

// fire hands one value to every listener of a table, under the WA signature
// (value, previousValue, { key }). A listener that throws is this frame's own
// console and the other listeners still run.
const fire = (handlers, value, previous, key) => {
  for (const fn of handlers.slice()) {
    try {
      fn(value, previous, { key });
    } catch (err) {
      console.error(err);
    }
  }
};

// writeShared puts one value in the shared table, tells the listeners and asks
// the page to carry it to the other guests. The page bounds it again and may
// refuse - over the rate, over the key cap - and a refusal is silence, because
// a script's complaint belongs in its own console.
const writeShared = (key, value) => {
  if (typeof key !== 'string' || !STATE_KEY.test(key)) return;
  const v = stateValue(value);
  if (v === undefined) return;
  if (!shared.has(key) && shared.size >= STATE_MAX) return;
  const previous = shared.get(key);
  shared.set(key, v);
  send({ k: 'sv', name: key, value: v });
  fire(sharedHandlers, v, previous, key);
};

// writePlayer is the same for the table that never crosses a pair. The page is
// still told, so a map that is reloaded under a running room gets its values
// back instead of reading as a fresh guest.
const writePlayer = (key, value) => {
  if (typeof key !== 'string' || !STATE_KEY.test(key)) return;
  const v = stateValue(value);
  if (v === undefined) return;
  if (!perPlayer.has(key) && perPlayer.size >= STATE_MAX) return;
  const previous = perPlayer.get(key);
  perPlayer.set(key, v);
  send({ k: 'pv', name: key, value: v });
  fire(playerHandlers, v, previous, key);
};

// The zone listeners, one list per side, in registration order: a guest
// standing still hears nothing, and a boundary is one message and not a feed.
const zoneHandlers = { enter: [], leave: [] };

// eventData turns the payload of an emit into text, or answers an empty string
// when it can not cross a frame boundary: a function, a cycle, a BigInt, or a
// serialised form over the cap. The page runs JSON.parse on what it receives,
// so this frame requires the same thing: the text it sends must be JSON. A
// value the page would drop is dropped here, where the script's own call was.
const eventData = (data) => {
  if (typeof data !== 'string') {
    let text;
    try {
      text = JSON.stringify(data);
    } catch {
      return '';
    }
    if (typeof text !== 'string' || !text.length || text.length > EVENT_MAX) return '';
    try {
      JSON.parse(text);
    } catch {
      return '';
    }
    return text;
  }
  if (!data.length || data.length > EVENT_MAX) return '';
  try {
    JSON.parse(data);
  } catch {
    return '';
  }
  return data;
};

// onChatMessage registers a listener for the lines other guests say. The page
// calls every one of them, oldest first, with the text and an event naming the
// author; WorkAdventure's own signature, minus the parts this frame has no way
// to know.
function onChatMessage(fn) {
  if (typeof fn !== 'function') return;
  chatHandlers.push(fn);
}

// onChat is one message from the page, checked before it is read. A message
// this frame did not name is dropped, and a field that is not a string is
// dropped with it.
function onChat(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'chat') return;
  const text = typeof msg.text === 'string' ? msg.text.slice(0, BOUNDS.text) : '';
  if (!text) return;
  const name = typeof msg.name === 'string' ? msg.name.slice(0, BOUNDS.name) : '';
  const event = { name };
  for (const fn of chatHandlers.slice()) {
    // One handler that throws is one broken script line, not a dead feed: the
    // frame is this script's own, so the error is its own console and the other
    // handlers and the room carry on.
    try {
      fn(text, event);
    } catch (err) {
      console.error(err);
    }
  }
}

// onEvent is an event another guest's script broadcast, re-checked here because
// the page parsed it from a sealed frame another page wrote. Nothing but a
// handler runs, and a handler that throws is this frame's console.
function onEvent(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'event') return;
  if (typeof msg.name !== 'string' || !eventHandlers.has(msg.name)) return;
  for (const fn of (eventHandlers.get(msg.name) || []).slice()) {
    try {
      fn(msg.data);
    } catch {
      /* a handler's own fault, and this frame's */
    }
  }
}

// onState is one value the page adopted, from another guest's write or from the
// seed this page already held. The key and the value are checked again here
// because the page parsed them from a sealed frame another page wrote: the
// frame does not know the page bounded them, and a second bound costs nothing.
function onState(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'state') return;
  const key = typeof msg.n === 'string' ? msg.n : '';
  if (!STATE_KEY.test(key)) return;
  const v = stateValue(msg.v);
  if (v === undefined) return;
  if (!shared.has(key) && shared.size >= STATE_MAX) return;
  const previous = shared.get(key);
  shared.set(key, v);
  fire(sharedHandlers, v, previous, key);
}

// onPState is the per-player table the page kept for this guest across a reload.
// One message with a bounded list, so a map that reloads does not read as a
// stranger and a table does not arrive one key at a time.
function onPState(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'pstate') return;
  const list = Array.isArray(msg.d) ? msg.d : [];
  for (const one of list) {
    if (perPlayer.size >= STATE_MAX) return;
    if (!one || typeof one !== 'object') continue;
    const key = typeof one.n === 'string' ? one.n : '';
    if (!STATE_KEY.test(key)) continue;
    const v = stateValue(one.v);
    if (v === undefined) continue;
    perPlayer.set(key, v);
    fire(playerHandlers, v, undefined, key);
  }
}


// onZone is one boundary the page computed from this guest's own walk: it knows
// the map and the position, and this frame only decides which handlers asked
// for that zone. The id is matched against the loader's alphabet and the name is
// cut where the loader cuts it, so a field the page got wrong is dropped here
// rather than handed to a script as an unbounded string. A handler is called
// under the name it registered with and with the zone's id and name, which is
// WorkAdventure's zone object with the parts this frame can not know left out.
function onZone(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'zone') return;
  const side = msg.side === 'leave' ? 'leave' : msg.side === 'enter' ? 'enter' : '';
  if (!side) return;
  const id = typeof msg.id === 'string' && ZONE_ID.test(msg.id) ? msg.id : '';
  if (!id) return;
  const name =
    typeof msg.name === 'string'
      ? msg.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, ZONE_NAME_MAX)
      : '';
  const zone = { id, name: name || id };
  for (const one of zoneHandlers[side].slice()) {
    if (one.key !== id && one.key !== zone.name) continue;
    try {
      one.fn({ id: zone.id, name: zone.name });
    } catch (err) {
      console.error(err);
    }
  }
}

// zoneOn is the shared body of onEnterZone and onLeaveZone: a key the handler
// answers to and the function itself. A key is the zone's id or its displayed
// name, exactly as the map spells it, because that is what an author typed; it
// is not trimmed or lowered, so two spellings never meet half way. The list per
// side is capped, so a map that registers in a loop can not grow this frame.
function zoneOn(side) {
  return (key, fn) => {
    if (typeof key !== 'string' || typeof fn !== 'function') return;
    const clean = key.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, ZONE_NAME_MAX);
    if (!clean) return;
    if (zoneHandlers[side].length >= ZONE_HANDLERS) return;
    zoneHandlers[side].push({ key: clean, fn });
  };
}

// roomLoad is `WA.room.load(roomId)`. It bounds the text a script wrote and
// posts it as `rdl`; the map it names is the page's decision, and the page
// makes it with the same rule a map's exitUrl goes through (`worky/part.ts`
// doorTarget): there is a `part:` spelling, which is a map of the room the guest
// is already in, and the WorkAdventure spelling, which is another room — and a
// script may only name the part. A room name is the page's counted refusal.
// This frame never resolves a path, never builds a URL and never names a room,
// because a script that could pick the URL the page walks to would be a script
// that routes a guest anywhere. A value that is not a string, or one carrying a
// control character, is refused here so the script's own bad call reads as its
// own bad call.
function roomLoad(room) {
  if (typeof room !== 'string') return;
  const text = room.length > ROOM_LOAD_MAX ? '' : room;
  if (!text) return;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return;
  }
  send({ k: 'rdl', room: text });
}

// roomTiles is `WA.room.setTiles(tiles, layer)`: a small, closed subset of
// WorkAdventure's call. The list is at most ROOM_TILES_MAX whole cells, each a
// tile id inside ROOM_GID_MAX, in one layer (or the map's own floor when the
// script names none). The whole list is refused for one bad entry rather than
// sent short, so a script never gets a map half painted and the page never has
// to guess which half was meant. Both WA spellings are read here: `[[x, y,
// tile], ...]` and `[{ x, y, tile }, ...]`.
function roomTiles(tiles, layer) {
  if (!Array.isArray(tiles) || !tiles.length || tiles.length > ROOM_TILES_MAX) return;
  let named = '';
  if (layer !== undefined && layer !== null && layer !== '') {
    if (typeof layer !== 'string' || !ROOM_LAYER.test(layer)) return;
    named = layer;
  }
  const cells = [];
  for (const one of tiles) {
    let x;
    let y;
    let gid;
    if (Array.isArray(one)) {
      x = one[0];
      y = one[1];
      gid = one[2];
    } else if (one && typeof one === 'object') {
      x = one.x;
      y = one.y;
      gid = one.tile === undefined ? one.gid : one.tile;
    } else {
      return;
    }
    // A field has to be a number and is never coerced into one: `Number('')` is
    // 0, so a coercion would turn a typo in a cell into a write on the map's
    // corner. The page refuses the same shapes again.
    if (typeof x !== 'number' || typeof y !== 'number' || typeof gid !== 'number') return;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) return;
    if (!Number.isInteger(gid) || gid < 0 || gid > ROOM_GID_MAX) return;
    cells.push({ x, y, gid });
  }
  send({ k: 'rtl', layer: named, cells });
}

// wa:player is the read and the ask, and both are about this guest alone.
//
// The place a script reads is a copy of what the page last handed it (`pos`),
// and never a number the script itself sent: `getPosition` answers it and
// `onPositionChange` runs the listeners the page told it to run. Nothing here
// computes a place, so a script can not move a guest by writing to a table.
//
// `moveTo` forwards a request to the page, which owns the walker, the map's
// collision and the rate. A field outside the bounds below is refused in this
// frame as well, so a script sees its own bad call refused rather than
// silently given a walk to the map's corner.
const playerPos = { x: 0, y: 0 };
const playerTags = [];
const posHandlers = [];
let posSeeded = false;

const firePos = () => {
  const at = { x: playerPos.x, y: playerPos.y };
  for (const fn of posHandlers.slice()) {
    try {
      fn(at);
    } catch (err) {
      console.error(err);
    }
  }
};

// onPos is the page telling this frame where its guest stands, from the page's
// own walker. The fields are re-bounded here because the frame does not know the
// page bounded them, and the listeners run only on a change of place: a first
// message is a change from nowhere, which is the seed `getPosition` needs.
function onPos(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'pos') return;
  const x = Number(msg.x);
  const y = Number(msg.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const at = {
    x: Math.max(0, Math.min(PLAYER_POS_MAX, Math.round(x))),
    y: Math.max(0, Math.min(PLAYER_POS_MAX, Math.round(y))),
  };
  const moved = !posSeeded || at.x !== playerPos.x || at.y !== playerPos.y;
  playerPos.x = at.x;
  playerPos.y = at.y;
  if (!moved) return;
  posSeeded = true;
  firePos();
}

// onTags is the page telling this frame which tags this guest carries. The list
// is closed by the page (`admin` from the sealed claim); this frame bounds it
// again and replaces its own copy whole, so a stale tag can not outlive the
// role it named.
function onTags(msg) {
  if (!msg || typeof msg !== 'object' || msg.k !== 'tags') return;
  const list = Array.isArray(msg.d) ? msg.d : [];
  playerTags.length = 0;
  for (const one of list) {
    if (playerTags.length >= PLAYER_TAGS_MAX) break;
    if (typeof one !== 'string') continue;
    const tag = one.slice(0, PLAYER_TAG_MAX);
    if (tag) playerTags.push(tag);
  }
}

// moveTo asks the page to walk this guest to a place. A place that is not a
// finite number is refused here, and the speed is clamped into this tree's walk
// and run: the page clamps both again, because the frame is not the only writer
// on this channel in a page with a bug.
function moveTo(x, y, speed) {
  const px = Number(x);
  const py = Number(y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return;
  // 0 is "the page's own walk", which is what a call with no speed means; a
  // number that is finite and positive is the pixels per second the script
  // asked for, clamped to what this tree walks at.
  const raw = Number(speed);
  const at =
    Number.isFinite(raw) && raw > 0 ? Math.min(Math.max(raw, PLAYER_SPEED_MIN), PLAYER_SPEED_MAX) : 0;
  send({
    k: 'mv',
    x: Math.round(Math.min(Math.max(px, 0), PLAYER_POS_MAX)),
    y: Math.round(Math.min(Math.max(py, 0), PLAYER_POS_MAX)),
    speed: at,
  });
}

// navUrl is this frame's copy of the page's rule (`client/src/bounds.ts` navUrl),
// and it exists for the reason the zone alphabet does: an opaque origin can not
// import the page's module. It answers the canonical form of a link, or an empty
// string for one this tree will not open, and it refuses by match and never by
// repair. A link a script offers is refused here, so a script's own bad call
// reads as its own bad call rather than as a page that opened nothing.
const navUrl = (raw) => {
  if (typeof raw !== 'string') return '';
  if (!raw.length || raw.length > NAV_URL_MAX) return '';
  // A raw space or control character is either a mistake or an attempt to have
  // the parser see a different string from the one this function read. It is
  // read one code unit at a time, the same way the page reads it.
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return '';
  }
  if (!NAV_SCHEMES.test(raw)) return '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (!url.hostname) return '';
  // A credential in a URL is how a link hides its real destination.
  if (url.username || url.password) return '';
  return url.href;
};

// noop is a member this tree does not implement because the UI it names does not
// exist here: there is nothing to disable, so the call that disables it is the
// empty function. It is not a refusal and it does not warn, because a map that
// disables a map editor no guest can open loses nothing by being told yes.
const noop = () => {};

// refusedControl is a member this tree refuses on principle: the devices, the
// screen share and the proximity rule. A camera, a microphone or a screen share
// is a state the guest owns and may flip at any moment, so a page that
// "restores" one on a timer either fights the guest's own toggle or turns a
// microphone back on that someone deliberately muted. A hold that does not
// restore itself is a script that can silence a guest for the rest of the call,
// which is the shape this tree refuses everywhere. The call answers nothing and
// says why in this frame's own console, so an author sees a reason rather than a
// TypeError that reads as a broken bridge.
const refusedControl = (name) => () => {
  console.warn('stanze: WA.controls.' + name + ' is refused; this tree does not let a map take the devices or the talk rule from a guest. See NAV_CONTROLS.md.');
};

// onPositionChange registers a listener for this guest's place. The cap is this
// frame's, so a script that registers in a loop can not grow it.
function onPositionChange(fn) {
  if (typeof fn !== 'function') return;
  if (posHandlers.length >= PLAYER_HANDLERS) return;
  posHandlers.push(fn);
}

// One listener for the one channel: the page is the only window allowed to
// speak to this frame, and the kind of the message decides which table it goes
// to. A kind this frame does not name is dropped.
globalThis.addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.k === 'chat') onChat(msg);
  else if (msg.k === 'event') onEvent(msg);
  else if (msg.k === 'state') onState(msg);
  else if (msg.k === 'pstate') onPState(msg);
  else if (msg.k === 'zone') onZone(msg);
  else if (msg.k === 'pos') onPos(msg);
  else if (msg.k === 'tags') onTags(msg);
  else if (msg.k === 'pick') onPick(msg);
});

// ---------------------------------------------------------------- WA.ui
// The two members of WorkAdventure's UI this tree takes, and the refusal that
// goes with them. Everything here is bounded in this frame and again in the page
// (`client/src/bounds.ts`, `client/src/uiapi.ts`): the page is the end that
// draws, and an opaque origin can not import the page's module, so the numbers
// are written twice and held to each other by ui_bounds_test.go.
//
// A box and a row are ids and words on the wire, never code. The callbacks a map
// hands in stay in this frame, in the two tables below, and a click arrives as
// `pick` with the ids it names: the map's own function runs where the map's code
// already lives and never in the page that draws the box. That is the whole
// reason a popup is safe to take and a third-party iframe is not.

// The id a box or a row is known by. A map names its own when it names one (a
// menu's `key`, a box's `id` option) and that word is matched, never repaired: an
// id outside the alphabet is this frame's refusal, because an id the page would
// read differently from the map's spelling is an id the map cannot close. A map
// that names none gets a counter word this frame makes up, which is the one case
// where a word is invented instead of read.
let uiSeq = 0;
const uiKey = (raw, prefix) => {
  if (raw === undefined || raw === null) {
    uiSeq++;
    return prefix + uiSeq;
  }
  return typeof raw === 'string' && UI_ID.test(raw) ? raw : '';
};

// The boxes and the rows this frame has told the page about, and the callbacks
// that belong to them. Each table is capped so a script in a loop can not grow
// this frame without bound; the page holds its own cap and is the authority on
// how many of each a guest actually sees.
const UI_TABLE_MAX = 32;
const boxCallbacks = new Map();
const rowCallbacks = new Map();

// uiText is this frame's copy of the page's `uiText`: printable, trimmed, cut.
// A control character is dropped rather than drawn, because a message is read in
// the page and a newline or an escape there is at best noise.
const uiText = (raw, max) => {
  if (typeof raw !== 'string' || !raw) return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length <= max; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) continue;
    out += raw[i];
  }
  return out.trim().slice(0, max);
};

// The handle a popup is: WA's `Popup` has one method, and it is a message. The
// same object comes back for the same box, so a map that keeps a handle and a
// callback that is handed one are holding one thing.
const popupHandles = new Map();
const popupHandle = (id) => {
  let handle = popupHandles.get(id);
  if (!handle) {
    handle = {
      id,
      close: () => {
        send({ k: 'unpop', id });
        popupHandles.delete(id);
        boxCallbacks.delete(id);
      },
    };
    popupHandles.set(id, handle);
  }
  return handle;
};

// openPopup is `WA.ui.openPopup(target, message, buttons, options)`. WA's first
// argument names a Tiled rectangle the box is anchored to; this tree does not
// carry object geometry into the client, so the anchor is accepted and ignored
// and the box is placed over the map. `options` is this tree's small extension:
// an `id` to reopen one box in place, and a `link` a guest may follow. The link
// is held to the page's own allowlist below, before it is sent at all, so a
// `javascript:` link is this frame's refusal and not a page's silence.
function openPopup(target, message, buttons, options) {
  const bag = options && typeof options === 'object' ? options : {};
  const id = uiKey(bag.id, 'box-');
  // An id the map named wrongly is a box this frame does not open: the map gets a
  // handle that closes nothing, and its own console is where the mistake is its to
  // see. Silence would be a box the map could never close.
  if (!id) return { id: '', close: () => {} };
  const text = uiText(message, UI_TEXT_MAX);
  if (!text) return popupHandle(id);
  const list = [];
  const calls = [];
  for (const one of Array.isArray(buttons) ? buttons : []) {
    if (list.length >= UI_BUTTONS_MAX) break;
    if (!one || typeof one !== 'object') continue;
    const label = uiText(one.label, UI_LABEL_MAX);
    if (!label) continue;
    const which = typeof one.id === 'string' && UI_ID.test(one.id) ? one.id : 'b' + (list.length + 1);
    list.push({ id: which, label, className: typeof one.className === 'string' ? one.className : '' });
    calls.push({ id: which, fn: typeof one.callback === 'function' ? one.callback : null });
  }
  const link = navUrl(bag.link);
  if (boxCallbacks.size >= UI_TABLE_MAX && !boxCallbacks.has(id)) return popupHandle(id);
  boxCallbacks.set(id, calls);
  send({ k: 'pop', id, text, buttons: list, link });
  return popupHandle(id);
}

// registerMenuCommand is `WA.ui.registerMenuCommand(text, options)`: the row
// exists until the map is unloaded or the handle's `remove()` is called, which
// is what WA promises. `options.iframe` is refused here rather than drawn
// somewhere else: a menu whose body is somebody else's page is the third-party
// frame this tree declined, and the author gets one line naming it.
function registerMenuCommand(text, options) {
  const bag = options && typeof options === 'object' ? options : {};
  const id = uiKey(bag.key, 'row-');
  if (!id) return { id: '', open: () => {}, remove: () => {} };
  const handle = {
    id,
    // WA's `open` shows the menu's own iframe; this tree has no such iframe, so
    // a click the guest makes is the only thing that opens a callback row. It
    // takes nothing and does nothing, which is honest: there is nothing to open.
    open: () => {},
    remove: () => {
      send({ k: 'unmenu', id });
      rowCallbacks.delete(id);
    },
  };
  if (bag.iframe !== undefined) {
    console.warn(
      'stanze: WA.ui.registerMenuCommand with an `iframe` is refused; there is no third-party frame in this tree. See WA_UI_INVENTORY.md.',
    );
    return handle;
  }
  const words = uiText(text, UI_LABEL_MAX);
  if (!words) return handle;
  if (rowCallbacks.size >= UI_TABLE_MAX && !rowCallbacks.has(id)) return handle;
  rowCallbacks.set(id, { fn: typeof bag.callback === 'function' ? bag.callback : null, text: words });
  send({ k: 'menu', id, text: words });
  return handle;
}

// refusedUi is a member this tree declines on principle, published as a no-op
// that says why in the script's own console so an author reads a reason rather
// than a TypeError that looks like a broken bridge.
const refusedUi = (name, why) => () => {
  console.warn('stanze: ' + name + ' is refused; ' + why + ' See WA_UI_INVENTORY.md.');
};

// onPick is one click the guest made, arriving back from the page: the ids the
// page drew, looked up in this frame's own tables. A box button is called with
// the popup handle WA's signature promises; a row callback with the row's words,
// which is what WA passes it. A throw in a map's function is this frame's
// console and never the page's, and it does not stop the page drawing.
function onPick(msg) {
  const id = typeof msg.id === 'string' ? msg.id : '';
  const which = typeof msg.b === 'string' ? msg.b : '';
  if (!id) return;
  if (which) {
    const calls = boxCallbacks.get(id);
    if (!calls) return;
    const one = calls.find((b) => b.id === which);
    if (!one || !one.fn) return;
    try {
      one.fn(popupHandle(id));
    } catch (err) {
      console.error(err);
    }
    return;
  }
  const row = rowCallbacks.get(id);
  if (!row || !row.fn) return;
  try {
    row.fn(row.text);
  } catch (err) {
    console.error(err);
  }
}

// The document a map script gets. Everything here is a message the page checks:
// the frame has no guest, no position and no access to the page it speaks to.
const WA = {
  // Talk in the room. The line is drawn by the page under the name of the map's
  // script, so a script can not speak as a guest. `options` is accepted and
  // ignored: this tree has one room log to say a line in, and a scope it does
  // not implement is not a reason for a script to throw.
  chat: {
    sendChatMessage: (text) => send({ k: 'say', text: clean(text) }),
    onChatMessage,
  },
  // A named figure the map draws. The page owns every position, so this only
  // asks for one avatar at one point and never claims where anyone stands.
  //
  // The id and the name cross as the script wrote them, and the page bounds both
  // (`bounds.ts` npcSlug and npcCleanName, the one rule the draw uses too). This
  // frame could not apply that rule if it wanted to: it is an opaque origin with
  // no module graph of the page's, so a copy here would be the second copy that
  // drifts. Forwarding and letting the page decide is what makes it one rule, and
  // client/tools/npc-test.mjs runs this file against the page to pin it.
  room: {
    addNpc: (id, name, x, y) =>
      send({
        k: 'npc',
        id: String(id ?? ''),
        name: String(name ?? ''),
        x: Number(x),
        y: Number(y),
      }),
    // A boundary of this guest's own walk, the page's to decide: this frame has
    // no position and no map, so it registers a function and nothing more. The
    // key is the zone's id or its display name, exactly as the map spells it;
    // WorkAdventure names zones by their display name, and a map that writes its
    // id in the script works here too, which is the one place this tree is
    // looser than WA.
    onEnterZone: zoneOn('enter'),
    onLeaveZone: zoneOn('leave'),
    // Ask the page to walk this guest onto another map of this room. `load`
    // takes the text WorkAdventure's own call takes (a map beside this one, a
    // page of this site, a full address) and posts it; the page's door decides
    // what it names, and a script may only reach a `part:` map: a room is one
    // refused line and no movement. This frame resolves nothing, so a script can
    // not choose the URL the page walks to.
    load: roomLoad,
    // Repaint cells of the map this guest is standing on. This is the small
    // honest subset of WA's call: one layer, at most ROOM_TILES_MAX whole cells,
    // each a tile id the map can draw. The page paints them on the map it holds
    // and refuses the whole list when one cell is outside it, so a repaint can
    // not write outside the map or allocate more than one bounded array.
    setTiles: roomTiles,
  },
  // A named event every other guest's copy of this script hears. It is a
  // broadcast and not a variable: nothing is stored, so a guest that joins later
  // has missed it, which is what a map that counts with it expects.
  event: {
    emit: (name, data) => {
      if (typeof name !== 'string' || !EVENT_NAME.test(name)) return;
      const text = eventData(data);
      if (!text) return;
      send({ k: 'emit', name, data: text });
    },
    on: (name, fn) => {
      if (typeof name !== 'string' || !EVENT_NAME.test(name)) return;
      if (typeof fn !== 'function') return;
      const list = eventHandlers.get(name);
      if (!list) {
        if (eventHandlers.size >= HANDLERS_MAX) return;
        eventHandlers.set(name, [fn]);
        return;
      }
      if (list.length < 8) list.push(fn);
    },
  },
  // WA.state: the variables every guest running this map shares. A read is the
  // value this frame holds now, a write is stored here and sent as one sealed
  // frame per pair, and a value another guest wrote arrives as `state`. It is a
  // variable and not an event: a guest that joins later is seeded with what the
  // room holds, which is the whole difference from WA.event. A value is one
  // scalar, so a map that stores an object gets nothing back: this tree will not
  // carry a graph a sender chose, and WORLD_CONTRACT says so.
  state: {
    loadVariable: (key) => {
      if (typeof key !== 'string' || !STATE_KEY.test(key)) return undefined;
      return shared.get(key);
    },
    saveVariable: writeShared,
    // The array form of the WA API, in and out, so a ported map that reads a
    // list of keys does not have to be rewritten.
    loadVariables: (keys) => {
      const out = {};
      if (!Array.isArray(keys)) return out;
      for (const key of keys.slice(0, STATE_MAX)) {
        if (typeof key !== 'string' || !STATE_KEY.test(key)) continue;
        if (shared.has(key)) out[key] = shared.get(key);
      }
      return out;
    },
    saveVariables: (bag) => {
      if (!bag || typeof bag !== 'object') return;
      for (const key of Object.keys(bag).slice(0, STATE_MAX)) writeShared(key, bag[key]);
    },
    onVariableChange: (fn) => {
      if (typeof fn !== 'function' || sharedHandlers.length >= STATE_HANDLERS_MAX) return;
      sharedHandlers.push(fn);
    },
  },
  // WA.player.state: this guest's own variables. Nothing is agreed with anyone,
  // so there is no wire, no counter and no tie: the page keeps the table so a
  // reload of the map does not read as a fresh guest.
  //
  // This is also where WorkAdventure's `setProperty`/`getProperty` live, spelled
  // both ways onto the one table. In WA they are one thing under two names - the
  // player's own variables - so a second table here would be two answers to "what
  // did this script write" and a map that mixes the spellings would read
  // undefined. `client/src/playerapi.ts` says the same thing from the page's side.
  player: {
    // Where this guest stands, as the page's own walker last reported it. It is
    // a copy of a `pos` message and never a field a script can write, so a
    // script can not make its own position read as somewhere else.
    getPosition: () => ({ x: playerPos.x, y: playerPos.y }),
    // A listener for a change of place. It runs under WorkAdventure's signature
    // (a position), once per change, and never on a frame where the guest stands
    // still: the page posts `pos` only when the place or the facing changed.
    onPositionChange,
    // Ask the page to walk this guest to a place. A walk, not a teleport: the
    // page walks it through the map's collision at the speed asked for, bounds
    // both, and may refuse it on its own rate, so a script can not put a guest
    // through a wall or across the room in one frame.
    moveTo,
    // This guest's tags, as the page derived them: `admin` is the sealed claim's
    // role and nothing else. Read-only, and a copy, so a script that pushes into
    // the array it was handed changes nothing.
    get tags() {
      return playerTags.slice();
    },
    // The two spellings of one variable table, on this guest's own table.
    setProperty: (key, value) => writePlayer(key, value),
    getProperty: (key) => {
      if (typeof key !== 'string' || !STATE_KEY.test(key)) return undefined;
      return perPlayer.get(key);
    },
    state: {
      loadVariable: (key) => {
        if (typeof key !== 'string' || !STATE_KEY.test(key)) return undefined;
        return perPlayer.get(key);
      },
      saveVariable: writePlayer,
      loadVariables: (keys) => {
        const out = {};
        if (!Array.isArray(keys)) return out;
        for (const key of keys.slice(0, STATE_MAX)) {
          if (typeof key !== 'string' || !STATE_KEY.test(key)) continue;
          if (perPlayer.has(key)) out[key] = perPlayer.get(key);
        }
        return out;
      },
      saveVariables: (bag) => {
        if (!bag || typeof bag !== 'object') return;
        for (const key of Object.keys(bag).slice(0, STATE_MAX)) writePlayer(key, bag[key]);
      },
      onVariableChange: (fn) => {
        if (typeof fn !== 'function' || playerHandlers.length >= STATE_HANDLERS_MAX) return;
        playerHandlers.push(fn);
      },
    },
  },
  // WA.nav: the two ways a map points a guest somewhere. Neither is a fetch and
  // neither leaves this origin on its own.
  //
  // `openTab` offers a link; it does not open one. The page arms it and paints a
  // button, and the tab appears on the click the guest makes, so a map can not
  // pop a window and can not learn that a guest arrived without that guest
  // choosing to go. A scheme outside http and https is refused here, before the
  // page is asked: `javascript:` would run code in the page that opened it,
  // `data:` would carry a document of this script's own making, and `file:` and
  // `blob:` name things only the opener can resolve.
  //
  // `goToRoom` names a map of this room and nothing else. WorkAdventure's own
  // call takes a path, a global address or a relative map URL; this tree's ids
  // are matched against the client's alphabet, and a value that is not one is
  // refused rather than cleaned into one, because a repaired id takes a guest to
  // a map the author did not name. A name the page reads as a room is its
  // refusal, so a script never changes rooms.
  nav: {
    openTab: (url) => {
      const one = navUrl(url);
      if (!one) return;
      send({ k: 'tab', url: one });
    },
    goToRoom: (room) => {
      if (typeof room !== 'string' || !NAV_ROOM.test(room)) return;
      send({ k: 'room', id: room });
    },
    // The members this tree refuses, published as no-ops that say so in the
    // script's own console. A ported map that calls one keeps running, and the
    // author gets a line naming the reason instead of a TypeError that reads as
    // a broken bridge. The iframe members are refused per the decision recorded
    // in NAV_CONTROLS.md: a third-party frame needs `frame-src` widened past
    // 'self' and makes every guest's browser fetch a URL the operator does not
    // control on entering a room.
    openCoWebSite: () => {
      console.warn('stanze: WA.nav.openCoWebSite is refused; there is no third-party frame in this tree. Use WA.nav.openTab for a link a guest may follow.');
    },
    closeCoWebSite: () => {},
    getCoWebSites: () => Promise.resolve([]),
  },
  // WA.controls: the one control this tree implements, and why it is only one.
  //
  // A hold takes this guest's walk keys away for a while. It is a "read this
  // first" pause and not a leash: the page caps the length, caps how many holds a
  // map may take in a call, refuses a hold inside a live one, and ends it from its
  // own clock whether or not the script ever calls restore. A script can not
  // silence a guest, turn a camera back on, or hold the page.
  //
  // The device, screen share and proximity members are published as no-ops with a
  // reason because they are refused: a camera or a microphone is a state the guest
  // owns and may flip at any moment, so a page that "restores" one on a timer
  // either fights the guest or turns on a microphone someone deliberately muted.
  // The members for a UI this tree does not have (map editor, invite button, room
  // list, wheel zoom, right click) are no-ops for the same reason: there is
  // nothing to disable, and a silent no-op is a lie only if it claims to work.
  controls: {
    disablePlayerControls: (ms) => {
      const raw = Number(ms);
      const hold =
        Number.isFinite(raw) && raw > 0
          ? Math.min(Math.max(raw, CONTROLS_HOLD_MS_MIN), CONTROLS_HOLD_MS_MAX)
          : CONTROLS_HOLD_MS_DEFAULT;
      send({ k: 'hold', ms: hold });
    },
    restorePlayerControls: () => send({ k: 'pri' }),
    disableWebcam: refusedControl('disableWebcam'),
    restoreWebcam: refusedControl('restoreWebcam'),
    disableMicrophone: refusedControl('disableMicrophone'),
    restoreMicrophone: refusedControl('restoreMicrophone'),
    turnOffWebcam: refusedControl('turnOffWebcam'),
    turnOffMicrophone: refusedControl('turnOffMicrophone'),
    disablePlayerProximityMeeting: refusedControl('disablePlayerProximityMeeting'),
    restorePlayerProximityMeeting: refusedControl('restorePlayerProximityMeeting'),
    disableScreenSharing: refusedControl('disableScreenSharing'),
    restoreScreenSharing: refusedControl('restoreScreenSharing'),
    disableMapEditor: noop,
    restoreMapEditor: noop,
    disableInviteButton: noop,
    restoreInviteButton: noop,
    disableRoomList: noop,
    restoreRoomList: noop,
    disableWheelZoom: noop,
    restoreWheelZoom: noop,
    disableRightClick: noop,
    restoreRightClick: noop,
  },
  // WA.ui: the two members this tree takes, and the ones it declines in writing.
  //
  // A message box is text and buttons the page builds; a menu row is one row
  // under a slot the page already has. Both are ids and words on the wire and
  // both die with the frame, so a map that uses neither costs a guest nothing and
  // a map that uses them can not draw markup, open a window or cover the room.
  //
  // The iframe members (the modal, the websites) are refused for the reason #145
  // recorded: frame-src is this origin, and a frame of someone else's page makes
  // every guest fetch a URL the operator does not control on entering a room.
  // `displayActionMessage` is refused because the space bar is a walk key here.
  ui: {
    openPopup,
    // WA's `Popup` handle has `close()`; a script that kept the object it was
    // given calls it there, and this closes every box this frame opened, which is
    // the only shape a call with no argument can mean here.
    closePopup: () => {
      for (const id of Array.from(popupHandles.keys())) {
        send({ k: 'unpop', id });
        popupHandles.delete(id);
        boxCallbacks.delete(id);
      }
    },
    registerMenuCommand,
    // A row this page does not hold answers null rather than hanging: a script
    // that awaits it keeps running.
    getMenuCommand: () => Promise.resolve(null),
    displayActionMessage: refusedUi(
      'WA.ui.displayActionMessage',
      'the space bar is a walk key in this tree, and a page that took it for a map callback would be taking a walking key away from the guest.',
    ),
    modal: {
      openModal: refusedUi(
        'WA.ui.modal.openModal',
        'a modal is an iframe of a third-party page, and there is no third-party frame in this tree.',
      ),
      closeModal: () => {},
    },
    website: {
      open: refusedUi(
        'WA.ui.website.open',
        'a UI website is an iframe of a third-party page, and there is no third-party frame in this tree.',
      ),
      close: () => {},
      getAll: () => Promise.resolve([]),
      getById: () => Promise.resolve(null),
    },
    // The members that name a UI this tree does not have at all. They are no-ops
    // and not refusals: there is nothing to disable, and a silent no-op is a lie
    // only if it claims to work.
    actionBar: {
      addButton: noop,
      removeButton: noop,
    },
    banner: {
      openBanner: noop,
      closeBanner: noop,
    },
    playVideo: () => Promise.resolve({ stop: noop }),
  },
};
globalThis.WA = WA;

// scriptUrl is the one file this frame will run: the `src` it was handed,
// resolved against this origin and refused unless it is one of this origin's
// own map scripts under /world/. The page already resolves it that way, but the
// frame is reachable on its own (`/script-host.html?src=https://elsewhere/x.js`
// is a link anyone can hand a guest), and a frame is the one place that would
// run the other page's code with the viewer's own network. The test is a walk
// of the segments, the same one the page applies: a path is under /world/ when
// it starts there, no segment is empty or `..`, and the last is a js file.
function scriptUrl(raw) {
  if (!raw) return '';
  let url;
  try {
    url = new URL(raw, location.origin);
  } catch {
    return '';
  }
  if (url.origin !== location.origin) return '';
  const parts = url.pathname.split('/');
  if (parts[1] !== 'world' || parts.length < 3) return '';
  const file = parts[parts.length - 1];
  for (const one of parts.slice(2)) {
    if (!one || one === '.' || one === '..' || !/^[A-Za-z0-9_.-]+$/.test(one)) return '';
  }
  if (!file.endsWith('.js') && !file.endsWith('.mjs')) return '';
  // The query and the fragment are the page's cache buster and never the file.
  return url.origin + url.pathname;
}

// A script that 404s or throws is a map that draws and says nothing: the page
// is told it failed and keeps walking, because a broken map script is not a
// broken room.
const src = scriptUrl(new URL(location.href).searchParams.get('src') || '');
if (!src) {
  send({ k: 'failed' });
} else {
  try {
    await import(src);
    send({ k: 'ready' });
  } catch {
    send({ k: 'failed' });
  }
}
