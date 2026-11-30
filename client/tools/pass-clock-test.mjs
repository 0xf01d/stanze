/* The passphrase window is the pair's, the budget is the page's.
 *
 * PASS_SPEND_MS is the deliberate cost of one passphrase exchange, and it used
 * to be one clock per page (state.passLast): a page that had just started the
 * exchange of one pair held every other pair behind that same window, so with N
 * pairs already keyed a new pair could wait up to N windows before its own
 * exchange might begin (#255).
 *
 * The clock is the pair's now (peer.passLast). This file pins both halves of
 * that sentence, through the real modules:
 *
 *   (a) two peers of one page begin their exchanges in the same turn, so they
 *       are not serialised against each other; and a pair that just spent its
 *       own window is still held, so the pacing was moved and not removed;
 *   (b) the page still spends PASS_PAGE_TRIES tries and no more: the try of the
 *       (PASS_PAGE_TRIES+1)th pair is refused exactly as it was, the pair is
 *       closed, and a page at the cap begins no exchange at all.
 *
 * A pair reaches the exchange the way the socket reaches it: an `ok` handshake
 * frame delivered to sealedHandleOpaque. The module stub answers the gate calls;
 * nothing here negotiates a connection and no browser is started.
 *
 *   node client/tools/pass-clock-test.mjs
 */
'use strict';

import { check, client, deliver, pair, report, state, useState } from './pair-harness.mjs';

const { handshake } = client;

// The gate calls this path makes: the proof checks out, and the exchange starts
// with the id the module hands back. spakeverify is the one answer that decides
// a pass or a fail for this page, so the blocks below set it per use.
let verifyOk = true;
globalThis.stanzePQ = {
  ...globalThis.stanzePQ,
  proved: () => JSON.stringify({ ok: true }),
  spakestart: () => JSON.stringify({ id: 'run', msg: 'M' }),
  spakefinish: () => JSON.stringify({ conf: 'C' }),
  spakeverify: () => JSON.stringify({ ok: verifyOk }),
};

globalThis.WebSocket = { OPEN: 1 };

// --------------------------------------------------------------- the database
//
// The budget is written to the browser's one local database, one map per object
// store, in the request shape identity.ts uses. A page that can not keep a
// record keeps no budget, so a shim that answers is what lets a spend be read
// back the way a reload would read it.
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
}

globalThis.indexedDB = new ShimIDB();

// settle lets the page finish the turn it was handed: the keys of a pair resolve
// in a microtask, so the exchange that follows the proof begins a turn later.
const settle = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms));

// --------------------------------------------------------------- the fixture

// The sealed frames the page put on the wire since the last page() call. `to`
// names the pair a frame went to, which is how a start is attributed to one peer.
const wire = [];

// A counter per pair: the socket is ordered and each pair counts its own frames.
const seqOf = new Map();

function nextSeq(id) {
  const n = (seqOf.get(id) || 0) + 1;
  seqOf.set(id, n);
  return n;
}

// page is a joined page ready for pairs: a room id, the room scalar, a socket
// that records what it sends, a worker that answers the key install, and no
// pair yet.
function page(room) {
  useState();
  state.room = room;
  state.w = 'room-scalar';
  state.leaving = false;
  handshake.own.passTries = 0;
  handshake.own.passRecorded = 0;
  state.passRefusals = 0;
  state.ws = { readyState: 1, send: (raw) => wire.push(JSON.parse(raw)) };
  // The real worker answers a key import with `keys-ok`; here the answer is the
  // resolution itself, which is the only thing the page waits on.
  state.worker = {
    postMessage: (msg) => {
      if (msg.type !== 'keys') return;
      const waiting = state.keyWait.get(msg.pair);
      if (!waiting) return;
      state.keyWait.delete(msg.pair);
      setTimeout(() => waiting.resolve(true), 0);
    },
    terminate: () => {},
    addEventListener: () => {},
  };
  state.peers.clear();
  seqOf.clear();
  wire.length = 0;
  return state;
}

// release drops the holds a page is still retrying, so a test that ends leaves
// no timer behind: a held pair is retried once a window, six times.
function release() {
  for (const peer of state.peers.values()) {
    for (const timer of peer.passHold || []) clearTimeout(timer);
    peer.passHold = [];
  }
}

// framesTo is how many sealed frames went to one pair.
function framesTo(id) {
  return wire.filter((frame) => frame.t === 'enc' && frame.to === id).length;
}

// started answers whether this pair's exchange has begun. The first frame of an
// exchange is the one sealedStartPass sends to that pair, and the exchange is
// the only thing this fixture sends on a pair, so a frame to a pair is a start.
function started(id) {
  return framesTo(id) >= 1;
}

