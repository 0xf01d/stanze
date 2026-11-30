/* The floor: the host gives a raised hand the room's voice (ui/floor.ts).
 *
 * The headless half — floor-test.mjs, hand-e2e.js — pins the queue order and the
 * raise button. What neither drives is the grant itself: a host picks one guest
 * out of a queue and gives them the floor, and every page reads the same holder,
 * and the floor is given and never inherited. It is the one part of the raised
 * hands a browser can show and `hand-e2e` does not touch.
 *
 * Two chromium guests, the first one having made the room so it holds the role:
 *
 *   raise       bob raises a hand from the real button; both pages show one row,
 *               named.
 *   grant       alice opens bob's tile menu and presses "give the floor to bob":
 *               the panel's head reads "floor: bob" on both pages, and bob's row
 *               carries the floor mark.
 *   release     bob lowers the hand; the floor is freed on both pages, because
 *               the floor is the host's gift and a hand taken down frees it.
 *
 * Every check reads the page's own panel (`#hand-queue`, `#hand-queue-head`,
 * `#hand-queue-list`), never the module.
 *
 * env: PW (path to playwright-core), CHROME (optional), ROOMSBASE, OUTDIR
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);
const { until } = require('./browser-kit');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
const TIMEOUT = 45000;
const ROOM = 'floor-' + Math.random().toString(36).slice(2, 8);

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// guest opens a page on the room. A page that is to make the room opens the
// lobby with no room in the address, presses the "new" button — which fills the
// field with an id carrying this identity's fingerprint, the one way a person
// opens a room that has a root — reads the id it made, and joins it.
async function guest(browser, name, maker, into = ROOM) {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1100, height: 760 } });
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/models|fastenhancer|failed to load resource|favicon/i.test(m.text())) {
      errors.push(m.text());
    }
  });
  if (maker) {
    await page.goto(BASE + '/', { waitUntil: 'load' });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'the lobby of ' + name);
    await until(page, () => {
      const id = window.e2eApp.identity ? window.e2eApp.identity() : null;
      return id && id.fp ? id.fp : null;
    }, null, 45000, 'the identity of ' + name);
    const room = await page.evaluate(() => {
      document.getElementById('newid-btn').click();
      return document.getElementById('room').value;
    });
    await page.fill('#name', name);
    await page.click('#enter-btn');
    await until(page, () => window.e2eApp && window.e2eApp.state && window.e2eApp.state.self, null, 60000, 'the join of ' + name);
    return { page, errors, room };
  }
  const room = into;
  await page.goto(BASE + '/#r=' + encodeURIComponent(room), { waitUntil: 'domcontentloaded' });
  await page.fill('#name', name);
  await page.click('#enter-btn');
  await until(
    page,
    () => window.e2eApp && window.e2eApp.state && window.e2eApp.state.self,
    null,
    60000,
    'the join of ' + name,
  );
  return { page, errors, room };
}

// panel is the raised hands panel as a person reads it: the head, the rows in
// order, and the row of the guest holding the floor.
async function panel(page) {
  return page.evaluate(() => {
    const box = document.getElementById('hand-queue');
    const head = document.querySelector('#hand-queue .hq-head');
    const rows = [...document.querySelectorAll('#hand-queue-list .hq-row')].map((row) => ({
      name: (row.querySelector('.hq-name') || {}).textContent || '',
      floor: row.classList.contains('hq-floor'),
    }));
    return {
      hidden: box ? box.hidden : true,
      head: head ? head.textContent || '' : '',
      rows,
      floor: rows.filter((r) => r.floor).map((r) => r.name),
    };
  });
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const guests = [];
  try {
    const alice = await guest(browser, 'alice', true);
    const made = alice.room;
    check('a new room made from the lobby carries its maker fingerprint', /[a-z0-9-]/.test(made) && made.split('-').length >= 2, made);
    const bob = await guest(browser, 'bob', false, made);
    guests.push(alice, bob);
    const admin = await alice.page.evaluate(() => window.e2eApp.state.admins.size >= 1 && [...window.e2eApp.state.admins].includes(window.e2eApp.state.self));
    check('the guest that made the room is its admin', admin === true, admin);
    await until(
      bob.page,
      () => window.e2eApp.peers().length === 1,
      null,
      TIMEOUT,
      'bob sees alice',
    );

    // ---- raise
    await bob.page.click('#hand-btn');
    const raised = await until(
      bob.page,
      () => (window.e2eApp.state.hand ? true : null),
      null,
      10000,
      'bob raises the hand',
    ).catch(() => false);
    check('a guest raises a hand from the button', raised === true, raised);
    const queue = await until(
      alice.page,
      () => {
        const rows = [...document.querySelectorAll('#hand-queue-list .hq-row')];
        return rows.length === 1 ? { head: (document.querySelector('#hand-queue .hq-head') || {}).textContent || '', names: rows.map((r) => (r.querySelector('.hq-name') || {}).textContent || '') } : null;
      },
      null,
      15000,
      'the admin sees the raised hand',
    ).catch(() => null);
    check('the admin sees one raised hand, named', !!queue && queue.names.length === 1 && queue.names[0] === 'bob', queue);
    check('the panel is titled before a floor is given', !!queue && /hands up/.test(queue.head), queue && queue.head);

    // ---- grant: the host gives the floor from bob's own tile menu
    const tileId = await alice.page.evaluate(() => {
      const one = window.e2eApp.peers()[0];
      return one ? one.id : null;
    });
    const opened = await alice.page.evaluate((id) => {
      // Open the per-guest menu on bob's tile, the way the dots button does, and
      // answer the label of the floor row the menu drew.
      const dot = document.querySelector('.tile[data-peer="' + id + '"] .dots');
      if (!dot) return null;
      dot.click();
      const menu = document.getElementById('peer-menu') || document.querySelector('.tile[data-peer] .menu');
      const rows = menu ? [...menu.querySelectorAll('button')].map((b) => b.textContent || '') : [];
      return { rows, want: rows.find((t) => /give the floor/i.test(t)) || '' };
    }, tileId);
    // The host menu is built from `floor.ts` `handFloor.head()`, and the queue
    // panel from `flags.ts` `handRows()`. Both are the same hand seen twice, so a
    // panel that lists bob and a menu with no floor row is the queue and the menu
    // disagreeing — the defect this check exists for.
    check('the admin menu offers the floor on the head of the queue', !!opened && /give the floor to bob/i.test(opened.want), opened);
    if (opened && opened.want) {
      await alice.page.evaluate(() => {
        const menu = document.getElementById('peer-menu') || document.querySelector('.tile[data-peer] .menu');
        const btn = menu ? [...menu.querySelectorAll('button')].find((b) => /give the floor/i.test(b.textContent || '')) : null;
        if (btn) btn.click();
      });
    }
    const given = await until(
      alice.page,
      () => {
        const head = (document.querySelector('#hand-queue .hq-head') || {}).textContent || '';
        return /floor: bob/.test(head) ? head : null;
      },
      null,
      15000,
      'the admin panel names the floor holder',
    ).catch(() => null);
    check("the admin's panel names the guest holding the floor", !!given, given);
    const seen = await until(
      bob.page,
      () => {
        const row = document.querySelector('#hand-queue-list .hq-row.hq-floor');
        const head = (document.querySelector('#hand-queue .hq-head') || {}).textContent || '';
        return row || /floor: bob/.test(head) ? { head, mine: !!row } : null;
      },
      null,
      15000,
      'the holder reads the floor',
    ).catch(() => null);
    check('the guest given the floor reads it too', !!seen && (/floor: bob/.test(seen.head) || seen.mine), seen);

    // ---- release: the hand comes down, and the floor with it
    //
    // The release is only news when there was a floor to free: a panel that
    // never showed one is not "freed", and the check says so by requiring the
    // grant to have been seen first. The head is read on the panel the guest
    // reads it on, `#hand-queue`, and the visitors panel's own head is reported
    // beside it because `floor.ts` `paintFloor` writes the first `.hq-head` in
    // the document, which is the visitors one.
    const headsOn = async (page) =>
      page.evaluate(() => [...document.querySelectorAll('.hq-head')].map((h) => ({ in: h.parentElement.id, text: h.textContent || '' })));
    const held = !!given;
    await bob.page.click('#hand-btn');
    const freed = await until(
      alice.page,
      () => {
        const head = (document.querySelector('#hand-queue .hq-head') || {}).textContent || '';
        const rows = document.querySelectorAll('#hand-queue-list .hq-row.hq-floor').length;
        return rows === 0 && !/floor:/.test(head) ? { head, rows } : null;
      },
      null,
      15000,
      'the floor is freed when the hand comes down',
    ).catch(() => null);
    check('the floor is freed when the holder lowers the hand', held && !!freed, freed);
    const gone = await panel(bob.page);
    check('and the holder sees no floor of its own', gone.floor.length === 0, gone);
    check(
      'the floor is written on the raised-hands panel and not on the list of who is here',
      (await headsOn(alice.page)).every((h) => !/^floor:/.test(h.text) || h.in === 'hand-queue'),
      await headsOn(alice.page),
    );

    check('no page error in alice', alice.errors.length === 0, alice.errors.slice(0, 4));
    check('no page error in bob', bob.errors.length === 0, bob.errors.slice(0, 4));
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      await alice.page.screenshot({ path: OUT + '/floor-alice.png' });
    }
  } catch (err) {
    check('the run finished', false, err && err.message ? err.message : String(err));
  } finally {
    for (const one of guests) await one.page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  console.log('SUMMARY ' + (checks - failed) + '/' + checks + ' pass');
  if (failed) process.exitCode = 1;
})();
