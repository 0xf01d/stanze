/*
 * A pin is one key in one room, and a reload of that room keeps it (blue #2).
 *
 * The store used to be keyed by the local label alone, and the check asked
 * whether any record anywhere held the fingerprint. Two things followed from
 * that, and both are checked here:
 *
 *   cross-room   a key pinned once under "bob" read `known` in every other room,
 *                so an attacker who got one deliberate pin out of a guest was
 *                recognised as that guest everywhere.
 *   the label    a label held one key in all rooms at once, and the label in
 *                every room was the same slot: the first arrival to take a free
 *                name kept it, and the same name in a second room was the same
 *                pin.
 *
 * What is proved here, headless, on the shipped identity.ts bundled by the
 * client's own esbuild, over a stand-in for indexedDB that keeps one map per
 * store, so a "reload" is a second import over the same data:
 *
 *   1. A peer pinned in room A is `new` in room B, under any label, including
 *      the label it was pinned under in A.
 *   2. The same label with a different fingerprint in one room is the changed
 *      state (and only that room is asking).
 *   3. A reload of the same room keeps the pin: `known`, counted once, with the
 *      label it had; a reload is not a first sight and not a change.
 *   4. Trust-on-first-use stays the visible default: a key nothing has pinned
 *      is `new` in the room that will pin it, and no load adopts anything.
 *   5. Revoking in one room is an alarm in that room (rollback) and says nothing
 *      about the key in another.
 *   6. Migration: a store the build before this one wrote, keyed by label with
 *      no room in it, is set aside rather than read as a pin. A returning guest
 *      who pins the same key under the same label in the same room keeps the
 *      first sighting; nothing else comes back.
 *
 *   7. Revoking in one room is the alarm in that room and not in the next, and
 *      the alarm is the revocation and not the label: it survives a rename of
 *      the new device, the old key proving under a name of its own, and a
 *      forget of the old key's pin.
 *   8. A pin set aside by one load is read back by the next, so a returning
 *      guest keeps the first sighting after a reload.
 *   9. The pins are bounded as the bans are: a room and the browser have caps,
 *      and the sighting seen longest ago goes first.
 *
 * The build before the change is the one this file runs against with PAIR_SRC,
 * and the cross-room, legacy-reload and cap checks are where it fails.
 *
 *   node client/tools/pin-scope-test.mjs
 *   PAIR_SRC=/path/to/the/src/before node client/tools/pin-scope-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fpOf } from './fingerprint.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// PAIR_SRC points the bundle at another copy of the sources, which is how this
// file is run against the tree before the change and shown to fail on it.
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');

let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// ------------------------------------------------------------------ the DOM
//
// identity.ts reaches for elements only inside paintPin, and every pin call goes
// through it. This is the smallest node that survives those writes.
function fakeNode() {
  const node = {
    dataset: {},
    hidden: false,
    textContent: '',
    title: '',
    onclick: null,
    children: [],
    className: '',
    querySelector: () => null,
    appendChild(child) {
      node.children.push(child);
      return child;
    },
    append(...next) {
      node.children.push(...next);
    },
    setAttribute() {},
    removeAttribute() {},
    addEventListener() {},
    closest: () => null,
    style: {},
  };
  return node;
}

const byId = new Map();
globalThis.window = globalThis;
globalThis.document = {
  getElementById(id) {
    if (!byId.has(id)) byId.set(id, fakeNode());
    return byId.get(id);
  },
  querySelector: () => null,
  querySelectorAll: () => [],
  createElement: () => fakeNode(),
  createDocumentFragment: () => fakeNode(),
  createTextNode: (text) => ({ textContent: String(text) }),
  addEventListener() {},
  documentElement: { style: { setProperty() {} }, classList: { add() {}, remove() {} } },
  body: fakeNode(),
  head: fakeNode(),
  readyState: 'complete',
  currentScript: { src: 'http://identity/load/app.js?v=test' },
};
globalThis.localStorage = {
  getItem: () => null,
  setItem() {},
  removeItem() {},
  clear() {},
  key: () => null,
  length: 0,
};
globalThis.location = { href: 'http://identity/', origin: 'http://identity', search: '', hash: '' };
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = () => {};
globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));
globalThis.RTCPeerConnection = function () {
  return { close() {}, addEventListener() {} };
};

// ------------------------------------------------------------ the database
//
// One map per object store, outside the page. A store that does not exist is the
// NotFoundError a browser throws, which identity.ts retries on -- and the store
// a version adds is created by the open, so the shim creates on demand exactly
// where the real upgrade does: the first open.
class ShimIDB {
  constructor() {
    this.stores = new Map();
    this.seeded = new Map();
  }

  open(name, version) {
    this.version = version;
    const req = {
      result: null,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    const upgrade = this.openVersion !== version;
    const ask = (fn) => {
      const r = { result: undefined, error: null, onsuccess: null, onerror: null };
      setTimeout(() => {
        try {
          r.result = fn();
          if (r.onsuccess) r.onsuccess();
        } catch (err) {
          r.error = err;
          if (r.onerror) r.onerror();
        }
      }, 0);
      return r;
    };
    req.result = {
      objectStoreNames: { contains: (store) => this.stores.has(store) },
      createObjectStore: (store) => {
        if (!this.stores.has(store)) this.stores.set(store, new Map());
        return { name: store };
      },
      onversionchange: null,
      onclose: null,
      close() {},
      transaction: (store) => ({
        objectStore: () => ({
          get: (key) => ask(() => this.stores.get(store).get(key)),
          put: (value, key) => ask(() => (this.stores.get(store).set(key, value), key)),
          delete: (key) => ask(() => (this.stores.get(store).delete(key), key)),
          getAll: () => ask(() => [...this.stores.get(store).values()]),
        }),
      }),
    };
    setTimeout(() => {
      if (upgrade) {
        this.openVersion = version;
        if (req.onupgradeneeded) req.onupgradeneeded();
      }
      for (const held of this.seeded.get('__names__') || []) {
        if (!this.stores.has(held)) this.stores.set(held, new Map());
      }
      if (req.onsuccess) req.onsuccess();
    }, 0);
    return req;
  }

  // names is the store list the shim answers, offset by the one the real upgrade
  // writes: the first open makes each of them, as createObjectStore does.
  names(list) {
    this.seeded.set('__names__', list);
  }

  seed(name, key, value) {
    if (!this.stores.has(name)) this.stores.set(name, new Map());
    this.stores.get(name).set(key, value);
  }

  rows(name) {
    return [...(this.stores.get(name) || new Map()).entries()];
  }

  has(name, key) {
    return !!(this.stores.get(name) && this.stores.get(name).has(key));
  }

  reset() {
    for (const held of this.stores.values()) held.clear();
  }
}

const db = new ShimIDB();
// The version the build before the change opened, so a load that asks for the
// next one is an upgrade and the store it adds is made.
db.openVersion = 5;
db.names(['id', 'pins', 'revoked', 'roots', 'bans', 'budget', 'idwrap']);
globalThis.indexedDB = db;

// ----------------------------------------------------------------- the module
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-scope-'));
const bundle = path.join(bundleDir, 'identity.mjs');
const entry = path.join(bundleDir, 'entry.ts');
fs.writeFileSync(
  entry,
  [
    `export * from ${JSON.stringify(path.join(srcDir, 'state/identity.ts'))};`,
    `export { state } from ${JSON.stringify(path.join(srcDir, 'state/state.ts'))};`,
    `export { own } from ${JSON.stringify(path.join(srcDir, 'state/identity.ts'))};`,
    `export { PIN_ROOM_CAP, PIN_ALL_CAP } from ${JSON.stringify(path.join(srcDir, 'state/pinlist.ts'))};`,
  ].join('\n'),
  'utf8',
);
execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

let load = 0;
// page imports the module as a fresh page: no module state survives, the
// database and the browser shims do.
function page() {
  load += 1;
  return import(bundle + '?page=' + load);
}

// settle lets the database requests and the awaits behind them finish.
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

// clearStores empties every store and waits for the loader of every page opened
// before it: a load still in flight would write the pin list it read into the
// next case's copy.
async function clearStores() {
  await settle();
  db.reset();
}

// ------------------------------------------------------------- the wasm bridge
//
// The module calls the bridge for the fingerprint and for signing. Only the
// fingerprint is needed here, and it is the real derivation (fingerprint.mjs),
// so a check that says "this fingerprint is pinned" means it.
globalThis.stanzePQ = {
  idfp: (json) => JSON.stringify({ fp: fpOf(JSON.parse(json).id) }),
  idverify: () => JSON.stringify({ ok: false }),
};

// keyOf is one peer's identity as the handshake holds it: the public key the
// module would publish and its fingerprint.
const keyOf = () => {
  const pair = generateKeyPairSync('ed25519');
  const spki = createPublicKey(pair.privateKey).export({ format: 'der', type: 'spki' });
  const pub = Buffer.from(spki).subarray(spki.length - 32).toString('base64');
  return { pub, fp: fpOf(pub) };
};

const KEY_A = keyOf();
const KEY_B = keyOf();
const KEY_C = keyOf();

const ROOM_A = 'aaaaaa2qaaaaaaaaaaaaaaaaaa';
const roomKey = (room, fp) => room.length + ":" + room + fp;
const ROOM_B = 'bbbbbb2qbbbbbbbbbbbbbbbbbb';

// peer is one guest in one room, as the page holds it after a proof: the
// fingerprint the handshake proved, and no pin decided yet.
const peer = (key) => ({ fp: key.fp, name: 'bob', pin: '', pinLabel: '', tile: null });

// ---------------------------------------------------------------- the checks

// ---- 1. a key pinned in room A is a stranger in room B
//
// The finding, spelled out: the same key, a different room. Pinning it in A is
// one deliberate click; nothing about that click says anything about a room A's
// guest never stood in.
{
  await clearStores();
  const first = await page();
  const { state } = first;
  state.room = ROOM_A;
  const bob = peer(KEY_A);
  check('a key nobody has pinned is new', first.pinState(bob) === 'new', first.pinState(bob));
  check('pinning it in room A makes it known there', first.pinPeer(bob, 'bob') === 'known', bob.pin);
  await settle();
  check(
    'and the pin names room A',
    db.rows('pins').length === 1 && db.rows('pins')[0][1].room === ROOM_A,
    db.rows('pins').map(([k, r]) => [k, r.room]),
  );

  const second = await page();
  second.state.room = ROOM_B;
  const elsewhere = peer(KEY_A);
  check(
    'the same key in room B is new, not known -- the finding',
    second.pinState(elsewhere) === 'new',
    second.pinState(elsewhere),
  );
  check(
    'and its label is not room A\'s label',
    second.pinLabelOf(elsewhere) === '',
    second.pinLabelOf(elsewhere),
  );
  // Pinning it in B under the same familiar label is a pin of B's own, and
  // leaves A's alone: the label names a guest in each room, not one guest in all.
  check('pin it in room B under the same label', second.pinPeer(elsewhere, 'bob') === 'known');
  await settle();
  check(
    'room A and room B hold their own record, both still there',
    db.rows('pins').length === 2 && db.rows('pins').every(([, r]) => r.label === 'bob'),
    db.rows('pins').map(([k, r]) => [k, r.room, r.label]),
  );
  check('room B counts it as one verified guest', second.verifiedPeers() === 0, second.verifiedPeers());
  second.state.peers.set('peer-1', elsewhere);
  check('with the guest in the room, room B counts it', second.verifiedPeers() === 1, second.verifiedPeers());

  // The pin of B is not a pin of A's key in every room either: a third room is a
  // stranger to both.
  const third = await page();
  await third.ensureIdentity();
  await settle();
  third.state.room = 'cccccc2qcccccccccccccccccc';
  check(
    'a third room knows neither pin',
    third.pinState(peer(KEY_A)) === 'new',
    third.pinState(peer(KEY_A)),
  );
}

// ---- 1b. a pin read back is the room's, not the label's
//
// The same two pins, read the way a reload reads them: whatever order the store
// answers in, a key is known only where it was pinned. On the store keyed by
// label this is the check that fails without a second page at all -- two rooms,
// one label, one record.
{
  await clearStores();
  const first = await page();
  await first.ensureIdentity();
  await settle();
  for (const [room, key] of [
    [ROOM_A, KEY_A],
    [ROOM_B, KEY_B],
  ]) {
    first.state.room = room;
    first.pinPeer(peer(key), 'bob');
    await settle();
  }
  const second = await page();
  await second.ensureIdentity();
  await settle();
  second.state.room = ROOM_A;
  const aHere = second.pinState(peer(KEY_A));
  second.state.room = ROOM_B;
  const bHere = second.pinState(peer(KEY_B));
  const aThere = second.pinState(peer(KEY_A));
  check(
    "a reload knows room A's key in room A, and not in room B",
    aHere === 'known' && aThere === 'new',
    [aHere, aThere],
  );
  check("and room B's key in room B", bHere === 'known', bHere);
}

// ---- 2. the same label with another fingerprint is the changed state, in its room
//
// The relay can route anyone into a room under any id, so the same peer proving
// a different key is what "identity changed" is for. It is asked of one room,
// because that is where the label means something.
{
  await clearStores();
  const first = await page();
  first.state.room = ROOM_A;
  const bob = peer(KEY_A);
  first.pinPeer(bob, 'bob');
  await settle();
  const impostor = peer(KEY_B);
  check(
    'the same label asked to hold another key is changed',
    first.pinPeer(impostor, 'bob') === 'changed',
    impostor.pin,
  );
  check('the impostor reads changed from then on', first.pinState(impostor) === 'changed');
  check(
    'and nothing was written over the pin',
    db.rows('pins').length === 1 && db.rows('pins')[0][1].fp === KEY_A.fp,
    db.rows('pins').map(([k, r]) => [k, r.fp]),
  );
  // The same second key under a label of its own is a second pin, not a change:
  // a room may hold two guests called whatever the guest typed.
  const other = peer(KEY_B);
  check('another label for another key is a pin of its own', first.pinPeer(other, 'bob again') === 'known', other.pin);
  // And in another room the first label is free: the "changed" was about room
  // A's bob, and it does not follow the key.
  const second = await page();
  await second.ensureIdentity();
  await settle();
  second.state.room = ROOM_B;
  check(
    'the changed state does not cross into room B',
    second.pinState(peer(KEY_B)) === 'new',
    second.pinState(peer(KEY_B)),
  );
  check(
    'though the revoked key would, if it were revoked (it is not)',
    !second.own.revoked.has(roomKey(ROOM_A, KEY_B.fp)) && !second.own.revoked.has(roomKey(ROOM_B, KEY_B.fp)),
  );
}

// ---- 3. a reload of the same room keeps the pin, and is not a change
//
// What a pin is for: the same guest, the next call. The page is a fresh import,
// the database is what it was, the room id comes from the fragment as it does on
// a real reload, and the key that comes back is the one that was pinned.
{
  await clearStores();
  const first = await page();
  await first.ensureIdentity();
  await settle();
  first.state.room = ROOM_A;
  const bob = peer(KEY_A);
  first.pinPeer(bob, 'bob');
  await settle();
  const before = db.rows('pins')[0][1];

  // A reload loads the store when the page is ready to join, before the room id
  // is set: the pins have to be there when the room is.
  const second = await page();
  await second.ensureIdentity();
  await settle();
  second.state.room = ROOM_A;
  const back = peer(KEY_A);
  check('the reload kept the pin', second.own.pins.size === 1, [...second.own.pins.keys()]);
  check('the guest is known again in the room it was pinned in', second.pinState(back) === 'known');
  check('under the label it was pinned under', second.pinLabelOf(back) === 'bob', second.pinLabelOf(back));
  check('pinning it again is not a change', second.pinPeer(back, 'bob') === 'known', back.pin);
  check(
    'and keeps the first sighting instead of moving it',
    db.rows('pins')[0][1].first === before.first,
    [before.first, db.rows('pins')[0][1].first],
  );
  second.state.peers.set('peer-1', back);
  check('the count reads one verified of one', second.verifiedPeers() === 1, second.verifiedPeers());
}

// ---- 4. trust-on-first-use is still visible, and still the default
{
  await clearStores();
  const first = await page();
  first.state.room = ROOM_A;
  const bob = peer(KEY_A);
  check('a sight the page has not seen is new', first.pinState(bob) === 'new', first.pinState(bob));
  check('and the page never pins by itself', first.own.pins.size === 0, [...first.own.pins.keys()]);
  const second = await page();
  await second.ensureIdentity();
  await settle();
  second.state.room = ROOM_A;
  check(
    'a reload of a room nothing was pinned in is new too',
    second.pinState(peer(KEY_A)) === 'new' && second.own.pins.size === 0,
  );
  check('a peer with no fingerprint is new, never known', second.pinState({ fp: '' }) === 'new');
}

// ---- 5. a revoked key is an alarm in the room it was revoked in, and only there
{
  await clearStores();
  const first = await page();
  first.state.room = ROOM_A;
  const old = peer(KEY_A);
  first.pinPeer(old, 'bob');
  const replacement = peer(KEY_B);
  check('a reset takes the label for the new key', first.resetDevice(replacement, 'bob') === 'known', replacement.pin);
  await settle();
  check('and the old key is revoked', first.pinState(old) === 'rollback', first.pinState(old));
  check(
    'the revoked record says which room asked for it',
    first.own.revoked.get(roomKey(ROOM_A, KEY_A.fp)).room === ROOM_A,
    [...first.own.revoked].map(([k, r]) => [k, r.room]),
  );

  const second = await page();
  await second.ensureIdentity();
  await settle();
  second.state.room = ROOM_B;
  check(
    'in another room the old key is a stranger, not an alarm',
    second.pinState(peer(KEY_A)) === 'new',
    second.pinState(peer(KEY_A)),
  );
  const third = await page();
  await third.ensureIdentity();
  await settle();
  third.state.room = ROOM_A;
  // The revoked key is the room's alarm whichever label is asking: a key this
  // browser revoked here is not one to take back under a second name.
  check('in its own room it is still the alarm', third.pinState(peer(KEY_A)) === 'rollback');
  check(
    'and the key that replaced it is known in its room',
    third.pinState(peer(KEY_B)) === 'known',
    third.pinState(peer(KEY_B)),
  );
  // An alarm in one room did not stop room B from pinning that key by hand.
  second.pinPeer(peer(KEY_A), 'carol');
  await settle();
  check('and room B may still pin it, by a deliberate click', second.pinState(peer(KEY_A)) === 'known');
}

// ---- 5b. a revocation in one room survives a pin and a reset in another
//
// The store used to keep one revocation per fingerprint, with the room only in
// the record, and pinPeer/resetDevice wrote under the bare fingerprint. A key
// revoked in room A, then pinned in room B under another label and reset there,
// replaced or deleted A's row: room A read `known` after a reload, and the alarm
// a reset exists to raise was gone. The row is now keyed by (room, fingerprint),
// so room B adds its own and room A's stands.
{
  await clearStores();
  const first = await page();
  first.state.room = ROOM_A;
  first.pinPeer(peer(KEY_A), 'bob');
  first.resetDevice(peer(KEY_B), 'bob');
  await settle();
  check('A revokes KEY_A in room A', first.pinState(peer(KEY_A)) === 'rollback', first.pinState(peer(KEY_A)));

  // Room B: pin the same key under another label, then reset it there too. On
  // the fp-keyed store the reset wrote room B's row over room A's.
  first.state.room = ROOM_B;
  first.pinPeer(peer(KEY_A), 'carol');
  first.resetDevice(peer(KEY_C), 'carol');
  await settle();
  check('room B may pin and reset the same key by hand', first.pinState(peer(KEY_A)) === 'rollback', first.pinState(peer(KEY_A)));
  check(
    'both rooms now hold their own revocation row',
    first.own.revoked.has(roomKey(ROOM_A, KEY_A.fp)) && first.own.revoked.has(roomKey(ROOM_B, KEY_A.fp)),
    [...first.own.revoked.keys()],
  );

  // A fresh load of room A: the alarm is the room's own row, not the last one
  // written by whichever room reset the key most recently.
  const third = await page();
  await third.ensureIdentity();
  await settle();
  third.state.room = ROOM_A;
  check(
    'ROOM A: the revoked key is still rollback after a reload',
    third.pinState(peer(KEY_A)) === 'rollback',
    third.pinState(peer(KEY_A)),
  );
  third.state.room = ROOM_B;
  check('and room B still reads its own revocation', third.pinState(peer(KEY_A)) === 'rollback', third.pinState(peer(KEY_A)));
}

// ---- 5c. a reset finds the device it replaced under another name
//
// The pin is stored under the label the user typed, and the tile that offers
// "this device was reset" names the guest by whatever name the room shows. When
// the two differ — a device pinned as "bob" whose guest is "alice" — the reset
// used to look for a pin under "alice", find none, and write no revocation at
// all: the old key kept reading `known`, which is the one thing a reset is for.
// The room's one pin for another key is the device that proved before it.
{
  await clearStores();
  const first = await page();
  first.state.room = ROOM_A;
  const old = peer(KEY_A);
  old.name = 'alice';
  first.pinPeer(old, 'bob');
  await settle();
  const replacement = peer(KEY_B);
  replacement.name = 'alice';
  first.resetDevice(replacement, '');
  await settle();
  check(
    'a reset under another name still revokes the key this room pinned',
    first.pinState(peer(KEY_A)) === 'rollback',
    [...first.own.revoked.values()].map((r) => [r.label, r.fp.slice(0, 9)]),
  );
  check('and the new device is known', first.pinState(peer(KEY_B)) === 'known');

  // A room with two pins has no "the device it replaced": guessing there would
  // revoke a stranger, so the name is the only answer and nothing is revoked.
  await clearStores();
  const second = await page();
  second.state.room = ROOM_A;
  second.pinPeer(peer(KEY_A), 'bob');
  second.pinPeer(peer(KEY_B), 'carol');
  await settle();
  const stranger = peer(KEY_C);
  stranger.name = 'dave';
  second.resetDevice(stranger, '');
  await settle();
  check(
    'a room with two pins revokes nothing it was not asked about',
    second.pinState(peer(KEY_A)) === 'known' && second.pinState(peer(KEY_B)) === 'known',
    second.own.revoked.size,
  );
}

// ---- 6. the store the build before this one wrote is migrated, not trusted
//
// That build kept one pin per label, with no room in the record and the label as
// the key. There is nothing in it that says which room it was made in, so it can
// not be read as a pin of any room: the load sets it aside under 'legacy', and a
// deliberate pin of the same key under the same label takes its first sighting.
{
  await clearStores();
  const first = await page();
  first.state.room = ROOM_A;
  first.pinPeer(peer(KEY_A), 'bob');
  await settle();
  const pinned = db.rows('pins')[0][1];

  // The same browser before the change: one record, the label as the key, no
  // room in it.
  await clearStores();
  db.seed('pins', 'bob', { label: 'bob', fp: KEY_A.fp, first: 1000, last: 2000 });
  const second = await page();
  await second.ensureIdentity();
  await settle();
  check(
    'the old record is no longer in the pin store',
    !db.has('pins', 'bob') && db.rows('pins').length === 0,
    db.rows('pins').map(([k]) => k),
  );
  check('it is set aside under legacy, as it was written', db.has('legacy', 'bob'), db.rows('legacy').map(([k]) => k));
  check('and it is not read as a pin of room A', second.own.pins.size === 0, [...second.own.pins.keys()]);

  second.state.room = ROOM_B;
  check(
    'so the key is new in room B, the room nobody can say it was pinned in',
    second.pinState(peer(KEY_A)) === 'new',
    second.pinState(peer(KEY_A)),
  );

  // The returning guest: the same room, the same label, a deliberate pin. The
  // first sighting the old record held is kept, because it is the same guest.
  second.state.room = ROOM_A;
  const back = peer(KEY_A);
  check('pinning it again in the room it was pinned in is known', second.pinPeer(back, 'bob') === 'known', back.pin);
  await settle();
  check(
    'and the first sighting comes from the set-aside record',
    db.rows('pins')[0][1].first === 1000,
    db.rows('pins')[0][1].first,
  );
  check('the set-aside copy is gone once adopted', !db.has('legacy', 'bob') && second.own.legacy.size === 0);
  check(
    'the pin is one of this room, not of every room',
    db.rows('pins').length === 1 && db.rows('pins')[0][1].room === ROOM_A && db.rows('pins')[0][1].fp === pinned.fp,
  );

  // A set-aside record of another key stays where it is: a label does not carry
  // a pin to whatever key is pinned under it next.
  await clearStores();
  db.seed('pins', 'bob', { label: 'bob', fp: KEY_C.fp, first: 1000, last: 2000 });
  const third = await page();
  await third.ensureIdentity();
  await settle();
  third.state.room = ROOM_A;
  const other = peer(KEY_A);
  third.pinPeer(other, 'bob');
  await settle();
  check(
    'a set-aside record of another key is not adopted',
    db.rows('pins')[0][1].first > 1000 && db.has('legacy', 'bob'),
    db.rows('pins')[0][1].first,
  );
}

// ---- 7. the revocation does not depend on the label, so a rename can not lose it
//
// A reset keeps the pin of the key it revokes. The alarm is the revocation and
// not the label path: rename the guest after the reset, or let the old key come
// back under a name of its own, and it is still `rollback` in this room, and
// still a stranger in the next. A reset that deleted the pin, with the label
// asked first, read `new` the moment the label moved on.
{
  await clearStores();
  const first = await page();
  await first.ensureIdentity();
  await settle();
  first.state.room = ROOM_A;
  first.pinPeer(peer(KEY_A), 'bob');
  const replacement = peer(KEY_B);
  first.resetDevice(replacement, 'bob');
  await settle();
  check('the reset keeps the pin of the key it revoked', first.own.pins.size === 2, first.own.pins.size);
  // The user answers the alarm by pinning "bob" to the old key's own device; it
  // is refused while the new device holds that label, and nothing is written.
  const moved = peer(KEY_A);
  first.pinPeer(moved, 'bob');
  check(
    'the alarm is not taken back by a click while the label holds the new key',
    moved.pin === 'changed' && first.own.pins.size === 2,
    [moved.pin, first.own.pins.size],
  );
  check('the new device is renamed', first.renamePin(replacement, 'bob 2') === 'known');
  await settle();
  const renamed = peer(KEY_A);
  check(
    'after the rename the revoked key is still rollback in its room',
    first.pinState(renamed) === 'rollback',
    first.pinState(renamed),
  );
  check(
    'and the new device is known under its new label',
    first.pinState(replacement) === 'known' && first.pinLabelOf(replacement) === 'bob 2',
    [first.pinState(replacement), first.pinLabelOf(replacement)],
  );
  const under = peer(KEY_A);
  check(
    'the old key under a label of its own is the alarm too',
    first.pinState(under) === 'rollback',
    first.pinState(under),
  );
  // And the alarm is the revocation alone: forget the old key's pin from this
  // room by hand, and the key that comes back is still rollback.
  check('the old key is forgotten by hand', first.forgetPin(under.fp) === true);
  await settle();
  check(
    'the old pin is gone from the page and the store',
    ![...first.own.pins.values()].some((r) => r.fp === KEY_A.fp) &&
      !db.rows('pins').some(([, r]) => r.fp === KEY_A.fp),
    db.rows('pins').map(([, r]) => r.fp),
  );
  check(
    'and with no pin left the old key is still rollback in its room',
    first.pinState(peer(KEY_A)) === 'rollback',
    first.pinState(peer(KEY_A)),
  );

  const second = await page();
  await second.ensureIdentity();
  await settle();
  second.state.room = ROOM_B;
  check(
    'and in another room, after that rename and forget, it is a stranger',
    second.pinState(peer(KEY_A)) === 'new',
    second.pinState(peer(KEY_A)),
  );
}

// ---- 8. a pin set aside in one load is still there in the next
//
// A row quarantined by load 1 is in the 'legacy' store, not in the page. Load 2
// reads it back, so the returning guest who pins the same key under the same
// label in the same room still keeps the first sighting; a page that only wrote
// the store never read it, and load 2 adopted nothing.
{
  await clearStores();
  db.seed('pins', 'bob', { label: 'bob', fp: KEY_A.fp, first: 1000, last: 2000 });
  const first = await page();
  await first.ensureIdentity();
  await settle();
  check('the first load sets the row aside', db.has('legacy', 'bob') && !db.has('pins', 'bob'));

  const second = await page();
  await second.ensureIdentity();
  await settle();
  check(
    'the second load has the set-aside row too',
    second.own.legacy.size === 1 && second.own.legacy.get('bob').fp === KEY_A.fp,
    [...second.own.legacy.keys()],
  );
  second.state.room = ROOM_A;
  const back = peer(KEY_A);
  second.pinPeer(back, 'bob');
  await settle();
  check(
    'and a pin of the same key under it after the reload keeps the first sighting',
    db.rows('pins')[0][1].first === 1000,
    db.rows('pins')[0][1].first,
  );
}

// ---- 9. the pins are bounded, as the bans are
//
// Every pin is a click, so the cap is storage hygiene and not a defence, but a
// browser that pins for years should not grow for ever: a room keeps as many as
// a ban room, the browser as many as its bans, and the one seen longest ago is
// the one to go.
{
  await clearStores();
  const first = await page();
  const roomCap = first.PIN_ROOM_CAP;
  first.state.room = ROOM_A;
  check('a room keeps the cap a ban room keeps', roomCap === 32, roomCap);
  check('and the browser the cap its bans keep', first.PIN_ALL_CAP === 256, first.PIN_ALL_CAP);
  const fps = [];
  for (let i = 0; i < roomCap + 5; i++) {
    const p = { ...peer(KEY_A), fp: 'fp-' + i };
    fps.push(p.fp);
    first.pinPeer(p, 'bob ' + i);
  }
  await settle();
  check('one room over the cap keeps the cap', first.own.pins.size === roomCap, first.own.pins.size);
  check('and the rows over it are gone from the store too', db.rows('pins').length === roomCap);
  const dropped = fps.filter((fp) => ![...first.own.pins.values()].some((r) => r.fp === fp));
  check(
    'the oldest went and the newest stayed',
    dropped.length === 5 && dropped[dropped.length - 1] === 'fp-4',
    [...first.own.pins.values()].map((r) => r.fp),
  );
}

// ---- 10. a store that is already over the cap is swept by the load
//
// The sweep ran after a write and never after the load, so a store a build
// without it left over a room's cap stayed over it: a page that only read never
// wrote, and never swept. The load now bounds what it reads, and the rows it
// drops go from the store too.
{
  await clearStores();
  const over = 40; // over the room cap of 32
  for (let i = 0; i < over; i++)
    db.seed('pins', roomKey(ROOM_A, 'fp-' + i), {
      fp: 'fp-' + i,
      room: ROOM_A,
      label: 'bob ' + i,
      first: 1000 + i,
      last: 1000 + i,
    });
  const first = await page();
  check('the page has not loaded the over-cap store yet', first.own.pins.size === 0);
  await first.ensureIdentity();
  await settle();
  check('a load of an over-cap store keeps the room cap', first.own.pins.size === 32, first.own.pins.size);
  check('and the over-cap rows are gone from the store too', db.rows('pins').length === 32, db.rows('pins').length);
  check(
    'the oldest went and the newest stayed',
    !db.has('pins', roomKey(ROOM_A, 'fp-0')) && db.has('pins', roomKey(ROOM_A, 'fp-' + (over - 1))),
    db.rows('pins')
      .map(([k]) => k)
      .slice(0, 2),
  );
}

try {
  fs.rmSync(bundleDir, { recursive: true, force: true });
} catch {
  // A temp dir that will not go is the operating system's problem: the checks
  // above have already run.
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
