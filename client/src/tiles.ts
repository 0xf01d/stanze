/*
 The stage: one tile per peer, the row list, the corner layout, the
 spotlight and the volume slider.
*/

import { $ } from './dom.js';
import { state } from './state.js';
import { load, store } from './prefs.js';
// A dragged box is held to its frame, and the band is the page's `clamp`.
import { clamp } from './util.js';
import { wireAdmit, wireDots } from './host.js';
import { updateButtons } from './audio.js';
import { remoteIdle } from './positions.js';
import { statusChip, statusLive, statusOfId } from './status.js';

// ---------------------------------------------------------------- tiles
// rowOf maps a tile to its row in the member list. Both nodes live as long as
// the tile, so the map is weak.
export const rowOf = new WeakMap();

// paintName keeps the small tag and the large centre label in step: the centre
// label carries the whole name, so a guest without a camera is not a pair of
// letters.
export function paintName(tile, name, local) {
  tile.querySelector('.name').textContent = local ? `${name} (you)` : name;
  tile.querySelector('.avatar').textContent = name || '?';
  tile.setAttribute('aria-label', local ? `${name}, you` : name);
  paintRowName(rowOf.get(tile), name, local);
}

// paintRowName keeps the label of a list row in step with its tile, so a guest
// that names itself once the keys are proven shows it in both places at once.
function paintRowName(row, name, local) {
  if (!row) return;
  row.querySelector('.row-name').textContent = local ? `${name} (you)` : name;
  row.setAttribute('aria-label', local ? `${name}, you` : name);
}

// paintRowPart shows which part of the room a guest stands on, on its row: a word
// and never a place. A guest that walked through a door into another map of this
// same room is still paired, still in this conversation and still on every list
// this page has; the one thing this page can not do is draw it, because its place
// belongs to a map nobody here is standing on. The row is where that is said, so
// the answer to "where did they go" is a word beside their name and not an avatar
// clamped into a wall.
//
// The node is made with the rest of the row and starts hidden, so a room whose
// guests all stand on one map is laid out and painted exactly as it was. An empty
// word hides it again, which is what a guest walking back into this part does.
//
// The last word is remembered per row, the way `paintStatusFor` remembers the
// status of a tile: a part changes when a guest walks through a door, a handful
// of times a session, but the world tick asks every row five times a second. A
// word that did not change is a row that is not touched at all, and `makeRow`
// builds the tag hidden and empty, so the first tick of a room on one map writes
// nothing either.
const partOf = new WeakMap<HTMLElement, string>();

export function paintRowPart(row, part) {
  if (!row) return;
  const word = String(part || '');
  if (partOf.get(row) === word) return;
  partOf.set(row, word);
  const tag = row.querySelector('.row-part');
  if (!tag) return;
  if (tag.textContent !== word) tag.textContent = word;
  tag.hidden = !word;
  tag.title = word ? 'this guest is on another part of the room: ' + word : '';
}

// paintRowDeaf shows the deafened mark on a member row: a deaf member hears and
// sends nothing, so the row is the only place for it.
export function paintRowDeaf(row, deaf) {
  if (!row) return;
  const mark = row.querySelector('.row-deaf');
  if (mark) mark.hidden = !deaf;
}

// paintRowHand shows the raised hand of one member on its row. The queue panel
// carries the order; the row only says that this hand is up.
export function paintRowHand(row, hand) {
  if (!row) return;
  const mark = row.querySelector('.row-hand');
  if (mark) mark.hidden = !hand;
}

