/*
 The page's half of WA.ui: a message box and a row in the menu bar.

 Two members of WorkAdventure's UI are taken here and the rest are refused, and
 the line between them is the one #145 drew for the iframe: this page paints what
 it builds itself, and it never hands a map a document of the map's choosing.

 - **A message box is text and buttons this page makes.** Every value off the
   frame is a string bounded in `bounds.ts` (`uiText`, `uiLabel`, `uiClass`) and
   every node is built with `document.createElement` and `textContent`. There is
   no path from a map's call to `innerHTML`: a map that writes `<b>` in its
   message shows those three characters, which is the whole difference between a
   message and a document. A button of the box carries an id and no code: a click
   leaves this page as one message and the map's own callback runs in the frame
   that registered it, so a map's function never runs here.
 - **One link, and it is the same allowlist.** A box may carry a link, which this
   tree adds (WorkAdventure's popup has none), and it is checked by
   `bounds.ts` `navUrl` — the function `navapi.ts` imports for `WA.nav.openTab`,
   not a second rule written here. What comes back is the canonical `http`/`https`
   URL or an empty string, and the anchor is one the guest clicks: nothing here
   calls `window.open`.
 - **A menu row is a row, not a command in this page.** Same shape one level
   down: the row is a button in a panel this page already has, and its click is a
   message back to the frame.
 - **Both die with the map.** `uiReset` takes every box and every row down and is
   called where the map is closed or left, so a reload that registers its row
   again gets a fresh one and never a duplicate.

 What is refused is refused in `WA_UI_INVENTORY.md`: the modal and the websites
 are third-party frames (the `frame-src` and beacon decision in
 `NAV_CONTROLS.md`), and `displayActionMessage` would take the space bar away
 from the walker, which is the one thing this tree does not let a map do.
*/

import {
  navUrl,
  UI_BUTTONS_MAX,
  UI_PANELS_MAX,
  UI_ROWS_MAX,
  uiClass,
  uiId,
  uiLabel,
  uiText,
} from './bounds.js';

// uiStats is what this page did with what a map asked for: the boxes it drew,
// the boxes it took down, the rows it added and the rows it dropped. It is the
// observable a headless test reads, the way `navStats` is for a link.
export const uiStats = {
  boxes: 0,
  closed: 0,
  rows: 0,
  removed: 0,
  refused: 0,
  picks: 0,
};

// One button of a box, as far as this page trusts it: an id, a label and one of
// the six class words WA names. It never carries code: the callback is the
// frame's, and a click is a message.
export type UiButton = { id: string; label: string; cls: string };

// One box as this page holds it: the node, its id, the words it was built from,
// its buttons and the one link it carries (an empty string for none).
type Box = { id: string; root: HTMLElement; text: string; buttons: UiButton[]; link: string };

// One menu row: the node and the id a map removes it by.
type Row = { id: string; root: HTMLElement; text: string };

// The page's two attachment points and the two ways a click reports itself. A
// page with no document (a headless test) binds null nodes and keeps every
// decision without drawing: the caps, the bounds and the refusals all still
// hold, which is what makes this module testable without a browser.
export type UiHost = {
  boxes: HTMLElement | null;
  rows: HTMLElement | null;
  // pick is a click on a box's button and menu one on a row. Both are handed the
  // id this page was given and not an id read back off a node, so a doctored node
  // names nothing the map did not register. The wiring that fills these is
  // `roomworld.ts`, which posts one message into the frame.
  pick: ((boxId: string, buttonId: string) => void) | null;
  menu: ((rowId: string) => void) | null;
  // changed is called after any node is added or taken down, so the page can
  // hide the slot a row lives in: a map that registers nothing leaves the menu
  // bar and the map exactly as they were.
  changed: (() => void) | null;
};

const EMPTY: UiHost = { boxes: null, rows: null, pick: null, menu: null, changed: null };

let host: UiHost = EMPTY;
let boxes: Box[] = [];
let rows: Row[] = [];

// uiBindHost hands this module the two places a box and a row are drawn, the way
// `navBindPaint` hands `navapi.ts` the one button a link is painted on. A host
// that is bound again is painted from what is already held, so a page that binds
// late does not lose a box a script opened while it loaded.
export function uiBindHost(next: UiHost | null) {
  host = next || EMPTY;
  for (const one of boxes) if (host.boxes) host.boxes.appendChild(one.root);
  for (const one of rows) if (host.rows) host.rows.appendChild(one.root);
  if (host.changed) host.changed();
}

