/* The identity across a reload, in one real browser.
 *
 * Issue 63 (security review v2, M7). The headless half of the proof is
 * client/tools/identity-reload-test.mjs and client/tools/pin-reload-test.mjs:
 * they drive the real identity.ts over a shimmed IndexedDB. What they cannot
 * check is that a real browser clones the sealed record and its wrapping key
 * across a tab close, and that the handle a load derives is really
 * non-extractable. That is what this file is for.
 *
 * It opens one real Chromium, reads what the identity actually is on a real
 * `crypto.subtle`, reloads the page, and asserts:
 *
 *   1. The key came back: same fingerprint, so a pin on it still means the same
 *      device and a reload is not an identity change.
 *   2. The page says so in its own words -- 'kept' -- and not 'page only' and
 *      not an identity change.
 *   3. The record in IndexedDB holds no CryptoKey: the stored handle that
 *      stalled a second tab is still gone, and the secret on disk is sealed.
 *   4. The key the page signs with cannot be exported, so the shape is still the
 *      non-extractable one the property was chosen for.
 *   5. A pin the page made before the reload is still `known` afterwards, under
 *      the same label, for the same fingerprint.
 *
 * Where WebCrypto Ed25519 is available the key is rebuilt from the sealed seed
 * and checks 1-5 run as written. Where it is not, the sealed fallback comes back
 * and the same script asserts the same continuity, which is the other half of
 * the README's promise.
 *
 *   env: PW (path to playwright-core), ROOMSBASE, CHROME (optional)
 *   node tools/e2e/identity-e2e.js
 */
'use strict';

const { chromium } = require(process.env.PW);
const { expectedMiss } = require('./expected-404');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8152').replace(/\/+$/, '');
const TIMEOUT = 45000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
let checks = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

async function until(page, fn, arg, timeout, label) {
  const end = Date.now() + (timeout || TIMEOUT);
  let last;
  for (;;) {
    try {
      const out = await page.evaluate(fn, arg);
      if (out) return out;
      last = out;
    } catch (err) {
      last = String(err);
    }
    if (Date.now() > end) throw new Error('timeout: ' + label + ' last=' + JSON.stringify(last));
    await sleep(120);
  }
}