// paintStatus writes the two availability marks of one member on its tile and
// on its row: `word` is what the guest declared about itself (busy, away) and
// `idle` is what this page measured. The declared word wins: a busy guest is
// never also drawn as idle, because the two say different things and only one
// of them was chosen. `word` empty and `idle` false leaves both marks hidden,
// which is the shape of a tile from before this file knew about them.
export function paintStatus(tile, word, idle) {
  if (!tile) return;
  const row = rowOf.get(tile);
  // The tile and the row carry the marks under different class names: the tile
  // is a picture at the width of a tag, the row is a line of the rail.
  for (const [host, chipSel, dotSel] of [
    [tile, '.status-word', '.status-idle'],
    [row, '.row-status-word', '.row-status-idle'],
  ]) {
    if (!host) continue;
    const chip = host.querySelector(chipSel);
    if (chip) {
      chip.textContent = word || '';
      chip.hidden = !word;
      if (word) chip.dataset.status = word;
      else delete chip.dataset.status;
    }
    const dot = host.querySelector(dotSel);
    if (dot) dot.hidden = !!word || !idle;
  }
  if (word) tile.dataset.status = word;
  else delete tile.dataset.status;
  if (row) {
    if (word) row.dataset.status = word;
    else delete row.dataset.status;
  }
}

// paintStatusFor is the whole decision of the two availability marks of one
// tile: the word the guest says about itself, and the idle dot this page's clock
// measured. The word is the guest's own — the position byte it picked, or the
// sealed state word with the sender's own idle guess applied — and the decision
// is `statusOf` in `status.ts`, so the tile, the rail row, the presence line and
// the mark on the map read one answer and can not disagree. An empty id is this
// page's own tile and reads the word this page says about itself, guess and all.
// The last word is remembered per tile, so a still room repaints nothing.
const statusOf = new WeakMap<HTMLElement, string>();

export function paintStatusFor(tile, id) {
  if (!tile) return;
  const declared = id ? statusChip(statusOfId(id)) : statusChip(statusLive());
  const idle = declared || !id ? false : remoteIdle(id, performance.now());
  const word = declared || (idle ? 'idle' : '');
  if (statusOf.get(tile) === word) return;
  statusOf.set(tile, word);
  paintStatus(tile, declared, idle);
}

// tileId is the spotlight key of one tile: the peer id, or 'self'. The screen
// tile of a guest carries ':screen', so each picture is its own key.
export function tileId(tile) {
  const id = tile.dataset.peer || (tile.dataset.local ? 'self' : '');
  return id && tile.dataset['screen'] ? id + ':screen' : id;
}

// el builds one element from a tag, its attributes and its children, so no
// markup is parsed from a string. A true attribute is set with no value.
function el(
  tag: string,
  attrs: Record<string, string | number | boolean> = {},
  ...kids: (Node | string)[]
): HTMLElement {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const kid of kids) node.append(kid);
  return node;
}

// the small pickers that a remote guest carries on its tile and on its row
function volRange(): HTMLElement {
  return el('input', {
    class: 'vol-range',
    type: 'range',
    min: 0,
    max: 200,
    step: 5,
    value: 100,
    'aria-label': 'volume of this participant',
  });
}
function lineButton(): HTMLElement[] {
  return [
    el(
      'button',
      { class: 'admit', type: 'button', title: 'let this guest into the room' },
      'let in',
    ),
    el('button', { class: 'dots', type: 'button', 'aria-label': 'member actions' }, '\u22ef'),
  ];
}

