/*
 The pinned identity of a peer and its fingerprint rows.
*/

import { $ } from './dom.js';
import { state } from './state.js';
import { rowOf } from './tiles.js';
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
import { sealedRestart } from './handshake.js';
import { paintState, refreshCodeCard } from './gate.js';

// ------------------------------------------------------------- identity and pins
//
// The long-term identity is Ed25519 and signing only: never a KDF input, never
// static ECDH, never a KEM. It never reaches localStorage, a cookie or the
// server. Where the browser can hold such a key non-extractable it is kept for
// the page only, because the browser will not export it and a stored handle
// stalls a second tab; elsewhere a sealed seed outlives the page. Either way the
// page says which, and a browser that can keep nothing says that instead.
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
  fresh: 'the stored identity could not be reopened: a new key for this page',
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
    const req = indexedDB.open(ID_DB, 4);
    req.onupgradeneeded = () => {
      // Version 3 adds 'bans' and version 4 'budget', the passphrase tries this
      // browser has already spent in a room. The loop keeps a browser that
      // skipped a version from opening a handle without the stores this build
      // reads.
      for (const name of ['id', 'pins', 'revoked', 'roots', 'bans', 'budget']) {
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

// subtleIdentity is the preferred shape: WebCrypto holds a non-extractable
// Ed25519 key and no script can export it, not even this origin.
//
// The price of that property is that the key cannot be handed back to a later
// page: a non-extractable CryptoKey is not exportable, and the one way to keep
// it (writing the handle into the record) stalls the read in a second tab, so
// this page's key is a per-page key and `reopens` says so. Only the public half
// is written, and its record kind is `page` rather than `public`, so the next
// load can tell a key it was never going to reopen from a record that broke.
function subtleIdentity(key, pub) {
  return {
    kind: 'webcrypto',
    reopens: false,
    pub,
    fp: fingerprint(pub),
    sign: (msg) => crypto.subtle.sign({ name: 'Ed25519' }, key, b64d(msg)).then(b64e),
    store: () => ({ kind: 'page', pub }),
  };
}

// seedIdentity is the fallback: the wasm module signs with a 32 byte seed, and
// the database keeps it sealed under a non-extractable AES-GCM key. Sealed is
// something a later page can reopen, which is the one thing the WebCrypto shape
// above cannot do.
function seedIdentity(seed, pub, kind) {
  return {
    kind,
    reopens: true,
    pub,
    fp: fingerprint(pub),
    seed,
    sign: async (msg) => {
      const out = pqCall((json) => pqModule().idsign(json), { seed: b64e(seed), msg });
      return out && out.sig ? out.sig : '';
    },
    store: async () => {
      const wrap = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrap, seed));
      return { kind: 'sealed', wrap, iv, ct, pub };
    },
  };
}

function createIdentity() {
  return Promise.resolve()
    .then(() => crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']))
    .then(async (pair) =>
      subtleIdentity(
        pair.privateKey,
        b64e(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
      ),
    )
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
// for one the browser kept. Only a sealed seed can be rebuilt: the public half
// of a WebCrypto key cannot sign, so a `page` record is not a failure to report
// as one, it is the shape saying plainly that it keeps nothing across a load.
//
// The answer names which of the three it was, because the caller has to tell a
// browser that never intended to keep the key from a record that was there and
// would not open. `state.device` is what the UI says, and saying "could not be
// reopened" about a key that was never reopenable is the bug: it reads as a
// changed device on an ordinary reload.
//
//   key     the key, when the record could be reopened
//   why     'kept'    a sealed seed came back and proved itself
//           'page'    a WebCrypto key from this page: per page by design
//           'broken'  a record that should have reopened and did not
//           'none'    no record at all
async function reopenIdentity(rec) {
  if (identityInPage && rec && rec.pub && rec.pub === identityInPagePub)
    return { key: identityInPage, why: 'kept' };
  if (!rec || !rec.pub) return { key: null, why: 'none' };
  if (rec.kind === 'sealed' && rec.wrap && rec.iv && rec.ct) {
    try {
      const seed = new Uint8Array(
        await crypto.subtle.decrypt({ name: 'AES-GCM', iv: rec.iv }, rec.wrap, rec.ct),
      );
      const kept = seedIdentity(seed, rec.pub, 'sealed');
      return (await provesKey(rec.pub, kept.sign))
        ? { key: kept, why: 'kept' }
        : { key: null, why: 'broken' };
    } catch {
      return { key: null, why: 'broken' };
    }
  }
  // A record this build wrote for a WebCrypto key. It holds the public half by
  // design, so there is nothing to reopen and nothing has gone wrong.
  if (rec.kind === 'page') return { key: null, why: 'page' };
  // An older record, or one whose fields do not have the shape a key needs.
  return { key: null, why: 'broken' };
}

function loadPins() {
  return Promise.all([idbAll('pins'), idbAll('revoked')])
    .then(([pins, revoked]) => {
      for (const rec of pins || []) if (rec && rec.label && rec.fp) state.pins.set(rec.label, rec);
      for (const rec of revoked || []) if (rec && rec.fp) state.revoked.set(rec.fp, rec);
    })
    .catch(() => {
      /* no local database: the pins live in this page only */
    });
}

let identityLoad = null;

// ensureIdentity loads or creates the long-term key and the pins, once per page.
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
      state.device = 'kept';
    } else {
      key = await createIdentity();
      if (!key) throw new Error('no identity key');
      // Three different things, three different words:
      //
      //   broken   a record was there and should have opened, and did not. That
      //            is the one real failure and it keeps the alarm word, even
      //            though the page has a working key again: the identity the
      //            others pinned is gone and they will see a stranger.
      //   page     the record was a WebCrypto public half, which this build
      //            deliberately cannot reopen, so nothing went wrong. The new
      //            key is per page too while this browser keeps that shape.
      //   kept     no record yet, or a page record replaced by a sealed key
      //            that a later load can reopen.
      if (back.why === 'broken') state.device = 'fresh';
      else if (key.reopens === false) state.device = 'page';
      else state.device = 'kept';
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
        state.device = 'session';
      }
    }
    state.idKey = key;
    return key;
  })().catch((err) => {
    identityLoad = null;
    throw err;
  });
  return identityLoad;
}

