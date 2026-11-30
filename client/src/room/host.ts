/*
 The host controls in the call panel.
*/

import { $ } from '../state/dom.js';
import { up } from '../state/hooks.js';
import { state } from '../state/state.js';
import { clamp, isAdmin } from '../state/util.js';
import { applyFlags } from '../state/volume.js';
import { attach } from '../audio/devices.js';
import { setPeerNoise } from '../audio/audio.js';
import { paintHandQueue } from '../ui/flags.js';
import { sendState } from '../ui/flags.js';
import { playSfx } from '../state/sfx.js';
import { handFloor, paintFloor } from '../ui/floor.js';
import { updatePinCount } from '../state/identity.js';
import { banOf, banPeer, unbanPeer } from '../p2p/bans.js';
import { sideOn, sideOpen } from '../ui/whisper.js';
import { asrAnnounce } from '../audio/asr.js';
import {
  admitAllHeld,
  holdsDoor,
  issueClaim,
  sealedAdmit,
  sealedCodePanel,
  sealedKick,
  sealedMute,
} from '../p2p/gate.js';
import { toSealed } from '../state/sealed.js';

// ---------------------------------------------------------------- host control
// hostMenu returns the menu element of one member. A tile holds its own menu,
// a rail row shares one popup on the page, because the scrolling list clips it.
let rowMenuEl = null;

export function hostMenu(host) {
  if (!host) return null;
  if (!host.classList.contains('plist-row')) return host.querySelector('.menu');
  if (!rowMenuEl) {
    rowMenuEl = document.createElement('div');
    rowMenuEl.className = 'menu row-menu';
    rowMenuEl.hidden = true;
    document.body.appendChild(rowMenuEl);
  }
  return rowMenuEl;
}

// wireDots opens the small menu of one member: every guest gets it, an admin
// also gets the host entries. The tile and the row both carry the peer id.
//
// The menus that were already open are closed from `openMenus` and not from a
// document-wide selector: the page holds every menu it opened, so a press on
// the dots costs a walk of that list and not a search of the document. A menu
// that is closed is taken out of the list here. A menu the list does not hold is
// left alone: every menu on this page is made by `hostMenu` and opened here, so
// the list is the whole of them.
export function wireDots(host) {
  const dots = host.querySelector('.dots');
  const menu = hostMenu(host);
  if (!dots || !menu) return;
  dots.addEventListener('click', (event) => {
    event.stopPropagation();
    for (const other of openMenus) {
      if (other === menu) continue;
      other.hidden = true;
      openMenus.delete(other);
    }
    if (!menu.hidden) {
      menu.hidden = true;
      openMenus.delete(menu);
      return;
    }
    menu.replaceChildren();
    menu.dataset.peer = host.dataset.peer || '';
    const peer = state.peers.get(host.dataset.peer);
    const add = (label, run) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.addEventListener('click', () => {
        menu.hidden = true;
        openMenus.delete(menu);
        run();
      });
      menu.appendChild(b);
    };
    if (isAdmin(state.self)) {
      // The floor is the host's to give, and the menu offers it on the one guest
      // the queue answers next: the head of the raised hands, as floor.ts reads
      // it. A grant takes that hand down, so the row is not offered behind it.
      const ahead = handFloor.head();
      if (peer && ahead && ahead === String(peer.id)) {
        add(`give the floor to ${peer.name || 'this guest'}`, () => {
          if (handFloor.grant(state.self, peer.id)) repaintFloor();
        });
      }
      add('give admin', () => {
        const id = host.dataset.peer;
        if (!id || isAdmin(id)) return;
        void issueClaim(state.auth.n + 1, [...state.auth.admins, id]);
      });
      add('mute', () => {
        const peer = state.peers.get(host.dataset.peer);
        if (peer) sealedMute(peer);
      });
      add('remove from room', () => sealedKick(host.dataset.peer));
      // A ban is the removal that outlives the call: the guest is removed now,
      // and this browser keeps the identity so the next knock of the same room
      // is refused. It is its own line and never a side effect of a plain
      // removal, so a guest removed for a wrong passphrase this hour is not
      // banned for a month. The row says what this browser already holds.
      const target = state.peers.get(host.dataset.peer);
      if (target && target.fp && banOf(target.fp)) {
        add('lift the ban on this identity', () => void unbanPeer(target.fp));
      } else if (target && target.fp) {
        add('ban for 30 days', () => {
          void banPeer(target.fp, target.name);
          sealedKick(target.id);
        });
      }
    }
    const noiseOn = !!(peer && peer.inNoise);
    const noiseEngine = peer ? peer.inEngine : '';
    const here = (name) => (noiseOn && noiseEngine === name ? ' (on)' : '');
    // A whisper is opened on one guest from that guest's own menu, because a
    // side conversation needs a name and the menu is where a person names one.
    // The panel keeps the way out.
    if (peer && !sideOn()) add('whisper to this guest', () => sideOpen([peer.id]));
    add('noise cancel: FastEnhancer' + here('fastenhancer'), () => {
      void setPeerNoise(peer, true, 'fastenhancer');
    });
    add('noise cancel: GTCRN' + here('gtcrn'), () => {
      void setPeerNoise(peer, true, 'gtcrn');
    });
    add('noise cancel: off' + (noiseOn ? '' : ' (on)'), () => {
      void setPeerNoise(peer, false);
    });
    // The sealed code is a card in the menu, not a banner over the picture.
    if (peer && peer.sas) {
      const card = document.createElement('div');
      card.className = 'sas';
      card.append(...sealedCodePanel(peer));
      menu.appendChild(card);
    }
    if (menu.classList.contains('row-menu')) {
      // The popup stays under its row and moves up when the screen has no room.
      const r = dots.getBoundingClientRect();
      const width = Math.min(300, window.innerWidth - 16);
      menu.style.left = Math.round(clamp(r.left, 4, window.innerWidth - width - 4)) + 'px';
      const below = r.bottom + 2;
      const height = menu.offsetHeight;
      const top =
        below + height > window.innerHeight - 4
          ? Math.max(4, window.innerHeight - 4 - height)
          : below;
      menu.style.top = Math.round(top) + 'px';
    }
    menu.hidden = false;
    openMenus.add(menu);
  });
}

