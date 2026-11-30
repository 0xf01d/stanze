/*
 The pinned identity of a peer and its fingerprint rows.
*/

import { $ } from './dom.js';
import { up } from './hooks.js';
import { state } from './state.js';

// The page state only this module owns.
export const own = {
  device: '', // kept, page (per-page WebCrypto key), fresh (a record would not reopen) or session (nothing kept)
  // One pin per (room, fingerprint). The room is the room name, which is the
  // store's known residual: the name is public and not the room key (README).
  // The label is what the reader reads and is not part of the key: see
  // pinlist.ts for why that mattered.
  pins: new Map(), // pinKey(room, fp) -> {fp, room, label, first, last}
  // fingerprint -> {fp, room, label, at}, a key this browser replaced in a
  // room. It outlives the pin it was made from (resetDevice keeps the pin too),
  // so the old key reads rollback however the new one is labelled.
  revoked: new Map(),
  // legacy: the pins the build before this one kept by label alone, read at
  // every load and never trusted by a room. See loadPins and adoptLegacyPin.
  legacy: new Map(), // label -> {label, fp, first, last}, as that build wrote it
};
import { rowOf } from '../video/tiles.js';
import { pinFor, pinKey, pinOf, pinValid, prunePins, revokedIn } from './pinlist.js';
import { roomFpKey } from './scoped.js';
import {
  b64d,
  b64e,
  pqCall,
  pqModule,
  sealUtf8,
  sealedFailedPairs,
  sealedPairNames,
  peerName,
} from './sealed.js';

// ------------------------------------------------------------- identity and pins
//
// The long-term identity is Ed25519 and signing only: never a KDF input, never
// static ECDH, never a KEM. It never reaches localStorage or a cookie. A page
// from before issue #226 put its public half in the key bundle, which is base64
// and not sealed, so it went to every guest in the room and to the relay. It now
// crosses under the pair's curtain (curtain.ts), sealed to the one peer it
// belongs to, and the relay reads none of it — unless this page has no WebCrypto
// X25519, in which case it cannot derive a curtain, has nowhere else to put the
// key, and sends it in the bundle in base64 exactly as before #226: the relay
// and the room read it, and a pair across that change never starts. Two shapes,
// and both outlive the page:
//
//   webcrypto  the key the page signs with is a non-extractable WebCrypto
//              handle, so no script can export it. A handle cannot be handed to
//              a later page and a stored one stalls a second tab, so what is
//              stored is the 32 byte seed, sealed exactly as the fallback's is.
//              A load re-derives the handle from it and the seed is dropped.
//   sealed     the wasm module signs with a seed, kept under a non-extractable
//              AES-GCM key. This is the path for a browser with no WebCrypto
//              Ed25519, and the one the seed above borrows.
//
// Either way the page says which it is, and a browser that can keep nothing
// says that instead.
const ID_DB = 'stanze-identity';

// The root a room was handed, per identity. A room named without a root (a
// typed name, a link from an older build) gets a recorded root from the page
// that created it: the record is kept for that room under this browser's own
// identity, and no other identity can act on it. The record lives in the same
// local database as the identity and the pins; it holds a fingerprint, which is
// public.

// adoptRoot records this page as the root of an unrooted room, unless the room
// already has a root that is another identity. True means the room now has a
// root this page may seed. It returns true for a room this browser can not
// record (no database, private window): there the root is this page alone, for
// as long as the call lasts.
export function adoptRoot(room, fp) {
  if (!room || !fp) return Promise.resolve(false);
  if (!idDbReady()) return Promise.resolve(true);
  return idbGet('roots', room)
    .then((rec) => {
      if (rec && rec.fp === fp) return true;
      // A room keeps the root it was handed. A second identity that created
      // the room again can not take it over.
      if (rec && rec.fp && rec.fp !== fp) return false;
      return idbPut('roots', room, { fp, at: Date.now() }).then(() => true);
    })
    .catch(() => true);
}

// roomRoot reads the recorded root of one room, or ''.
export function roomRoot(room) {
  if (!room) return Promise.resolve('');
  if (!idDbReady()) return Promise.resolve('');
  return idbGet('roots', room)
    .then((rec) => (rec && typeof rec.fp === 'string' ? rec.fp : ''))
    .catch(() => '');
}

function idDbReady() {
  return typeof indexedDB !== 'undefined';
}

const ID_CHALLENGE = 'stanze identity';

const ID_NOTE = {
  kept: 'the identity is kept in this browser',
  page: 'this browser keeps the identity for this page only: a reload presents a new key to the others',
  fresh: 'the stored identity could not be reopened, so a new key was made for this load',
  session: 'this browser keeps no identity: a new key each load, the device stays unverified',
};

// The short word of the same fact, for a stats cell.
const ID_WORD = { kept: 'kept', page: 'page only', fresh: 'stored key unusable', session: 'none' };

let idDb = null;

// dropDb forgets the open handle. A handle is dropped when the database behind
// it goes away, because every later transaction on it throws.
function dropDb(db) {
  if (idDb && db && idDb === db) idDb = null;
}

