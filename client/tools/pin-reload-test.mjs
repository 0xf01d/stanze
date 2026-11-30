/*
 * The pin across a reload: what a pinned device really survives, in both shapes.
 *
 * Issue 63 (security review v2, finding M7). The finding was that the pin list
 * survives a reload and the fingerprint beside it does not, on the preferred
 * identity shape. A browser that signs with WebCrypto held a non-extractable
 * Ed25519 key, the record kept only its public half, and a reload minted a fresh
 * key. So a peer that was `known` came back `new`, and a label asked to hold the
 * new key came back `changed` -- the word this UI reserves for an attack. A
 * guest who had learned that `changed` means something saw it on an ordinary F5.
 *
 * The fix is a mechanism, not a smaller promise: a seed is kept, sealed, and a
 * load re-derives the handle from it. The page signs with a non-extractable
 * WebCrypto key and the record holds no CryptoKey, so the two properties are
 * both kept:
 *
 *   - the secret on disk is 32 bytes under an AES-GCM key the browser will not
 *     export, exactly as the fallback seed already was;
 *   - what the page signs with is a non-extractable handle, so no script can
 *     export the key in use, and no load hands one to the next.
 *
 * What is proved here, headless, with the real module:
 *
 *   1. A WebCrypto identity reopens across a load: same public key, same
 *      fingerprint, device 'kept'. This is the case that used to be dead.
 *   2. The page still signs with a non-extractable handle: exported, the handle
 *      it holds refuses, while the key really signs and verifies.
 *   3. The record holds no CryptoKey, so the second-tab stall the earlier fix
 *      addressed is not back.
 *   4. The pin half, which is the point: a fingerprint pinned before the reload
 *      is still `known` after it, and the label is not asked to hold a second
 *      key. No false 'changed' on a reload.
 *   5. A sealed-seed browser still reopens, unchanged.
 *   6. A record that really did break -- a sealed blob that will not decrypt, or
 *      the old public-half-only record -- is still reported as such, and the
 *      real alarm is not swallowed by the new path.
 *   7. Issue 224: the record the build before the envelope moved wrote -- a live
 *      AES-GCM CryptoKey inside the row it wraps -- is not merely read, it is
 *      rewritten: the row that a load leaves behind holds no CryptoKey, the
 *      wrapping key has moved to the standalone store, and the row it wrote
 *      still reopens. This is the property the earlier checks asserted on a
 *      fresh row and which nothing tested on an upgraded one.
 *
 * The module is the shipped `identity.ts`, bundled by the client's own esbuild.
 * A "reload" is a second import of that bundle over the same database, so module
 * state is really lost; the AES-GCM wrap, the seed, the fingerprints and the pin
 * states are the shipped code. WebCrypto is the real Node implementation.
 *
 * NOT PROVED HERE, and it needs a browser: that Chrome and Firefox clone the
 * sealed record and the wrapping key across a real tab. The unit test takes the
 * storage behaviour as its premise and drives the logic; the browser half is
 * tools/e2e/identity-e2e.js.
 *
 *   node client/tools/pin-reload-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/pin-reload-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import nodeCrypto from 'node:crypto';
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

// verify is the question a peer asks of a handshake signature, answered by the
// bridge installed above: does this signature belong to this key?
function verify(pub, msg, sig) {
  try {
    return (
      JSON.parse(globalThis.stanzePQ.idverify(JSON.stringify({ id: pub, msg, sig }))).ok === true
    );
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the DOM
//
// identity.ts reaches for elements only inside paintPin, and the pin calls go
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
// One map per object store, outside the page, so a "reload" is a second import
// of the module over the same data. The shape is the one identity.ts opens, at
// the version this build writes.
const STORES = ['id', 'pins', 'revoked', 'roots', 'bans', 'budget', 'idwrap', 'legacy'];
class ShimIDB {
  constructor() {
    this.stores = new Map();
    for (const name of STORES) this.stores.set(name, new Map());
  }

  open() {
    const req = {
      result: null,
      error: null,
      onsuccess: null,
      onerror: null,
      onupgradeneeded: null,
    };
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
      // Version 6 adds 'legacy', the pins of the build before it; the shim keeps
      // one map per store it is asked for.
      createObjectStore: (name) => {
        if (!this.stores.has(name)) this.stores.set(name, new Map());
        return { name };
      },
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
// A second tab of the same browser is exactly this: another caller of open()
// over the same maps. It is the read that stalled once a record held a
// CryptoKey, so the reload below opens the database twice on purpose.

// ----------------------------------------------------------------- the module
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-reload-'));
const bundle = path.join(bundleDir, 'identity.mjs');
const entry = path.join(bundleDir, 'entry.ts');
fs.writeFileSync(
  entry,
  [
    `export * from ${JSON.stringify(path.join(srcDir, 'state/identity.ts'))};`,
    `export { state } from ${JSON.stringify(path.join(srcDir, 'state/state.ts'))};`,
    `export { own } from ${JSON.stringify(path.join(srcDir, 'state/identity.ts'))};`,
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
  load++;
  return import(bundle + '?page=' + load);
}

// settle lets the database requests and the awaits behind them finish. Every
// store answers on a later turn, as a browser does.
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

// ------------------------------------------------------------- the wasm bridge
//
// The module calls the bridge for the fingerprint and for signing. The
// fingerprint is a stable function of the public key, which is all a pin
// compares.
//
// Signing and verifying are the real arithmetic, not a constant: node has
// Ed25519 synchronously and a raw 32 byte key is one fixed DER prefix away from
// a KeyObject. This used to answer `sig: 'module-sig'` and `ok: true`, which is
// why this file's own "the reopened sealed key still signs" check passed on a
// seed the page had already filled with zeros (issue 222): the stub never read
// the seed, so it could not tell a key from 32 bytes of nothing.
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

function stubPQ() {
  globalThis.stanzePQ = {
    // A real key in the module's own encoding: the seed is the tail of the
    // pkcs8, the public half is the raw 32 bytes of the spki.
    idgen: () => {
      const pair = nodeCrypto.generateKeyPairSync('ed25519');
      const seed = Buffer.from(pair.privateKey.export({ format: 'der', type: 'pkcs8' })).subarray(
        PKCS8_ED25519.length,
      );
      const pub = Buffer.from(pair.publicKey.export({ format: 'der', type: 'spki' })).subarray(
        SPKI_ED25519.length,
      );
      return JSON.stringify({ seed: seed.toString('base64'), pub: pub.toString('base64') });
    },
    idfp: (json) => {
      const { id } = JSON.parse(json);
      const digest = createHash('sha256').update(String(id)).digest();
      const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
      let out = '';
      for (let i = 0; i < 20; i++) out += alphabet[digest[i] % 32];
      const fp = [0, 4, 8, 12, 16].map((i) => out.slice(i, i + 4)).join('-');
      return JSON.stringify({ fp });
    },
    // The seed in, a signature out. A zeroed seed is a valid seed, so this
    // answers with a signature that verifies under the key of 32 zero bytes and
    // under nothing else -- which is what makes it useful as a check.
    idsign: (json) => {
      const { seed, msg } = JSON.parse(json);
      const raw = Buffer.from(String(seed || ''), 'base64');
      if (raw.length !== 32) return JSON.stringify({ error: 'bad seed' });
      const key = nodeCrypto.createPrivateKey({
        key: Buffer.concat([PKCS8_ED25519, raw]),
        format: 'der',
        type: 'pkcs8',
      });
      const sig = nodeCrypto.sign(null, Buffer.from(String(msg || ''), 'base64'), key);
      return JSON.stringify({ sig: sig.toString('base64') });
    },
    idverify: (json) => {
      const { id, msg, sig } = JSON.parse(json);
      const raw = Buffer.from(String(id || ''), 'base64');
      if (raw.length !== 32) return JSON.stringify({ ok: false, error: 'bad id' });
      const key = nodeCrypto.createPublicKey({
        key: Buffer.concat([SPKI_ED25519, raw]),
        format: 'der',
        type: 'spki',
      });
      try {
        const ok = nodeCrypto.verify(
          null,
          Buffer.from(String(msg || ''), 'base64'),
          key,
          Buffer.from(String(sig || ''), 'base64'),
        );
        return JSON.stringify({ ok });
      } catch {
        return JSON.stringify({ ok: false });
      }
    },
  };
}

// subtleWithoutEd25519 is the older browser: generateKey for Ed25519 refuses, so
// createIdentity takes the module seed path.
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

// ---- 1. a WebCrypto identity reopens across a load, and is 'kept'
//
// This is the case the issue is about. Before the fix the record held the
// public half alone, so this load minted a new key and said 'page' (and, before
// that, 'fresh').
{
  db.reset();
  setSubtle(realSubtle);
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  check(
    'a browser with WebCrypto Ed25519 gets the WebCrypto shape',
    keyA.kind === 'webcrypto',
    keyA.kind,
  );
  check('the first load reports the identity kept', first.own.device === 'kept', first.own.device);

  const rec = db.row('id', 'self');
  check('the WebCrypto record is a sealed secret', !!rec && rec.kind === 'sealed', rec && rec.kind);
  check('and it names the shape it holds', !!rec && rec.shape === 'webcrypto', rec && rec.shape);
  check(
    'the record writes no live CryptoKey',
    !!rec && !Object.values(rec).some((v) => v instanceof CryptoKey),
    rec && Object.keys(rec),
  );
  const wrap = db.row('idwrap', 'self');
  check('the wrapping key lives in its own store', wrap instanceof CryptoKey, typeof wrap);
  check(
    'and it is a non-extractable AES key',
    !!wrap && wrap.extractable === false,
    wrap && wrap.extractable,
  );

  // The reload.
  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  check('a WebCrypto identity reopens with the same public key', keyB.pub === keyA.pub, {
    before: keyA.pub,
    after: keyB.pub,
  });
  check('and the same fingerprint', keyB.fp === keyA.fp, { before: keyA.fp, after: keyB.fp });
  check(
    "the reload says 'kept', not 'page' and not 'fresh' -- the bug this fixes",
    second.own.device === 'kept',
    second.own.device,
  );
}

// ---- 2. the page signs with a non-extractable handle, and it really signs
{
  const second = await page();
  const key = await second.ensureIdentity();
  await settle();
  let exported;
  try {
    // The handle the page holds is the one it signs with; a CryptoKey that
    // exposes pkcs8 here is a key any script on this origin can copy.
    await realSubtle.exportKey('pkcs8', await rawHandleOf(key));
    exported = 'exported';
  } catch (err) {
    exported = 'refused:' + (err && err.name);
  }
  check('the key the page signs with cannot be exported', /^refused:/.test(exported), exported);

  const msg = btoa('a transcript');
  const sig = await key.sign(msg);
  check('the key really signs', typeof sig === 'string' && sig.length > 0, sig && sig.slice(0, 12));
  const pubRaw = Uint8Array.from(atob(key.pub), (c) => c.charCodeAt(0));
  const verifier = await realSubtle.importKey('raw', pubRaw, { name: 'Ed25519' }, true, ['verify']);
  const ok = await realSubtle.verify(
    { name: 'Ed25519' },
    verifier,
    Uint8Array.from(atob(sig), (c) => c.charCodeAt(0)),
    Uint8Array.from(atob(msg), (c) => c.charCodeAt(0)),
  );
  check('and the signature verifies under the public key it publishes', ok === true, ok);
}

// rawHandleOf digs the signing handle out of the key object the module returns.
// The module does not publish it, so the check asks the only way a page could:
// through the sign call it exposes, with a spy on subtle.sign.
async function rawHandleOf(key) {
  let seen = null;
  const real = realSubtle.sign;
  const spy = new Proxy(realSubtle, {
    get(target, prop) {
      if (prop === 'sign') {
        return (alg, handle, data) => {
          seen = handle;
          return target.sign.call(target, alg, handle, data);
        };
      }
      const value = target[prop];
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  setSubtle(spy);
  try {
    await key.sign(btoa('probe'));
  } finally {
    setSubtle(realSubtle);
  }
  return seen || real;
}

// ---- 3. the peer half: a pinned fingerprint is still known after a reload
//
// The pin list survived a reload before this change; the fingerprint beside it
// did not, so a pinned peer came back `new` and its label `changed`. This is the
// check that proves the sentence the README now makes.
//
// A pin is one key in one room (pin-scope-test.mjs), and a reload is a reload of
// the same room: the page loads the store before it knows the room, so the room
// is set on both pages here, the way the join sets it before the first proof.
const ROOM = 'pinreload2qaaaaaaaaaaaaaaa';
{
  db.reset();
  setSubtle(realSubtle);
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  first.state.room = ROOM;
  const peerA = { fp: keyA.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    'a first sighting of a peer is new',
    first.pinState(peerA) === 'new',
    first.pinState(peerA),
  );
  check('pinning it makes it known', first.pinPeer(peerA, 'peer') === 'known');

  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  second.state.room = ROOM;
  check('the pin list survived the reload', second.own.pins.size === 1, [
    ...second.own.pins.keys(),
  ]);
  const peerB = { fp: keyA.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    'the pinned peer is still known after the reload, on a WebCrypto browser',
    keyB.fp === keyA.fp && second.pinState(peerB) === 'known',
    { before: keyA.fp, after: keyB.fp, state: second.pinState(peerB) },
  );
  // And the reload must not fire the alarm: the label is asked to hold the same
  // key it already held, which is not a change.
  const again = { fp: keyB.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    'a reload is not reported as an identity change',
    second.pinPeer(again, 'peer') === 'known',
    again.pin,
  );
  check(
    'and a pin that names the old key still resolves to its label',
    second.pinLabelOf(peerB) === 'peer',
    second.pinLabelOf(peerB),
  );
}

// ---- 4. the sealed fallback still reopens, unchanged
{
  db.reset();
  setSubtle(subtleWithoutEd25519());
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  check(
    'a browser without WebCrypto Ed25519 gets the sealed shape',
    keyA.kind === 'sealed',
    keyA.kind,
  );

  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  check(
    'the sealed identity still reopens with the same key',
    keyB.pub === keyA.pub && keyB.fp === keyA.fp && second.own.device === 'kept',
    { before: keyA.fp, after: keyB.fp, device: second.own.device },
  );
  check(
    'the reopened sealed key still signs for its own public key',
    keyB.kind === 'sealed' && verify(keyB.pub, 'bXNn', await keyB.sign('bXNn')),
    { kind: keyB.kind, pub: keyB.pub },
  );
}

// ---- 5. the real alarm is not swallowed
//
// The fix rewrites the reopen path, so the case it must not lose is the one
// where a record really did fail: a sealed blob that will not decrypt, and the
// record an older build wrote for a WebCrypto key (public half, no secret).
{
  db.reset();
  setSubtle(realSubtle);
  db.seed('id', 'self', {
    kind: 'sealed',
    shape: 'webcrypto',
    iv: new Uint8Array(12),
    ct: new Uint8Array(64),
    pub: 'cHVi',
  });
  const broken = await page();
  await broken.ensureIdentity().catch(() => null);
  await settle();
  check(
    'a sealed record that will not decrypt is still reported as fresh',
    broken.own.device === 'fresh',
    broken.own.device,
  );

  // The record the build before this one wrote: the public half, by design.
  db.reset();
  setSubtle(realSubtle);
  db.seed('id', 'self', { kind: 'page', pub: 'cHVi' });
  const legacy = await page();
  const legacyKey = await legacy.ensureIdentity().catch(() => null);
  await settle();
  check(
    "the old public-half-only record is named 'page', not a broken key",
    legacy.own.device === 'page',
    legacy.own.device,
  );
  check(
    'and the load it makes is a working key that is written for the next one',
    !!legacyKey && db.row('id', 'self').kind === 'sealed',
    { kind: db.row('id', 'self').kind, pub: legacyKey && legacyKey.pub },
  );

  // That next one must open: the legacy upgrade is not a one-way door.
  const after = await page();
  const afterKey = await after.ensureIdentity();
  await settle();
  check(
    'the load after the legacy record reopens the key it wrote',
    afterKey.pub === legacyKey.pub && after.own.device === 'kept',
    { before: legacyKey.pub, after: afterKey.pub, device: after.own.device },
  );
}

// ---- 6. two tabs: the record is read twice, and neither read stalls
//
// 2633607 fixed a stall where a record holding a live CryptoKey never answered
// a second tab's read. The envelope keeps the CryptoKey in its own store and the
// `id` record free of one, so the same read answers twice. This drives that
// shape: two pages over one database, both settling inside the deadline.
{
  db.reset();
  setSubtle(realSubtle);
  const a = await page();
  const keyA = await a.ensureIdentity();
  await settle();
  const started = Date.now();
  const b = await page();
  const keyB = await b.ensureIdentity();
  await settle();
  const took = Date.now() - started;
  check('a second tab gets the identity', !!keyB && !!keyB.fp, keyB && keyB.fp);
  check('and it is the same key, not a stranger', keyB.pub === keyA.pub, {
    a: keyA.fp,
    b: keyB.fp,
  });
  check('the second read answered, it did not stall', took < 1200, took + 'ms');
}

// ---- 7. the words: the four device notes are four sentences, none a lie
{
  const shape = await page();
  const noteFor = (device) => {
    shape.own.device = device;
    return shape.deviceNote();
  };
  const kept = noteFor('kept');
  const pageOnly = noteFor('page');
  const fresh = noteFor('fresh');
  const session = noteFor('session');
  check(
    'the four device notes are four different sentences',
    new Set([kept, pageOnly, fresh, session]).size === 4,
  );
  check('the page note names the reload', /reload/.test(pageOnly), pageOnly);
  check(
    'the page note does not claim a failure',
    !/could not|failed|unusable/.test(pageOnly),
    pageOnly,
  );
  check('the fresh note keeps the failure', /could not be reopened/.test(fresh), fresh);
  check('the kept note claims the browser keeps it', /kept in this browser/.test(kept), kept);
}

// ---- 7. an upgraded browser sheds the CryptoKey the old row carried
//
// Issue 224. The build before the envelope moved wrote the wrapping key *inside*
// the record it wraps: `{kind:'sealed', wrap, iv, ct, pub}`, with `wrap` a live
// AES-GCM CryptoKey. Reading that shape was the migration and it worked -- the
// identity survives the upgrade. Nothing rewrote the row, so the property this
// file asserts about a fresh record ("no live CryptoKey") was false on every
// install that already had one, and the second-tab stall the envelope exists to
// remove stayed on the row the lobby waits for.
//
// The record below is built the way the old build built it, with the real
// WebCrypto AES-GCM key and the seed of a real Ed25519 pair, and then a load is
// run over it. What is checked is the row that load leaves behind, not just the
// key it hands back: no CryptoKey in the row, the wrapping key in its own store,
// and the new row still reopening on the load after that.
async function legacyRow() {
  const pair = nodeCrypto.generateKeyPairSync('ed25519');
  const seed = Buffer.from(pair.privateKey.export({ format: 'der', type: 'pkcs8' })).subarray(
    PKCS8_ED25519.length,
  );
  const pub = Buffer.from(pair.publicKey.export({ format: 'der', type: 'spki' }))
    .subarray(SPKI_ED25519.length)
    .toString('base64');
  const wrap = await realSubtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await realSubtle.encrypt({ name: 'AES-GCM', iv }, wrap, seed));
  return { pub, rec: { kind: 'sealed', wrap, iv, ct, pub } };
}

{
  db.reset();
  setSubtle(realSubtle);
  const legacy = await legacyRow();
  db.seed('id', 'self', legacy.rec);
  check(
    'the seeded row is the shape the old build wrote, CryptoKey and all',
    Object.values(db.row('id', 'self')).some((v) => v instanceof CryptoKey),
    Object.keys(db.row('id', 'self')),
  );

  const upgraded = await page();
  const keyA = await upgraded.ensureIdentity();
  await settle();
  check(
    'an upgraded browser keeps the identity it had',
    keyA.pub === legacy.pub && upgraded.own.device === 'kept',
    { same: keyA.pub === legacy.pub, device: upgraded.own.device },
  );

  const rowA = db.row('id', 'self');
  check(
    'and the row it leaves behind holds no live CryptoKey -- the thing nothing rewrote',
    !Object.values(rowA).some((v) => v instanceof CryptoKey),
    Object.keys(rowA),
  );
  check(
    'the row is the shape this build writes, so it was replaced and not patched',
    rowA.kind === 'sealed' && typeof rowA.shape === 'string' && !!rowA.iv && !!rowA.ct,
    rowA.shape,
  );
  const wrapA = db.row('idwrap', 'self');
  check(
    'the seed is sealed under the standalone idwrap key',
    wrapA instanceof CryptoKey && wrapA.extractable === false,
    { present: wrapA instanceof CryptoKey, extractable: wrapA && wrapA.extractable },
  );
  check('and the row itself names no wrapping key', !('wrap' in rowA), Object.keys(rowA));

  // The convergence is not a one-way door: the row it wrote must open.
  const after = await page();
  const keyB = await after.ensureIdentity();
  await settle();
  check(
    'the row the migration wrote reopens on the next load',
    keyB.pub === keyA.pub && after.own.device === 'kept',
    { before: keyA.pub, after: keyB.pub, device: after.own.device },
  );
  check(
    'and that reopened key signs for its own public half',
    verify(keyB.pub, 'bXNn', await keyB.sign('bXNn')),
    { pub: keyB.pub },
  );

  // A row that will not open is not converged: it takes the pre-existing
  // 'fresh' path, where the page mints a new key and says so. The point is that
  // the migration never ran on an unproved blob -- a rewrite from a record that
  // did not decrypt would be the one way this could destroy an identity.
  db.reset();
  setSubtle(realSubtle);
  const broken = await legacyRow();
  db.seed('id', 'self', { ...broken.rec, ct: new Uint8Array(32) });
  const failed = await page();
  const failedKey = await failed.ensureIdentity().catch(() => null);
  await settle();
  check(
    'a legacy row that will not decrypt is still the alarm, not a quiet rewrite',
    failed.own.device === 'fresh',
    failed.own.device,
  );
  check(
    'and the key it hands out is the new one it made, not the key of the blob',
    !!failedKey && failedKey.pub !== broken.pub,
    { was: broken.pub, now: failedKey && failedKey.pub },
  );
  check(
    'while the row left behind is a whole one this build can keep',
    db.row('id', 'self').kind === 'sealed' &&
      !Object.values(db.row('id', 'self')).some((v) => v instanceof CryptoKey),
    Object.keys(db.row('id', 'self')),
  );

  // The no-`shape` seal the old build wrote for a browser without WebCrypto
  // Ed25519 is the other half of the same row shape and goes the same way.
  db.reset();
  setSubtle(subtleWithoutEd25519());
  const sealedLegacy = await legacyRow();
  db.seed('id', 'self', sealedLegacy.rec);
  const sealedPage = await page();
  const sealedKey = await sealedPage.ensureIdentity();
  await settle();
  const sealedRow = db.row('id', 'self');
  check(
    'a sealed-path legacy row is rewritten too, and keeps its shape',
    !Object.values(sealedRow).some((v) => v instanceof CryptoKey) &&
      sealedRow.shape === 'sealed' &&
      sealedKey.pub === sealedLegacy.pub,
    {
      keys: Object.keys(sealedRow),
      shape: sealedRow.shape,
      same: sealedKey.pub === sealedLegacy.pub,
    },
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
