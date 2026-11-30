/*
 The page a zone names, in a panel beside the map.

 WorkAdventure lets a map put a web page on an area: `openWebsite` on a zone, and
 a guest who walks in gets the page in a side panel. A map ported from there
 carries documents boards, booking forms and intranet pages that way, so an area
 whose URL nothing reads is a room that lost half its furniture with no word said.

 This module is the page end of that, and it owns four decisions:

 - **Where the page comes from.** Nowhere else's: the panel is a `<dialog>` of
   this origin holding one `<iframe sandbox="allow-same-origin ...">` per open
   zone, and the policy that says so is `main.go` `cspPolicy` (`frame-src 'self'`).
   A third-party URL is not framed here and never will be: see below.
 - **What a URL may be.** `bounds.ts` `navUrl` and nothing else — the same
   allowlist `WA.nav.openTab` crosses by. A URL it refuses is a zone with no
   page, and the refusal is silent on purpose: a map ported from WorkAdventure
   carries `{{{ variable }}}` placeholders this build does not resolve, and a
   console line per such area on every join is noise, not information.
 - **What a guest who will not have it gets.** An iframe of another origin is
   refused twice over by this tree's own headers: `COEP: require-corp` blocks a
   page that sends no CORP header, and even a page that sends one is a silent
   fetch the operator does not control, which is a beacon that says who is in
   the room and when (#12, #145: "DECLINE the iframe, TAKE the link"). So a zone
   whose URL is not this origin's is served as an offer in the panel — the host
   it goes to, and a button the guest presses — which is `WA.nav.openTab`'s
   promise with the panel's chrome. Pressing it opens a tab; it never fires on
   entry, so a map can not pop a window or learn that a guest arrived.
 - **When it closes.** On leaving the zone, on leaving the room, and on the
   guest's own close. A zone enter opens, a zone leave closes, and nothing else
   reaches the panel.

 The state is one map of zone id to page, so a guest standing in two zones that
 both name a page sees both, tab by tab, and a zone they walk back into gets its
 tab back. A map that names no page costs one hidden node and no listener.
*/

import { navUrl, linkHost } from '../state/bounds.js';
import { Zone } from '../worky/zones.js';

// PageTab is one zone's page as the panel holds it: the canonical URL, the host
// a guest reads, whether it is a page this origin serves (and so can be framed),
// and the node holding it.
type PageTab = {
  zone: string;
  url: string;
  host: string;
  // own is true when the URL is this origin's own: only those are framed.
  own: boolean;
  // The frame, made on the first open of a page this origin serves.
  frame: HTMLIFrameElement | null;
  // The tab button in the strip, and the offer row of a page this tree will not
  // frame.
  button: HTMLButtonElement | null;
  offer: HTMLElement | null;
};

// pageStats is what the panel did, in the shape a test reads: the ids of the
// zones whose page is open, the ones whose URL was refused, and the offers a
// guest pressed. It is the observable of `client/tools/sidepanel-test.mjs`.
const pageStats = {
  opened: 0,
  closed: 0,
  refused: 0,
  offers: 0,
  frames: 0,
};

// pages is every open zone page, newest last, in the order a guest walked in.
const pages: PageTab[] = [];
// doc is the seam a page without a document runs through: the panel nodes are
// looked up on every paint, so a module bundled in a headless test (where
// `document` is a stub) still makes every decision it makes in a browser.
function doc(): Document | null {
  return typeof document === 'undefined' ? null : document;
}

// originHere is this page's own origin, or an empty string where there is none
// (a headless bundle). It is read on every open and not kept, because a test
// hands the module a URL of its own origin by construction.
function originHere(): string {
  const d = doc();
  const loc = d && d.location;
  return loc && loc.origin && loc.origin !== 'null' ? String(loc.origin).toLowerCase() : '';
}

// pageOwn answers whether a URL is served by this origin, which is the only
// kind of page `frame-src 'self'` lets this page frame. A URL of another origin
// gets the offer instead; that is a decision about a beacon and not a fallback
// for a missing feature.
function pageOwn(url: string, origin: string = originHere()): boolean {
  if (!url || !origin) return false;
  try {
    return new URL(url).origin.toLowerCase() === origin;
  } catch {
    return false;
  }
}

