/* The identity survives a reload in both shapes, and says plainly when it cannot.
 *
 * Issue 63 (security review v2, finding M7), in two rounds. The first made the
 * page honest about the shape it held: a non-extractable WebCrypto Ed25519 key
 * cannot be reopened, the record held only its public half, and a reload said
 * "could not be reopened" / 'page'. The second is the mechanism: the seed the
 * handle is derived from is now sealed and kept, so the handle is rebuilt on the
 * next load and the identity survives. The fallback, a 32 byte seed sealed under
 * an AES-GCM key, always worked this way and still does.
 *
 * What the first round got right and this one must not lose: what the page signs
 * with is a non-extractable handle, the record holds no live CryptoKey (a record
 * holding one stalled the read on a second tab), and a record that really did
 * break keeps the alarm word rather than being smoothed into 'page'.
 *
 * The peer half is the point of the whole finding: a pin records a fingerprint,
 * so a key that does not survive a reload makes a pinned device read `new` again
 * and a label asked to hold the second key read `changed` -- the word this UI
 * reserves for an attack, shown on an ordinary F5.
 *
 * What is proved here, headless, with the real modules:
 *
 *   1. A sealed record reopens across a load: same public key, same fingerprint,
 *      device 'kept', and the key really signs.
 *   2. A WebCrypto record reopens too, with the same public half, and the key
 *      the page signs with is still non-extractable.
 *   3. A record that really did fail -- a sealed blob that will not decrypt --
 *      is still 'fresh'. The fix must not swallow the real alarm.
 *   4. The peer half: a fingerprint pinned before a reload is `known` after it,
 *      in both shapes, and the reload is not reported as a change.
 *   5. Issue 222: the sealed shape signs with a seed the page still holds, so a
 *      signature made *after* ensureIdentity returns is a signature of that key.
 *      The stub below is honest about it -- it answers with the seed it was
 *      given -- so a seed that has been emptied answers with 32 zero bytes and
 *      the check fails on the tree before the fix.
 *   6. Issue 224: a record the old envelope left behind is rewritten, not just
 *      read. The build before the wrapping key moved kept it inside the row it
 *      wraps, so a CryptoKey sat in the 'id' record -- the record the lobby
 *      waits on. An upgrade opened that row and never replaced it, which left
 *      the property this file asserts above false on every install that had one.
 *   7. With static/pq.wasm in the tree, the same thing is proved for real: the
 *      shipped module draws the identity, signs for it, and idverify accepts the
 *      signature, on a fresh page and again after a reload. That is the
 *      assertion a stub can never fake. Without the artifact the section says so
 *      and the rest still runs (the artifacts are generated and gitignored).
 *
 * The two shapes are driven through the real `ensureIdentity`, by giving the
 * module a `crypto.subtle` that answers Ed25519 the way a browser that has it
 * does, and one that refuses it the way an older browser does. Nothing about the
 * sealing, the database or the fingerprinting is faked: the AES-GCM wrap, the
 * seed signing, the fingerprints and the pin states are the shipped code.
 *
 * NOT PROVED HERE, and it needs a browser: that Chrome and Firefox clone a
 * sealed record and its wrapping key across a real tab. The unit test takes that
 * as the premise the mechanism is written against; the browser half is
 * tools/e2e/identity-e2e.js.
 *
 *   node client/tools/identity-reload-test.mjs
 *   PAIR_SRC=/path/to/old/client/src node client/tools/identity-reload-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import nodeCrypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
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

// b64 is the one encoding every signature in this file is made over: what a
// caller hands the module is base64 of the exact bytes that were signed.
const b64 = (text) => Buffer.from(String(text), 'utf8').toString('base64');

// verifyResult is the bridge's whole answer, so a failure prints the reason and
// not just `false`. It goes through whatever `stanzePQ` is installed at the
// moment of the call: the honest stub, or the real module in section 6.
function verifyResult(pub, msg, sig) {
  try {
    return JSON.parse(globalThis.stanzePQ.idverify(JSON.stringify({ id: pub, msg, sig })));
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
}

// verify is the question a peer asks: does this signature belong to this key?
function verify(pub, msg, sig) {
  return verifyResult(pub, msg, sig).ok === true;
}

// zeroedSignature is the bug in issue 222, spelled out: the signature a sealed
// page produces once its seed has been filled with zeros. It is a perfectly
// well-formed 64 byte Ed25519 signature, which is why nothing looked wrong --
// it simply verifies under the public key of 32 zero bytes and under no other.
// The check below uses it as the control: the signature the page actually sends
// must not be this one.
function zeroedSignature(msg) {
  try {
    const out = JSON.parse(
      globalThis.stanzePQ.idsign(
        JSON.stringify({ seed: Buffer.alloc(32).toString('base64'), msg }),
      ),
    );
    return out && out.sig ? out.sig : '';
  } catch {
    return '';
  }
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
// opens 'stanze-identity' at version 5 and reads the seven stores it names.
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
    `export * from ${JSON.stringify(path.join(srcDir, 'state/identity.ts'))};`,
    `export { state } from ${JSON.stringify(path.join(srcDir, 'state/state.ts'))};`,
    // The fields this module owns are its `own` object now, not page state: a
    // page that reports the identity reports both, as one shape.
    `export { own } from ${JSON.stringify(path.join(srcDir, 'state/identity.ts'))};`,
    `export * as sealed from ${JSON.stringify(path.join(srcDir, 'state/sealed.ts'))};`,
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
// The module calls the wasm bridge for the fingerprint and for signing. The
// fingerprint is not the real pq fingerprint -- it is a stable function of the
// public key, which is all a pin compares.
//
// Signing and verifying are NOT stubs. They were, and that is why the whole
// suite was green on a seed that had already been emptied (issue 222): `idsign`
// answered a constant and `idverify` answered true, so the seed was never read,
// and a zeroed one passed every check in every file. Node has Ed25519
// synchronously and a raw 32 byte key is one fixed DER prefix away from a
// KeyObject, so the bridge below is the real arithmetic. A signature verifies
// under the key whose seed made it and under nothing else -- which is exactly
// what the sealed shape had lost, because 32 zero bytes is itself a valid seed
// and the page went on producing well-formed signatures of a key nobody had
// ever published.
//
// A `subtle` that refuses Ed25519 is how an older browser is spelled: createIdentity
// falls back to the module's idgen, which is what the sealed path is.
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');
const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

// publicKeyOf turns the 32 raw bytes the module publishes into a KeyObject.
function publicKeyOf(raw) {
  const bytes = Buffer.from(raw);
  if (bytes.length !== 32) return null;
  return nodeCrypto.createPublicKey({
    key: Buffer.concat([SPKI_ED25519, bytes]),
    format: 'der',
    type: 'spki',
  });
}

// privateKeyOf turns a 32 byte seed into the key that seed draws. This is what
// the module does with `idsign`, byte for byte.
function privateKeyOf(seed) {
  const bytes = Buffer.from(seed);
  if (bytes.length !== 32) return null;
  return nodeCrypto.createPrivateKey({
    key: Buffer.concat([PKCS8_ED25519, bytes]),
    format: 'der',
    type: 'pkcs8',
  });
}

function stubPQ() {
  globalThis.stanzePQ = {
    // A fresh key per call, in the module's own encoding: the seed is the last
    // 32 bytes of the pkcs8 and the public half is the raw 32.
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
    // The seed in, a signature over the base64-decoded message out. A zeroed
    // seed is a legitimate seed, so this answers with a signature that verifies
    // under the public key of 32 zero bytes and under nothing else -- the same
    // silent nonsense a real browser produced, and now visible to a check.
    idsign: (json) => {
      const { seed, msg } = JSON.parse(json);
      const key = privateKeyOf(Buffer.from(String(seed || ''), 'base64'));
      if (!key) return JSON.stringify({ error: 'bad seed' });
      const sig = nodeCrypto.sign(null, Buffer.from(String(msg || ''), 'base64'), key);
      return JSON.stringify({ sig: sig.toString('base64') });
    },
    // The question a peer asks, answered the way the far side asks it.
    idverify: (json) => {
      const { id, msg, sig } = JSON.parse(json);
      const key = publicKeyOf(Buffer.from(String(id || ''), 'base64'));
      if (!key) return JSON.stringify({ ok: false, error: 'bad id' });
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
//
// Issue 222 lives here. The sealed shape signs with a seed, so the check that
// matters is not that a string comes back -- it always did -- but that the
// signature a page sends after ensureIdentity returns verifies under the public
// key that page published. The stub above verifies the way the real module does
// (a signature only ever checks out under the seed that made it), so an emptied
// seed fails this and nothing else had to be faked.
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
  check(
    'the sealed record was written',
    db.row('id', 'self').kind === 'sealed',
    db.row('id', 'self').kind,
  );
  check('the first load reports the identity kept', first.own.device === 'kept', first.own.device);
  // The fresh page: a signature made now, after ensureIdentity has returned,
  // must be this key's signature.
  check(
    'a fresh sealed identity signs for its own public key',
    verify(keyA.pub, 'bXNn', await keyA.sign('bXNn')),
    { pub: keyA.pub },
  );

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
  check(
    "a sealed reload says 'kept', not 'fresh'",
    second.own.device === 'kept',
    second.own.device,
  );
  // The reload is the path that was worse than broken: the key was proved, the
  // seed was then emptied, and the page said 'kept'. Both halves are checked.
  check(
    'a reloaded sealed identity still signs for its own public key',
    verify(keyB.pub, 'bXNn', await keyB.sign('bXNn')),
    { pub: keyB.pub },
  );
  check(
    'and a handshake-shaped signature from the reloaded key verifies too',
    verify(keyB.pub, b64('pq-e2e v2 transcript'), await keyB.sign(b64('pq-e2e v2 transcript'))),
    { pub: keyB.pub },
  );
}

// ---- 2. the WebCrypto shape reopens, and the property it was chosen for holds
//
// This check used to assert the opposite: that the WebCrypto shape was per page
// and reopened as `page`. Issue 63 is the follow up that made it durable, by
// sealing the seed the handle is derived from, so the shape now survives a
// reload like the fallback always did. What must NOT change is why the shape was
// preferred: the key the page signs with is non-extractable, and the record is
// still free of a live CryptoKey, so the second tab stall stays fixed.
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
  const rec = db.row('id', 'self');
  check(
    'the WebCrypto record does not carry the private key',
    !!rec && rec.kind !== 'webcrypto',
    rec && rec.kind,
  );
  check(
    'the WebCrypto record writes no live CryptoKey',
    !!rec && !('key' in rec),
    rec && Object.keys(rec || {}),
  );
  check(
    'the first WebCrypto load says the identity is kept',
    first.own.device === 'kept',
    first.own.device,
  );

  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  check('a WebCrypto key reopens with the same public half', keyB.pub === keyA.pub, {
    before: keyA.pub,
    after: keyB.pub,
  });
  check(
    "a WebCrypto reload says 'kept', not 'page' and not 'fresh'",
    second.own.device === 'kept',
    second.own.device,
  );
  check(
    'and the note does not claim a stored key failed',
    !/could not be reopened/.test(second.deviceNote()),
    second.deviceNote(),
  );
}

// ---- 3. a record that really did fail to reopen is still 'fresh'
//
// The fix must not turn every unreadable record into 'page'. A sealed record
// whose ciphertext will not decrypt is a genuine failure and keeps the alarm
// word. The old `public` kind -- what the tree before the first fix wrote -- is
// a record with no secret in it, so it is named 'page': nothing went wrong and
// nothing was there to reopen.
{
  db.reset();
  setSubtle(realSubtle);
  db.seed('id', 'self', {
    kind: 'sealed',
    wrap: {},
    iv: new Uint8Array(12),
    ct: new Uint8Array(32),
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

  db.reset();
  setSubtle(realSubtle);
  // The exact record the tree before the first fix wrote for a WebCrypto key:
  // a public half and nothing else. Same fact as 'page' above.
  db.seed('id', 'self', { kind: 'public', pub: 'cHVi' });
  const legacy = await page();
  await legacy.ensureIdentity().catch(() => null);
  await settle();
  check(
    "the old 'public' record is a record with no secret, so it is 'page'",
    legacy.own.device === 'page',
    legacy.own.device,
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
  // A pin is one key in one room, and the page loads the store before it knows
  // the room, so the room is set on each page as the join sets it.
  first.state.room = 'identityreload2qaaaaaaaaaa';
  // A peer is a plain object with the fingerprint this page saw; the pin path
  // stores a label against it.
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
  second.state.room = 'identityreload2qaaaaaaaaaa';
  check('the pin list survived the reload', second.own.pins.size === 1, [
    ...second.own.pins.keys(),
  ]);
  const peerB = { fp: keyA.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    'the sealed path comes back with the same key, so the pin is still known',
    keyB.fp === keyA.fp && second.pinState(peerB) === 'known',
    { before: keyA.fp, after: keyB.fp },
  );

  // The WebCrypto path, which is the half issue 63 is about: the same key comes
  // back, so the same label holds the same fingerprint and nothing is 'changed'.
  // A reload is not an attack, and this is the check that says so.
  db.reset();
  setSubtle(realSubtle);
  const webFirst = await page();
  const webA = await webFirst.ensureIdentity();
  await settle();
  webFirst.state.room = 'identityreload2qaaaaaaaaaa';
  const webPeer = { fp: webA.fp, name: 'peer', pin: '', pinLabel: '' };
  webFirst.pinPeer(webPeer, 'peer');

  const webSecond = await page();
  const webB = await webSecond.ensureIdentity();
  await settle();
  webSecond.state.room = 'identityreload2qaaaaaaaaaa';
  check('the WebCrypto key is the same key on the next load', webB.fp === webA.fp, {
    before: webA.fp,
    after: webB.fp,
  });
  const samePeer = { fp: webB.fp, name: 'peer', pin: '', pinLabel: '' };
  check(
    "the label asked to hold the reopened key still reads 'known', not 'changed'",
    webSecond.pinPeer(samePeer, 'peer') === 'known',
    samePeer.pin,
  );
  const word =
    typeof webSecond.deviceWord === 'function' ? webSecond.deviceWord() : '<no deviceWord>';
  check('and the page says the key is kept, in its own device word', word === 'kept', word);
}

// ---- 5. the words themselves: the four device notes are four sentences
{
  const shape = await page();
  const noteFor = (device) => {
    shape.own.device = device;
    return typeof shape.deviceNote === 'function' ? shape.deviceNote() : '';
  };
  const kept = noteFor('kept');
  const pageOnly = noteFor('page');
  const fresh = noteFor('fresh');
  const session = noteFor('session');
  check(
    'the four device notes are four different sentences',
    new Set([kept, pageOnly, fresh, session]).size === 4,
  );
  check('the page-only note names the reload', /reload/.test(pageOnly), pageOnly);
  check(
    'the page-only note does not claim a failure',
    !!pageOnly && !/could not|failed|unusable/.test(pageOnly),
    pageOnly,
  );
  check('the fresh note keeps the failure', /could not be reopened/.test(fresh), fresh);
}

// ---- 6. the report is not inverted: a record whose key will not sign is not 'kept'
//
// The other half of issue 222. reopenIdentity proved a key and then the page
// emptied the seed that key signs with, so 'kept' -- the word this UI uses for
// an attacker's identity coming back -- was printed over an identity no peer
// could verify. The rule that replaces it: the word is decided by a signature
// made on the key this call hands back, after the record has been written.
//
// The record built here is a real one, sealed by the shipped code, with one
// field swapped: the public half is another identity's. It decrypts fine, so
// nothing about the envelope is at fault; the key it rebuilds simply does not
// sign for the half it was stored under, which is the shape of the bug.
{
  db.reset();
  setSubtle(subtleWithoutEd25519());
  const made = await page();
  const madeKey = await made.ensureIdentity();
  await settle();
  const genuine = db.row('id', 'self');
  const otherPub = JSON.parse(globalThis.stanzePQ.idgen()).pub;
  db.seed('id', 'self', { ...genuine, pub: otherPub });

  const third = await page();
  const keyC = await third.ensureIdentity();
  await settle();
  check(
    'a record whose secret does not sign for its public half is not reported as kept',
    third.own.device !== 'kept',
    third.own.device,
  );
  check(
    'and that load says the stored key was unusable rather than inventing a quiet word',
    third.own.device === 'fresh',
    third.own.device,
  );
  check(
    'and the key it hands out really signs, which the word above says it did not inherit',
    !!keyC && verify(keyC.pub, 'bXNn', await keyC.sign('bXNn')),
    { pub: keyC && keyC.pub, was: madeKey && madeKey.pub },
  );
}

// ---- 6. the old envelope is not only read, it is replaced
//
// Issue 224. The build before the wrapping key moved wrote it inside the row it
// wraps: `{kind:'sealed', wrap, iv, ct, pub}`, `wrap` a live AES-GCM CryptoKey.
// Opening that shape is the migration and it always worked; writing it back in
// the new shape is what was missing, so an upgraded browser kept a CryptoKey in
// the 'id' row -- the row a second tab's read stalled on -- and no 'idwrap' key
// was ever made for it. The row below is built the way the old build built it,
// and the assertions are on what a load leaves on disk, not on the key it hands
// back.
async function oldEnvelopeRow() {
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
  const old = await oldEnvelopeRow();
  db.seed('id', 'self', old.rec);

  const upgraded = await page();
  const keyA = await upgraded.ensureIdentity();
  await settle();
  check(
    'the old envelope reopens, so the upgrade does not cost the identity',
    keyA.pub === old.pub && upgraded.own.device === 'kept',
    { same: keyA.pub === old.pub, device: upgraded.own.device },
  );
  const row = db.row('id', 'self');
  check(
    'the row is rewritten without the CryptoKey it carried in',
    !Object.values(row).some((v) => v instanceof CryptoKey),
    Object.keys(row),
  );
  check(
    'and its wrapping key is now the one in the standalone store',
    db.row('idwrap', 'self') instanceof CryptoKey &&
      db.row('idwrap', 'self').extractable === false &&
      !('wrap' in row),
    { extractable: (db.row('idwrap', 'self') || {}).extractable, keys: Object.keys(row) },
  );

  // Verified by reopening: the row the migration wrote has to open, or the
  // rewrite traded a working record for a dead one.
  const back = await page();
  const keyB = await back.ensureIdentity();
  await settle();
  check(
    'and the rewritten row reopens on the next load',
    keyB.pub === keyA.pub && back.own.device === 'kept',
    { before: keyA.pub, after: keyB.pub, device: back.own.device },
  );
  check(
    'with a signature that belongs to the key it publishes',
    verify(keyB.pub, 'bXNn', await keyB.sign('bXNn')),
    { pub: keyB.pub },
  );
}

// ---- 7. the same two facts on the real module, when the artifact is here
//
// Everything above drives the shipped identity.ts over a stand-in for pq.wasm.
// That stand-in is honest about seeds, but it is still a stand-in, and issue 222
// is a failure only the real Ed25519 arithmetic can settle: a signature over 32
// zero bytes is a well-formed string that verifies under nothing. So, when
// static/pq.wasm has been built in this tree, the shipped module draws the
// identity, signs for it, and the shipped idverify is asked whether the
// signature is the key's -- on a fresh page and again after a reload.
//
// The artifact is generated and gitignored, so a checkout that has never run
// ./build.sh says so and the rest of the file still runs.
const rootDir = path.resolve(clientDir, '..');
const wasmPath = path.join(rootDir, 'static/pq.wasm');
const execPath = path.join(rootDir, 'static/wasm_exec.js');
if (fs.existsSync(wasmPath) && fs.existsSync(execPath)) {
  // wasm_exec.js is a classic script that defines globalThis.Go, so it is run in
  // this context rather than imported. Go.run parks on the module's own
  // `select {}` and never resolves, which is why it is not awaited.
  vm.runInThisContext(fs.readFileSync(execPath, 'utf8'), { filename: 'wasm_exec.js' });
  const go = new globalThis.Go();
  const started = await WebAssembly.instantiate(fs.readFileSync(wasmPath), go.importObject);
  go.run(started.instance);
  // The module installs its whole bridge once the program is running under the
  // scheduler, a few turns of the event loop away. It replaces the stand-in the
  // sections above installed, so the wait is for a call the stand-in does not
  // have: if it only looked for `idverify` it would find the stub's and go on
  // testing the stub.
  for (let i = 0; i < 600 && !(globalThis.stanzePQ && globalThis.stanzePQ.gen); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  check(
    'the real pq.wasm started',
    !!(globalThis.stanzePQ && globalThis.stanzePQ.gen && globalThis.stanzePQ.idsign),
  );

  db.reset();
  setSubtle(subtleWithoutEd25519());
  const first = await page();
  const keyA = await first.ensureIdentity();
  await settle();
  check('the real module draws the sealed identity', keyA.kind === 'sealed', keyA.kind);
  check(
    'the real fingerprint has the shape the module prints',
    /^[a-z2-7]{4}(-[a-z2-7]{4}){4}$/.test(keyA.fp),
    keyA.fp,
  );
  const freshSig = await keyA.sign(b64('pq-e2e v2 transcript'));
  check(
    'a fresh sealed identity signature verifies on the real module',
    verify(keyA.pub, b64('pq-e2e v2 transcript'), freshSig),
    { ok: verifyResult(keyA.pub, b64('pq-e2e v2 transcript'), freshSig) },
  );

  const second = await page();
  const keyB = await second.ensureIdentity();
  await settle();
  check('the real module reopens the same public key', keyB.pub === keyA.pub, {
    before: keyA.pub,
    after: keyB.pub,
  });
  check('the reload on the real module says kept', second.own.device === 'kept', second.own.device);
  const backSig = await keyB.sign(b64('pq-e2e v2 transcript'));
  check(
    'a reloaded sealed identity signature verifies on the real module',
    verify(keyB.pub, b64('pq-e2e v2 transcript'), backSig),
    { ok: verifyResult(keyB.pub, b64('pq-e2e v2 transcript'), backSig) },
  );
  check(
    'and the signature the page sends belongs to the key the page published',
    // Ed25519 is deterministic, so signing the same bytes twice gives the same
    // signature: that is not the question. The question is whether the seed the
    // page signs with is the one that draws the published half. A zeroed seed is
    // the bug -- it is a well-formed signature of a key nobody has been told
    // about -- so it is made here on the same module, over the same bytes, and
    // must not verify under this page's key.
    !verify(keyB.pub, b64('pq-e2e v2 transcript'), zeroedSignature(b64('pq-e2e v2 transcript'))) &&
      verify(keyB.pub, b64('pq-e2e v2 transcript'), backSig),
    {
      zeroed: zeroedSignature(b64('pq-e2e v2 transcript')).slice(0, 12) + '...',
      bytes: backSig.length,
    },
  );
} else {
  console.log(
    'skip: no static/pq.wasm in this tree, so the real-module half did not run; ./build.sh wasm enables it',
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
