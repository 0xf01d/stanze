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

// linkHost reads the host of a URL a guest is about to press, or '' when the
// value is not one. The three places a link is offered — a tab, a side panel and
// a box's button — show the host and never the address, so this one read is
// where a link's destination is named. It never throws: a value that will not
// parse has no host, and the caller draws nothing.
export function linkHost(raw: unknown): string {
  try {
    return new URL(String(raw)).host;
  } catch {
    return '';
  }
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

// stateScalar answers the bounded scalar a variable may carry, or undefined for
// anything this tree will not: an object, an array, a function, NaN, an infinity,
// an over-long string. The scripting bridge and the map's own table both read a
// value through this one rule instead of keeping a copy each.
export function stateScalar(raw: unknown): string | number | boolean | undefined {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && Math.abs(raw) <= STATE_NUM_MAX ? raw : undefined;
  }
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'string') return raw.length <= STATE_TEXT_MAX ? raw : undefined;
  return undefined;
}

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

// --------------------------------------------------- WA.nav and WA.controls
// The bounds of the two members that point a guest somewhere: a link a map
// offers, a room it asks to enter, and a hold it puts on the walk keys. Every
// one is a field off a frame, so every one is bounded here and again in the
// frame's own copy in static/script-host.js, which `nav_bounds_test.go` holds to
// these values.

// NAV_URL_MAX is how long a link a script offers may be. It is the length of a
// URL, not of a document: a map that wants to show a page offers one link to it.
export const NAV_URL_MAX = 2048;

// The two schemes a link may use, and no others. `javascript:` runs code in the
// page that opened it, `data:` carries a document of the script's own making,
// `file:` reads the guest's disk and `blob:` names an object only the maker can
// resolve: all four are refused by match and never repaired, and a relative path
// is refused with them because it names nothing a guest could be shown.
export const NAV_SCHEMES = /^https?:\/\//i;

// navUrl is the one rule a link crosses this tree by, and it lives here for the
// same reason `npcSlug` does: two modules apply it to the same message. The host
// checks a `tab` off a frame before the page sees it, and the page checks the
// same string again before it opens a window, so a link that is legal on one side
// must not be dropped on the other and neither may be looser than it looks.
//
// It answers the canonical form of the URL, or an empty string for anything this
// tree will not open. Every refusal is a match and never a repair: a value that
// is not a string, a string over NAV_URL_MAX, a string carrying whitespace or a
// control character (the URL parser strips those, so what it would keep is not
// what was checked), a scheme outside http and https, a URL with no host, and a
// URL carrying a credential (which is how a link hides its real destination).
export function navUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  if (!raw.length || raw.length > NAV_URL_MAX) return '';
  // A space or a control character is read one code unit at a time rather than
  // by a regexp, because a URL never needs either raw: both belong
  // percent-encoded, and a raw one is either a mistake or an attempt to have the
  // parser see a different string from the one this function read.
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c <= 0x20 || c === 0x7f) return '';
  }
  if (!NAV_SCHEMES.test(raw)) return '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  // The regexp is case-insensitive, so a scheme can survive it in another case;
  // this is the parse's own answer, and it must name one of the two protocols.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  if (!url.hostname) return '';
  if (url.username || url.password) return '';
  // href is the canonical form, so the string a page opens is the string that
  // was checked and not a second reading of it.
  return url.href;
}

// How many offers a page arms in a second. A script that asks in a loop must not
// strobe the one button the guest is meant to read; the newest offer replaces
// the one before it, so the cap costs an honest map nothing.
export const NAV_TABS_PER_SEC = 4;

// How many room moves one page starts in a second. A room move leaves the map
// and closes the frame that asked, so this is a guard against a bug and not
// against a map: one a second is more than an honest script can use.
export const NAV_ROOMS_PER_SEC = 1;

// CONTROLS_HOLD_MS_MAX is the longest a map may hold this guest's walk keys. It
// is a map's "read this first" pause, not a leash: thirty seconds is long enough
// to read a card and short enough that a guest who walks away and comes back
// finds their keys. The page enforces the deadline itself, from its own tick, so
// the hold ends even if the script that asked it has thrown.
export const CONTROLS_HOLD_MS_MAX = 30_000;

// The band a hold's length is clamped into, and the length a map gets when it
// asks for none. WorkAdventure's call takes no argument at all, so a ported map
// lands on the default: a pause long enough to read a welcome card, short enough
// that the guest is walking again before they wonder what broke.
export const CONTROLS_HOLD_MS_MIN = 1_000;
export const CONTROLS_HOLD_MS_DEFAULT = 10_000;

// How long an armed link stays worth opening. A button a guest finds an hour
// later is a link a map armed for a room they may have left, so an offer is
// spent rather than followed: five minutes is one visit to one room's card.
export const NAV_OFFER_MS = 300_000;

