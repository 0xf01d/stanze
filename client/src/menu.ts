/*
 The drop-down menu bar.
*/

import { ROOM_RE } from './config.js';
import { $ } from './dom.js';
import { state } from './state.js';
import { newRoomID } from './util.js';
import { auditWire } from './audit.js';
import { roomMode } from './roommode.js';

const MENUS = [
  ['menu-settings-btn', 'menu-settings'],
  ['menu-effects-btn', 'menu-effects'],
  ['menu-asr-btn', 'menu-asr'],
  ['menu-devices-btn', 'menu-devices'],
  // The `you` slot ships in the markup and was never in this list, so its panel
  // could not open and the avatar pick inside it could not be reached. It holds
  // the two choices about the guest itself: the sheet and the availability.
  ['menu-you-btn', 'menu-you'],
  // The slot a map's rows live in (WA.ui.registerMenuCommand). It is in the
  // table so its own panel opens, closes and walks with the arrow keys like
  // every other one; the slot is hidden until a map registers a row.
  ['menu-map-btn', 'menu-map'],
];

// fitMenu keeps a drop-down inside the window. A panel hangs from its slot to
// the left, which is right on the left of the bar and wrong on the right: the
// last slot would push its panel past the edge. The panel is slid back by the
// pixels it hangs out, and never past the left edge.
function fitMenu(list) {
  if (!(list instanceof HTMLElement)) return;
  const room = document.documentElement.clientWidth;
  list.style.left = '';
  const box = list.getBoundingClientRect();
  let shift = 0;
  if (box.right > room - 2) shift = room - 2 - box.right;
  if (box.left + shift < 2) shift = 2 - box.left;
  if (shift) list.style.left = Math.round(shift) + 'px';
}

// menuPanels is every bar entry as its button and its panel, skipping the ones
// whose markup is missing: the one walk the bar, its close and its wiring read.
function menuPanels() {
  const out: { btn: HTMLElement; list: HTMLElement }[] = [];
  for (const [btnId, listId] of MENUS) {
    const btn = $(btnId);
    const list = $(listId);
    if (btn && list) out.push({ btn, list });
  }
  return out;
}

// menuSet opens one panel, closes the others, and moves the focus to its first
// row when it opens. A panel keeps its own DOM, so a switch keeps its listener
// and its tick while the panel is closed.
export function menuSet(open, which = null) {
  for (const { btn, list } of menuPanels()) {
    const on = open && (!which || which === list.id);
    const was = !list.hidden;
    list.hidden = !on;
    // A closed panel takes its nested lists with it.
    if (!on) closeSubmenus(list);
    btn.setAttribute('aria-expanded', String(on));
    if (on && !was) {
      paintPicks();
      fitMenu(list);
      const first = list.querySelector(
        'input[type="checkbox"], .menu-choice, .menu-sub',
      ) as HTMLElement | null;
      if (first) first.focus();
    }
  }
}

// menuClose closes every panel and says whether one of them was open, so the
// global Esc handler can leave the rest of the page alone.
export function menuClose() {
  let any = false;
  for (const { list } of menuPanels()) {
    if (!list.hidden) any = true;
  }
  if (any) menuSet(false);
  return any;
}

// closeSubmenus puts every nested list of one panel back to closed.
function closeSubmenus(panel) {
  if (!panel) return;
  for (const sub of Array.from(panel.querySelectorAll('.menu-sub-list'))) {
    if (sub instanceof HTMLElement) sub.hidden = true;
  }
  for (const btn of Array.from(panel.querySelectorAll('.menu-sub')))
    (btn as HTMLElement).setAttribute('aria-expanded', 'false');
}

// wireSubmenus gives every nested row its list: a hover opens it and closes its
// siblings, a click toggles it, the right arrow walks in and the left arrow out.
//
// A hover also closes it again. The list is absolutely placed at left:100%, but
// it is still a DOM child of the wrap, so leaving the wrap for the list is not a
// leave — a pointer that goes from the row onto the list is still inside. What
// the delay covers is the diagonal: moving towards a list that is offset up by
// top:-4px crosses a pixel or two of the panel beside it, and a close with no
// delay would shut the list the person was reaching for. It is short enough that
// moving away from the menu reads as immediate.
const SUB_CLOSE_MS = 160;