function attach(page, errors) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !expectedMiss(m)) errors.push('console: ' + m.text());
  });
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-features=RTCRtpScriptTransform',
    ],
  });
  const ctx = await browser.newContext({
    viewport: { width: 1280, height: 820 },
    permissions: ['camera', 'microphone'],
  });
  const page = await ctx.newPage();
  const errors = [];
  attach(page, errors);

  // A room id keeps the lobby form satisfied; nothing here joins a room, so no
  // peer is needed and the identity is the whole subject.
  const room = 'identity-' + Date.now().toString(36);

  try {
    await page.goto(BASE + '/#r=' + room, { waitUntil: 'load', timeout: 60000 });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test');
    await until(page, () => !!window.e2eApp.state.idKey, null, 30000, 'identity loaded');

    const first = await page.evaluate(() => {
      const id = window.e2eApp.identity();
      return { ...id, word: window.e2eApp.deviceWord ? window.e2eApp.deviceWord() : '', note: id.note };
    });
    check('the page holds an identity', !!first && !!first.fp, first && first.fp);
    check(
      'the browser gave the WebCrypto shape or the sealed one',
      first.kind === 'webcrypto' || first.kind === 'sealed',
      first.kind,
    );

    // The property the WebCrypto shape was chosen for, read off the key the
    // page actually signs with rather than a fresh one: a spy on subtle.sign
    // hands over the handle the module keeps private, and it must refuse to be
    // exported while still signing for the fingerprint the page publishes.
    const handle = await page.evaluate(async () => {
      const app = window.e2eApp;
      if (!app || !app.state || !app.state.idKey) return { skip: 'no key' };
      if (app.state.idKey.kind !== 'webcrypto') return { skip: 'sealed' };
      let seen = null;
      const real = crypto.subtle.sign.bind(crypto.subtle);
      const sign = async (alg, use, data) => {
        seen = use;
        return real(alg, use, data);
      };
      Object.defineProperty(crypto.subtle, 'sign', { value: sign, configurable: true });
      let sig = '';
      try {
        sig = await app.state.idKey.sign(btoa('a transcript'));
      } finally {
        // put the real method back; a monkey patch left behind would poison
        // every later seal in the run.
        Reflect.deleteProperty(crypto.subtle, 'sign');
      }
      let exported = 'no-handle';
      if (seen) {
        try {
          await crypto.subtle.exportKey('pkcs8', seen);
          exported = 'exported';
        } catch (err) {
          exported = 'refused:' + (err && err.name);
        }
      }
      return { exported, signaled: !!sig, extractable: seen ? seen.extractable : null };
    });
    check(
      'the key the page signs with cannot be exported',
      handle.skip === 'sealed' || /^refused:/.test(handle.exported || ''),
      handle,
    );
    check(
      'and it is a non-extractable handle, not an extractable one',
      handle.skip === 'sealed' || handle.extractable === false,
      handle,
    );

    // What the record on disk actually is. A live CryptoKey here is the thing
    // that stalled a second tab, so it must not be back.
    const record = await page.evaluate(async () => {
      const open = indexedDB.open('stanze-identity');
      const db = await new Promise((resolve, reject) => {
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const back = await new Promise((resolve, reject) => {
        const req = db.transaction('id', 'readonly').objectStore('id').get('self');
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      if (!back) return null;
      const shape = {};
      for (const [k, v] of Object.entries(back)) {
        if (typeof CryptoKey !== 'undefined' && v instanceof CryptoKey) shape[k] = 'CryptoKey';
        else if (v instanceof Uint8Array) shape[k] = 'bytes:' + v.length;
        else if (typeof v === 'string') shape[k] = 'string:' + v.length;
        else shape[k] = typeof v;
      }
      return { kind: back.kind, shapeName: back.shape || '', shape };
    });
    check('the identity record was written', !!record, record);
    check(
      'the identity record holds no live CryptoKey',
      !!record && !Object.values(record.shape).includes('CryptoKey'),
      record && record.shape,
    );
    check(
      'the identity record is a sealed secret, not a public half',
      !!record && record.kind === 'sealed' && !!record.shape.iv && !!record.shape.ct,
      record && { kind: record.kind, shape: record.shapeName },
    );
    check(
      'and it says which shape it will rebuild',
      !first.kind || record.shapeName === first.kind,
      { held: first.kind, written: record && record.shapeName },
    );

    // A pin this page made about a peer, so the reload has something to lose.
    // No peer is present in a lobby with no room, so the pin is written the way
    // the page writes one: through its own `pins` store in the same database.
    // What crosses the reload is the store, and that is the subject here.
    const pinnedFp = first.fp;
    await page.evaluate(async (fp) => {
      const open = indexedDB.open('stanze-identity');
      const db = await new Promise((resolve, reject) => {
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('pins', 'readwrite');
        tx.objectStore('pins').put({ label: 'self-check', fp, first: Date.now(), last: Date.now() }, 'self-check');
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    }, pinnedFp);

    // ---- the reload
    await page.reload({ waitUntil: 'load', timeout: 60000 });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm after reload');
    await until(page, () => !!window.e2eApp.state.idKey, null, 30000, 'identity after reload');

    const second = await page.evaluate(() => {
      const id = window.e2eApp.identity();
      return {
        ...id,
        word: window.e2eApp.deviceWord ? window.e2eApp.deviceWord() : '',
        literal: document.getElementById('sealed-note').textContent,
      };
    });

    if (first.kind === 'webcrypto') {
      check('the WebCrypto key came back across the reload', second.fp === first.fp, {
        before: first.fp,
        after: second.fp,
      });
      check("the page calls that 'kept'", second.word === 'kept', second.word);
      check('the page does not say a stored key could not be reopened', !/could not be reopened/.test(second.note), second.note);
      check('the note says the identity is kept', /kept in this browser/.test(second.note), second.note);
      check('the page does not call the new key an identity change', !/changed/i.test(second.literal), second.literal);
    } else {
      check('the sealed key did come back', second.fp === first.fp, { before: first.fp, after: second.fp });
      check("the page calls that 'kept'", second.word === 'kept', second.word);
      check('the page does not claim a failure', !/could not be reopened/.test(second.note), second.note);
    }

    // The pin half: the label is still there, and it still names the same key,
    // because the key came back. This is what the pin is for.
    const pins = await page.evaluate(() => window.e2eApp.pins());
    check('the pin made before the reload is still stored', pins.some((r) => r.label === 'self-check'), pins);
    const keptPin = pins.find((r) => r.label === 'self-check');
    check(
      'the stored pin still names the key from before the reload',
      !!keptPin && keptPin.fp === first.fp,
      keptPin && keptPin.fp,
    );
    check(
      'and that key is the one the reloaded page holds, so the pin still means the same device',
      !!keptPin && keptPin.fp === second.fp,
      { pinned: keptPin && keptPin.fp, now: second.fp },
    );

    check('no uncaught exception and no console error', errors.length === 0, errors);
  } catch (err) {
    check('the run completed', false, String(err));
  } finally {
    await browser.close();
  }

  console.log(failed ? failed + ' of ' + checks + ' checks failed' : 'all ' + checks + ' checks passed');
  process.exitCode = failed ? 1 : 0;
})();
