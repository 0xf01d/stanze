/*
 The page's half of WA.nav and WA.controls: the two members of WorkAdventure's
 scripting API that point a guest somewhere, and the one that takes their walk
 keys away for a moment.

 Four rules, and each one is about a decision a map should not get to make:

 - **A link is offered, never opened.** A script's `openTab` arms one link on the
   page and paints it; the tab opens on the click the guest makes and on nothing
   else. There is no path from `openTab` to `window.open` that does not pass
   through `openArmed`, and `openArmed` is called from one click handler. That is
   what makes a map unable to pop a window, and unable to learn that a guest
   arrived, without that guest choosing to go. It is also why the page can not
   fire it on load: an arm on load paints an invitation and waits.
 - **A link is a scheme and a host.** `navUrl` matches `http`/`https` and refuses
   everything else by match, never by repair: `javascript:` runs code in the page
   that opened it, `data:` carries a document of the script's own making,
   `file:` reads the guest's disk and `blob:` names an object only its maker can
   resolve. A string carrying whitespace or a control character is refused too,
   because the URL parser strips those and what it parsed would not be what was
   checked. What comes back is the canonical form of the URL, so the string that
   was checked is the string that is opened.
 - **A room is an id and nothing else.** `goToRoom` matches `config.ts` `ROOM_RE`
   and never repairs a value into one: a map that names a room by a path, a URL
   or a WorkAdventure `/_/global/...` address gets nothing, because this tree's
   rooms are ids and a repaired id would take a guest to a room the author did
   not name. The move itself is the door's, walked by `roomworld.ts`.
 - **A hold is this page's, capped, and ends on its own.** `disablePlayerControls`
   sets a deadline on this page's walk keys and nothing else. The deadline is
   enforced by every frame the page draws, so the keys come back even if the
   script that asked threw on the next line; a hold inside a live hold is
   refused, so `restorePlayerControls` means restore and a loop can not extend
   one; and a call is allowed `CONTROLS_HOLDS_MAX` holds in total, so a script
   that re-arms on every lapse still hands the guest back their keys. The leave
   button, the menu and the page are not touched: a hold can not trap a guest in
   a room.

 What this module does *not* do is the point of the inventory next to it: the
 camera, the devices, the screen share and the proximity rule are refused, and
 `openCoWebSite` and its iframe are refused. `NAV_CONTROLS.md` says why for each.
*/

import {
  CONTROLS_HOLDS_MAX,
  CONTROLS_HOLDS_PER_SEC,
  CONTROLS_HOLD_MS_DEFAULT,
  CONTROLS_HOLD_MS_MAX,
  CONTROLS_HOLD_MS_MIN,
  navUrl,
  NAV_OFFER_MS,
  NAV_ROOMS_PER_SEC,
  NAV_TABS_PER_SEC,
  linkHost,
} from '../state/bounds.js';
import { ROOM_RE } from '../state/config.js';
import { clamp, rateWindow, type RateCounter } from '../state/util.js';

// NAV_TAB_FEATURES is the features string of every tab this tree opens. Both
// words are the security half of `window.open`: `noopener` keeps the opened page
// from reaching back through `window.opener` and navigating this one, which is
// the reverse-tabnabbing hole, and `noreferrer` keeps this page's address out of
// the request the other site sees. A map can not ask for a different string.
const NAV_TAB_FEATURES = 'noopener,noreferrer';

// One link as the page shows it: where it goes and the host, because a guest
// deciding whether to follow a link is entitled to see both. The url is the
// canonical form `navUrl` answered, never the string the frame sent.
export type NavLink = { url: string; host: string };

// navStats is what the page did with what a script asked: the offers it armed,
// the ones it refused, and the rooms and holds it granted. It is the observable
// a test reads, the way `playerStats` is for a move.
export const navStats = {
  offered: 0,
  refused: 0,
  opened: 0,
  stale: 0,
  rooms: 0,
  holds: 0,
  releases: 0,
};

let tabWindow: RateCounter = { start: 0, count: 0 };
let roomWindow: RateCounter = { start: 0, count: 0 };
let holdWindow: RateCounter = { start: 0, count: 0 };
// The one armed link, or null. It is armed by a script and spent by a click.
let armed: NavLink | null = null;
let armedAt = 0;
// holdsTaken is how many holds this room has spent of CONTROLS_HOLDS_MAX. The
// clock a hold runs on is not here: it is the view's (`world.ts` WorldView), the
// one place a held key is spent, and this module holds the policy and asks it.
// One clock, so a guest's keys and the page's banner can not disagree about when
// the hold ends.
let holdsTaken = 0;
// The page's painter for the offer, bound once by `navBindPaint`.
let paint: ((link: NavLink | null) => void) | null = null;

