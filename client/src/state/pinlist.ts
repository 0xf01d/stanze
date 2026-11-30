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
// `serial` is the order this page wrote its pins in, which is what the cap reads
// when two sightings share a millisecond (prunePins).
export interface PinRec {
  fp: string;
  room: string;
  label: string;
  first: number;
  last: number;
  serial?: number;
}

// pinKey is the database key of one pin: the room and the fingerprint, the same
// room-scoped key a ban uses (scoped.ts). It is that call itself rather than a
// second copy of it, because the one character that decides which room a record
// belongs to is not worth keeping in two places.
export const pinKey = roomFpKey;

// A room keeps 32 pins and a browser keeps 256 across its rooms: the caps a ban
// list uses (BAN_ROOM_CAP, BAN_ALL_CAP, banlist.ts), because a pin is the other
// record keyed by (room, fingerprint) and the two stores should not differ on
// how large a browser may let them grow. Every pin is a deliberate click, so
// the cap is storage hygiene rather than a defence; over it the one seen
// longest ago goes first, and the eviction is bounded the same way pruneBans'
// is: a burst of pinned peers costs a sweep, not a sweep per record.
export const PIN_ROOM_CAP = 32;
export const PIN_ALL_CAP = 256;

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
// nothing about the same key in another. The record is keyed by the room and the
// fingerprint (roomFpKey), the way a pin is, so two rooms each hold their own row
// and one room's reset or pin can neither replace nor delete the other's.
export function revokedIn(revoked, room, fp) {
  if (!fp || !room) return null;
  const rec = revoked.get(roomFpKey(room, fp));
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
  // The revocation is asked first and does not need a pin: resetDevice keeps
  // the pin of the key it revokes, but a revoked key must stay the alarm
  // whatever else the store holds for it -- after a rename, when it proves
  // under another label, and if the pin is ever forgotten.
  if (revokedIn(revoked, room, fp)) return 'rollback';
  return pinOf(pins, room, fp) ? 'known' : 'new';
}

// prunePins is the bound on the store: the pins that stay, and the pins a page
// has to take out of its copy and its database. A record that is not a pin, or
// is over its room's cap or the browser's, is removed; the one seen longest ago
// goes first, so one sweep always drops the same rows. One pass per store is the
// bound: the room caps are checked while the list is walked, and only the
// browser-wide cap needs the survivors in order.
export function prunePins(list, roomCap = PIN_ROOM_CAP, allCap = PIN_ALL_CAP) {
  const removed: any[] = [];
  // A sighting is `last`, and a pin made in the same millisecond as the one
  // before it is later by its serial (identity.ts pinWrite): a clock alone can
  // not say which of two clicks came last.
  const sighting = (rec) => [
    Number.isFinite(rec && rec.last) ? rec.last : 0,
    Number.isFinite(rec && rec.serial) ? rec.serial : 0,
  ];
  const oldestFirst = (a, b) => {
    const [at, an] = sighting(a);
    const [bt, bn] = sighting(b);
    return at - bt || an - bn || (pinKey(a.room, a.fp) < pinKey(b.room, b.fp) ? -1 : 1);
  };
  const over = new Set<string>();
  const pins = (list || []).filter((rec) => {
    if (pinValid(rec)) return true;
    if (rec) removed.push(rec);
    return false;
  });
  for (const rows of byRoom(pins).values())
    for (const rec of oldestOver(rows, roomCap, oldestFirst)) over.add(pinKey(rec.room, rec.fp));
  const rest = pins.filter((rec) => !over.has(pinKey(rec.room, rec.fp)));
  for (const rec of oldestOver(rest, allCap, oldestFirst)) over.add(pinKey(rec.room, rec.fp));
  const kept = rest.filter((rec) => !over.has(pinKey(rec.room, rec.fp)));
  for (const rec of pins) if (over.has(pinKey(rec.room, rec.fp))) removed.push(rec);
  return { kept, removed };
}

// byRoom is the pins grouped by their room scope, in the order they were read.
function byRoom(pins: PinRec[]) {
  const perRoom = new Map<string, PinRec[]>();
  for (const rec of pins) {
    const rows = perRoom.get(rec.room);
    if (rows) rows.push(rec);
    else perRoom.set(rec.room, [rec]);
  }
  return perRoom;
}

// oldestOver is the records a list of `cap` would drop, oldest first. A copy is
// sorted, so the caller's list keeps its order.
function oldestOver(rows: PinRec[], cap: number, oldestFirst: (a, b) => number) {
  if (rows.length <= cap) return [];
  return rows
    .slice()
    .sort(oldestFirst)
    .slice(0, rows.length - cap);
}
