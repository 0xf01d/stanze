/*
 The rules of a pin: which record one peer is judged against, and when that is
 the alarm.

 A pin is one key in one room. The fingerprint is what a peer proves in the
 handshake; the room is the room this call is in. The label is what the reader
 reads, and it is never a key: two rooms can each have a "bob", and a label that
 is free in one says nothing about the other. The rules are here, with no
 browser API in them, so the page and the test run the same ones
 (client/tools/pin-scope-test.mjs). The store itself lives in identity.ts.

 This was not always so. The store was keyed by the label alone, and the check
 asked whether any record anywhere held the fingerprint, so a key pinned once
 under "bob" read `known` under any other label in any other room: trust a guest
 earned in one room was spent in every room, and the first guest to take a free
 label kept it.
*/

import { roomFpKey } from './scoped.js';

// A pin is one fingerprint in one room. `label` renames it and nothing else:
// it is bounded to 32 characters where it is typed, and is kept here as it came.
export interface PinRec {
  fp: string;
  room: string;
  label: string;
  first: number;
  last: number;
}

// pinKey is the database key of one pin: the room and the fingerprint, the same
// room-scoped key a ban uses (scoped.ts). It is that call itself rather than a
// second copy of it, because the one character that decides which room a record
// belongs to is not worth keeping in two places.
export const pinKey = roomFpKey;

// pinValid is the shape a record has to have before it is read or written. A
// record with no room is the old label-keyed one and is not read as this shape:
// it is migrated, not trusted.
export function pinValid(rec): rec is PinRec {
  return !!(
    rec &&
    typeof rec.fp === 'string' &&
    rec.fp.length > 0 &&
    typeof rec.room === 'string' &&
    rec.room.length > 0 &&
    typeof rec.label === 'string' &&
    Number.isFinite(rec.first) &&
    Number.isFinite(rec.last)
  );
}

// pinOf is the record that judges a fingerprint in one room, or null. This is
// the only lookup a pin state is decided on, so a key recognised in one room is
// a stranger in the next.
export function pinOf(pins, room, fp): PinRec | null {
  if (!fp || !room) return null;
  const rec = pins.get(pinKey(room, fp));
  return rec || null;
}

// revokedIn is the record of a key this browser revoked in one room, or null. A
// revocation is the room's: the device that was replaced in one room says
// nothing about the same key in another.
export function revokedIn(revoked, room, fp) {
  if (!fp || !room) return null;
  const rec = revoked.get(fp);
  return rec && rec.room === room ? rec : null;
}

// pinFor answers what one fingerprint means in one room:
//
//   changed   the peer's proof contradicts the pin it came with
//   rollback  a key this browser revoked in this room is back
//   known     this room marked this key `known` (a deliberate click, or one it
//             kept from an earlier call of this room)
//   new       anything else, including a key pinned in another room: either
//             nobody has pinned this key here, or the same peer proved another
//             key here and this one has not been looked at yet
//
// `mark` is what the page wrote on the peer: '' while nothing is decided, else
// the word pinState answered last.
export function pinFor(pins, revoked, room, fp, mark): string {
  if (mark === 'changed') return 'changed';
  if (!fp) return 'new';
  if (revokedIn(revoked, room, fp)) return 'rollback';
  return pinOf(pins, room, fp) ? 'known' : 'new';
}