// pageOpen opens the page one zone names, and answers whether the panel now
// holds it. The URL is read through `navUrl` again even though the loader
// already did: the zone a caller hands in may be one a test or a map script
// built, and a link is checked at the point it would be used, not where it was
// parsed. A zone with no page — or one whose URL is refused here — costs a
// counter and nothing else.
export function pageOpen(zone: Zone | null): boolean {
  const url = navUrl(zone && zone.page);
  if (!zone || !url) {
    if (zone && zone.page) pageStats.refused++;
    return false;
  }
  if (pages.some((one) => one.zone === zone.id)) return true;
  const own = pageOwn(url);
  // The trigger is the map's word: `onaction` is a press the guest makes inside
  // the zone, and this build opens the panel on enter only, so an area that
  // asked for a press keeps its URL and opens nothing by itself. WorkAdventure's
  // default is the enter, which is what a ported map that named no trigger gets.
  if (zone.pageTrigger === 'action') return false;
  pages.push({
    zone: zone.id,
    url,
    host: linkHost(url),
    own,
    frame: null,
    button: null,
    offer: null,
  });
  pageStats.opened++;
  // The world tick calls this on a boundary and paints; a test with no DOM
  // still gets the state, which is what it judges.
  pagePaint();
  return true;
}

// pageClose closes the page of one zone. Leaving the zone is the only caller
// that names one, and the panel's own close names them all; a zone whose page
// is not open is a no-op, so a leave that follows a refused URL costs nothing.
export function pageClose(zoneId: string): boolean {
  const at = pages.findIndex((one) => one.zone === zoneId);
  if (at < 0) return false;
  pages.splice(at, 1);
  pageStats.closed++;
  pagePaint();
  return true;
}

// pageCloseAll empties the panel: a room left, a map reloaded under it, or the
// guest's own close. The frames go with the state, so nothing keeps loading a
// page a guest is no longer standing on.
export function pageCloseAll(): void {
  const had = pages.length;
  pages.length = 0;
  pageStats.closed += had;
  pagePaint();
}

// pageZoneIds is what the panel holds, in the order it was walked into: the
// observable a browser test reads beside `worldStats.zones`.
export function pageZoneIds(): string[] {
  return pages.map((one) => one.zone);
}

// pageUrlOf answers the URL held for one zone, or an empty string: what a test
// reads to prove the allowlist let a URL through in its canonical form.
export function pageUrlOf(zoneId: string): string {
  const one = pages.find((tab) => tab.zone === zoneId);
  return one ? one.url : '';
}

// pagePaint draws the panel from the state. Every node is looked up by id, so a
// page whose markup drops one loses a row and never a decision; a panel with no
// page in it is hidden and takes no room from the map.
function pagePaint(): void {
  const d = doc();
  if (!d || typeof d.getElementById !== 'function') return;
  const box = d.getElementById('world-page');
  if (!box) return;
  const strip = d.getElementById('world-page-tabs');
  const body = d.getElementById('world-page-body');
  box.hidden = pages.length === 0;
  if (strip) strip.hidden = pages.length < 2;
  if (!pages.length) {
    // The frames go with the pages: a closed panel must not keep a document
    // loading. `replaceChildren` is how a node is emptied without markup.
    if (body) body.replaceChildren();
    return;
  }
  if (!body || !strip) return;
  // The newest page is the one in front, the way a browser's tab bar reads.
  const front = pages[pages.length - 1];
  pageTabsInto(d, strip);
  // Every page stays mounted and only the one in front is shown. Taking a frame
  // out of the document and putting it back is a reload in every browser, so a
  // guest who walks from one zone into another and back would lose the page
  // they were reading; `hidden` is a paint and nothing else.
  const nodes: HTMLElement[] = [];
  for (const tab of pages) {
    // A page is one of two things and never both: a frame of this origin, or the
    // offer row of another origin's page.
    const node = tab.own ? tab.frame : tab.offer;
    if (!node) continue;
    node.hidden = tab !== front;
    nodes.push(node);
  }
  for (const child of Array.from(body.children)) {
    if (!nodes.some((node) => node === child)) body.removeChild(child);
  }
  for (const node of nodes) if (node.parentNode !== body) body.appendChild(node);
  for (const tab of pages) {
    const on = tab === front;
    if (tab.button) {
      tab.button.setAttribute('aria-selected', on ? 'true' : 'false');
    }
  }
}

// pageTabsInto gives every page its frame, its button and its offer, then puts
// the buttons in the strip. The strip is rebuilt rather than patched: a few tabs,
// and one append per paint is what a walk between two zones costs.
function pageTabsInto(d: Document, strip: HTMLElement): void {
  for (const tab of pages) {
    if (tab.own && !tab.frame) {
      tab.frame = pageFrame(d, tab.url);
      pageStats.frames++;
    }
    if (!tab.button) tab.button = pageTabButton(d, tab);
    if (!tab.offer) tab.offer = pageOffer(d, tab);
  }
  strip.replaceChildren(...pages.map((tab) => tab.button as HTMLButtonElement));
}