// begin takes one pair to the point the exchange is decided: keys in the page,
// the transcript the proof names, and the peer's own `ok` handshake frame
// arriving from the socket. `spent` is how long ago this pair's window is taken
// to have started.
function begin(id, spent = 0) {
  const peer = pair(id);
  peer.pub = { x: 'peer-x', m: 'peer-m', id: 'peerkey-' + id, sid: state.sid };
  peer.transcript = 'transcript';
  peer.confirmed = false;
  peer.pass = null;
  peer.passLast = spent;
  handshake.sealedHandleOpaque(
    id,
    client.sealed.encOpaque({ k: 'ok', c: 'tag', sid: state.sid, sig: 'sig' }),
  );
  return peer;
}

// guess spends one try of one pair: a spakeok frame whose tag the module answers
// as wrong. It answers whether the page could afford the try, which is what the
// budget decides, and a refused try is what closes the pair.
function guess(id) {
  const peer = pair(id);
  peer.pass = { id: 'run-' + id, mine: 'mine', peerOk: false, finished: true, done: false };
  const before = state.passRefusals;
  verifyOk = false;
  deliver(peer.id, nextSeq(peer.id), { k: 'spakeok', c: 'tag' });
  verifyOk = true;
  return { allowed: state.passRefusals === before, peer };
}

// A peer id the module accepts: twelve digits, minted in order.
const peerId = (n) => String(n).padStart(12, '0');

// PASS_PAGE_TRIES as the issue names it. It is a module constant and not
// exported, so the page is asked for the same number the reader of handshake.ts
// reads.
const PASS_PAGE_TRIES = 24;

// ------------------------------------------------------------ (a) two peers

// The shape the issue reports: pairs arrive one after another on one page, and
// each exchange must begin in its own turn, not a window after the last.
{
  page('clock-room');

  begin(peerId(2));
  await settle();
  check('the first pair begins its exchange', started(peerId(2)), handshake.own.passTries);

  begin(peerId(3));
  await settle();
  check(
    'a second pair begins its exchange in the same turn',
    started(peerId(3)),
    handshake.own.passTries,
  );

  begin(peerId(4));
  await settle();
  check(
    'a third pair begins its exchange in the same turn',
    started(peerId(4)),
    handshake.own.passTries,
  );

  check(
    'each pair got one frame of its own',
    [2, 3, 4].every((n) => framesTo(peerId(n)) === 1),
    {
      wire: wire.length,
    },
  );
  // The serial clock queued a pair behind a window; nothing of this page's three
  // may be sitting on that queue, or the third guest is waiting for a timer and
  // not for its exchange.
  check(
    'none of the three is queued on a hold',
    [2, 3, 4].every((n) => !(state.peers.get(peerId(n)).passHold || []).length),
    [2, 3, 4].map((n) => (state.peers.get(peerId(n)).passHold || []).length),
  );
  release();
}

// The pacing was moved, not removed: a pair whose own window has just begun is
// held even while another pair of the page may start.
{
  page('held-room');

  begin(peerId(5), Date.now());
  await settle();
  check(
    'a pair that just spent its own window begins nothing',
    !started(peerId(5)),
    handshake.own.passTries,
  );
  check('and nothing left the page for it', framesTo(peerId(5)) === 0, wire.length);

  begin(peerId(6), 0);
  await settle();
  check(
    'a pair whose window is clear begins alongside it',
    started(peerId(6)),
    handshake.own.passTries,
  );
  check('the held pair is still held and still unstarted', !started(peerId(5)), {
    five: framesTo(peerId(5)),
    six: framesTo(peerId(6)),
  });
  release();
}

// ------------------------------------------------------------ (b) the budget

// PASS_PAGE_TRIES is the page's and is unchanged: the pairs it can afford spend
// a try each, the one after it is refused, and the pair the refusal closes is
// the same pair the refusal always closed.
{
  page('cap-room');

  // One allowed try on a fresh pair at a time, until the page holds the cap: a
  // driver of joins mints ids, so the per-pair cap alone is not what stops it.
  let allowed = 0;
  for (let i = 0; i < 40 && allowed < PASS_PAGE_TRIES; i++) {
    if (guess(peerId(100 + i)).allowed) allowed++;
  }
  check('the page spends the cap and stops there', allowed === PASS_PAGE_TRIES, allowed);
  check(
    'the page counter is the cap',
    handshake.own.passTries === PASS_PAGE_TRIES,
    handshake.own.passTries,
  );

  // The refusal path, unchanged: a proof frame the page has no try for is
  // refused, counted, and closes the pair.
  const over = guess(peerId(200));
  check('the (cap+1)th try is refused', over.allowed === false, state.passRefusals);
  check('the refused pair is closed', over.peer.pc === null && over.peer.keys === null, {
    pc: !!over.peer.pc,
    keys: !!over.peer.keys,
  });
  check('the refusal counted once per refused pair', state.passRefusals === 1, state.passRefusals);

  // And a page at the cap begins no exchange at all, however clear the window.
  begin(peerId(201), 0);
  await settle();
  check(
    'a pair of a page at the cap begins no exchange',
    !started(peerId(201)),
    handshake.own.passTries,
  );
  check('and no frame left the page for it', framesTo(peerId(201)) === 0, wire.length);
  release();
}

report();