// How many holds one map may take in a call, and how many it may start in a
// second. The total is the cap that matters: a script that re-arms the hold the
// moment it lapses would have a guest who can never walk, and twenty holds is
// more than any welcome card needs.
export const CONTROLS_HOLDS_MAX = 20;
export const CONTROLS_HOLDS_PER_SEC = 1;

// --------------------------------------------------------------- WA.ui
// The bounds of the two members that put something on this page for a map: a
// message box and a row in the menu bar. Both are DOM this page builds from
// values off a frame, so every value is bounded here before a node is made, and
// again inside the frame (static/script-host.js) so a script's own bad call
// reads as its own bad call rather than as a page that drew nothing.

// UI_TEXT_MAX is how much text one message box or one menu row may carry. It is
// a message a guest reads, not a document: a map that wants to say more says it
// in the room log through WA.chat.
export const UI_TEXT_MAX = 500;

// UI_LABEL_MAX is how long one button's label or one menu row's words may be.
export const UI_LABEL_MAX = 40;

// UI_BUTTONS_MAX is how many buttons one message box may carry. WA's own
// examples are one or two; four is the widest row a message box can hold before
// it stops being a message.
export const UI_BUTTONS_MAX = 4;

// UI_PANELS_MAX is how many message boxes one map may have open at once, and
// UI_ROWS_MAX how many menu rows. A script that opens one per line of chat is a
// script that covers the map, and a menu bar is a strip: five rows is already
// more than a guest reads.
export const UI_PANELS_MAX = 3;
export const UI_ROWS_MAX = 5;

// UI_ID is the alphabet and length of a menu row's key, the id a map uses to
// name one row for removal and the id a test reads. It is the same alphabet as a
// shared variable's key, so a map that already names variables has a spelling
// for this too.
export const UI_ID = /^[A-Za-z0-9_.-]{1,32}$/;

// ------------------------------------------------------------ WA.room
// The bounds of the two members a script uses to change the room it is standing
// in: `WA.room.load` asks to walk to another room, and `WA.room.setTiles`
// repaints cells of the map. `WA.room.onEnterZone`/`onLeaveZone` are the third
// member and they carry no bound of their own: the zone id and the display name
// are the loader's (`zones.ts`), imported by the host rather than copied, and
// the delivery half of that hook was already there.
//
// Every number here is applied twice, as the rest of this file is: once in the
// frame (`static/script-host.js`, which can not import this module) and once on
// the page. A cell a script names is a number off a frame, so the host refuses a
// request that is not whole cells before the page sees it, and the page refuses
// the whole request when one cell lands outside the map it holds.

// ROOM_TILES_MAX is how many cells one `setTiles` may touch. WorkAdventure's
// call takes a list of cells; this tree's subset is that list, capped, all in
// one message and all or nothing. Thirty-two is four rows of eight: enough to
// paint a door, a sign or a strip of floor, and small enough that the copy a
// page makes of the request is one bounded array.
export const ROOM_TILES_MAX = 32;

// ROOM_GID_MAX is the largest tile id a request may name. Tiled keeps its flip
// flags in the top three bits of a cell (`map.ts` gidOf masks 0x1fffffff), so a
// cell id past this is not a tile at all and is refused rather than masked into
// a different one.
export const ROOM_GID_MAX = 0x1fffffff;

// ROOM_LAYER is the alphabet a layer name is matched against. A layer is named
// by the map's own author in the Tiled file, and the frame sends the name the
// script typed: it is matched, never repaired, so a script that means the
// floor layer has to spell it the way the map does.
export const ROOM_LAYER = /^[A-Za-z0-9 _-]{1,32}$/;

// ROOM_TILES_PER_SEC is how many repaints one page forwards in a second. A
// repaint of thirty-two cells costs a canvas draw each, so a script in a loop
// would be a page that draws nothing else; eight a second is more than a map
// that changes a wall on a timer needs.
export const ROOM_TILES_PER_SEC = 8;

// ROOM_LOADS_PER_SEC is how many room moves one page starts in a second. A move
// leaves the map and closes the frame that asked, which is the same shape as
// `WA.nav.goToRoom` and takes the same rate: one a second is a guard against a
// bug in a script, not against a map.
export const ROOM_LOADS_PER_SEC = 1;

// ROOM_LOAD_MAX is how long a room a script asks to walk to may be, before the
// door's own rule (`roomworld.ts` roomOfExit) reads it. WorkAdventure names a
// door as a map beside this one, as a page of this site, or as a full address,
// so this is the length of a short path and not of a document.
export const ROOM_LOAD_MAX = 256;

// How many of each request a page keeps for a test to read. A script that loads
// a room in a loop or repaints on every frame must not grow this page's memory:
// the record is the newest few and the rest are acted on and forgotten.
export const ROOM_LOADS_KEPT = 20;
export const ROOM_TILES_KEPT = 20;