// pageFrame makes the one frame this panel is allowed: a URL of this origin,
// sandboxed to scripts and forms and nothing else. `allow-same-origin` is
// deliberately absent — a page of ours framed with our origin would run with
// this page's storage and keys, and a map author's HTML file is not this page.
// `allow-popups` is absent too, so a framed page can not open a window of its
// own; the offer row is how a guest leaves for another origin.
function pageFrame(d: Document, url: string): HTMLIFrameElement {
  const frame = d.createElement('iframe');
  frame.className = 'world-page-frame';
  frame.setAttribute('sandbox', 'allow-scripts allow-forms');
  // No `referrerpolicy` attribute: the page's own header is `no-referrer`, and a
  // second spelling of the same rule is a second place to drift.
  frame.src = url;
  // The title is what a screen reader reads for the panel: a page has no name
  // of its own that a map may write, so it is the host.
  frame.title = linkHost(url);
  return frame;
}

// pageTabButton is one tab of the strip: the host, and a way out. The strip is
// only drawn when there is more than one page, so a single panel costs no row.
function pageTabButton(d: Document, tab: PageTab): HTMLButtonElement {
  const button = d.createElement('button');
  button.type = 'button';
  button.className = 'world-page-tab';
  button.setAttribute('role', 'tab');
  // textContent and never markup: the host came out of a URL a map wrote.
  button.textContent = tab.host || 'page';
  button.title = tab.url;
  button.addEventListener('click', () => pageFront(tab.zone));
  return button;
}

// pageOffer is the panel's body for a URL this tree will not frame: the host it
// goes to and a button the guest presses. Entering a zone paints it and does
// nothing else, so a map's page is never fetched by walking.
function pageOffer(d: Document, tab: PageTab): HTMLElement {
  const row = d.createElement('div');
  row.className = 'world-page-offer';
  const what = d.createElement('span');
  what.className = 'world-page-what';
  what.textContent = 'this area names a page on another site:';
  const host = d.createElement('span');
  host.className = 'world-page-host';
  host.textContent = tab.host || tab.url;
  const go = d.createElement('button');
  go.type = 'button';
  go.className = 'world-page-go';
  go.textContent = 'open in a new tab';
  go.title = tab.url;
  go.addEventListener('click', () => pageFollow(tab.zone));
  row.append(what, host, go);
  return row;
}

// pageFront brings one tab of the strip in front. It is a view decision and
// nothing else: every page in the panel is already open, and this only says
// which one the body draws.
export function pageFront(zoneId: string): boolean {
  const at = pages.findIndex((one) => one.zone === zoneId);
  if (at < 0) return false;
  const [one] = pages.splice(at, 1);
  pages.push(one);
  pagePaint();
  return true;
}

// pageFollow is the click a guest makes on an offer: the URL `navUrl` already
// answered, in a new tab with the features string `navapi.ts` owns. It is the
// only window this module opens and it takes no URL from a caller — the one it
// opens is the one the panel holds and painted.
function pageFollow(zoneId: string): boolean {
  const tab = pages.find((one) => one.zone === zoneId);
  if (!tab) return false;
  const url = navUrl(tab.url);
  if (!url) return false;
  pageStats.offers++;
  openTab(url);
  return true;
}

// openTab is written out rather than inlined so a headless test can see the
// exact call: `_blank` names the tab and the features string is the same
// `noopener,noreferrer` a map's `openTab` uses, so a followed offer can not
// reach back through `window.opener` or carry this page's address.
function openTab(url: string): void {
  if (typeof window === 'undefined') return;
  const open = (window as unknown as { open?: unknown }).open;
  if (typeof open !== 'function') return;
  try {
    (open as (u: string, t: string, f: string) => unknown).call(
      window,
      url,
      '_blank',
      'noopener,noreferrer',
    );
  } catch {
    // A browser that refuses a popup is the guest's setting and not an error
    // this page reports.
  }
}

// pageWire connects the panel's own close and answers nothing. The frame node
// is in the markup, so a page that never wires it still paints state into a
// panel nobody can dismiss with the mouse: the zones still open and close it.
export function pageWire(): void {
  const d = doc();
  if (!d || typeof d.getElementById !== 'function') return;
  const close = d.getElementById('world-page-close');
  if (close) {
    close.addEventListener('click', () => pageCloseAll());
  }
  pagePaint();
}