// idStore opens the one local database: the identity, the pins this guest made,
// the fingerprints a pin replaced and the bans this browser holds.
function idStore() {
  if (idDb) return idDb;
  idDb = new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('no indexeddb'));
      return;
    }
    const req = indexedDB.open(ID_DB, 6);
    req.onupgradeneeded = () => {
      // Version 3 adds 'bans', version 4 'budget', the passphrase tries this
      // browser has already spent in a room, version 5 'idwrap', the per-origin
      // AES-GCM key the identity record is sealed under, and version 6 'legacy',
      // the pins the build before it kept by label alone, set aside by loadPins.
      // The loop keeps a browser that skipped a version from opening a handle
      // without the stores this build reads.
      for (const name of ['id', 'pins', 'revoked', 'roots', 'bans', 'budget', 'idwrap', 'legacy']) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      // A second tab of the same browser opens the same database. When it
      // asks for a version this handle does not have, the handle has to let
      // go or that tab waits for ever; and when this tab is the one that
      // waited, the handle it holds is the one that went stale. Either way
      // the next request opens a fresh one.
      db.onversionchange = () => {
        db.close();
        dropDb(db);
      };
      db.onclose = () => dropDb(db);
      resolve(db);
    };
    // A blocked open is not a failure: it waits for the other tab to let go.
    // The request carries on by itself once that tab closes its handle.
    req.onerror = () => reject(req.error || new Error('indexeddb refused'));
  });
  // A failed open is not remembered, so a later attempt can work.
  idDb.catch(() => {
    idDb = null;
  });
  return idDb;
}

// isStale names the error a closed or vanished database throws. It is the one
// case worth a second try, because the fix is a fresh handle and not a change
// of what was asked.
function isStale(err) {
  const name = err && err.name;
  return (
    name === 'InvalidStateError' || name === 'TransactionInactiveError' || name === 'NotFoundError'
  );
}

function idbOnce(store, mode, fn) {
  return idStore().then(
    (db) =>
      new Promise((resolve, reject) => {
        let req;
        try {
          req = fn(db.transaction(store, mode).objectStore(store));
        } catch (err) {
          dropDb(db);
          reject(err);
          return;
        }
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }),
  );
}

// idbRequest retries once on a stale handle: the first try may run on a
// database another tab has just replaced.
function idbRequest(store, mode, fn) {
  return idbOnce(store, mode, fn).catch((err) => {
    if (isStale(err)) return idbOnce(store, mode, fn);
    throw err;
  });
}

function idbGet(store, key) {
  return idbRequest(store, 'readonly', (s) => s.get(key));
}

function idbAll(store) {
  return idbRequest(store, 'readonly', (s) => s.getAll());
}

function idbPut(store, key, value) {
  return idbRequest(store, 'readwrite', (s) => s.put(value, key));
}

function idbDelete(store, key) {
  return idbRequest(store, 'readwrite', (s) => s.delete(key));
}

// The ban rows are read and written here because the database handle, the retry
// on a replaced handle and the upgrade of the version all live in this file. The
// rules of a ban are in banlist.ts and the page's copy of the list is in bans.ts;
// these three are only the door to the 'bans' store, so a page that can not keep
// an identity keeps no bans either.
export function banStoreAll() {
  return idbAll('bans');
}

export function banStorePut(key, rec) {
  return idbPut('bans', key, rec);
}

export function banStoreDelete(key) {
  return idbDelete('bans', key);
}

// The passphrase attempt budget is written here for the same reason: it lives in
// the one local database, so a page that can not keep an identity keeps no
// budget either, and the rules of the budget stay in handshake.ts. The key is
// the room id, because a room is what a passphrase belongs to.
export function budgetStoreGet(room) {
  return idbGet('budget', room);
}

export function budgetStorePut(room, rec) {
  return idbPut('budget', room, rec);
}

export function budgetStoreDelete(room) {
  return idbDelete('budget', room);
}

export function fingerprint(pub) {
  const out = pqCall((json) => pqModule().idfp(json), { id: pub });
  return out && out.fp ? out.fp : '';
}

// provesKey checks that a stored record still signs for its own public key: a
// browser that keeps a CryptoKey it can not use fails here, not in the first
// handshake.
async function provesKey(pub, sign) {
  if (!pub || typeof sign !== 'function') return false;
  const msg = b64e(sealUtf8.encode(ID_CHALLENGE));
  let sig = '';
  try {
    sig = await sign(msg);
  } catch {
    /* an unusable key */
  }
  const res = pqCall((json) => pqModule().idverify(json), { id: pub, msg, sig });
  return !!(res && res.ok);
}

