/*
 The paint of a sealed pair: its name, its key state and its sealed code card.

 This tail used to live in gate.ts, which owns the room passphrase and the role
 claim. The paint reads no claim and no passphrase: it reads the pair's own
 fields and the pin list. It sits here so gate.ts keeps the door and this file
 keeps the drawing.
*/

import { up } from '../state/hooks.js';
import { cleanSealedName, verifyEmojis } from '../state/sealed.js';
import {
  forgetPin,
  paintPin,
  pinLabelOf,
  pinPeer,
  pinState,
  renamePin,
  resetDevice,
  updatePinCount,
} from '../state/identity.js';
import { paintName } from '../video/tiles.js';

// sealedSetName paints the decrypted name. The volume is kept under the peer
// key, so a name that arrives late never moves it.
export function sealedSetName(peer, raw) {
  const name = cleanSealedName(raw);
  if (!name || peer.name === name) return;
  peer.name = name;
  if (peer.tile) paintName(peer.tile, name, false);
  if (peer.screenTile) paintName(peer.screenTile, `${name}, screen`, false);
}

// sealedSetE2E paints the key state and the short code on one tile.
export function sealedSetE2E(peer, status) {
  peer.ready = status;
  updatePinCount();
  if (!peer.tile) return;
  peer.tile.dataset.e2e = status;
  paintState(peer);
  paintPin(peer);
}

// refreshCodeCard redraws the sealed card of one host, a tile or a row, while
// its menu is open: the code of a pair can arrive after it opened.
export function refreshCodeCard(host, peer) {
  const menu = up.host.hostMenu(host);
  if (!menu || menu.hidden) return;
  if (menu.classList.contains('row-menu') && menu.dataset.peer !== (host.dataset.peer || ''))
    return;
  let card = menu.querySelector('.sas');
  if (!peer.sas) {
    if (card) card.remove();
    return;
  }
  if (!card) {
    card = document.createElement('div');
    card.className = 'sas';
    menu.appendChild(card);
  }
  card.replaceChildren(...sealedCodePanel(peer));
}

// paintState is the one place a tile says how far the link is. A ready link
// reads unverified, in red, until its fingerprint is pinned; then the words go
// away and the tile carries the guest's label and a green chip.
export function paintState(peer) {
  if (!peer.tile) return;
  const badge = peer.tile.querySelector('.state');
  if (!badge) return;
  const known = peer.ready === 'ready' && pinState(peer) === 'known';
  badge.hidden = known;
  badge.dataset.e2e = known
    ? 'known'
    : peer.ready === 'ready'
      ? 'unverified'
      : peer.ready === 'failed'
        ? 'failed'
        : '';
  badge.textContent = known
    ? ''
    : peer.ready === 'ready'
      ? 'e2e unverified'
      : peer.ready === 'failed'
        ? 'e2e FAILED'
        : peer.ready || '';
}

// sealedCodePanel builds the code card of one guest: a heading, the six OpenMoji
// drawings, the code in groups of four and the identity line. The code proves
// this pair shares one secret now; the fingerprint names who the peer is.
export function sealedCodePanel(peer) {
  const code = peer.sas;
  const head = document.createElement('span');
  head.className = 'sas-head';
  head.textContent = 'sealed code';
  const row = document.createElement('span');
  row.className = 'sas-row';
  for (const [emoji, name, hex] of verifyEmojis(code)) {
    // Each drawing carries its name drawn in the card: the six are easy to mix
    // up, and the card lets the pointer through, so no native title bubble.
    const cell = document.createElement('span');
    cell.className = 'sas-cell';
    const img = document.createElement('img');
    img.className = 'sas-emoji';
    img.src = `/openmoji/${hex}.svg`;
    img.alt = emoji;
    img.title = name;
    const tip = document.createElement('span');
    tip.className = 'sas-tip';
    tip.textContent = name;
    cell.append(img, tip);
    row.appendChild(cell);
  }
  const text = document.createElement('span');
  text.className = 'sas-code';
  text.textContent = String(code || '').replace(/(.{4})(?=.)/g, '$1 ');
  return [head, row, text, sealedIdentityRow(peer)];
}

// sealedIdentityRow is the who of one pair: the pin label and the fingerprint.
function sealedIdentityRow(peer) {
  const row = document.createElement('span');
  row.className = 'id-row';
  const what = pinState(peer);
  const state = document.createElement('span');
  state.className = 'id-state';
  state.dataset['pin'] = what;
  state.textContent =
    what === 'changed' ? 'changed' : what === 'rollback' ? 'old key back' : 'unverified';
  const which = document.createElement('span');
  which.className = 'id-fp';
  which.textContent = peer.fp || 'no fingerprint yet';
  // a pinned pair shows its label as the button: one click renames it
  if (what === 'known') {
    row.append(
      pinButton(pinLabelOf(peer) || 'pinned', () =>
        renamePin(peer, prompt('new name for this device', pinLabelOf(peer)) || ''),
      ),
      // The room's own "forget this key": the other room of the pair is not
      // forgotten, because a pin is one key in one room.
      pinButton('forget', () => forgetPin(peer.fp)),
    );
  } else row.append(state);
  row.append(which);
  if (what === 'new' && peer.fp) {
    row.append(
      pinButton('pin this device', () =>
        pinPeer(peer, prompt('label for this device', peer.name) || ''),
      ),
    );
  } else if (what === 'changed' || what === 'rollback') {
    row.append(pinButton('this device was reset', () => resetDevice(peer, peer.pinLabel)));
  }
  return row;
}

function pinButton(text, onclick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pin-btn';
  button.textContent = text;
  button.addEventListener('click', onclick);
  return button;
}