// navReset drops every window and the armed link. It is called when a room is
// entered or left: a link a map armed belongs to that map, and a guest who has
// walked into another room must not find a button for the last one.
export function navReset() {
  tabWindow = { start: 0, count: 0 };
  roomWindow = { start: 0, count: 0 };
  holdWindow = { start: 0, count: 0 };
  armed = null;
  armedAt = 0;
  holdsTaken = 0;
  navStats.offered = 0;
  navStats.refused = 0;
  navStats.opened = 0;
  navStats.stale = 0;
  navStats.rooms = 0;
  navStats.holds = 0;
  navStats.releases = 0;
  if (paint) paint(null);
}

// navBindPaint hands this module the one place a link is drawn. A page with no
// button binds null and keeps the decisions without the paint: the allowlist,
// the rate and the refusal of a link that was never armed all still hold, and a
// headless test drives exactly that.
export function navBindPaint(fn: ((link: NavLink | null) => void) | null) {
  paint = fn;
  if (paint) paint(armed);
}

// `navUrl` — the one rule a link is held to — is `bounds.ts`'s, not a copy here:
// the host applies it to a `tab` off a frame before this page sees it, and this
// page applies the same function again before it opens a window. Two ends that
// import one rule cannot drift; a copy here and a copy there could, and the one
// that drifted looser would be the one that opened the window.

// navRoom answers the room id a map asked for, or an empty string. It is matched
// against this tree's own alphabet and never repaired: a path, a link or a
// WorkAdventure `/_/global/...` address is not a room id here, and cleaning one
// into an id would send a guest somewhere the author did not name.
function navRoom(raw: unknown): string {
  return typeof raw === 'string' && ROOM_RE.test(raw) ? raw : '';
}

// armTab is `WA.nav.openTab`: it arms one link and paints it. It answers whether
// there is now an offer to read. It never opens anything, and nothing else in
// this tree arms one, so a map can not make a window appear on its own.
export function armTab(raw: unknown, now: number = Date.now()): boolean {
  const url = navUrl(raw);
  if (!url) {
    navStats.refused++;
    return false;
  }
  const gate = rateWindow(tabWindow.start, tabWindow.count, NAV_TABS_PER_SEC, now);
  tabWindow = gate;
  if (!gate.ok) {
    navStats.refused++;
    return false;
  }
  // The newest offer is the one a guest is reading, so an honest script that
  // updates its link does not stack buttons. The rate above is what keeps a loop
  // from strobing the one there is.
  armed = { url, host: linkHost(url) };
  armedAt = now;
  navStats.offered++;
  if (paint) paint(armed);
  return true;
}

// armedNow answers the link waiting for a click, or null: the observable a test
// reads and the state a page paints. It is a copy, so a caller that pushes into
// the object it was handed changes nothing this page opens.
export function armedNow(): NavLink | null {
  return armed ? { ...armed } : null;
}

// openArmed opens the link the guest just chose, and answers whether it did. It
// is the only place this page opens a tab, it takes no url, and it is called
// from the one click handler `navBindPaint` fills: a link this page opens is one
// a guest clicked.
//
// An offer that has sat for longer than NAV_OFFER_MS is spent rather than opened:
// a button a guest finds an hour later is a link the map armed for a room they
// may no longer be in, and the map has moved on.
export function openArmed(now: number = Date.now()): boolean {
  const one = armed;
  armed = null;
  if (paint) paint(null);
  if (!one) {
    navStats.refused++;
    return false;
  }
  if (!one.url || now - armedAt > NAV_OFFER_MS) {
    navStats.stale++;
    return false;
  }
  navStats.opened++;
  openUrl(one.url, NAV_TAB_FEATURES);
  return true;
}

// openUrl is the one call to the browser. It is written out rather than inline so
// a headless test can see the exact pair a map's link becomes: the features
// string is this module's, never a script's, and `_blank` is what names the new
// tab.
function openUrl(url: string, features: string): void {
  if (typeof window === 'undefined') return;
  const open = (window as unknown as { open?: unknown }).open;
  if (typeof open !== 'function') return;
  try {
    (open as (u: string, t: string, f: string) => unknown).call(window, url, '_blank', features);
  } catch {
    // A browser that refuses a popup is the guest's setting and not an error
    // this page reports: the offer is spent either way.
  }
}

