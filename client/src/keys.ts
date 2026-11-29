/*
 The keys of the walk: the binding this page stores, the four directions it
 names and the arrow that is never rebound, the speed of a step and the run that
 multiplies it, and the two input rules a keystroke passes before it walks - a
 field with focus keeps its own keys, and the touch pad of a screen without a
 hover holds the arrows a finger presses.

 It knows nothing about a map: no tileset, no collision grid, no camera and no
 canvas context. `world.ts` asks this module what a held key means and how fast
 a step goes, so a binding can be read, rebound, formatted and tested on its
 own. The one import is the stored preference, which is where a binding lives
 between loads; the touch pad is the only DOM here, and it is handed the element
 it sits beside rather than finding one.
*/

import { load, store } from './prefs.js';

// ---------------------------------------------------------------- the speeds
export const WALK_SPEED = 200;
// The run is WorkAdventure's ratio and nothing else (docs/WA_PORT_NOTES.md §0
// row 4): a held modifier multiplies the walk, one number, so a guest that runs
// is exactly 2.5 times the guest that walks and the frame rate follows it.
export const RUN_MULTIPLIER = 2.5;
export const RUN_SPEED = WALK_SPEED * RUN_MULTIPLIER;
export const RUN_KEY = 'Shift';

// ---------------------------------------------------------------- the keys
// The four directions a key can hold, in the order the stored binding keeps
// them, and the arrow that always walks that way: an arrow is never rebound, so
// a guest whose letters are taken by a map script or a keyboard layout still
// has a way across the room.
export type MoveKeys = { up: string; left: string; down: string; right: string };

export const MOVE_AXES = ['up', 'left', 'down', 'right'] as const;
export const MOVE_ARROWS: MoveKeys = {
  up: 'ArrowUp',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  right: 'ArrowRight',
};
export const MOVE_DEFAULT: MoveKeys = { up: 'w', left: 'a', down: 's', right: 'd' };

// MOVE_KEY_SLOTS names the stored preference: one string, four comma separated
// keys, under the client's `rooms.` prefix with the rest of the guest's choices.
export const MOVE_KEY_SLOTS = 'walk';

// A key that can be bound is one character of a printed keyboard, or one of the
// arrows. A modifier, a function key, a named navigation key and the comma (the
// field separator) are refused, so a stored binding can always be read back.
const NAMED_MOVE = new Set([...Object.values(MOVE_ARROWS), ' ']);
const RESERVED = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'Tab',
  'Enter',
  'Escape',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Unidentified',
]);

// normalizeMoveKey folds one key event to the form a binding is stored in: a
// lowercase character, or the name of an arrow. The event's `key` is already
// layout-aware, so a rebind follows the keyboard the guest has.
export function normalizeMoveKey(key: string): string {
  const raw = String(key == null ? '' : key);
  if (raw.length === 1) {
    const low = raw.toLowerCase();
    // A space is a character key, and it types in a field the same way a letter
    // does; the walker keeps it and `typing` keeps it out of the chat box.
    return low === ',' ? '' : low;
  }
  if (raw === 'Spacebar') return ' ';
  return raw;
}

// legalMoveKey answers whether one normalized key can be a binding.
export function legalMoveKey(key: string): boolean {
  const one = normalizeMoveKey(key);
  if (!one) return false;
  if (one.length === 1) {
    const code = one.charCodeAt(0);
    // A printed key of an ASCII keyboard: a letter, a digit, punctuation, space.
    // Anything outside that is a dead key or a composed glyph and is not bound.
    return code >= 32 && code <= 126 && !RESERVED.has(one);
  }
  return NAMED_MOVE.has(one);
}

// parseMoveKeys reads the stored text of a binding: four fields in MOVE_AXES
// order. Every field stands on its own, so a torn or hand-edited value keeps
// the fields it can and takes the default letter for the rest. A letter already
// bound to an earlier direction falls back to that direction's arrow instead of
// moving two ways at once.
export function parseMoveKeys(text: string | null | undefined): MoveKeys {
  const fields = String(text == null ? '' : text).split(',');
  const out: MoveKeys = { ...MOVE_DEFAULT };
  const taken = new Set<string>();
  MOVE_AXES.forEach((axis, i) => {
    const want = normalizeMoveKey(fields[i] || '');
    // A legal key that an earlier direction already holds falls back to the
    // arrow, which always walks, instead of binding two ways at once.
    if (legalMoveKey(want)) out[axis] = taken.has(want) ? MOVE_ARROWS[axis] : want;
    taken.add(out[axis]);
  });
  return out;
}