// uiReset drops every box and every row. It is called when a map is closed or
// left: a box a map opened belongs to that map, and a guest who has walked into
// another room must not find a row that calls a script which is gone.
export function uiReset() {
  for (const one of boxes) one.root.remove();
  boxes = [];
  for (const one of rows) one.root.remove();
  rows = [];
  uiStats.boxes = 0;
  uiStats.closed = 0;
  uiStats.rows = 0;
  uiStats.removed = 0;
  uiStats.refused = 0;
  uiStats.picks = 0;
  if (host.changed) host.changed();
}

// uiBoxes answers the boxes this page holds now, as copies: the observable a
// test reads, and a caller that edits one changes nothing drawn.
export function uiBoxes(): { id: string; text: string; buttons: string[]; link: string }[] {
  return boxes.map((one) => ({
    id: one.id,
    text: one.text,
    buttons: one.buttons.map((b) => b.label),
    link: one.link,
  }));
}

// uiRows answers the rows this page holds now, oldest first.
export function uiRows(): { id: string; text: string }[] {
  return rows.map((one) => ({ id: one.id, text: one.text }));
}

// uiBox is `WA.ui.openPopup`: one message box, built here out of text and
// buttons a map named, plus the one link this tree adds. It answers the id it was
// opened under, or an empty string when no box can be drawn (no text, or over
// the cap).
//
// WorkAdventure's first argument is a Tiled rectangle the box is anchored to;
// this tree does not carry object geometry into the client (`World` in
// `world.ts` holds none), so the box is placed over the map and the anchor is
// accepted by the frame and ignored. That is the one place this tree is looser
// than WA, and it is deliberate: a box that refused to open because its
// rectangle was not parsed would be a map that works in WA and shows nothing
// here.
export function uiBox(id: unknown, message: unknown, buttons: unknown, link: unknown): string {
  const key = uiId(id);
  const text = uiText(message);
  if (!key || !text) {
    uiStats.refused++;
    return '';
  }
  // Re-opening an id this page already holds is the same box saying something
  // new, not a second box: a script that keeps its box updated must not spend
  // the cap on its own id. The old node goes and the new one takes its place.
  if (boxes.some((one) => one.id === key)) uiClose(key);
  if (boxes.length >= UI_PANELS_MAX) {
    uiStats.refused++;
    return '';
  }
  const list: UiButton[] = [];
  for (const one of Array.isArray(buttons) ? buttons : []) {
    if (list.length >= UI_BUTTONS_MAX) break;
    if (!one || typeof one !== 'object') continue;
    const bag = one as Record<string, unknown>;
    const label = uiLabel(bag['label']);
    if (!label) continue;
    // A button's id is the map's if it named one, and a number in this box if it
    // did not: the frame needs a word to hand back, and a button with no word
    // would be a button that reports nothing.
    list.push({
      id: uiId(bag['id']) || 'b' + (list.length + 1),
      label,
      cls: uiClass(bag['className']),
    });
  }
  // The one link: the allowlist `navapi.ts` uses for `openTab`, so a `javascript:`
  // or a `data:` URL in a message is dropped here and the box still draws its
  // words. A refused link is not an error and not a console line.
  const url = navUrl(link);
  const root = document.createElement('div');
  root.className = 'ui-box' + (list.length ? ' ui-box-with-buttons' : '');
  root.setAttribute('role', 'dialog');
  root.dataset['id'] = key;
  const body = document.createElement('p');
  body.className = 'ui-box-text';
  body.textContent = text;
  root.append(body);
  if (url) {
    const anchor = document.createElement('a');
    anchor.className = 'ui-box-link';
    anchor.href = url;
    anchor.target = '_blank';
    // Both words are the security half of a new tab: noopener keeps the opened
    // page from reaching back through `window.opener`, noreferrer keeps this
    // page's address out of the request. `NAV_TAB_FEATURES` in `navapi.ts` says
    // the same thing for a tab this page opens itself.
    anchor.rel = 'noopener noreferrer';
    // The host is what a guest judges a link by, so the link says where it goes
    // and never what the map called it.
    anchor.textContent = hostOf(url);
    anchor.title = url;
    root.append(anchor);
  }
  if (list.length) {
    const bar = document.createElement('div');
    bar.className = 'ui-box-buttons';
    for (const one of list) {
      const button = document.createElement('button');
      button.className = 'ui-box-button ui-box-' + one.cls;
      button.type = 'button';
      button.dataset['id'] = one.id;
      button.textContent = one.label;
      // The one click path of a box: the ids this page was given, never a node's
      // dataset read back as a command.
      button.addEventListener('click', () => pickClick(key, one.id));
      bar.append(button);
    }
    root.append(bar);
  }
  boxes.push({ id: key, root, text, buttons: list, link: url });
  uiStats.boxes++;
  if (host.boxes) host.boxes.appendChild(root);
  if (host.changed) host.changed();
  return key;
}

