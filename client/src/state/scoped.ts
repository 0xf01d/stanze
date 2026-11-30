/*
 The one store key made of a room and a fingerprint.

 A ban is a fingerprint in a room and a pin is a fingerprint in a room, and both
 live in the one local database, so both need a key that two rooms can never
 share by concatenation ("1"+"234" and "12"+"34" are not the same record). The
 rule is here once, and banlist.ts and pinlist.ts are its two callers: a second
 copy is how the two stores would drift apart on the one character that decides
 which room a record belongs to.
*/

// roomFpKey is the database key of one record in one room. The length prefix
// keeps the pair unambiguous whatever a typed room id holds.
export function roomFpKey(room, fp) {
  const r = String(room || '');
  return r.length + ':' + r + String(fp || '');
}