// goToRoom is `WA.nav.goToRoom`: it hands a part of this room to the door, which
// moves the guest onto that map. It is never a room move: the socket, the pairs,
// the role claim and the media are the room's, and only a person walking through
// a map door (or the guest's own link) changes them. A text the page's own door
// (`roomworld.ts` `walkToPart`) reads as a room is its counted refusal, one line
// from `proxNote`, and the guest stays where it stands. This module can not tell
// a part from a room and does not guess: it hands the id on, as a door's exitUrl
// is handed on.
//
// The rate is one a second, because the move reloads the map and closes the frame
// that asked; a second move in the same second is a bug in the script and not a
// guest's choice.
//
// `navRoom` (above) holds an id to the room alphabet, and the bridge
// (`static/script-host.js` `NAV_ROOM`) drops `part:<map>` before it gets here,
// so the only text that reaches this function is a bare name. That name is a
// part of this room as far as this module can tell and a room as far as the page
// can: the page's door refuses it, and `room-api-test` drives that refusal.
export function goToRoom(
  enter: (id: string) => void,
  raw: unknown,
  now: number = Date.now(),
): boolean {
  const id = navRoom(raw);
  if (!id) {
    navStats.refused++;
    return false;
  }
  const gate = rateWindow(roomWindow.start, roomWindow.count, NAV_ROOMS_PER_SEC, now);
  roomWindow = gate;
  if (!gate.ok) {
    navStats.refused++;
    return false;
  }
  navStats.rooms++;
  enter(id);
  return true;
}

// holdControls is `WA.controls.disablePlayerControls`: it takes this guest's walk
// keys away until the deadline the view keeps, and answers how many milliseconds
// it granted (0 for a refusal). It owns the policy and the view owns the clock,
// because the view is the one place a held key is spent.
//
// A hold inside a live hold is refused rather than extended, so a script can not
// turn a pause into a leash; past CONTROLS_HOLDS_MAX holds in one room every call
// is refused, so a script that re-arms on every lapse still ends up out of the
// guest's way.
export function holdControls(keys: NavKeyHold, raw: unknown, now: number = Date.now()): number {
  // A hold already on is not this call's to extend. The answer is 0 and the
  // live deadline is left alone.
  if (keys.holdLeft(now) > 0) {
    navStats.refused++;
    return 0;
  }
  if (holdsTaken >= CONTROLS_HOLDS_MAX) {
    navStats.refused++;
    return 0;
  }
  const gate = rateWindow(holdWindow.start, holdWindow.count, CONTROLS_HOLDS_PER_SEC, now);
  holdWindow = gate;
  if (!gate.ok) {
    navStats.refused++;
    return 0;
  }
  // WorkAdventure's call takes no argument at all, so a ported map lands on the
  // default: a pause long enough to read a welcome card. A map that names a
  // number gets it inside the band, and a huge one gets the ceiling rather than
  // the hour it asked for.
  const asked = Number(raw);
  const ms =
    Number.isFinite(asked) && asked > 0
      ? clamp(asked, CONTROLS_HOLD_MS_MIN, CONTROLS_HOLD_MS_MAX)
      : CONTROLS_HOLD_MS_DEFAULT;
  const granted = keys.holdKeys(ms, now);
  if (!granted) {
    // The view refused it, which means its clock says a hold is on and this
    // module's `holdLeft` read before it. One refusal, no double count.
    navStats.refused++;
    return 0;
  }
  holdsTaken++;
  navStats.holds++;
  return granted;
}

// releaseControls is `WA.controls.restorePlayerControls`. It is a courtesy to a
// well-behaved map and not the thing that ends a hold: the deadline does, from
// the view's own clock, even when this is never called.
export function releaseControls(keys: NavKeyHold, now: number = Date.now()): boolean {
  if (!keys.releaseKeys(now)) return false;
  navStats.releases++;
  return true;
}

// NavKeyHold is the view as this module uses it: the three clock calls that hold
// a guest's walk keys and give them back. It is written out rather than imported
// so this module can be bundled and tested on its own, the way `playerapi.ts`
// writes out `PlayerWalker`. The real one is `WorldView` in `world.ts`.
export type NavKeyHold = {
  holdKeys(ms: number, now?: number): number;
  releaseKeys(now?: number): boolean;
  holdLeft(now?: number): number;
};

// navSink is the page's end of `WA.nav` and `WA.controls` exactly as
// `startScript` takes it: one object, so the wiring a browser runs is the wiring
// a headless test runs (`client/tools/nav-api-test.mjs`) instead of a second copy
// of it. `enter` is the door's move and `keys` is the view, both handed in,
// because this module must not import the room flow or the world back into
// itself.
export function navSink(enter: (id: string) => void, keys: () => NavKeyHold | null) {
  return {
    // tab is a link a script asked the guest to follow. It arms the offer and
    // paints it; the tab opens on the guest's click.
    tab(url: string): boolean {
      return armTab(url);
    },
    // room is a part a script asked this guest to walk onto. It is a `part:` move
    // of the room the guest is in and never a room change.
    room(id: string): boolean {
      return goToRoom(enter, id);
    },
    // hold and release are the one control this tree implements. A hold is
    // bounded, capped and self-restoring: the view ends it at its deadline from
    // its own frame loop, so a script that never calls release is not a script
    // that owns the guest. A room with no view yet (a map still loading) answers
    // 0 and holds nothing, because there are no keys to hold.
    hold(ms: number): number {
      const at = keys();
      return at ? holdControls(at, ms) : 0;
    },
    release(): boolean {
      const at = keys();
      return at ? releaseControls(at) : false;
    },
  };
}
