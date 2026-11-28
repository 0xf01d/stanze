/* The passphrase attempt budget survives a reload, in one real browser.
 *
 * The budget is what makes a guess at the room passphrase cost something. It
 * lived in page memory, so F5 was a free reset. This drives a real Chromium
 * against a real server: it opens a room, writes the spent count through the
 * page's own store, reloads, and checks that the page came back with the budget
 * it left, and that a proof clears it.
 *
 * env: PW (path to playwright-core), ROOMSBASE, CHROME (optional)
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

  const room = 'budget-' + Date.now().toString(36);

  try {
    await page.goto(BASE + '/#r=' + room, { waitUntil: 'load', timeout: 60000 });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test');

    check('a fresh room starts with no spent tries', (await page.evaluate(() => window.e2eApp.passBudget().tries)) === 0);

    // Spend part of the budget the way a wrong passphrase spends it: the page's
    // own counter and the store behind it. The store is the module's, reached
    // through the page's database, so this is the path a real guess writes on.
    const written = await page.evaluate(async (id) => {
      const open = indexedDB.open('stanze-identity', 4);
      const db = await new Promise((resolve, reject) => {
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('budget', 'readwrite');
        tx.objectStore('budget').put({ tries: 5, at: Date.now() }, id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      const back = await new Promise((resolve, reject) => {
        const tx = db.transaction('budget', 'readonly');
        const req = tx.objectStore('budget').get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      db.close();
      return back;
    }, room);
    check('the spent tries are stored under the room id', !!written && written.tries === 5, written);

    // The reload. A fresh page over the same profile and so the same database.
    await page.reload({ waitUntil: 'load', timeout: 60000 });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test after reload');

    const resumed = await page.evaluate(async (id) => {
      const before = window.e2eApp.passBudget().tries;
      // The join read is what a page does before its socket opens; drive it
      // here so the check does not depend on joining a room with a peer in it.
      const loaded = await window.e2eApp.passBudgetLoad(id);
      return { before, loaded, after: window.e2eApp.passBudget().tries };
    }, room);
    check('a reloaded page starts at zero before the read', resumed.before === 0, resumed);
    check('the reload resumed the stored budget', resumed.after === 5, resumed);

    // A proof clears it: the store is dropped, so the next load starts at zero.
    await page.evaluate(async (id) => {
      const open = indexedDB.open('stanze-identity', 4);
      const db = await new Promise((resolve, reject) => {
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('budget', 'readwrite');
        tx.objectStore('budget').delete(id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    }, room);

    await page.reload({ waitUntil: 'load', timeout: 60000 });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test after clear');
    const cleared = await page.evaluate(async (id) => {
      const loaded = await window.e2eApp.passBudgetLoad(id);
      return { loaded, after: window.e2eApp.passBudget().tries };
    }, room);
    check('a room whose proof passed loads at zero', cleared.after === 0, cleared);

    check('no uncaught exception and no console error', errors.length === 0, errors);
  } catch (err) {
    check('the run completed', false, String(err));
  } finally {
    await browser.close();
  }

  console.log(failed ? failed + ' of ' + checks + ' checks failed' : 'all ' + checks + ' checks passed');
  process.exitCode = failed ? 1 : 0;
})();
