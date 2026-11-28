/*
 The bounds of the scripting channel, on this side of the frame.

 A map's script runs in an iframe of its own opaque origin and speaks to this
 page through one postMessage channel. Every field that crosses is bounded at
 both ends, because a script is a file a map names and can be wrong, and because
 the guest on the other side of a sealed frame is not this page's code either.

 The frame keeps its own copies of these numbers in `static/script-host.js`:
 that is load-bearing and stays, since an opaque origin can not import this
 module and a second artifact is one more thing to go stale. Everything on the
 page side is here, once. A bound declared in three files is a bound that can
 drift, and the three used to be proved equal by tests that read the TypeScript
 as text, which is a sign the source should not have been repeating itself.

 A bound another module already owns is imported from it rather than copied
 here: the zone id alphabet is the loader's (`zones.ts` ZONE_ID), because a zone
 id names a hash fragment before it names a script handler.
*/

// ---------------------------------------------------------------------- chat
// How many lines a room log keeps, in the box and in this browser's copy of it.
// One number, because a store that keeps more than the box shows would restore
// lines a guest never saw and one that keeps fewer would drop lines the log had.
export const CHAT_MAX = 200;

// The two fields of a chat line: a name as the sealed handshake caps it
// (sealed.ts cleanSealedName) and a line as the input field caps it. The same
// pair a script is handed in `chat`, and the size a script's `say` is held to,
// so nothing reaches a script that the room log would not draw.
export const CHAT_NAME_MAX = 32;
export const CHAT_TEXT_MAX = 500;

// How many lines a script that has not answered yet may miss and still get. A
// frame that never answers keeps the tail of the conversation and nothing else,
// so a broken script can not grow this page's memory. The same queue carries a
// zone boundary that arrives while the script is loading, so the cap is the cap
// on both kinds of news held before `ready`.
export const CHAT_QUEUE_MAX = 20;

// How many rooms' logs one browser keeps: a guest who visits a hundred rooms is
// not owed a hundred logs, and over the cap the least recently written goes.
export const CHAT_ROOMS_MAX = 4;

// -------------------------------------------------------------------- events
// The bound on an event name. It is a slug a map author types and it crosses a
// frame boundary, a sealed frame and back into another frame, so it is short and
// matched, never repaired.
export const EVENT_NAME = /^[a-z0-9._-]{1,32}$/i;

// The bound on one payload, as the length of its serialised form. A script that
// wants to move more than this should move it as a map property or a file; a
// broadcast is a nudge, and the cap is what keeps one scripted map from turning
// every pair's sealed channel into a bulk transport.
export const EVENT_DATA_MAX = 1024;

// EVENTS_PER_SEC is how many events one page forwards in a second, and how many
// it delivers into its own frame. A script is a loop away from flooding every
// pair it holds, and the sealed channel is strict: a queue of stale events costs
// the same counters a chat line does. The receive side is capped as well,
// because the sender of a sealed frame is a guest whose own cap this page can
// not see.
export const EVENTS_PER_SEC = 20;

// What a page keeps of what it handed a script, so a test can read it without
// the page accumulating a walk, a monologue or a broadcast storm.
export const EVENTS_KEPT = 50;
export const SAYS_KEPT = 50;
export const ZONES_KEPT = 20;

// ------------------------------------------------------------------- figures
// NPC_MAX is how many figures a script may put on the map; NPC_ID_MAX and
// NPC_NAME_MAX are the two strings each one carries. The host slugs an id and
// cuts a name to these sizes, and `npcs.ts` does the same on the way to the
// draw: one figure is one record on both sides of the channel.
export const NPC_MAX = 8;
export const NPC_ID_MAX = 24;
export const NPC_NAME_MAX = 24;

// ----------------------------------------------------------------- variables
// The alphabet a WA.state or WA.player.state key is drawn from. It is matched
// and never repaired: a key one hop accepts is a key the next must not drop, so
// two scripts that spell one differently never meet half way.
export const STATE_KEY = /^[A-Za-z0-9_.-]{1,32}$/;

// A value is one scalar: a finite number within this ceiling, a boolean, or a
// string of at most this many characters. A script that wants to move a document
// wants a file, not a variable.
export const STATE_TEXT_MAX = 256;
export const STATE_NUM_MAX = 1e9;

// How many keys one table holds. Past it a new key is refused and an existing one
// still takes writes, so a busy map degrades into a full table and never into an
// unbounded one.
export const KEYS_MAX = 64;

// STATE_LIST_MAX is how many values one `state` message hands the frame at once:
// the seed of a table, and the cap that keeps a busy room from building one
// enormous message. It is the table's size today, and it is written out because a
// message cap and a table cap are two decisions that could part company.
export const STATE_LIST_MAX = 64;

// COUNT_MAX is the ceiling of every counter this page orders by: the per-key
// counter of a shared write, and the room claim and the waiting switch. One
// number in all three, because a value that orders here must not be a value that
// overflows there, and a counter at the ceiling is one nobody may write again.
export const COUNT_MAX = 1e9;

// How many shared writes one page forwards in a second, and how many state
// frames it reads or answers. The answer is the larger because a seed is one
// frame per key and a joiner may be handed a full table, while the write is the
// one a script loop can drive.
export const WRITES_PER_SEC = 10;
export const FRAMES_PER_SEC = 200;

// --------------------------------------------------------------------- zones
// A zone's bounds are not here: the loader owns them (`zones.ts` ZONE_ID,
// ZONE_ID_MAX and ZONE_NAME_MAX), because a zone id names a hash fragment of the
// room before it names a script handler. `scripthost.ts` imports them from there
// rather than writing a third copy, which is what it used to do.