export function deviceNote() {
  return ID_NOTE[state.device] || ID_NOTE.session;
}

// deviceWord is the same fact in a few words, for a row of the stats panel
// where the full sentence would not fit.
export function deviceWord() {
  return ID_WORD[state.device] || ID_WORD.session;
}

// pinState says what a proved fingerprint means here. A pin is stored by
// fingerprint, never by a name the peer chose, so nobody can claim a label. A
// revoked key that comes back is the alarm.
export function pinState(peer) {
  if (peer.pin === 'changed') return 'changed';
  if (!peer.fp) return 'new';
  if (state.revoked.has(peer.fp)) return 'rollback';
  for (const rec of state.pins.values()) if (rec.fp === peer.fp) return 'known';
  return 'new';
}

// pinLabelOf is the label this browser pinned under the fingerprint of a peer.
export function pinLabelOf(peer) {
  for (const rec of state.pins.values()) if (rec.fp === peer.fp) return rec.label;
  return peer.pinLabel || '';
}

// pinPeer attaches a proved fingerprint to a local label. A label that already
// holds another fingerprint becomes the changed state; nothing is overwritten
// in silence.
export function pinPeer(peer, label) {
  if (!peer || !peer.fp) return 'new';
  const name = String(label || pinLabelOf(peer) || peerName(peer)).slice(0, 32);
  const held = state.pins.get(name);
  if (held && held.fp !== peer.fp) {
    peer.pin = 'changed';
    peer.pinLabel = name;
    paintPin(peer);
    return 'changed';
  }
  const now = Date.now();
  const rec = { label: name, fp: peer.fp, first: held ? held.first : now, last: now };
  state.pins.set(name, rec);
  idbPut('pins', name, rec).catch(() => {});
  if (state.revoked.has(peer.fp)) {
    state.revoked.delete(peer.fp);
    idbDelete('revoked', peer.fp).catch(() => {});
  }
  peer.pin = '';
  peer.pinLabel = name;
  paintPin(peer);
  return 'known';
}

// renamePin moves a pin to a new label and keeps its fingerprint and first
// sighting. A name that holds another key goes through pinPeer, so a rename can
// never hide a swapped device.
export function renamePin(peer, label) {
  if (!peer || pinState(peer) !== 'known') return 'new';
  const old = pinLabelOf(peer);
  const name = String(label || '')
    .trim()
    .slice(0, 32);
  if (!name || name === old) return 'known';
  const held = state.pins.get(name);
  if (held && held.fp !== peer.fp) return pinPeer(peer, name);
  const was = state.pins.get(old);
  state.pins.delete(old);
  idbDelete('pins', old).catch(() => {});
  const now = Date.now();
  state.pins.set(name, { label: name, fp: peer.fp, first: was ? was.first : now, last: now });
  idbPut('pins', name, state.pins.get(name)).catch(() => {});
  peer.pin = '';
  peer.pinLabel = name;
  paintPin(peer);
  return 'known';
}

// resetDevice is the calm path of a changed identity: the old fingerprint stays
// revoked and the new one takes the label. A deliberate click, never automatic.
export function resetDevice(peer, label) {
  const name = String(label || pinLabelOf(peer) || peerName(peer)).slice(0, 32);
  const held = state.pins.get(name);
  if (held && held.fp && held.fp !== peer.fp) {
    const gone = { fp: held.fp, label: name, at: Date.now() };
    state.revoked.set(gone.fp, gone);
    idbPut('revoked', gone.fp, gone).catch(() => {});
    state.pins.delete(name);
    idbDelete('pins', name).catch(() => {});
  }
  peer.pin = '';
  const state_ = pinPeer(peer, name);
  // A pair closed for a changed identity gets one more handshake, once the guest
  // has said the other device was reset.
  if (!peer.proven) sealedRestart(peer, true);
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
  el.dataset.verified = full ? 'all' : 'part';
  // Green only when every guest present is verified, red otherwise and red
  // while the room is empty, because nothing is verified yet.
  $('stage').dataset.verified = full ? 'all' : 'part';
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
  paintState(peer);
  for (const host of [peer.tile, rowOf.get(peer.tile)]) refreshCodeCard(host, peer);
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