// formatMoveKeys is the inverse: the text that stores a binding.
export function formatMoveKeys(keys: MoveKeys): string {
  return MOVE_AXES.map((axis) => keys[axis] || MOVE_DEFAULT[axis]).join(',');
}

// moveKeys is the binding in force for this page. It is read once and kept, so
// a step costs no storage lookup; setMoveKeys replaces it, and the menu is the
// only caller.
let binding: MoveKeys | null = null;

export function moveKeys(): MoveKeys {
  if (!binding) binding = parseMoveKeys(load(MOVE_KEY_SLOTS));
  return binding;
}

export function setMoveKeys(keys: MoveKeys): MoveKeys {
  binding = parseMoveKeys(formatMoveKeys(keys));
  store(MOVE_KEY_SLOTS, formatMoveKeys(binding));
  return binding;
}

// moveAxis turns the keys held now into one step of the walk: -1, 0 or 1 on
// each axis. The arrow and the bound letter of a direction are the same
// direction, so holding both is one step and not two. The held set is compared
// case blind, because a held Shift turns a letter key into its capital in the
// browser event and a run must not stop the walk it was meant to quicken.
export function moveAxis(held: Set<string>, keys: MoveKeys = moveKeys()) {
  const hit = (key: string) =>
    !!key && (held.has(key) || (key.length === 1 && held.has(key.toUpperCase())));
  const has = (axis: keyof MoveKeys) => hit(MOVE_ARROWS[axis]) || hit(keys[axis]);
  let dx = 0;
  let dy = 0;
  if (has('left')) dx -= 1;
  if (has('right')) dx += 1;
  if (has('up')) dy -= 1;
  if (has('down')) dy += 1;
  return { dx, dy };
}

// isMoveKey answers whether a key held now is one the walker reads: a bound
// letter, an arrow, or the run modifier. A key that is not one is never held,
// so a keystroke the page does not use can not fill the held set.
export function isMoveKey(key: string): boolean {
  if (!key) return false;
  if (key === RUN_KEY) return true;
  const keys = moveKeys();
  for (const axis of MOVE_AXES) {
    if (key === MOVE_ARROWS[axis] || key === keys[axis]) return true;
  }
  return false;
}

// walkSpeed is the speed of one step: the walk, or the run while the modifier
// is held. Nothing else in the tree picks a speed.
export function walkSpeed(running: boolean): number {
  return running ? RUN_SPEED : WALK_SPEED;
}

// moveLabel is the words a screen reader gets for the map: the letters in force
// and the modifier that runs. It is rebuilt from the binding in force, so the
// label never names a key the walker does not read.
export function moveLabel(): string {
  const keys = moveKeys();
  return (
    'the world of this room, walk with the arrow keys or ' +
    MOVE_AXES.map((axis) => keys[axis]).join(' ') +
    ', hold ' +
    RUN_KEY +
    ' to run'
  );
}

// A field with focus keeps its own keys: typing in the chat must never walk the
// avatar into a wall.
const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

export function typing(event: KeyboardEvent): boolean {
  const target = event.target as HTMLElement | null;
  if (!target) return false;
  if (event.ctrlKey || event.metaKey || event.altKey) return true;
  return TYPING.has(target.tagName) || !!target.isContentEditable;
}

// makePad builds the touch pad over a canvas: a cross of four arrow buttons,
// shown only on a screen without a hover, each holding its key while pressed.
// A tap that starts on a button never reaches the canvas, so a tap on the map
// itself stays a tap.
export function makePad(
  host: HTMLElement,
  hold: (key: string, down: boolean) => void,
): HTMLElement | null {
  const box = document.createElement('div');
  box.className = 'world-pad';
  box.setAttribute('aria-label', 'walk');
  const arrows: [string, string, string][] = [
    ['up', 'ArrowUp', '↑'],
    ['left', 'ArrowLeft', '←'],
    ['right', 'ArrowRight', '→'],
    ['down', 'ArrowDown', '↓'],
  ];
  for (const [name, key, face] of arrows) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'world-pad-key world-pad-' + name;
    b.textContent = face;
    b.setAttribute('aria-label', 'walk ' + name);
    const press = (event: PointerEvent) => {
      event.preventDefault();
      b.setPointerCapture(event.pointerId);
      hold(key, true);
    };
    const release = () => hold(key, false);
    b.addEventListener('pointerdown', press);
    b.addEventListener('pointerup', release);
    b.addEventListener('pointercancel', release);
    b.addEventListener('lostpointercapture', release);
    box.appendChild(b);
  }
  const parent = host.parentElement;
  if (!parent) return null;
  parent.classList.add('has-pad');
  parent.appendChild(box);
  return box;
}
