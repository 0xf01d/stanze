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

 A rule a bound is applied by belongs here too, when two modules apply it to
 the same message: `npcSlug` and `npcCleanName` are exported below beside the
 sizes they cut to, because the host that records a figure and the draw that
 places it are two callers of one rule and not two rules. A function here takes
 its argument as `unknown` and returns a string: it reads a field that came off
 a frame, so it may be handed anything.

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

// ------------------------------------------------------------------ the player
// The bounds WA.player is held to, on this side of the frame. Every field a
// script sends about a guest is attacker-controlled: a place it asks the guest
// to walk to, a speed it asks for, a variable it writes, the tags it reads. The
// frame keeps its own copies in static/script-host.js (an opaque origin can not
// import this module), and mapstate_bounds_test.go proves the two agree.
//
// PLAYER_POS_MAX is the ceiling of a place a script may name. It is the same
// 65535 a position frame carries (`positions.ts` POS_MAX_POINT), because a
// place a script asks for and a place this page sends must not disagree about
// what a map pixel is; the page clamps to the map's own size on top of this, so
// a huge number lands on the far corner and never outside it.
export const PLAYER_POS_MAX = 65535;

// A move is a walk, not a teleport: the speed is this tree's pixels per second,
// so the floor is a crawl and the ceiling is this tree's run (keys.ts RUN_SPEED,
// 500). WorkAdventure's own speed unit is not adopted: a map that passes its
// number gets a walk at that many px/s, and the position frames of everyone
// watching agree with the walker that produced them.
export const PLAYER_SPEED_MIN = 1;
export const PLAYER_SPEED_MAX = 500;

// How many moves one page hands its walker in a second. Each accepted move sets
// a goal the walker follows until it arrives, so a script does not need a high
// rate; a loop that re-targets every frame would only make the guest jitter.
export const PLAYER_MOVES_PER_SEC = 4;

// How many moves this page keeps for a test to read. A script that steers a
// guest in a loop must not grow it: the record is the newest few, and the rest
// are walked and forgotten.
export const PLAYER_MOVES_KEPT = 20;

// How many position listeners one frame may register, and how many tags a
// guest's own list may carry. A tag is a short role word this page derived
// itself (`admin` from the sealed claim): the frame never accepts one from a
// script, so these two are sizes and not alphabets a sender could exploit.
export const PLAYER_HANDLERS = 8;
export const PLAYER_TAGS_MAX = 4;
export const PLAYER_TAG_MAX = 16;

// ------------------------------------------------------------------- figures
// NPC_MAX is how many figures a script may put on the map; NPC_ID_MAX and
// NPC_NAME_MAX are the two strings each one carries. The host slugs an id and
// cuts a name to these sizes, and `npcs.ts` does the same on the way to the
// draw: one figure is one record on both sides of the channel.
export const NPC_MAX = 8;
export const NPC_ID_MAX = 24;
export const NPC_NAME_MAX = 24;

// npcSlug is the one id normalisation of this page: lowercase, everything
// outside `[a-z0-9-]` collapsed to one dash, the dashes at either end dropped so
// two spellings of one name do not become two keys, and cut to the host's size.
// The host records a request under it and the draw derives its key from it, so
// it is written once here and imported by both rather than copied into each.
//
// The rule is idempotent by construction: the trailing dash a cut can expose is
// dropped again before the answer is returned. Without that a slug run on a
// slug (`npcs.ts` reading back what `scripthost.ts` recorded) is one character
// shorter, and two figures the host kept apart meet in the draw.
export function npcSlug(raw: unknown): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, NPC_ID_MAX)
    .replace(/-+$/, '');
}

// npcCleanName cleans a script-supplied name: control characters out, trimmed,
// cut to the host's size, and the id when nothing readable is left. The second
// trim is not decoration: a cut can land on a space, and a name the host kept
// one character longer than the draw would is a name that changes between the
// record and the figure. Both sides call this, so there is nothing to agree on.
//
// A name is text. The frame sends `String(...)` and the host records a string,
// so the only non-string a caller can hold is a record that did not come from
// the host, and that gets the fallback rather than a coerced `[object Object]`.
export function npcCleanName(raw: unknown, fallback: string): string {
  if (raw !== undefined && raw !== null && typeof raw !== 'string') return fallback;
  const clean = String(raw ?? '')
    .replace(/[\p{C}]/gu, '')
    .trim()
    .slice(0, NPC_NAME_MAX)
    .trim();
  return clean || fallback;
}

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