// makeTile builds one picture. A screen tile has no row and no volume of its
// own, because the row of the guest already carries both.
export function makeTile(id, name, local = false, screen = false) {
  const tile = document.createElement('div');
  tile.className = 'tile';
  tile.dataset['state'] = 'new';
  if (local && !screen) tile.dataset['local'] = 'yes';
  if (local && screen) tile.dataset['local'] = 'screen';
  if (screen) {
    tile.dataset['screen'] = 'yes';
    tile.classList.add('screenshare');
  }
  const plain = local || screen;
  // The tile is a focus stop: Enter or Space on it enlarges that guest, the
  // same as a click. The controls on it show on hover, on focus and, on a
  // touch screen, after a tap.
  tile.tabIndex = 0;
  tile.setAttribute('role', 'group');
  tile.append(
    el(
      'video',
      local
        ? { autoplay: true, playsinline: true, muted: true }
        : { autoplay: true, playsinline: true },
    ),
    el('div', { class: 'avatar' }),
    el('span', { class: 'ring', 'aria-hidden': 'true' }),
  );
  if (!plain) {
    tile.append(
      el(
        'div',
        { class: 'vol' },
        el('img', { class: 'vol-ico', src: '/openmoji/1F50A.svg', alt: '', width: 16, height: 16 }),
        volRange(),
        el('span', { class: 'vol-num' }, '100%'),
      ),
    );
  }
  tile.append(
    el('button', {
      class: 'zoom',
      type: 'button',
      'aria-pressed': 'false',
      'aria-label': 'enlarge this picture',
      title: 'enlarge',
    }),
    el(
      'div',
      { class: 'tag' },
      el('span', { class: 'name' }),
      // The availability marks sit right after the name, where WorkAdventure
      // draws its dot: the word the guest declared about itself, then the idle
      // dot this page measured. Both start hidden, so a room where nobody sets
      // a status is laid out and painted exactly as before.
      el('span', { class: 'status-word', hidden: true }),
      el('span', {
        class: 'status-idle',
        hidden: true,
        title: 'has not moved for a while',
        'aria-label': 'idle',
      }),
      el('span', { class: 'flags' }),
      el('span', { class: 'state' }),
      ...(plain
        ? []
        : [
            el(
              'span',
              { class: 'route', title: 'the media goes through the relay server' },
              'relay',
            ),
            el('span', { class: 'pin', hidden: true }),
          ]),
    ),
  );
  if (!plain) {
    tile.append(...lineButton());
    tile.append(el('div', { class: 'menu', hidden: true }));
  }
  paintName(tile, name, local && !screen);
  // A remote guest is heard through its own gain node, so the video element
  // only ever carries pictures and stays muted.
  const vid = tile.querySelector('video') as HTMLVideoElement | null;
  if (!local && vid) vid.muted = true;
  if (!plain) wireDots(tile);
  if (!plain) wireAdmit(tile);
  tile.addEventListener('keydown', (event) => {
    if (event.target !== tile || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    const id = tileId(tile);
    if (id) setSpotlight(id);
  });
  $('stage-main').appendChild(tile);
  if (!screen) rowOf.set(tile, makeRow(id, name, local));
  return tile;
}

// makeRow builds the list row of one member: name, the two lamps and the volume
// slider. The row is one line and the slider always open, so a pointer that
// crosses it never moves the stage.
function makeRow(id, name, local = false) {
  const row = document.createElement('div');
  row.className = 'plist-row';
  if (local) row.dataset['local'] = 'yes';
  else row.dataset['peer'] = id;
  row.dataset['state'] = 'new';
  row.dataset['mic'] = 'on';
  row.tabIndex = 0;
  row.setAttribute('role', 'group');
  row.append(
    el('span', { class: 'row-name' }),
    el(
      'span',
      { class: 'row-deaf', hidden: true },
      el('img', {
        src: '/openmoji/1F507.svg',
        alt: 'deafened',
        title: 'deafened',
        width: 16,
        height: 16,
      }),
    ),
    el('span', { class: 'row-hand', hidden: true }, 'hand'),
    // The same two marks as the tile, so a member in the rail carries its
    // status where the rail shows it and the stage can be in the grid.
    el('span', { class: 'row-status-word', hidden: true }),
    // The part of the room this guest stands on, when it is not this page's. It
    // is a word, and it is hidden on a row whose guest is on this map, so a room
    // with one map never shows it.
    el('span', { class: 'row-part', hidden: true }),
    el('span', {
      class: 'row-status-idle',
      hidden: true,
      title: 'has not moved for a while',
      'aria-label': 'idle',
    }),
  );
  if (local) {
    row.append(el('span', { class: 'row-you' }, 'you'));
  } else {
    row.append(volRange(), el('span', { class: 'vol-num' }, '100%'), ...lineButton());
  }
  paintRowName(row, name, local);
  if (!local) {
    wireDots(row);
    wireAdmit(row);
  }
  row.addEventListener('keydown', (event) => {
    if (event.target !== row || (event.key !== 'Enter' && event.key !== ' ')) return;
    event.preventDefault();
    const id = tileId(row);
    if (id) setSpotlight(id);
  });
  $('stage-rail').appendChild(row);
  return row;
}

// ---------------------------------------------------------------- stage layout
let localTile: HTMLDivElement | null = null; // the own preview tile, made once per room
// The tile is made in one place and dropped in another, so the two write it
// through this setter; a plain imported binding cannot be assigned.
export function setLocalTile(tile) {
  localTile = tile;
}

export function ownTile() {
  return localTile && localTile.isConnected ? localTile : null;
}

// stageTiles is every tile in a stable order: the own preview and its screen,
// then the guests in join order, each guest's screen right after its picture.
// The zones follow this order, so a relayout never reshuffles the room.
function stageTiles() {
  const out: HTMLElement[] = [];
  const self = ownTile();
  if (self) out.push(self);
  if (state.screenTile) out.push(state.screenTile);
  for (const peer of state.peers.values()) {
    if (peer.tile) out.push(peer.tile);
    if (peer.screenTile) out.push(peer.screenTile);
  }
  return out;
}

// tileHasPicture answers "does this tile show a moving picture now". A camera
// that is off, a muted track and a stopped track all say no, and that guest
// belongs in the rail. A screen tile needs a decoded frame too: its receiver
// track exists from the negotiation on.
function tileHasPicture(tile) {
  if (!tile || tile.classList.contains('camoff')) return false;
  const video = tile.querySelector('video');
  const stream = video && video.srcObject;
  if (!stream || typeof stream.getVideoTracks !== 'function') return false;
  const live = stream.getVideoTracks().some((track) => track.readyState === 'live' && !track.muted);
  return live && (!tile.dataset['screen'] || video.videoWidth > 0);
}

// spotlightTile is the one tile that holds the large area while the spotlight
// is on. A guest that left takes it away; a screen tile is its own key.
function spotlightTile() {
  if (!state.spotlight) return null;
  if (state.spotlight === 'self') return ownTile();
  const screen = state.spotlight.endsWith(':screen');
  const id = screen ? state.spotlight.slice(0, -7) : state.spotlight;
  if (id === 'self') return document.querySelector('.tile[data-local="screen"]');
  for (const peer of state.peers.values()) {
    if (peer.id !== id) continue;
    return screen ? peer.screenTile : peer.tile;
  }
  return null;
}

// ---------------------------------------------------------------- the small preview
// One small tile: the own picture as a corner preview while "own view small" is
// on. Its place is two letters, the vertical side first and then the horizontal
// one, it is dragged with the pointer, and the place is kept in the browser.
// A two person room is the same code: the preview on, or both pictures side by
// side with the preview off. There is no special case for the two person room.
const CORNERS = ['tl', 'tr', 'bl', 'br'];

export let cornerDropAt = 0; // when a drag ended, so its click is not a zoom

// storedSelfCorner reads the kept place of the own preview, bottom right by
// default, where the preview has always sat.
function storedSelfCorner() {
  const raw = load('selfcorner');
  return CORNERS.includes(raw) ? raw : 'br';
}

function saveSelfCorner(corner) {
  if (!CORNERS.includes(corner)) return;
  store('selfcorner', corner);
}

// pairStage says whether the stage holds exactly the own picture and one guest
// picture: the room where a click on either tile trades the small preview for
// two pictures side by side, and the other way back.
export function pairStage() {
  if (state.spotlight) return false;
  const self = ownTile();
  if (!self || !tileHasPicture(self)) return false;
  const guests = stageTiles().filter(
    (t) => t !== self && !t.dataset['screen'] && tileHasPicture(t),
  );
  return guests.length === 1;
}

// layoutStage picks the tiles that hold the large area and keeps the member
// list in step. A tile keeps its node, so its video keeps its stream. Without a
// spotlight the tiles with a picture, or the voice tiles, take the area; a
// waiting guest stays in the rail, a block of reserved height that scrolls.
export function layoutStage() {
  const main = $('stage-main');
  const rail = $('stage-rail');
  const pipBox = $('self-pip');
  if (!main || !rail) return;
  const spot = spotlightTile();
  if (state.spotlight && !spot) state.spotlight = '';
  const self = ownTile();
  const pip = layoutPip(main, pipBox, self);
  const bigs = layoutTiles(spot, self, pip);
  const alone = bigs.length === 1 ? 'yes' : 'no';
  if (main.dataset['alone'] !== alone) main.dataset['alone'] = alone;
  // The world keeps the frame while it is in front, so the grid stays hidden
  // and a grid that hid on its own never takes the width from the list beside
  // it.
  const world = document.getElementById('world-view');
  const worldOn = !!world && !world.hidden;
  main.hidden = bigs.length === 0 || worldOn;
  // The map is in front: the pictures that would take the large area go to the
  // strip beside it instead of vanishing. The node is moved, not copied, so a
  // guest keeps its stream and its controls across the switch.
  layoutWorldRail(worldOn, bigs);
}

// layoutPip places the own picture: a small preview while the switch is on, the
// stage otherwise. The node is moved, not copied, so the preview keeps the own
// stream and the mirror. It answers whether the preview is on, which is what
// decides where the own tile belongs in the pass below.
function layoutPip(main: HTMLElement, pipBox: HTMLElement | null, self: any): boolean {
  const pip = !!(self && pipBox && state.selfPip);
  if (pipBox) {
    pipBox.hidden = !pip;
    if (pip) pipBox.dataset['corner'] = storedSelfCorner();
  }
  if (self && pip && self.parentElement !== pipBox) pipBox.appendChild(self);
  if (self && !pip && self.parentElement !== main) main.appendChild(self);
  return pip;
}

// layoutTiles decides which tiles the large area holds, and answers them in the
// order of the stage. A tile keeps its node, so its video keeps its stream:
// every branch below hides or shows the tile it already has. Without a spotlight
// the tiles with a picture, or the voice tiles, take the area; a waiting guest
// and a screen tile without a picture stay out of it.
function layoutTiles(spot: HTMLElement | null, self: any, pip: boolean): HTMLElement[] {
  const bigs: HTMLElement[] = [];
  for (const tile of stageTiles()) {
    const inPip = pip && tile === self;
    // A screen tile without a picture has nothing to show: it leaves the stage
    // instead of standing there as a name.
    const voice = state.voiceTiles && !tile.dataset['waiting'] && !tile.dataset['screen'];
    const big = !inPip && (spot ? tile === spot : tileHasPicture(tile) || voice);
    if (big) bigs.push(tile);
    tile.hidden = inPip ? false : !big;
    const on = big && !!spot;
    tile.classList.toggle('spot', on);
    const row = rowOf.get(tile);
    if (row) row.classList.toggle('spot', on);
    const zoom = tile.querySelector('.zoom') as HTMLElement | null;
    if (zoom) {
      zoom.setAttribute('aria-pressed', String(on));
      zoom.setAttribute('aria-label', on ? 'back to the grid' : 'enlarge this picture');
      zoom.title = on ? 'back to the grid' : 'enlarge';
    }
  }
  return bigs;
}

// layoutWorldRail keeps the small strip of pictures at one edge of the map. A
// tile stays a tile: it is only moved, and the rail takes the tiles that hold a
// picture in the stage. A voice tile without a picture, or a waiting guest, has
// nothing to draw over the map, so it stays out. The strip is collapsed and
// empty when the world is off, and the stage gets its tiles back untouched.
function layoutWorldRail(worldOn: boolean, bigs: HTMLElement[]) {
  const rail = document.getElementById('world-rail');
  const main = $('stage-main');
  if (!rail || !main) return;
  const want: HTMLElement[] = [];
  if (worldOn) {
    for (const tile of bigs) {
      // A screen tile and a camera tile both belong in the strip; a voice tile
      // that only happens to be in the stage does not.
      if (tile.dataset['screen'] || tileHasPicture(tile)) want.push(tile);
    }
  }
  const keep = new Set(want);
  // A tile that leaves the strip goes back to the stage, never to nowhere.
  for (const tile of [...rail.children] as HTMLElement[]) {
    if (!keep.has(tile)) main.appendChild(tile);
  }
  for (const tile of want) if (tile.parentElement !== rail) rail.appendChild(tile);
  rail.hidden = want.length === 0;
  const count = String(want.length);
  if (rail.dataset['count'] !== count) rail.dataset['count'] = count;
}

// wirePipDrag lets the small preview follow the pointer and snap to the
// nearest of the four corners. A pointer that stays put does not start a drag,
// so a click on the preview keeps its own meaning: it trades the preview for
// the side by side layout.
export function wirePipDrag() {
  const box = $('self-pip');
  const grid = $('grid');
  if (!box || !grid) return;
  let drag = null as any;
  box.addEventListener('pointerdown', (event) => {
    if (!event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const target = event.target as Element;
    if (target.closest('.vol, .vol-range, .vol-num, .dots, .menu, .sas, .pin, .admit, .zoom'))
      return;
    const rect = box.getBoundingClientRect();
    const frame = grid.getBoundingClientRect();
    if (!frame.width || !frame.height) return;
    drag = {
      id: event.pointerId,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      startX: event.clientX,
      startY: event.clientY,
      w: rect.width,
      h: rect.height,
      frame,
      moved: false,
    };
    try {
      box.setPointerCapture(event.pointerId);
    } catch {
      /* no capture */
    }
  });
  box.addEventListener('pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved) {
      if (Math.abs(event.clientX - drag.startX) < 4 && Math.abs(event.clientY - drag.startY) < 4)
        return;
      drag.moved = true;
      box.classList.add('dragging');
      box.style.width = `${drag.w}px`;
      box.style.height = `${drag.h}px`;
      box.style.right = 'auto';
      box.style.bottom = 'auto';
    }
    const frame = drag.frame;
    const x = clamp(event.clientX - drag.grabX - frame.left, 0, Math.max(0, frame.width - drag.w));
    const y = clamp(event.clientY - drag.grabY - frame.top, 0, Math.max(0, frame.height - drag.h));
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
  });
  const end = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = drag.moved;
    const frame = drag.frame;
    const rect = box.getBoundingClientRect();
    drag = null;
    try {
      box.releasePointerCapture(event.pointerId);
    } catch {
      /* already gone */
    }
    box.classList.remove('dragging');
    box.style.width = '';
    box.style.height = '';
    box.style.left = '';
    box.style.top = '';
    box.style.right = '';
    box.style.bottom = '';
    if (!moved) return;
    // The nearest corner wins: the side of each middle line that holds the
    // centre of the tile.
    const right = rect.left + rect.width / 2 > frame.left + frame.width / 2;
    const bottom = rect.top + rect.height / 2 > frame.top + frame.height / 2;
    const corner = `${bottom ? 'b' : 't'}${right ? 'r' : 'l'}`;
    saveSelfCorner(corner);
    box.dataset['corner'] = corner;
    cornerDropAt = Date.now();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}

// setSpotlight puts one guest alone in the large area, or ends the spotlight
// when that guest already holds it.
export function setSpotlight(id) {
  // The own picture is a preview now, so asking for it puts it back in the
  // grid instead of leaving an empty stage behind.
  if (id === 'self' && state.selfPip) {
    state.selfPip = false;
    store('selfpip', 0);
    updateButtons();
    state.spotlight = '';
    layoutStage();
    return;
  }
  state.spotlight = id && state.spotlight !== id ? id : '';
  for (const open of document.querySelectorAll('.tile.ctl')) open.classList.remove('ctl');
  layoutStage();
}
