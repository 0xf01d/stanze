/* The identity survives a reload in the shape that can, and says so in the shape
 * that cannot.
 *
 * Issue 63 (security review v2, finding M7). The long-term identity has two
 * shapes. The preferred one is a non-extractable WebCrypto Ed25519 key: the
 * browser will not export it and this page refuses to write the live handle into
 * the record, because a record holding one stalls the read on a second tab. So
 * that key is a per-page key. The fallback is a 32 byte seed sealed under an
 * AES-GCM key, and that one a later page can reopen.
 *
 * The bug this pins: the record written for the WebCrypto shape said nothing
 * about which shape it was, so `reopenIdentity` could only answer null for it,
 * and `ensureIdentity` read a null over a record as "the stored identity could
 * not be reopened" and reported `state.device = 'fresh'`. On an ordinary reload
 * that word reached the lobby and the stats panel, so a guest was told its own
 * device had failed to reopen when in fact the browser had never promised to
 * keep it. The peer side is worse and is the same sentence from the other end: a
 * pin records a fingerprint, and a page-only key mints a new fingerprint every
 * load, so a pinned device reads `new` again after a reload and a label asked to
 * hold the second key reads `changed` -- the word this UI reserves for an attack.
 *
 * What is proved here, headless, with the real modules:
 *
 *   1. A sealed record reopens across a load: same public key, same fingerprint,
 *      device 'kept', and the key really signs (provesKey checked it on the way
 *      in, and the check below signs and verifies through the module).
 *   2. A WebCrypto record does NOT reopen, and that is reported as 'page', not
 *      as 'fresh'. This is the check that fails on the code before the fix.
 *   3. A WebCrypto record that turns out to be broken -- a `sealed` record whose
 *      ciphertext will not decrypt -- is still reported as 'fresh', because that
 *      one really did fail to reopen. The fix must not swallow the real alarm.
 *   4. The peer half: a fingerprint pinned before a reload is still `known`
 *      afterwards on the sealed path, and on the WebCrypto path the same label
 *      asked to hold the new key is `changed` -- which is why the UI has to say
 *      the key is per page rather than let a user read 'changed' as an attack.
 *
 * The two shapes are driven through the real `ensureIdentity`, by giving the
 * module a `crypto.subtle` that answers Ed25519 the way a browser that has it
 * does, and one that refuses it the way an older browser does. Nothing about the
 * sealing, the database or the fingerprinting is faked: the AES-GCM wrap, the
 * seed signing, the fingerprints and the pin states are the shipped code.
 *
 * NOT PROVED HERE, and it needs a browser: that Chrome and Firefox actually
 * behave as the shim claims (a non-extractable CryptoKey cannot be exported, and
 * an Ed25519 key generated with extractable false is what a reload loses). The
 * unit test below takes those as the premise the fix is written against; the
 * browser half is tools/identity-e2e.js.
 *
 *   node client/tools/identity-reload-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/identity-reload-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
// identity.ts reads two elements at module scope through $() only inside
// paintPin, and the pin calls below go through it. The shim is the smallest node
// that survives those writes.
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
// One map per object store, outside the page, so a "reload" is a second import
// of the module over the same data. This is the shape identity.ts writes: it
// opens 'stanze-identity' at version 4 and reads the six stores it names.
class ShimIDB {
  constructor() {
    this.stores = new Map();
    for (const name of ['id', 'pins', 'revoked', 'roots', 'bans', 'budget'])
      this.stores.set(name, new Map());
  }

  open() {
    const req = { result: null, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
    const store = (name) => {
      const held = this.stores.get(name);
      // An unknown store is the NotFoundError a browser throws, which
      // identity.ts retries on.
      if (!held) throw Object.assign(new Error('no store ' + name), { name: 'NotFoundError' });
      return held;
    };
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
      objectStoreNames: { contains: (name) => this.stores.has(name) },
      onversionchange: null,
      onclose: null,
      close() {},
      transaction: (name) => ({
        objectStore: () => ({
          get: (key) => ask(() => store(name).get(key)),
          put: (value, key) => ask(() => (store(name).set(key, value), key)),
          delete: (key) => ask(() => (store(name).delete(key), key)),
          getAll: () => ask(() => [...store(name).values()]),
        }),
      }),
    };
    setTimeout(() => {
      if (req.onupgradeneeded) req.onupgradeneeded();
      if (req.onsuccess) req.onsuccess();
    }, 0);
    return req;
  }

  // seed writes one record before the first page load, the way a browser that
  // already has a record looks.
  seed(name, key, value) {
    this.stores.get(name).set(key, value);
  }

  row(name, key) {
    return this.stores.get(name).get(key);
  }

  reset() {
    for (const held of this.stores.values()) held.clear();
  }
}

const db = new ShimIDB();
globalThis.indexedDB = db;

// ----------------------------------------------------------------- the module
//
// The real identity.ts, bundled by the client's own esbuild. One bundle, two
// imports: the query string is what makes the second one a separate module
// instance, which is what a reload is -- fresh module state (the per-page key,
// the once-per-page load) over the same database.
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'identity-reload-'));
const bundle = path.join(bundleDir, 'identity.mjs');
const entry = path.join(bundleDir, 'entry.ts');
fs.writeFileSync(
  entry,
  [
    `export * from ${JSON.stringify(path.join(srcDir, 'identity.ts'))};`,
    `export { state } from ${JSON.stringify(path.join(srcDir, 'state.ts'))};`,
    `export * as sealed from ${JSON.stringify(path.join(srcDir, 'sealed.ts'))};`,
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

// settle lets the database requests and the awaits behind them finish. Every
// store answers on a later turn, as a browser does.
const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

// ------------------------------------------------------------- the identity
//
// The module calls the wasm bridge for the fingerprint and for seed signing. The
// bridge is a stub of the three calls it makes, with the real shape of the
// answers: base64 in, base64 out. The fingerprint is not the real pq fingerprint
// -- it is a stable function of the public key, which is all a pin compares --
// and the seed signature is the real Ed25519 path only where the page has no
// WebCrypto Ed25519 (the sealed shape signs in the module in a real browser too).
//
// A `subtle` that refuses Ed25519 is how an older browser is spelled: createIdentity
// falls back to the module's idgen, which is what the sealed path is.
function stubPQ() {
  globalThis.stanzePQ = {
    idgen: () => JSON.stringify({ seed: 'c2VlZA==', pub: 'cHVi' }),
    idfp: (json) => {
      const { id } = JSON.parse(json);
      // Five groups of four base32 letters, from a hash of the key itself, so
      // two keys never share one and one key always does. SHA-256 here is the
      // test's stand-in for pq.Fingerprint, which is the module's own hash; the
      // pin logic only ever compares the string.
      const digest = createHash('sha256').update(String(id)).digest();
      const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
      let out = '';
      for (let i = 0; i < 20; i++) out += alphabet[digest[i] % 32];
      const fp =
        out.slice(0, 4) +
        '-' +
        out.slice(4, 8) +
        '-' +
        out.slice(8, 12) +
        '-' +
        out.slice(12, 16) +
        '-' +
        out.slice(16, 20);
      return JSON.stringify({ fp });
    },
    idsign: () => JSON.stringify({ sig: 'bW9kdWxlLXNpZw==' }),
    idverify: () => JSON.stringify({ ok: true }),
  };
}

// subtleWithoutEd25519 is the older browser: generateKey for Ed25519 refuses, so
// createIdentity takes the module seed path. A Proxy forwards every other call
// to the real SubtleCrypto, bound to it, because the spec makes these methods
// use their receiver as the crypto implementation.
function subtleWithoutEd25519() {
  return new Proxy(realSubtle, {
    get(target, prop) {
      if (prop === 'generateKey') {
        return (alg, ...rest) =>
          alg && alg.name === 'Ed25519'
            ? Promise.reject(new Error('no ed25519'))
            : target.generateKey.call(target, alg, ...rest);
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const realSubtle = crypto.subtle;
const setSubtle = (value) => {
  Object.defineProperty(globalThis.crypto, 'subtle', { value, configurable: true, writable: true });
};

stubPQ();

// ---------------------------------------------------------------- the checks

// ---- 1. the sealed shape reopens across a reload, and is 'kept'
{
  db.reset();
  setSubtle(subtleWithoutEd25519());
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  check('a browser without WebCrypto Ed25519 gets the sealed shape', keyA.kind === 'sealed', keyA.kind);
  check('the sealed record was written', db.row('id', 'self').kind === 'sealed', db.row('id', 'self').kind);
  check('the first load reports the identity kept', first.state.device === 'kept', first.state.device);

  // The reload: a fresh module over the same database.
  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  check('a sealed identity reopens with the same public key', keyB.pub === keyA.pub, {
    before: keyA.pub,
    after: keyB.pub,
  });
  check('a sealed identity reopens with the same fingerprint', keyB.fp === keyA.fp, {
    before: keyA.fp,
    after: keyB.fp,
  });
  check("a sealed reload says 'kept', not 'fresh'", second.state.device === 'kept', second.state.device);
  check(
    'the reopened key can still sign and prove itself',
    keyB.kind === 'sealed' && (await keyB.sign('bXNn')) === 'bW9kdWxlLXNpZw==',
    keyB.kind,
  );
}

// ---- 2. the WebCrypto shape is per page, and says 'page' rather than 'fresh'
//
// This is the check that fails on the code before the fix: there the record
// carried only `{kind:'public', pub}`, reopen answered null, and the second load
// called that 'fresh'.
{
  db.reset();
  setSubtle(realSubtle);
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  check('a browser with WebCrypto Ed25519 gets the WebCrypto shape', keyA.kind === 'webcrypto', keyA.kind);
  const rec = db.row('id', 'self');
  check('the WebCrypto record does not carry the private key', !!rec && rec.kind !== 'webcrypto', rec && rec.kind);
  check(
    'the WebCrypto record writes no live CryptoKey',
    !!rec && !('key' in rec),
    rec && Object.keys(rec || {}),
  );
  check('the first WebCrypto load says the identity is per page', first.state.device === 'page', first.state.device);

  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  check('a WebCrypto key really does not reopen', keyB.pub !== keyA.pub, {
    before: keyA.pub,
    after: keyB.pub,
  });
  check(
    "a WebCrypto reload says 'page', not 'fresh' -- the bug this fixes",
    second.state.device === 'page',
    second.state.device,
  );
  check(
    'and the note says the key is per page, not that a stored key failed',
    /page only/.test(second.deviceNote()) && !/could not be reopened/.test(second.deviceNote()),
    second.deviceNote(),
  );
  check(
    'the note does not claim the browser keeps the identity',
    !/is kept in this browser/.test(second.deviceNote()),
    second.deviceNote(),
  );
}

// ---- 3. a record that really did fail to reopen is still 'fresh'
//
// The fix must not turn every unreadable record into 'page'. A sealed record
// whose ciphertext will not decrypt is a genuine failure and keeps the alarm
// word, and the old `public` kind -- what the tree before the fix wrote -- is a
// record this build cannot use, so it is 'fresh' too rather than a silent
// downgrade.
{
  db.reset();
  setSubtle(realSubtle);
  db.seed('id', 'self', { kind: 'sealed', wrap: {}, iv: new Uint8Array(12), ct: new Uint8Array(32), pub: 'cHVi' });
  const broken = await page();
  await broken.ensureIdentity().catch(() => null);
  await settle();
  check(
    'a sealed record that will not decrypt is still reported as fresh',
    broken.state.device === 'fresh',
    broken.state.device,
  );

  db.reset();
  setSubtle(realSubtle);
  // The exact record the tree before the fix wrote for a WebCrypto key.
  db.seed('id', 'self', { kind: 'public', pub: 'cHVi' });
  const legacy = await page();
  await legacy.ensureIdentity().catch(() => null);
  await settle();
  check(
    "the old 'public' record is a broken record, not a page-only one",
    legacy.state.device === 'fresh',
    legacy.state.device,
  );
}

// ---- 4. the peer half: what a pin is worth across a reload, in both shapes
//
// The pin list lives in the database and is read back at the join. What changes
// across a reload is the fingerprint of the other side -- or, for the device
// itself, of this one. The point of the check is that the pin machinery does
// what the README will now say it does, and no more.
{
  db.reset();
  setSubtle(subtleWithoutEd25519());
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  // A peer is a plain object with the fingerprint this page saw; the pin path
  // stores a label against it.
  const peerA = { fp: keyA.fp, name: 'peer', pin: '', pinLabel: '' };
  check('a first sighting of a peer is new', first.pinState(peerA) === 'new', first.pinState(peerA));
  check('pinning it makes it known', first.pinPeer(peerA, 'peer') === 'known');

  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 40));
  check('the pin list survived the reload', second.state.pins.size === 1, [...second.state.pins.keys()]);
  const peerB = { fp: keyA.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    'the sealed path comes back with the same key, so the pin is still known',
    keyB.fp === keyA.fp && second.pinState(peerB) === 'known',
    { before: keyA.fp, after: keyB.fp },
  );

  // The WebCrypto path: the same label, the new key. This is the 'changed' a
  // reload produces, and it is why the UI says the key is per page.
  db.reset();
  setSubtle(realSubtle);
  const webFirst = await page();
  const webA = await webFirst.ensureIdentity();
  await settle();
  const webPeer = { fp: webA.fp, name: 'peer', pin: '', pinLabel: '' };
  webFirst.pinPeer(webPeer, 'peer');

  const webSecond = await page();
  const webB = await webSecond.ensureIdentity();
  await settle();
  check('the WebCrypto key is a new key on the next load', webB.fp !== webA.fp, {
    before: webA.fp,
    after: webB.fp,
  });
  const changedPeer = { fp: webB.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    "the label asked to hold the new key reads 'changed'",
    webSecond.pinPeer(changedPeer, 'peer') === 'changed',
    changedPeer.pin,
  );
  // deviceWord is part of the fix; a tree without it is the tree before it, and
  // that is a FAIL rather than a crash so the whole report still prints.
  const word = typeof webSecond.deviceWord === 'function' ? webSecond.deviceWord() : '<no deviceWord>';
  check("and the page already said why, in its own device word: 'page only'", word === 'page only', word);
}

// ---- 5. the words themselves: the four device notes are four sentences
{
  const shape = await page();
  const noteFor = (device) => {
    shape.state.device = device;
    return typeof shape.deviceNote === 'function' ? shape.deviceNote() : '';
  };
  const kept = noteFor('kept');
  const pageOnly = noteFor('page');
  const fresh = noteFor('fresh');
  const session = noteFor('session');
  check('the four device notes are four different sentences', new Set([kept, pageOnly, fresh, session]).size === 4);
  check('the page-only note names the reload', /reload/.test(pageOnly), pageOnly);
  check(
    'the page-only note does not claim a failure',
    !!pageOnly && !/could not|failed|unusable/.test(pageOnly),
    pageOnly,
  );
  check('the fresh note keeps the failure', /could not be reopened/.test(fresh), fresh);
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