export function wireSubmenus() {
  for (const wrap of Array.from(document.querySelectorAll('.menu-subwrap'))) {
    const btn = wrap.querySelector('.menu-sub') as HTMLElement | null;
    const list = wrap.querySelector('.menu-sub-list') as HTMLElement | null;
    if (!btn || !list) continue;
    let closeTimer = 0;
    /** @type {(on: boolean) => void} */
    const openSub = (on) => {
      list.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
      if (!on) return;
      for (const other of Array.from(document.querySelectorAll('.menu-subwrap'))) {
        if (other === wrap) continue;
        const otherList = other.querySelector('.menu-sub-list') as HTMLElement | null;
        const otherBtn = other.querySelector('.menu-sub');
        if (otherList) otherList.hidden = true;
        if (otherBtn) otherBtn.setAttribute('aria-expanded', 'false');
      }
    };
    // A hover that opens and a hover that closes share the one timer, so a
    // pointer crossing a row and coming back does not leave a close queued
    // behind the list it just opened.
    const hover = (on: boolean) => {
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = 0;
      }
      if (on) openSub(true);
      else closeTimer = window.setTimeout(() => openSub(false), SUB_CLOSE_MS);
    };
    wrap.addEventListener('mouseenter', () => hover(true));
    wrap.addEventListener('mouseleave', () => hover(false));
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      openSub(!list.hidden);
    });
    btn.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowRight' && event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      openSub(true);
      const first = list.querySelector('.menu-choice') as HTMLElement | null;
      if (first) first.focus();
    });
    list.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      openSub(false);
      btn.focus();
    });
  }
}

// paintMenuChoice rewrites one submenu list: a button row per choice, ticked on
// the choice in force, with one callback per row. It lives here, beside the
// wiring, because the device pickers and the pickers that used to be comboboxes
// paint the same row: a second copy of this shape is a second place a tick can be
// drawn wrong. The row is the one a menu of the era drew — a gutter, the words,
// and no form control anywhere.
export function paintMenuChoice(list, rows, current, pick) {
  if (!list) return;
  const frag = document.createDocumentFragment();
  for (const row of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'menu-item menu-choice';
    button.setAttribute('aria-pressed', String(row.value === current));
    const tick = document.createElement('span');
    tick.className = 'menu-tick';
    tick.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'menu-text';
    text.textContent = row.label;
    button.append(tick, text);
    button.addEventListener('click', () => pick(row.value));
    frag.appendChild(button);
  }
  list.replaceChildren(frag);
}

// wirePicks turns every panel picker into a submenu of ticked rows: the six
// entries that used to be an inline `<select>` are still a `<select>` in the
// document, hidden, and it stays the one state carrier so every listener written
// for it keeps working untouched. The rows are painted from its options, a click
// writes the value and dispatches the change event a person's pick used to fire,
// and the ticks are painted again when the value moves — a change event for a
// picker a guest pressed, and a repaint on the way into the list for the values
// other modules set without one (the avatar row is written on every map load,
// the transcription languages arrive after the join).
//
// A repaint is skipped when the rows would come out the same. That is not only
// thrift: the repaint runs on the same keydown that opens the list, and the
// open walks the focus into the first row — replacing the rows after that would
// take the focus with them.
const painted = new WeakMap<Element, string>();
// Every painter, so the panel can repaint its lists on the way in: a panel opens
// with a hover, a click or a key, and all three arrive here before the focus
// walks into a row.
const painters: Array<() => void> = [];

// paintPicks repaints every list that has moved. A list another module rebuilt
// without a change event (the transcription languages, which are written after
// the join) is caught here, on the open, and never shown once with the ticks of
// the list it used to hold.
export function paintPicks() {
  for (const paint of painters) paint();
}

export function wirePicks() {
  for (const list of Array.from(document.querySelectorAll('[data-pick]'))) {
    const id = list.getAttribute('data-pick');
    const select = id ? (document.getElementById(id) as HTMLSelectElement | null) : null;
    if (!select) continue;
    const paint = () => {
      const rows = Array.from(select.options).map((one) => ({
        value: one.value,
        label: one.textContent,
      }));
      const mark =
        select.value +
        '\u0000' +
        rows.map((one) => one.value + '\u0001' + one.label).join('\u0002');
      if (painted.get(list) === mark) return;
      painted.set(list, mark);
      paintMenuChoice(list, rows, select.value, (value) => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        paint();
      });
    };
    paint();
    painters.push(paint);
    select.addEventListener('change', () => {
      // A change is a move even when the rows say the same thing, so the ticks
      // are painted from scratch: the mark is dropped instead of compared.
      painted.delete(list);
      paint();
    });
    // A hover or a click opens the nested list and focuses nothing, so a repaint
    // here can not take a focus away; the key that opens it focuses the first
    // row and is covered by the panel's own open, above.
    const wrap = list.closest('.menu-subwrap');
    const btn = wrap && wrap.querySelector('.menu-sub');
    if (btn) {
      btn.addEventListener('mouseenter', paint);
      btn.addEventListener('click', paint);
    }
  }
}