// wireAdmit connects the let in button of one held member. Any guest inside may
// press it; the admit travels sealed to that guest.
export function wireAdmit(host) {
  const button = host.querySelector('.admit');
  if (!button) return;
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (state.waiting || !host.dataset.peer) return;
    const peer = state.peers.get(host.dataset.peer);
    if (peer) sealedAdmit(peer);
  });
}

// waitingText tells a waiting guest that the room already sees and hears
// whatever device is on, and how to switch it off.
function waitingText() {
  const both = state.mic && state.cam;
  const lead = 'You are in the waiting room. ';
  const mid = both
    ? 'Your camera and your microphone are on, and every member of the meeting can see and hear you right now, before you are let in. '
    : `Your camera is ${state.cam ? 'on' : 'off'} and your microphone is ${state.mic ? 'on' : 'off'}. Every member of the meeting can see and hear whatever is on, before you are let in. `;
  return `${lead}${mid}Use the buttons below to turn them off if you do not want that. You can not see or hear the meeting, or chat, until a member lets you in.`;
}

// paintWaiting draws what depends on the waiting room: the notice, the admin
// switch, the chat lock and the peer count.
export function paintWaiting() {
  document.body.classList.toggle('self-waiting', state.waiting);
  const banner = $('waiting-banner');
  if (banner) {
    banner.hidden = !state.waiting;
    if (state.waiting) banner.textContent = waitingText();
  }
  const sw = $('waiting-room');
  if (sw) sw.checked = state.waitingRoom;
  // A waiting guest has no chat and offers no files: the room is not theirs yet.
  $('chat-text').disabled = state.waiting;
  $('file-btn').disabled = state.waiting;
  $('chat-text').placeholder = state.waiting ? 'chat opens when you are let in' : 'say something';
  for (const peer of state.peers.values()) {
    if (peer.tile) applyFlags(peer.tile, peer.mic, peer.cam, isAdmin(peer.id));
    if (peer.screenTile) applyFlags(peer.screenTile, peer.mic, true, isAdmin(peer.id));
  }
  const self = up.host.ownTile();
  if (self) applyFlags(self, state.mic, state.cam, isAdmin(state.self));
  updateCount();
  repaintFloor();
}

