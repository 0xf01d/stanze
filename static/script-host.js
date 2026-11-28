/*
 The bridge a map's script runs through. It is a file rather than an inline
 script because the page's own policy refuses inline code: script-src is 'self'
 with no unsafe-inline and no nonce, and widening that for a script host would
 be widening it for every page of the tree.

 It publishes WA, the members this tree implements and nothing else, and it
 loads whatever the frame was told to run. A member that is not here is a
 TypeError inside this frame, which is this frame's console and never the
 page's.
*/

const send = (msg) => parent.postMessage(msg, '*');
const clean = (text) => String(text ?? '').slice(0, 500);

// The bounds WA.event is held to inside this frame. They match the page's own,
// because a script that stays inside them is never dropped after the trip.
const EVENT_NAME = /^[a-z0-9._-]{1,32}$/i;
const EVENT_MAX = 1024;
const HANDLERS_MAX = 32;

// The handlers this frame holds, one list per event name. A map that registers
// more distinct names than HANDLERS_MAX gets no more registrations rather than
// growing this frame without bound.
const handlers = new Map();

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

// The document a map script gets. Everything here is a message the page checks:
// the frame has no guest, no position and no access to the page it speaks to.
const WA = {
  // Talk in the room. The line is drawn by the page under the name of the map's
  // script, so a script can not speak as a guest.
  chat: {
    sendChatMessage: (text) => send({ k: 'say', text: clean(text) }),
    onChatMessage: () => {},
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
      const list = handlers.get(name);
      if (!list) {
        if (handlers.size >= HANDLERS_MAX) return;
        handlers.set(name, [fn]);
        return;
      }
      if (list.length < 8) list.push(fn);
    },
  },
};
globalThis.WA = WA;

// An event another guest's script broadcast, re-checked here because the page
// parsed it from a sealed frame another page wrote. Nothing but a handler runs,
// and a handler that throws is this frame's console, never the page's.
globalThis.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object' || data.k !== 'event') return;
  if (typeof data.name !== 'string' || !handlers.has(data.name)) return;
  for (const fn of handlers.get(data.name) || []) {
    try {
      fn(data.data);
    } catch {
      /* a handler's own fault, and this frame's */
    }
  }
});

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