// wireMenuBar gives each entry its behaviour: a click opens its panel and
// closes the others, a click inside the panel keeps it open so several switches
// can be set at once, a click anywhere else or Esc closes it, and the arrow keys
// walk the rows.
export function wireMenuBar() {
  for (const { btn, list } of menuPanels()) {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      menuSet(list.hidden, list.id);
    });
    list.addEventListener('click', (event) => event.stopPropagation());
    list.addEventListener('keydown', (event: KeyboardEvent) => {
      const rows = Array.from(
        list.querySelectorAll('input[type="checkbox"], .menu-choice, .menu-sub'),
      ).filter((el) => !(el as HTMLElement).hidden);
      const at = rows.indexOf(document.activeElement as HTMLElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        menuSet(false);
        btn.focus();
        return;
      }
      if (event.key === 'Tab') {
        menuSet(false);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = rows[(at + step + rows.length) % rows.length] as HTMLElement | undefined;
      if (next) next.focus();
    });
  }
  document.addEventListener('click', (event) => {
    const target = event.target as Element;
    if (target.closest('#menubar')) return;
    // A panel that held the focus hands it back to its own button, or the
    // focus falls to the body and a keyboard guest loses its place.
    const inside = document.activeElement && document.activeElement.closest('.menubar-menu');
    menuSet(false);
    const owner = inside ? inside.closest('.menubar-slot') : null;
    const btn = owner && (owner.querySelector('.menubar-item') as HTMLElement | null);
    if (btn) btn.focus();
  });
}

// suggestRoom fills the field with a room this page makes: the id carries this
// identity's fingerprint, so the room has a root nobody has to hand it later. It
// answers the name too, because the caller is about to join it.
export function suggestRoom() {
  const fp = state.idKey && state.idKey.fp ? state.idKey.fp : '';
  const room = newRoomID(fp);
  // The field keeps a snapshot of the value it held, so one click of the
  // browser's own undo brings back exactly what was typed there.
  const box = $('room');
  box.setRangeText(room, 0, box.value.length, 'select');
  return room;
}

// normalizeRoom turns whatever was pasted into a room name: a full link, a
// #r= fragment, mixed case, or a plain name.
export function normalizeRoom(raw) {
  let text = String(raw || '').trim();
  const hash = text.match(/#r=([^&\s"'<>]+)/);
  if (hash) text = hash[1];
  try {
    text = decodeURIComponent(text);
  } catch {
    /* keep the raw text */
  }
  return text.trim().toLowerCase();
}

// A join link carries the room's kind as a path segment: `#call/<room>` or
// `#world/<room>`. The fragment is where it lives for the same reason the room is
// (`setHash`): a room id in a path would land in an access log, and the single
// page is served at `/` only, so `/call/<room>` by itself is a 404. That spelling
// is still read, so a deploy that serves the page under a path needs no change
// here.
//
// The two words are matched and never repaired, the same rule `roommode.ts`
// applies to the wire: `grid`, `map`, `CALL` and a padded word are not a kind,
// and a link carrying one fixes nothing. The room part must also run to the end
// of the path, so `/world/maps/office.tmj` — a map, not a room — names no room.
const LINK_SEGMENT = /(?:^|#|\/)(world|call)\/([^/?#\s]{0,80})(?=$|[?#])/;

// roomFromLink is the room and the kind a join link names, wherever this page is
// asked for it: the fragment a link carries, the path a server may serve it
// under, and the `#r=` form this page wrote before the kind was in the link.
//
// `mode` is '' when the link fixes no kind — a room named without a segment,
// which is a world and today's behaviour — and one of the two words when it does.
// A segment with no room (`#call/`) still fixes the kind, because that is a
// lobby link asking for a new room of that kind, and `room` is '' for it.
export function roomFromLink(raw = location.href) {
  const text = String(raw || '');
  const at = text.match(LINK_SEGMENT);
  if (at) {
    const id = normalizeRoom(at[2]);
    return { room: ROOM_RE.test(id) ? id : '', mode: at[1] as 'world' | 'call' };
  }
  const hash = text.match(/#r=([^&\s"'<>]+)/);
  const id = normalizeRoom(hash ? hash[1] : '');
  return { room: ROOM_RE.test(id) ? id : '', mode: '' as const };
}

// roomLink is the join link of a room, as the fragment that carries it: the kind
// as a path segment for a call, and the `#r=` form for a world, which is the
// default and the spelling every link written before this had. A link is read off
// the room's own kind and never off a pick, so a link handed to somebody else
// asks for the app the room already has.
export function roomLink(room) {
  const id = String(room || '');
  if (!ROOM_RE.test(id)) return '';
  return roomMode() === 'call' ? '#call/' + encodeURIComponent(id) : '#r=' + encodeURIComponent(id);
}

// setHash keeps the room in the fragment, so it never reaches the server, and
// writes the room's kind into the link with it.
export function setHash(room) {
  const link = room ? roomLink(room) : '';
  history.replaceState(null, '', link || location.pathname);
}

export function wsURL() {
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  return proto + location.host + '/ws';
}

export function send(msg) {
  const raw = JSON.stringify(msg);
  // The audit sees every frame the relay sees, in both directions: the client
  // half of the proof that a name or a chat line never goes clear.
  auditWire('out', raw);
  // Every frame follows the join frame of an open socket; one that meets a
  // closed socket names a peer that the close already dropped.
  if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(raw);
}