// admitPeer runs when a guest is inside now and hands it the media that was
// held back. The gated path is `applySeat`: one frame off the server's record
// both clears the flag beside the seat and hands over the tracks, so a guest
// the room lets in goes from unreachable to reachable and from dark and silent
// to carried in the same frame. Nothing else calls this with a remote id.
export function admitPeer(id) {
  if (id === state.self) {
    const wasWaiting = state.waiting;
    state.waiting = false;
    // Every existing pair learns that this page is inside, so no member keeps
    // its media back from a page it let in.
    if (wasWaiting) toSealed({ k: 'in' });
    // With the switch off nobody waits; a pair whose admit was lost is let in here.
    if (!state.waitingRoom) admitAllHeld();
    // The held tracks go to every connection that is already built, or the room
    // hears nothing of a guest it has just let in.
    if (state.outStream) {
      for (const peer of state.peers.values()) {
        for (const kind of ['audio', 'video', 'screen']) attach(peer, kind);
      }
    }
    // The flags were held back too; every pair gets them now.
    sendState();
    paintWaiting();
    playSfx('joined');
    return;
  }
  const peer = state.peers.get(id);
  if (!peer) return;
  peer.waiting = false;
  if (peer.fp) state.insideFps.add(peer.fp);
  asrAnnounce(peer);
  if (peer.pc && state.outStream) {
    // A guest that is let in gets whatever it may have: attach answers the
    // proof, the waiting room and the earshot for each kind.
    for (const kind of ['audio', 'video', 'screen']) attach(peer, kind);
  }
  paintWaiting();
}

// openMenus is every menu this file opened and has not closed since. A press of
// Escape, and a press on another guest's dots, walk this list and never the
// document: the menus are the ones `hostMenu` hands out and `wireDots` opens, so
// a document-wide selector run on every keystroke (the walk keys repeat while
// held) and on every open is a search for nodes this page already holds. Every
// close removes its entry, so the list holds the open menus and nothing that has
// been closed. A popup an older build left in the DOM is not on the list; the
// page that made it closed it, and this build never adopts it.
const openMenus = new Set<HTMLElement>();

// closeMenus hides every open host menu. One listener on the page calls it.
export function closeMenus() {
  for (const menu of openMenus) {
    menu.hidden = true;
  }
  openMenus.clear();
}

// repaintFloor derives the queue from the hand bits the page already holds and
// paints it. Every visitor keeps its own hand bit, so the list is rebuilt and
// never appended to: a hand that went down leaves, and the order of the rest is
// the room's, not this repaint's.
function repaintFloor() {
  const rows = [];
  for (const peer of state.peers.values()) {
    if (peer.hand) rows.push({ id: String(peer.id), name: peer.name || '', ts: peer.handTs || 0 });
  }
  if (state.hand)
    rows.push({ id: String(state.self), name: state.name || 'you', ts: state.handTs || 0 });
  handFloor.sync(rows);
  paintHandQueue();
  paintFloor();
}

// markAdmins redraws the host chip on every tile and the page level admin flag,
// and repaints the hand queue.
export function markAdmins() {
  const mine = isAdmin(state.self);
  document.body.classList.toggle('is-admin', mine);
  // The queue's own host check is this page's answer, so the menu row and the
  // panel entry follow the same list that paints the chips.
  handFloor.setHost((id) => isAdmin(id));
  for (const peer of state.peers.values()) {
    applyFlags(peer.tile, peer.mic, peer.cam, isAdmin(peer.id));
    if (peer.screenTile) applyFlags(peer.screenTile, peer.mic, true, isAdmin(peer.id));
  }
  const self = up.host.ownTile();
  applyFlags(self, state.mic, state.cam, mine);
  repaintFloor();
  // The role is half of who sees the present list, and it can arrive after the
  // room has drawn itself: the panel follows the same answer as the chips.
  paintVisitors();
}

