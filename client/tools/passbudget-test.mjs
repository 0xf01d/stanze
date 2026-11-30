/* The passphrase attempt budget survives a reload.
 *
 * The budget is the cost of a guess at the room passphrase, and the cheapest
 * attack on it was F5: every page load started at zero, so a driver that
 * reloaded spent another PASS_PAGE_TRIES tries against a target that stayed in
 * the room. The budget now lives in the browser's own database under the room
 * id, is read back before the socket opens, and is cleared only by a proof the
 * room accepted.
 *
 * Driven through the real modules: handshake.ts for the budget and identity.ts
 * for the store, bundled by esbuild. The database is a small in-memory shim of
 * the IndexedDB API this tree uses, so a second page load sees what the first
 * one wrote instead of a fresh page.
 *
 *   node client/tools/passbudget-test.mjs
 */
'use strict';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const { handshake } = client;

// The proof answer of the module, per try. It is the one call whose answer
// decides a pass or a fail for this page, so a wrong passphrase is this
// answering that the tag is not the peer's. The harness stub says yes to
// everything, which would make every guess correct and clear the budget instead
// of spending it.
let verifyOk = false;
globalThis.stanzePQ = {
  ...globalThis.stanzePQ,
  spakeverify: () => JSON.stringify({ ok: verifyOk }),
};

// --------------------------------------------------------------- the database
//
// One map per object store, opened by version, with the request shape identity.ts
// uses. It lives outside the page, so a "reload" is a fresh page object over the
// same data.
class ShimIDB {
  constructor() {
    this.stores = new Map();
    for (const name of ['id', 'pins', 'revoked', 'roots', 'bans', 'budget', 'idwrap', 'legacy'])
      this.stores.set(name, new Map());
  }

