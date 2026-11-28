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
// serialised form over the cap. The page parses it again on the far side.
const eventData = (data) => {
  if (typeof data === 'string') return data.length <= EVENT_MAX ? data : '';
  let text;
  try {
    text = JSON.stringify(data ?? null);
  } catch {
    return '';
  }
  return typeof text === 'string' && text.length <= EVENT_MAX ? text : '';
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
});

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
  player: {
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
};
globalThis.WA = WA;

// A script that 404s or throws is a map that draws and says nothing: the page
// is told it failed and keeps walking, because a broken map script is not a
// broken room.
const src = new URL(location.href).searchParams.get('src') || '';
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
