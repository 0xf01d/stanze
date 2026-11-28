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

// The chat listeners this frame holds, in registration order, and the event
// listeners by name. Two tables because a line and an event are two kinds of
// news: every chat listener hears every line, while an event listener hears
// only its own name. A map that registers more distinct event names than
// HANDLERS_MAX gets no more registrations rather than growing this frame
// without bound.
const chatHandlers = [];
const eventHandlers = new Map();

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

// One listener for the one channel: the page is the only window allowed to
// speak to this frame, and the kind of the message decides which table it goes
// to. A kind this frame does not name is dropped.
globalThis.addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.k === 'chat') onChat(msg);
  else if (msg.k === 'event') onEvent(msg);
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
  room: {
    addNpc: (id, name, x, y) =>
      send({
        k: 'npc',
        id: String(id ?? ''),
        name: String(name ?? ''),
        x: Number(x),
        y: Number(y),
      }),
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