// hostOf is the host a guest reads on a box's link, after the URL has been
// checked: the same word `navapi.ts` paints on a tab's button.
function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

// pickClick is one click on one button, read against the box this page holds. A
// box that has gone, or a button it never had, is dropped here rather than at
// the frame: the page is the end that knows what is drawn.
function pickClick(boxId: string, buttonId: string) {
  const one = boxes.find((b) => b.id === boxId);
  if (!one || !one.buttons.some((b) => b.id === buttonId)) return;
  uiStats.picks++;
  if (host.pick) host.pick(boxId, buttonId);
}

// uiClose is `WA.ui.closePopup`: it answers whether there was a box to close.
export function uiClose(id: unknown): boolean {
  const key = uiId(id);
  if (!key) return false;
  const at = boxes.findIndex((one) => one.id === key);
  if (at < 0) return false;
  const gone = boxes[at];
  boxes = boxes.slice(0, at).concat(boxes.slice(at + 1));
  gone.root.remove();
  uiStats.closed++;
  if (host.changed) host.changed();
  return true;
}

// uiCloseAll takes every box down and answers how many went.
export function uiCloseAll(): number {
  const n = boxes.length;
  for (const one of boxes) one.root.remove();
  boxes = [];
  uiStats.closed += n;
  if (host.changed) host.changed();
  return n;
}

// uiMenu is `WA.ui.registerMenuCommand`: one row under a slot this page already
// has, with the id a map removes it by. It answers the id, or an empty string
// when no row can be added (no text, or over the cap).
export function uiMenu(id: unknown, text: unknown): string {
  const key = uiId(id);
  const words = uiLabel(text);
  if (!key || !words) {
    uiStats.refused++;
    return '';
  }
  // A second registration under one id replaces the first rather than stacking,
  // for the same reason a box re-opens in place.
  if (rows.some((one) => one.id === key)) uiRemove(key);
  if (rows.length >= UI_ROWS_MAX) {
    uiStats.refused++;
    return '';
  }
  // The row is the same three nodes a menu row of this page's own is: a tick
  // gutter, the words, and no form control. It carries `menu-choice`, so the
  // panel's own arrow-key walk finds it.
  const root = document.createElement('button');
  root.className = 'menu-item menu-choice ui-row';
  root.type = 'button';
  root.dataset['id'] = key;
  const tick = document.createElement('span');
  tick.className = 'menu-tick';
  tick.setAttribute('aria-hidden', 'true');
  const wordsNode = document.createElement('span');
  wordsNode.className = 'menu-text';
  wordsNode.textContent = words;
  root.append(tick, wordsNode);
  root.addEventListener('click', () => rowClick(key));
  rows.push({ id: key, root, text: words });
  uiStats.rows++;
  if (host.rows) host.rows.appendChild(root);
  if (host.changed) host.changed();
  return key;
}

// rowClick is one click on one row: a message to the frame, which is the only
// end that holds the map's callback.
function rowClick(id: string) {
  if (!rows.some((one) => one.id === id)) return;
  uiStats.picks++;
  if (host.menu) host.menu(id);
}

// uiRemove is the `remove()` half of the handle WA hands back. It answers
// whether there was a row to remove.
export function uiRemove(id: unknown): boolean {
  const key = uiId(id);
  if (!key) return false;
  const at = rows.findIndex((one) => one.id === key);
  if (at < 0) return false;
  const gone = rows[at];
  rows = rows.slice(0, at).concat(rows.slice(at + 1));
  gone.root.remove();
  uiStats.removed++;
  if (host.changed) host.changed();
  return true;
}

// uiSink is the page's end of `WA.ui` exactly as `startScript` takes it: one
// object, so the wiring a browser runs is the wiring a headless test runs
// (`client/tools/ui-api-test.mjs`) instead of a second copy of it. The two
// members a click needs are not here: a click goes the other way, and
// `uiBindHost` fills `pick` and `menu` with the page's one post into the frame.
export function uiSink() {
  return {
    // popup is one box a script asked for. It is bounded in the host before it
    // arrives and bounded again here, because the page is the end that draws.
    popup(id: string, text: string, buttons: UiButton[], link: string): string {
      return uiBox(id, text, buttons, link);
    },
    // closePopup is `WA.ui.closePopup()`.
    closePopup(id: string): boolean {
      return uiClose(id);
    },
    // menu is one row, and unmenu is the row's `remove()`.
    menu(id: string, text: string): string {
      return uiMenu(id, text);
    },
    unmenu(id: string): boolean {
      return uiRemove(id);
    },
  };
}