// webcryptoIdentity is the preferred shape: the page signs with a non-extractable
// WebCrypto Ed25519 handle, so no script can export the key in use.
//
// A handle cannot be handed to a later page, and writing one into the record
// stalls a second tab (2633607), so the record does not carry the handle and
// does not carry the public half alone either: that was the dead branch this
// fixes. It carries the pkcs8 bytes, sealed exactly as the fallback seals its
// seed, and a later load imports a fresh non-extractable handle from them. The
// bytes are exported once, at creation, and only long enough to seal them.
function webcryptoIdentity(key, pub, secret) {
  return {
    kind: 'webcrypto',
    pub,
    fp: fingerprint(pub),
    sign: (msg) => crypto.subtle.sign({ name: 'Ed25519' }, key, b64d(msg)).then(b64e),
    // The seed is only here to be written into the record, and this shape does
    // not sign with it: it is emptied as soon as the record is sealed, which is
    // the one thing this shape can do that the fallback below must not.
    store: () =>
      sealedRecord('webcrypto', secret, pub).then((rec) => {
        if (secret && typeof secret.fill === 'function') secret.fill(0);
        return rec;
      }),
  };
}

// seedIdentity is the fallback: the wasm module signs with a 32 byte seed, and
// the record keeps it sealed under a non-extractable AES-GCM key. It is the
// shape a browser without WebCrypto Ed25519 gets, and the envelope it writes is
// the one the WebCrypto shape above reuses.
//
// The seed is the signing secret for as long as this page lives, so it stays in
// this closure, where `sign` reads it, and is deliberately not a field of the
// returned key: there is no property for a later step to empty. Emptying it once
// the record had been written is what made every fallback page sign with 32 zero
// bytes after the first handshake, which no peer can verify (issue 222). The
// only durable copy of the secret is the sealed blob in the record.
function seedIdentity(seed, pub, kind) {
  return {
    kind,
    pub,
    fp: fingerprint(pub),
    sign: async (msg) => {
      const out = pqCall((json) => pqModule().idsign(json), { seed: b64e(seed), msg });
      return out && out.sig ? out.sig : '';
    },
    store: () => sealedRecord('sealed', seed, pub),
  };
}

// The envelope both shapes write: a per-origin AES-GCM key, non-extractable and
// kept in its own store, and one sealed blob per load that replaces the last.
// The wrapping key is in 'idwrap' rather than beside the blob because a record
// that holds a CryptoKey is the record whose read stopped firing on a second
// tab, and the 'id' record is the one the lobby waits on.
const WRAP_STORE = 'idwrap';
const WRAP_WAIT = 1200;

function sealedRecord(shape, secret, pub) {
  return sealSecret(secret).then((sealed) => ({
    kind: 'sealed',
    shape,
    pub,
    iv: sealed.iv,
    ct: sealed.ct,
  }));
}

// convergeRow brings a record written before the envelope moved up to the shape
// this build writes, and leaves a record written by this build alone.
//
// The build before 28cac59 kept the wrapping key in the row it wraps: the
// AES-GCM CryptoKey was a field of the record. Reading that shape was the
// migration, and opening it is why an upgrade keeps its identity; rewriting it
// is this. A record holding a live CryptoKey is the record whose read stalled a
// second tab (2633607), and 'id' is the record the lobby waits on, so a browser
// that upgraded and only ever reopened kept that stall on the one row the whole
// lobby waits for -- on every install that already had a record.
//
// Only a proved record is rewritten, and the bytes that go into the new envelope
// are the bytes that just rebuilt and proved the key beside them, so this can
// not turn a working identity into a row that will not open. The put writes a
// whole fresh object rather than editing the old one, so the `wrap` field is
// gone in the same write; openSecret keeps its soft read of that field for the
// rows this has not reached yet, which is what lets the first load after the
// upgrade open a record the previous build left.
//
// A browser that will not keep the new envelope leaves the old row where it is.
// That row still opens, this load still signs, and the next one tries again: a
// migration that did not land is not a broken device and must not be reported as
// one. Nothing here runs on the alarm path, because nothing here was proved.
async function convergeRow(rec, secret) {
  if (!rec || !rec.wrap) return;
  const shape = rec.shape === 'webcrypto' ? 'webcrypto' : 'sealed';
  try {
    await idbPut('id', 'self', await sealedRecord(shape, secret, rec.pub));
  } catch {
    /* no database, or one that refuses the write: the old row still opens */
  }
}

// withDeadline gives up on a request that never answers. A read of a record a
// browser will not clone is the one way this load can hang, and a hang here is
// a lobby that never opens; giving up turns it into a stated miss instead.
function withDeadline(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Object.assign(new Error('no answer'), { name: 'TimeoutError' })),
      ms,
    );
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

// wrapKey is the per-origin AES-GCM key the envelope is sealed under, made once
// and kept. A browser that will not keep it seals this load and says nothing on
// the next one, which is the 'broken' path and not a silent downgrade.
async function wrapKey() {
  const held = await withDeadline(idbGet(WRAP_STORE, 'self'), WRAP_WAIT);
  if (held && (held as CryptoKey).type === 'secret') return held as CryptoKey;
  const made = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  await idbPut(WRAP_STORE, 'self', made);
  return made as CryptoKey;
}

async function sealSecret(secret) {
  const wrap = await wrapKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrap, secret));
  return { iv, ct };
}

