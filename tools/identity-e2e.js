/* The identity across a reload, in one real browser.
 *
 * Issue 63 (security review v2, M7). The headless half of the proof is
 * client/tools/identity-reload-test.mjs: it drives the real identity.ts over a
 * shimmed IndexedDB and takes two WebCrypto facts as its premise -- that a
 * non-extractable Ed25519 key cannot be exported, and that a WebCrypto key
 * generated with extractable false is what a reload loses. Neither premise can
 * be checked without a browser, and that is what this file is for.
 *
 * It opens one real Chromium, reads what the identity actually is on a real
 * `crypto.subtle`, reloads the page, and asserts:
 *
 *   1. The key really did not come back, so the shape in this browser is the
 *      page-only one and the premise the fix is written against holds.
 *   2. The page says so in its own words -- 'page only', not 'could not be
 *      reopened' and not an identity change.
 *   3. The record in IndexedDB holds no CryptoKey: the fix did not reintroduce
 *      the stored handle that stalled a second tab.
 *   4. A pin the page made before the reload does not silently become 'known'
 *      afterwards for the new key, and does not raise a false alarm about the
 *      old one either: it is simply a key that is not here any more.
 *
 * Where WebCrypto Ed25519 is available the key is per page and checks 1-4 run
 * as written. Where it is not, the sealed shape comes back and the same script
 * asserts the opposite, which is the other half of the README's promise.
 *
 *   env: PW (path to playwright-core), ROOMSBASE, CHROME (optional)
 *   node tools/identity-e2e.js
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

    // The premise 1 rests on, read from the browser rather than assumed: can
    // this page's private key be exported at all?
    const exported = await page.evaluate(async () => {
      try {
        const pair = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']);
        try {
          await crypto.subtle.exportKey('pkcs8', pair.privateKey);
          return 'exported';
        } catch (err) {
          return 'refused:' + (err && err.name);
        }
      } catch (err) {
        return 'no-ed25519:' + (err && err.name);
      }
    });
    check(
      'a browser that has Ed25519 cannot export the private key it makes',
      first.kind !== 'webcrypto' || /^refused:/.test(exported),
      exported,
    );

    // What the record on disk actually is. A live CryptoKey here is the thing
    // that stalled a second tab, so it must not be back.
    const record = await page.evaluate(async () => {
      const open = indexedDB.open('stanze-identity', 4);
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
      return { kind: back.kind, shape };
    });
    check('the identity record was written', !!record, record);
    check(
      'the identity record holds no live CryptoKey',
      !!record && !Object.values(record.shape).includes('CryptoKey'),
      record && record.shape,
    );

    // A pin this page made about a peer, so the reload has something to lose.
    // No peer is present in a lobby with no room, so the pin is written the way
    // the page writes one: through its own `pins` store in the same database.
    // What crosses the reload is the store, and that is the subject here.
    const pinnedFp = first.fp;
    await page.evaluate(async (fp) => {
      const open = indexedDB.open('stanze-identity', 4);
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
      check('the WebCrypto key really did not come back', second.fp !== first.fp, {
        before: first.fp,
        after: second.fp,
      });
      check("the page calls that 'page only', not a failure", second.word === 'page only', second.word);
      check('the page does not say a stored key could not be reopened', !/could not be reopened/.test(second.note), second.note);
      check('the note tells a reader the key is per page', /page only/.test(second.note), second.note);
      check('the page does not call the new key an identity change', !/changed/i.test(second.literal), second.literal);
    } else {
      check('the sealed key did come back', second.fp === first.fp, { before: first.fp, after: second.fp });
      check("the page calls that 'kept'", second.word === 'kept', second.word);
      check('the page does not claim a failure', !/could not be reopened/.test(second.note), second.note);
    }

    // The pin half: the label is still there, and what it says about the new key
    // is the honest thing, not an alarm.
    const pins = await page.evaluate(() => window.e2eApp.pins());
    check('the pin made before the reload is still stored', pins.some((r) => r.label === 'self-check'), pins);
    if (first.kind === 'webcrypto') {
      const keptPin = pins.find((r) => r.label === 'self-check');
      check(
        'the stored pin still names the key from before the reload',
        !!keptPin && keptPin.fp === first.fp,
        keptPin && keptPin.fp,
      );
      check(
        'the pin is not silently re-pointed at the new key',
        !!keptPin && keptPin.fp !== second.fp,
        { pinned: keptPin && keptPin.fp, now: second.fp },
      );
      check(
        "and the page already said why before anyone asked: 'page only'",
        second.word === 'page only',
        second.word,
      );
    }

    check('no uncaught exception and no console error', errors.length === 0, errors);
  } catch (err) {
    check('the run completed', false, String(err));
  } finally {
    await browser.close();
  }

  console.log(failed ? failed + ' of ' + checks + ' checks failed' : 'all ' + checks + ' checks passed');
  process.exitCode = failed ? 1 : 0;
})();