  open() {
    const req = {
      result: null,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
    req.result = {
      objectStoreNames: { contains: (store) => this.stores.has(store) },
      // Version 6 adds 'legacy', the pins of the build before it; a store the
      // page asks for is made here, as the real upgrade makes it.
      createObjectStore: (store) => {
        if (!this.stores.has(store)) this.stores.set(store, new Map());
        return { name: store };
      },
      onversionchange: null,
      onclose: null,
      close: () => {},
      transaction: (store) => ({
        objectStore: () => ({
          get: (key) => this.ask(() => this.store(store).get(key)),
          put: (value, key) => this.ask(() => (this.store(store).set(key, value), key)),
          delete: (key) => this.ask(() => (this.store(store).delete(key), key)),
          getAll: () => this.ask(() => [...this.store(store).values()]),
        }),
      }),
    };
    setTimeout(() => {
      if (req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    }, 0);
    return req;
  }

  // store is the map behind one object store name. An unknown name is the
  // NotFoundError a browser throws, which identity.ts retries on.
  store(name) {
    const held = this.stores.get(name);
    if (!held) throw Object.assign(new Error('no store ' + name), { name: 'NotFoundError' });
    return held;
  }

  ask(fn) {
    const req = { result: undefined, error: null, onsuccess: null, onerror: null };
    setTimeout(() => {
      try {
        req.result = fn();
        if (req.onsuccess) req.onsuccess();
      } catch (err) {
        req.error = err;
        if (req.onerror) req.onerror();
      }
    }, 0);
    return req;
  }

  rows(name) {
    return [...(this.stores.get(name) || new Map()).entries()];
  }

  row(room) {
    return (this.stores.get('budget') || new Map()).get(room);
  }
}

const db = new ShimIDB();
globalThis.indexedDB = db;

// settle lets the pending database requests finish. The store answers on a later
// turn, as a browser does, so a check that reads the rows waits for the write it
// is about.
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

// --------------------------------------------------------------- the fixture

// A page object in the state a join leaves it ready for pairs: a room id (the
// key of the budget), the room scalar, and a counter the load fills.
function page(room) {
  useState();
  state.room = room;
  state.w = 'room-scalar';
  handshake.own.passTries = 0;
  handshake.own.passRecorded = 0;
  state.passRefusals = 0;
  state.passLast = 0;
  state.peers.clear();
  seqOf.clear();
  return state;
}

// A counter per pair. The socket is ordered and the pair's counter is its own,
// so the first frame of each fresh peer is number one whatever went before.
const seqOf = new Map();

function nextSeq(id) {
  const n = (seqOf.get(id) || 0) + 1;
  seqOf.set(id, n);
  return n;
}

// guess runs one try of one pair through the real budget call, which the
// dispatcher reaches on a proof frame: a fresh peer id, keys in, and one spakeok
// whose tag the module answers as wrong. It answers whether the try was allowed,
// and a refused try is what closes the pair.
function guess(id) {
  const peer = pair(id);
  peer.pass = { id: 'run-' + id, mine: 'mine', peerOk: false, finished: true, done: false };
  const before = state.passRefusals;
  verifyOk = false;
  deliver(peer.id, nextSeq(peer.id), { k: 'spakeok', c: 'tag' });
  return { allowed: state.passRefusals === before, peer };
}

// prove runs one try of one pair whose tag the module accepts, which completes
// the proof and is the one reset of the budget.
function prove(id) {
  const peer = pair(id);
  peer.pass = { id: 'run-' + id, mine: 'mine', peerOk: false, finished: true, done: false };
  verifyOk = true;
  deliver(peer.id, nextSeq(peer.id), { k: 'spakeok', c: 'tag' });
  verifyOk = false;
  return peer;
}

// --------------------------------------------------------------- the checks

// ---- a correct passphrase on a fresh room leaves the stored counter at zero
{
  const room = 'fresh-room';
  page(room);
  await handshake.passBudgetLoad(room);
  check(
    'a room this browser never tried starts at zero',
    handshake.own.passTries === 0,
    handshake.own.passTries,
  );

  prove('444444444444');
  await settle();
  check('the proof was accepted', handshake.own.passTries === 0, handshake.own.passTries);
  check(
    'a room whose proof passed stores no counter',
    db.row(room) === undefined,
    db.rows('budget'),
  );
  check(
    'the stored counter of a fresh room is zero',
    handshake.own.passRecorded === 0,
    handshake.own.passRecorded,
  );
}

// ---- the budget is spent, stored, and resumed by the next load
{
  const room = 'spent-room';
  page(room);
  await handshake.passBudgetLoad(room);

  // Spend the page budget with wrong passphrases, each on a fresh peer id. A
  // driver of joins mints ids, so the per-pair cap alone does not stop it.
  let spent = 0;
  for (let i = 0; i < 40 && spent < 24; i++) {
    if (guess('bad' + String(i).padStart(9, '0')).allowed) spent++;
  }
  check('the page budget stops the tries at the cap', spent === 24, spent);
  await settle();
  const stored = db.row(room);
  check('the spent tries are stored under the room id', !!stored, db.rows('budget'));
  check('the stored count is the page cap', stored && stored.tries === 24, stored);

  // The reload: a fresh page over the same database.
  page(room);
  check(
    'a fresh page starts at zero before the read',
    handshake.own.passTries === 0,
    handshake.own.passTries,
  );
  const back = await handshake.passBudgetLoad(room);
  check('the reload reads the budget back', back === 24 && handshake.own.passTries === 24, {
    back,
    passTries: handshake.own.passTries,
  });

  // The reload is refused without a further attempt.
  const after = guess('afterreload1');
  check('a reloaded page with no budget left refuses the try', after.allowed === false, {
    refusals: state.passRefusals,
  });
  check(
    'the refused try is a refusal and not a pass',
    state.passRefusals === 1,
    state.passRefusals,
  );
  await settle();
  check(
    'the stored count did not grow past the cap',
    !!db.row(room) && db.row(room).tries === 24,
    db.row(room),
  );
}

// ---- a proof clears the stored budget, so the next join starts fresh
{
  const room = 'proved-room';
  page(room);
  await handshake.passBudgetLoad(room);
  for (let i = 0; i < 2; i++) guess('weak' + String(i).padStart(9, '0'));
  await settle();
  check('two wrong tries are stored', db.row(room) && db.row(room).tries === 2, db.row(room));

  prove('555555555555');
  await settle();
  check(
    'the proof cleared the page counter',
    handshake.own.passTries === 0,
    handshake.own.passTries,
  );
  check('the proof cleared the stored record', db.row(room) === undefined, db.rows('budget'));

  page(room);
  const again = await handshake.passBudgetLoad(room);
  check('a room whose proof passed loads at zero', again === 0, again);
}

// ---- a record that does not parse is dropped, not read as a budget
{
  const room = 'torn-room';
  page(room);
  db.stores.get('budget').set(room, { tries: 1e9, at: 'yesterday' });
  const back = await handshake.passBudgetLoad(room);
  await settle();
  check(
    'a record above the cap is not read as a budget',
    back === 0 && handshake.own.passTries === 0,
    {
      back,
      passTries: handshake.own.passTries,
    },
  );
  check(
    'a record that does not parse is dropped',
    !db.stores.get('budget').has(room),
    db.rows('budget'),
  );
}

report();