// openSecret is the way back: the sealed bytes, or null when the record, the
// wrapping key or the tag does not answer. A record written before the envelope
// moved carries its own `wrap`, so that one is read where it lies.
async function openSecret(rec) {
  let wrap = rec.wrap;
  if (!wrap) {
    try {
      wrap = await withDeadline(idbGet(WRAP_STORE, 'self'), WRAP_WAIT);
    } catch {
      return null;
    }
  }
  if (!wrap || typeof wrap !== 'object') return null;
  try {
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, wrap as CryptoKey, rec.ct),
    );
  } catch {
    return null;
  }
}

// PKCS8_HEAD is the 16 byte DER prefix an Ed25519 pkcs8 key opens with, and
// ED25519_SEED is how many bytes of raw secret sit at its end. A seed is the
// one thing that can be turned into either shape, so a seed is what is stored.
const PKCS8_HEAD = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
const ED25519_SEED = 32;

// handleFromSeed imports a non-extractable signing handle from a 32 byte seed.
// The pkcs8 wrapper around a raw Ed25519 seed is constant, so the 16 bytes the
// spec fixes are written back rather than remembered.
function handleFromSeed(seed) {
  const der = new Uint8Array(PKCS8_HEAD.length + ED25519_SEED);
  der.set(PKCS8_HEAD, 0);
  der.set(seed, PKCS8_HEAD.length);
  return crypto.subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
}