export function updateCount() {
  const total = state.peers.size + 1;
  const live = [...state.peers.values()].filter((p) => p.state === 'connected').length + 1;
  const held = [...state.peers.values()].filter((p) => p.waiting).length;
  // The count is beside the title, not the title: a room's name is what a
  // person reads in the tab, and their browser history.
  const count = $('peer-count');
  if (count) {
    count.textContent =
      (total === 1 ? '1 peer' : `${live}/${total} peers`) +
      (held && !state.waiting ? `, ${held} waiting` : '');
  }
  updatePinCount();
  // Membership is the one thing this panel is about, and every path that moves
  // it already lands here: a pair is made, a seat is painted, a peer leaves.
  paintVisitors();
}

// ------------------------------------------------------------- who is here
//
// A host needs one answer that the room's admission record already gives: who
// is in the room *now*. The page holds it and does not have to be told: a pair
// exists for every guest the socket announced, and `peer.waiting` is that
// guest's own seat — set from the server's frame in `gate.ts` `applySeat`, and
// from the knock before the frame arrives. So the panel reads what is here.
//
// What it is not, and this is the whole of the decision (#145, "TAKE, narrowly"):
//
// - **not a log.** A row exists while the guest is inside and goes when it
//   leaves. Nothing is appended to a list that survives the room, there is no
//   count kept over time, no clock and no timestamp, and the panel holds no
//   state of its own beyond the node it draws (#41 is refused: a durable record
//   of attendance has no shape that is not one);
// - **not stored.** Nothing here touches `prefs.ts` or `indexedDB`: the list is
//   derived on every paint from `state`, so a reload starts a new list and a
//   room that ended leaves nothing behind;
// - **not on the wire and not on the server.** No frame carries the roster, and
//   the relay still hands out no peer list: `hub.go` `seatRecord` says why. The
//   list is drawn from pairs this page already has, so a guest this page cannot
//   reach is a guest it does not name — which is the same set it can talk to;
// - **shown to a host.** A page that holds the door (`gate.ts` `holdsDoor`, the
//   server's own answer about who may admit) or the role. A guest with neither
//   already has the room's names beside it and gets no second copy.

export type Visitor = {
  id: string;
  name: string;
  self: boolean;
};

// visitorsHere is the present list and nothing else: every pair that is not
// held outside, plus this page when it is inside itself. A held guest is a
// knock, not a visitor, so it is left out; the host's own admission controls
// already say who is waiting, and the count beside the title carries the number.
//
// A page the room holds names nobody at all, not even itself: it can not see or
// hear the meeting, so it does not describe it either — and the last resort of a
// room nobody is left inside of is exactly that page, holding a door it is
// standing outside of.
export function visitorsHere(): Visitor[] {
  if (!state.self || state.waiting) return [];
  const out: Visitor[] = [];
  for (const peer of state.peers.values()) {
    if (peer.waiting) continue;
    out.push({ id: String(peer.id), name: peer.name || '', self: false });
  }
  out.push({ id: String(state.self), name: state.name || 'you', self: true });
  return out;
}

// The panel is in the markup (`static/index.html`, the head of the side column)
// and is styled by `static/style.css` beside the raised-hands queue, so a page
// that never hosts draws a hidden box and no more. Nothing is built here.
let visitorsDrawn = '';

// paintVisitors draws the present list for a host and empties it for everybody
// else. It writes the node and no other state.
export function paintVisitors() {
  const panel = $('visitors');
  const list = $('visitors-list');
  if (!panel || !list) return;
  // The host's own answer, from the two places it is known: the server's door
  // and the room's role. Nothing here decides either of them.
  const host = isAdmin(state.self) || holdsDoor();
  if (!host) {
    visitorsDrawn = '';
    panel.hidden = true;
    return;
  }
  const rows = visitorsHere();
  // A host that is itself held names nobody, and an empty box is a box that says
  // the room is empty: hide it instead.
  panel.hidden = rows.length === 0;
  const drawn = rows
    .map((row) => row.id + '\u0000' + row.name + (row.self ? '\u0000*' : ''))
    .join('\u001f');
  if (drawn === visitorsDrawn) return;
  visitorsDrawn = drawn;
  list.replaceChildren();
  for (const row of rows) {
    const li = document.createElement('li');
    li.className = 'hq-row visitors-row';
    li.dataset['visitor'] = row.id;
    const name = document.createElement('span');
    name.className = 'hq-name';
    name.textContent = row.self ? `${row.name} (you)` : row.name;
    li.appendChild(name);
    list.appendChild(li);
  }
}
