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
const handlers = [];

// onChatMessage registers a listener for the lines other guests say. The page
// calls every one of them, oldest first, with the text and an event naming the
// author; WorkAdventure's own signature, minus the parts this frame has no way
// to know.
function onChatMessage(fn) {
  if (typeof fn !== 'function') return;
  handlers.push(fn);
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
  for (const fn of handlers.slice()) {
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
globalThis.addEventListener('message', (event) => {
  // Only the page that made this frame may speak to it.
  if (event.source !== parent) return;
  onChat(event.data);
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