// createIdentity draws a key. The WebCrypto shape is preferred and its handle is
// non-extractable, so the raw key is made extractable for exactly as long as it
// takes to take the seed out of it and is then thrown away: what the page signs
// with, and all a later request can reach, is the non-extractable handle.
function createIdentity() {
  return Promise.resolve()
    .then(() => crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']))
    .then(async (pair) => {
      const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
      const pub = b64e(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
      const seed = pkcs8.slice(PKCS8_HEAD.length);
      const key = await handleFromSeed(seed);
      return webcryptoIdentity(key, pub, seed);
    })
    .catch(() => {
      // No WebCrypto Ed25519 (older Chromium, Safari): the module draws the
      // identity and keeps the seed for as long as this page lives.
      const made = pqCall((json) => pqModule().idgen(json), {});
      return made && made.pub && made.seed
        ? seedIdentity(b64d(made.seed), made.pub, 'sealed')
        : null;
    });
}

// identityInPage is the key this page made, kept while the page lives so a
// join and a later join of the same page are the same device.
let identityInPage = null;
let identityInPagePub = '';

// reopenIdentity hands back the key this page already made, and otherwise looks
// for one the browser kept. Both shapes are rebuildable now: a record is a
// sealed secret, and the `shape` beside it says which handle to make out of it.
//
// The answer names which of four it was, because the caller has to tell a
// browser that never intended to keep the key from a record that was there and
// would not open. `own.device` is what the UI says, and saying "could not be
// reopened" about a key that was never reopenable is the bug this started from:
// it reads as a changed device on an ordinary reload.
//
// The proof is the last thing that happens here, on the very object handed
// back, and `why` is what that proof answered. 'kept' therefore means the key
// in this answer signed for its own public key a moment ago, and the caller is
// holding a usable key and not a shape that once looked right: a record that
// rebuilds a key which cannot sign is 'broken', however it got that way
// (issue 222 -- the sealed shape was proved and then had its secret emptied, so
// the page said 'kept' for an identity no peer could verify).
//
//   key     the key, when the record could be reopened and it signed
//   why     'kept'    a sealed secret came back, rebuilt a key, and it signed
//           'page'    a record with no secret in it: what a load before this
//                     build wrote, so this page's key is the only one there is
//           'broken'  a record that should have reopened and did not, or one
//                     that rebuilt a key which does not sign for it
//           'none'    no record at all
async function reopenIdentity(rec) {
  if (identityInPage && rec && rec.pub && rec.pub === identityInPagePub)
    return { key: identityInPage, why: 'kept' };
  if (!rec || !rec.pub) return { key: null, why: 'none' };
  // The public half with nothing sealed beside it: the record an older build
  // wrote for a WebCrypto key, as `page` or as the `public` it was called
  // before. Nothing went wrong, and there is nothing to open.
  if (rec.kind === 'page' || rec.kind === 'public') return { key: null, why: 'page' };
  if (rec.kind !== 'sealed' || !rec.iv || !rec.ct) return { key: null, why: 'broken' };
  const secret = await openSecret(rec);
  if (!secret) return { key: null, why: 'broken' };
  let key;
  if (rec.shape === 'webcrypto') {
    // The pkcs8 bytes a WebCrypto shape seals; anything else is not one.
    try {
      key = webcryptoIdentity(await handleFromSeed(seedOf(secret)), rec.pub, null);
    } catch {
      return { key: null, why: 'broken' };
    }
  } else {
    // A record with no `shape` is a sealed seed written before this build, and
    // its secret is the seed the module drew. Its length was never this file's
    // to assume: provesKey below is what says whether it is the right thing.
    key = seedIdentity(secret, rec.pub, 'sealed');
  }
  if (!(await provesKey(rec.pub, key.sign))) return { key: null, why: 'broken' };
  // The record opened and the key in hand signed for it, so the row is known
  // good and this is the one moment it can be rewritten without risking an
  // identity: a row that still carries its own wrapping key loses it here, and
  // the seed moves to the standalone store beside it.
  await convergeRow(rec, secret);
  return { key, why: 'kept' };
}

// seedOf takes the 32 secret bytes out of a sealed pkcs8 blob. A record written
// by the other shape, or a blob of the wrong length, is not one of these.
function seedOf(secret) {
  if (secret.length === ED25519_SEED) return secret;
  if (secret.length !== PKCS8_HEAD.length + ED25519_SEED) return new Uint8Array(0);
  return secret.slice(PKCS8_HEAD.length);
}

function loadPins() {
  return Promise.all([idbAll('pins'), idbAll('revoked'), idbAll('legacy')])
    .then(([pins, revoked, legacy]) => {
      const moved = [];
      // What an earlier load already set aside comes back with the load, so a
      // row quarantined in one page is still there to be adopted in the next.
      for (const rec of legacy || [])
        if (rec && rec.label && rec.fp) own.legacy.set(String(rec.label), rec);
      for (const rec of pins || []) {
        if (pinValid(rec)) {
          own.pins.set(pinKey(rec.room, rec.fp), rec);
          continue;
        }
        // The store before this build kept one pin per label and no room, under
        // the label as the key. That pin named a key and not a room, so it is
        // not read as one here: it is set aside under 'legacy' and written back
        // in this shape the first time the room it was made in pins that key
        // again (adoptLegacyPin). A returning guest keeps the pin; the key is
        // never trusted in a room it was not pinned in.
        if (rec && rec.label && rec.fp) {
          own.legacy.set(String(rec.label), rec);
          moved.push([String(rec.label), rec]);
        }
      }
      // A revocation is one key in one room, so it is keyed like a pin: the room
      // and the fingerprint. The store keeps one row per (room, fingerprint), so
      // a reset in a second room adds its own row instead of replacing the first
      // room's, and a deliberate pin only ever takes back the alarm of its own
      // room. A row written before this keying has no room in the key but does
      // have one in the record, so it is re-keyed here and never mistaken for
      // the other room's.
      for (const rec of revoked || [])
        if (rec && rec.fp) {
          const held = rec.room ? rec : { ...rec, room: '' };
          own.revoked.set(roomFpKey(held.room, held.fp), held);
        }
      return moved;
    })
    .then((moved) => moveLegacy(moved))
    .then(() => sweepPins())
    .catch(() => {
      /* no local database: the pins live in this page only */
    });
}

// theRoom is the room the pins of this call are scoped to: the room id the page
// holds, and nothing else is ever used in its place, because the fingerprint of
// a key in one room must never be read as a pin in the next. That the name is
// the room's whole identity is the store's known residual: a relay, a link or a
// door that re-uses a name with another passphrase is not told apart from the
// room it names (README, "Pinned identities").
function theRoom() {
  return String(state.room || '');
}

// moveLegacy takes the label-keyed rows out of the store they were read from, so
// a later scan of 'pins' reads one shape. The copy in own.legacy is the one that
// is adopted. The write comes first and the delete last: a quota error or a tab
// closed between the two then leaves the row where it was, for the next load to
// set aside again, instead of losing the one thing the row holds, its date. A
// row in both stores is harmless: pinValid reads the real one and the label row
// is set aside again.
//
// The delete waits on a real read-back, not just a write that returned: the row
// is deleted only when the copy in 'legacy' is the record just written. A put
// that resolves but leaves nothing behind, or a get that answers nothing, keeps
// the source row, so a store that refuses the write never costs the guest the
// pin the migration is meant to carry across.
async function moveLegacy(moved) {
  for (const [label, rec] of moved) {
    try {
      await idbPut('legacy', label, rec);
      const back = await idbGet('legacy', label);
      if (back && back.fp === rec.fp && back.first === rec.first) await idbDelete('pins', label);
    } catch {
      /* no database, or one that refuses the write: own.legacy still has it */
    }
  }
}

// sweepPins bounds the pins this page and its database hold, the way sweepBans
// bounds the bans: over a cap, the pins seen longest ago go, and their rows go
// with them. It runs after every write and once after the load, so a page open
// for a week holds the same list a fresh load would, and a store a build without
// this sweep left over its cap is bound by the first load that reads it.
function sweepPins() {
  const { kept, removed } = prunePins([...own.pins.values()]);
  if (!removed.length) return;
  const keep = new Set(kept.map((rec) => pinKey(rec.room, rec.fp)));
  for (const rec of own.pins.values())
    if (!keep.has(pinKey(rec.room, rec.fp))) own.pins.delete(pinKey(rec.room, rec.fp));
  for (const rec of removed) idbDelete('pins', pinKey(rec.room, rec.fp)).catch(() => {});
}

// adoptLegacyPin is the migration's other half. The build before this one kept
// a label-keyed pin with no room in it, so there is nothing that says which room
// it was made in, and this page may not inherit a pin from a room it was not
// made in. What it does instead: a pin the guest makes deliberately by hand
// (pinPeer) looks for a set-aside record of the same label and fingerprint in
// the room of this call, and takes the first sighting from it. A returning guest
// who pins the same guest again in the same room keeps the date, the pin is not
// trusted anywhere else, and a pin the page writes by itself never adopts.
function adoptLegacyPin(room, fp, label): number | null {
  const rec = own.legacy.get(label);
  if (!rec || rec.fp !== fp) return null;
  own.legacy.delete(label);
  idbDelete('legacy', label).catch(() => {});
  return Number.isFinite(rec.first) ? rec.first : null;
}

let identityLoad = null;

// ensureIdentity loads or creates the long-term key and the pins, once per page.
//
// What the reader is told is the state of the key this call returns, and the
// last thing this function does is make the key prove itself, so 'kept' is only
// ever said of an identity that signed for its own public half a moment ago.
// Issue 222 is why: the page proved the reopened key, emptied the very seed the
// sealed shape signs with, and then said 'kept' -- the word this UI reserves for
// an attack arriving -- about an identity no peer could verify.
export function ensureIdentity() {
  if (identityLoad) return identityLoad;
  identityLoad = (async () => {
    await loadPins();
    let rec = null;
    try {
      rec = await idbGet('id', 'self');
    } catch {
      /* no local database */
    }
    const back = await reopenIdentity(rec);
    let key = back.key;
    if (key) {
      // The shape that really came back out of the record, which is the only
      // thing that may be called kept.
      own.device = 'kept';
    } else {
      key = await createIdentity();
      if (!key) throw new Error('no identity key');
      // What the reader is told, and the one place the shapes differ:
      //
      //   broken   a record was there and should have opened, and did not. That
      //            is the one real failure and it keeps the alarm word, even
      //            though the page has a working key again: the identity the
      //            others pinned is gone and they will see a stranger.
      //   page     a record from a load before this build, holding the public
      //            half alone. Nothing went wrong; there was nothing to reopen.
      //   kept     no record yet, or one that was replaced by a key this load
      //            can write and the next one can open.
      if (back.why === 'broken') own.device = 'fresh';
      else if (back.why === 'page') own.device = 'page';
      else own.device = 'kept';
      identityInPage = key;
      identityInPagePub = key.pub;
      try {
        await idbPut('id', 'self', await key.store());
        if (navigator.storage && typeof navigator.storage.persist === 'function') {
          navigator.storage.persist().catch(() => {});
        }
      } catch {
        // Private mode, or a browser that refuses the record: the key works
        // for this page, and the device is honest about not being kept.
        key.kind = 'session';
        own.device = 'session';
      }
    }
    // The one proof that decides the word above. The record write is the step
    // that used to break a sealed identity: it is done, the seed the sealed
    // shape signs with is still in the closure that signs with it (it is not a
    // field of the key, so nothing here can empty it), and this says so out
    // loud instead of trusting the path that got here.
    if (own.device === 'kept' && !(await provesKey(key.pub, key.sign))) own.device = 'fresh';
    state.idKey = key;
    return key;
  })().catch((err) => {
    identityLoad = null;
    throw err;
  });
  return identityLoad;
}

export function deviceNote() {
  return ID_NOTE[own.device] || ID_NOTE.session;
}

// deviceWord is the same fact in a few words, for a row of the stats panel
// where the full sentence would not fit.
export function deviceWord() {
  return ID_WORD[own.device] || ID_WORD.session;
}

// pinState says what a proved fingerprint means here. A pin is one key in one
// room: the fingerprint is what the peer proved, `state.room` is the room, and
// the label is only what the reader reads. A key pinned in another room is a
// stranger here, and a revoked key that comes back is the alarm, first and
// whatever label asks. The rule itself is pinlist.ts.
export function pinState(peer) {
  return pinFor(own.pins, own.revoked, theRoom(), peer.fp, peer.pin);
}

// pinLabelOf is the label this browser pinned for the fingerprint of a peer in
// the room of this call, or the one already on the peer.
export function pinLabelOf(peer) {
  const rec = pinOf(own.pins, theRoom(), peer.fp);
  return rec ? rec.label : peer.pinLabel || '';
}

// pinHeld is the pin held for another key under the same label in this room, or
// null. A label may name two guests in two rooms; it may not name two keys in
// one, because that is the confusion the alarm is about.
function pinHeld(room, name, fp) {
  if (!room) return null;
  for (const rec of own.pins.values())
    if (rec.room === room && rec.label === name && rec.fp !== fp) return rec;
  return null;
}

// pinReplaced is the pin this room held for the key a new device replaced, or
// null. It answers only when the room holds exactly one pin and it is not this
// key: that is a guest who renamed a device, or one whose label did not reach
// the tile, and the single record is the device that proved before. A room with
// two pins has no such answer: a reset would be guessing which guest was
// replaced, and guessing here revokes a stranger.
function pinReplaced(room, fp) {
  if (!room) return null;
  let found = null;
  for (const rec of own.pins.values()) {
    if (rec.room !== room || rec.fp === fp) continue;
    if (found) return null;
    found = rec;
  }
  return found;
}

// pinWrite keeps one pin record in this page's copy and in the database, and
// bounds the list with it (sweepPins). The serial is this page's write order, so
// two pins made in one millisecond still have one that came first.
let pinSerial = 0;

function pinWrite(rec) {
  const key = pinKey(rec.room, rec.fp);
  const row = { ...rec, serial: ++pinSerial };
  own.pins.set(key, row);
  idbPut('pins', key, row).catch(() => {});
  sweepPins();
}

// pinForget drops one pin from this page's copy and from the database.
function pinForget(room, fp) {
  own.pins.delete(pinKey(room, fp));
  idbDelete('pins', pinKey(room, fp)).catch(() => {});
}

// pinPeer attaches a proved fingerprint to a local label, in this room. A label
// in this room that already holds another fingerprint becomes the changed state;
// nothing is overwritten in silence. A label that names a key in another room is
// a different pin: the two rooms do not see each other's labels.
export function pinPeer(peer, label) {
  if (!peer || !peer.fp) return 'new';
  const room = theRoom();
  // No room is no pin: a page that has not joined yet can not say which room a
  // key it has not met in the handshake was pinned in. The check is first,
  // before pinHeld can hand a second label off to this same call.
  if (!room) return 'new';
  const name = String(label || pinLabelOf(peer) || peerName(peer)).slice(0, 32);
  const was = pinOf(own.pins, room, peer.fp);
  if (pinHeld(room, name, peer.fp)) {
    peer.pin = 'changed';
    peer.pinLabel = name;
    paintPin(peer);
    return 'changed';
  }
  const now = Date.now();
  const back = was ? was.first : adoptLegacyPin(room, peer.fp, name);
  pinWrite({ fp: peer.fp, room, label: name, first: back === null ? now : back, last: now });
  // A deliberate pin takes back the alarm of this room for this key, and only
  // this room's: the record of a revocation elsewhere still stands, under its
  // own (room, fingerprint) key, and is left where it is.
  if (revokedIn(own.revoked, room, peer.fp)) {
    own.revoked.delete(roomFpKey(room, peer.fp));
    idbDelete('revoked', roomFpKey(room, peer.fp)).catch(() => {});
  }
  peer.pin = '';
  peer.pinLabel = name;
  paintPin(peer);
  return 'known';
}

// forgetPin takes one key out of this room by hand: the pin, and the label with
// it. It is the room-wide "forget this key" a pin list needs, and the one way a
// room says it is done with a key for good. A revocation is not forgotten by it:
// a key this browser replaced in this room stays the alarm whether or not it is
// pinned (pinlist.ts pinFor), so a forget can not re-arm a revoked key.
export function forgetPin(fp) {
  const room = theRoom();
  if (!fp || !room) return false;
  pinForget(room, fp);
  for (const peer of state.peers.values()) {
    if (peer.fp !== fp) continue;
    peer.pin = '';
    paintPin(peer);
  }
  return true;
}

// renamePin moves a pin to a new label and keeps its fingerprint, room and first
// sighting. A name in this room that holds another key goes through pinPeer, so
// a rename can never hide a swapped device.
export function renamePin(peer, label) {
  if (!peer || pinState(peer) !== 'known') return 'new';
  const room = theRoom();
  const old = pinLabelOf(peer);
  const name = String(label || '')
    .trim()
    .slice(0, 32);
  if (!name || name === old) return 'known';
  if (pinHeld(room, name, peer.fp)) return pinPeer(peer, name);
  const was = pinOf(own.pins, room, peer.fp);
  pinForget(room, peer.fp);
  const now = Date.now();
  pinWrite({ fp: peer.fp, room, label: name, first: was ? was.first : now, last: now });
  peer.pin = '';
  peer.pinLabel = name;
  paintPin(peer);
  return 'known';
}

// resetDevice is the calm path of a changed identity: the old fingerprint stays
// revoked and the new one takes the label. A deliberate click, never automatic.
//
// The pin of the old key stays where it is. A revocation is the record that
// answers for the old key, and it answers whatever label asks and whether or not
// the pin is still there (pinlist.ts pinFor asks it first). Deleting the pin
// here would be deleting the very record rollback is decided against: the moment
// this room renamed, or the old key proved under another label, the alarm would
// be gone and the key a stranger.
export function resetDevice(peer, label) {
  const room = theRoom();
  // The label the reset is about is the one the closed pair said, not a label
  // pinLabelOf would now answer for the new key alone: the click comes from a
  // tile that read "identity changed", and the peer carries that label.
  const name = String(label || peer.pinLabel || pinLabelOf(peer) || peerName(peer)).slice(0, 32);
  // The key this device replaced is not always under the name the tile shows: a
  // guest pinned as "bob" whose device proves again as "alice" leaves the reset
  // with no label to find, and the old key would keep reading `known` for ever.
  // The name is asked first, because it is the one the user was shown; when it
  // holds nothing, the one pin this room keeps for another key is the device it
  // replaced.
  const held = pinHeld(room, name, peer.fp) || pinReplaced(room, peer.fp);
  // A revocation already recorded for this key in this room is not replaced:
  // it is the older and the one that says when. The row is keyed by the room and
  // the fingerprint, so the record of another room is a different row and a
  // second reset elsewhere adds its own instead of turning the first room's
  // alarm into a stranger.
  if (held && !revokedIn(own.revoked, room, held.fp)) {
    const gone = { fp: held.fp, room, label: name, at: Date.now() };
    own.revoked.set(roomFpKey(room, gone.fp), gone);
    idbPut('revoked', roomFpKey(room, gone.fp), gone).catch(() => {});
  }
  // pinPeer would answer 'changed' while the old key's pin is still there, so
  // the deliberate reset writes the new pin itself: the click is the answer to
  // that very state.
  let state_ = 'new';
  if (peer.fp && room) {
    const now = Date.now();
    const was = pinOf(own.pins, room, peer.fp);
    pinWrite({ fp: peer.fp, room, label: name, first: was ? was.first : now, last: now });
    peer.pin = '';
    peer.pinLabel = name;
    paintPin(peer);
    state_ = 'known';
  }
  // A pair closed for a changed identity gets one more handshake, once the guest
  // has said the other device was reset.
  if (!peer.proven) up.identity.sealedRestart(peer, true);
  return state_;
}

export function verifiedPeers() {
  let n = 0;
  for (const peer of state.peers.values()) if (peer.fp && pinState(peer) === 'known') n++;
  return n;
}

// updatePinCount is the room summary in the title bar: guests named by identity,
// out of those present. Green only when every guest is verified, red otherwise;
// a pair whose keys do not match keeps it red and names itself in the title.
export function updatePinCount() {
  const el = $('pin-count');
  if (!el) return;
  const total = state.peers.size;
  const known = verifiedPeers();
  const failed = sealedFailedPairs();
  const full = total > 0 && known === total && failed.length === 0;
  el.hidden = total === 0;
  el.textContent = total ? `verified ${known}/${total}` : '';
  el.dataset['verified'] = full ? 'all' : 'part';
  // Green only when every guest present is verified, red otherwise and red
  // while the room is empty, because nothing is verified yet.
  $('stage').dataset['verified'] = full ? 'all' : 'part';
  if (total === 0) {
    el.removeAttribute('title');
  } else if (failed.length > 0) {
    el.title =
      'the keys do not match with ' + sealedPairNames(failed) + ', so do not trust this call';
  } else {
    el.title = `${known} of ${total} guests present an identity this browser pinned; each pair has its own code on its tile`;
  }
}

export function paintPin(peer) {
  updatePinCount();
  up.identity.paintState(peer);
  for (const host of [peer.tile, rowOf.get(peer.tile)]) up.identity.refreshCodeCard(host, peer);
  const chip = peer.tile ? peer.tile.querySelector('.pin') : null;
  if (!chip) return;
  const what = pinState(peer);
  chip.hidden = !peer.fp;
  chip.dataset.pin = what === 'rollback' ? 'changed' : what;
  chip.textContent =
    what === 'known'
      ? pinLabelOf(peer)
      : what === 'changed'
        ? 'identity changed'
        : what === 'rollback'
          ? 'old key came back'
          : 'unverified';
  chip.title = peer.fp ? 'identity ' + peer.fp : '';
  // A named device can be renamed without asking for the fingerprint again;
  // the click is the whole interface.
  const named = what === 'known';
  if (named) {
    chip.title = (chip.title ? chip.title + ' | ' : '') + 'click to rename';
    chip.onclick = () =>
      renamePin(peer, prompt('new name for this device', pinLabelOf(peer)) || '');
  } else {
    chip.onclick = null;
  }
}

// storageAudit lists what this page keeps on disk, so the browser test can say
// plainly that no session secret is in it.
export async function storageAudit() {
  const out = { local: Object.keys(localStorage), stores: {}, keys: 0 };
  try {
    const db = await idStore();
    for (const name of db.objectStoreNames) {
      const rows = await idbAll(name);
      out.stores[name] = rows.map((row) => {
        const shape = {};
        for (const [k, v] of Object.entries(row || {})) {
          if (v instanceof Uint8Array) shape[k] = 'bytes:' + v.length;
          else if (v && (v as CryptoKey).type) shape[k] = 'key:' + (v as CryptoKey).type;
          else if (typeof v === 'string') shape[k] = v.length > 40 ? 'string:' + v.length : v;
          else shape[k] = typeof v;
        }
        return shape;
      });
    }
  } catch {
    out.stores = null;
  }
  return out;
}
