/* A room opened as a call: tiles, no map, and a guest who joins mid-call.
 *
 * A room is one kind or the other (issue #52, `roommode.ts`): a world is a
 * walkable map, a call is a grid of tiles. The kind is the room's, carried by
 * its record and named on the `joined` frame, so two guests of one room always
 * get the same app and no browser can pick the other. The headless half —
 * roommode-test.mjs, room-kind-test.mjs, roommode-path-test.mjs — pins the
 * vocabulary and the wait; what it can not prove is the page: that a room made
 * as a call shows the stage grid and no map, that a second guest joining the
 * same link lands on the grid too, and that a guest who joins while the call is
 * running appears in the grid of everybody already there.
 *
 * The way in is the link a call room carries: `#call/<room>`, the fragment the
 * lobby writes when a room is made as a call (`ui/menu.ts` `roomLink`). Three
 * chromium guests:
 *
 *   the first       opens `#call/<room>`, and the page says it is a call room:
 *                   the grid is shown, the map is hidden, and the address still
 *                   carries the room.
 *   mid-call        a third guest opens the same link while the first two are
 *                   talking, and both of them draw its tile.
 *   no map          a call room never fetches a world: no request under
 *                   `/world/` goes out for it.
 *
 * env: PW (path to playwright-core), CHROME (optional), ROOMSBASE, OUTDIR
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);
const { until, sleep } = require('./browser-kit');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
const TIMEOUT = 45000;
const ROOM = 'call-' + Math.random().toString(36).slice(2, 8);

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// open joins one guest through the call link, and records every request the
// page made under /world/ so a case can prove a call never fetched a map.
async function open(browser, name) {
  const errors = [];
  const requests = [];
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/models|fastenhancer|failed to load resource|favicon/i.test(m.text())) {
      errors.push(m.text());
    }
  });
  page.on('request', (r) => {
    if (/\/world\//.test(r.url())) requests.push(r.url());
  });
  await page.goto(BASE + '/#call/' + encodeURIComponent(ROOM), { waitUntil: 'domcontentloaded' });
  await page.fill('#name', name);
  await page.click('#enter-btn');
  return { page, errors, requests };
}

// stage is what the page shows and what it says the room is: the row of tiles,
// the hidden map, the mode, and the address.
async function stage(page) {
  return page.evaluate(() => ({
    mode: window.e2eApp.world.mode(),
    worldHidden: document.getElementById('world-view').hidden,
    gridHidden: document.getElementById('stage-main').hidden,
    tiles: document.querySelectorAll('#stage-main .tile').length,
    peers: document.querySelectorAll('#stage-main .tile[data-peer]').length,
    hash: location.hash,
    room: window.e2eApp.state.room,
  }));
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
    const a = await open(browser, 'first');
    const b = await open(browser, 'second');
    guests.push(a, b);
    await until(a.page, () => window.e2eApp && window.e2eApp.state.room === location.hash.slice(6), null, 30000, 'the first guest is in the room');

    const first = await until(
      a.page,
      () => {
        const st = {
          worldHidden: document.getElementById('world-view').hidden,
          gridHidden: document.getElementById('stage-main').hidden,
          room: window.e2eApp.state.room,
        };
        return st.room && !st.worldHidden ? null : st;
      },
      null,
      TIMEOUT,
      'the call room is the view',
    );
    check('a room opened by a call link is a call room', !!first && first.worldHidden === true, first);
    const early = await stage(a.page);
    check('the call room shows the grid and no map', early.worldHidden === true && early.gridHidden === false, early);
    check('the first guest has a tile of its own', early.tiles >= 1, early);
    check('the address names the call room', early.hash === '#call/' + ROOM, early.hash);

    // The second guest joins the same link and lands on the grid, with a tile
    // for each of them.
    await until(a.page, () => document.querySelectorAll('#stage-main .tile[data-peer]').length >= 1, null, TIMEOUT, 'the second guest appears on the first').catch(
      () => null,
    );
    const pair = await stage(a.page);
    check('a guest joining the same link appears in the grid', pair.peers >= 1, pair);
    const second = await stage(b.page);
    check('the second guest sees the call room too', second.worldHidden === true && second.peers >= 1, second);

    // -------- mid-call: a third guest joins while the call is running
    await sleep(500);
    const c = await open(browser, 'third');
    guests.push(c);
    const seenByFirst = await until(
      a.page,
      () => (document.querySelectorAll('#stage-main .tile[data-peer]').length >= 2 ? document.querySelectorAll('#stage-main .tile[data-peer]').length : null),
      null,
      TIMEOUT,
      'the guest that joined mid-call appears on the first',
    ).catch(() => 0);
    check('a guest who joins mid-call appears in the grid of a guest already there', seenByFirst >= 2, seenByFirst);
    const seenBySecond = await stage(b.page);
    check('and in the grid of the other guest already there', seenBySecond.peers >= 2, seenBySecond);
    const third = await stage(c.page);
    check('and the new guest sees the call room', third.worldHidden === true && third.room === ROOM, third);

    // -------- no map: a call room never fetches a world
    const worldRequests = [...a.requests, ...b.requests, ...c.requests].filter((u) => !/\/world\/avatars\//.test(u));
    check('a call room fetches no map', worldRequests.length === 0, worldRequests.slice(0, 4));

    for (const [who, g] of [
      ['first', a],
      ['second', b],
      ['third', c],
    ]) {
      check('no page error in the ' + who, g.errors.length === 0, g.errors.slice(0, 4));
    }
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      await a.page.screenshot({ path: OUT + '/call-room.png' });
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