// One cell a script asked to repaint, and one repaint request: a layer, which is
// the empty string for "the map's own floor", and the cells. The cap on the list
// is the host's and the cells are whole map cells by the time this type exists.
export type RoomCell = { x: number; y: number; gid: number };
export type RoomPaint = { layer: string; cells: RoomCell[] };

// roomLayer answers the layer a repaint names, or an empty string. It is the
// same rule as `uiId`: a name outside the alphabet is not repaired into one,
// because a layer a page guessed at is a layer the map did not name.
export function roomLayer(raw: unknown): string {
  return typeof raw === 'string' && ROOM_LAYER.test(raw) ? raw : '';
}

// roomAsk answers the text a `WA.room.load` call may carry, or an empty string.
// It is a bound and not a normalisation: the id a script names is whatever
// WorkAdventure writes for a door (a map beside this one, a page of this site, a
// full address), so the shape of it is the door's own rule and lives with the
// door (`roomworld.ts` roomOfExit, handed in by the page). What is checked here
// is only that the text is a string of a sane length with no control character:
// those are the fields that would reach a URL parser looking like one string and
// parsing as another, and a string over the cap is a path this tree does not
// have. It refuses and never repairs, like every other rule in this file.
export function roomAsk(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  if (!raw.length || raw.length > ROOM_LOAD_MAX) return '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return '';
  }
  return raw.trim();
}

// roomTiles reads one `setTiles` request into the shape the page acts on, and
// answers null for a request this tree will not carry. It is all or nothing: one
// entry that is not a whole, non-negative cell, one tile id past ROOM_GID_MAX,
// or more than ROOM_TILES_MAX entries refuses the whole list, so a bad entry can
// not leave a map half painted.
//
// Both spellings WorkAdventure accepts are read - `[[x, y, tile], ...]` and
// `[{ x, y, tile }, ...]` - and neither invents a cell: a missing field is
// NaN, which is not a whole number, which is a refusal.
export function roomTiles(raw: unknown, layer: unknown): RoomPaint | null {
  // A layer the script did not name is the map's own floor, which the page
  // resolves; a layer it named must be inside the alphabet or nothing is sent.
  if (layer !== undefined && layer !== null && layer !== '' && !roomLayer(layer)) return null;
  const named = roomLayer(layer);
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length || list.length > ROOM_TILES_MAX) return null;
  const cells: RoomCell[] = [];
  for (const one of list) {
    let x: unknown;
    let y: unknown;
    let gid: unknown;
    if (Array.isArray(one)) {
      x = one[0];
      y = one[1];
      gid = one[2];
    } else if (one && typeof one === 'object') {
      const bag = one as Record<string, unknown>;
      x = bag['x'];
      y = bag['y'];
      gid = bag['tile'] === undefined ? bag['gid'] : bag['tile'];
    } else {
      return null;
    }
    // A field is a number and never a string that would coerce into one: a
    // blank string is `0` to `Number`, so coercing would turn a typo in a cell
    // into a write on the map's corner.
    if (typeof x !== 'number' || typeof y !== 'number' || typeof gid !== 'number') return null;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0) return null;
    if (!Number.isInteger(gid) || gid < 0 || gid > ROOM_GID_MAX) return null;
    cells.push({ x, y, gid });
  }
  return { layer: named, cells };
}

// uiText keeps one message box's text printable and short, or answers an empty
// string for a value that can not be one. A control character is dropped rather
// than drawn: a message a map sends is read in this page, so a newline or an
// escape has no business in it. It is a loop over code units and not a regexp,
// for the same reason `navUrl` is: the page's own lint refuses a control
// character in a pattern, and a loop says what it drops.
export function uiText(raw: unknown, max: number = UI_TEXT_MAX): string {
  if (typeof raw !== 'string' || !raw) return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length <= max; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) continue;
    out += raw[i];
  }
  return out.trim().slice(0, max);
}

// uiLabel is a button's or a menu row's words: a message box label is one short
// line, so it is held to the smaller cap and to the same printer.
export function uiLabel(raw: unknown): string {
  return uiText(raw, UI_LABEL_MAX);
}

// uiId answers the id a menu row or a message box is named by, or an empty
// string. It is matched and never repaired: an id that does not match is a row
// this page will not name, so a map that wants its row back has to spell it the
// way the page reads it.
export function uiId(raw: unknown): string {
  return typeof raw === 'string' && UI_ID.test(raw) ? raw : '';
}

// uiClass answers the one class of a message box's button. WorkAdventure names
// six; this tree paints the same six words on a button of its own, and a word
// outside the set is the ordinary button rather than a style a map invented.
const UI_CLASSES = new Set(['normal', 'primary', 'success', 'warning', 'error', 'disabled']);
export function uiClass(raw: unknown): string {
  return typeof raw === 'string' && UI_CLASSES.has(raw) ? raw : 'normal';
}
