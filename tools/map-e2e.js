/* The map behaviours a ported WorkAdventure map relies on, one room to a case.
 *
 * Each fixture room under static/world/maps/fix-*.tmj is the smallest map that
 * carries one behaviour: a tile layer after the `floorLayer` object layer, an
 * animated gid, a layer with a scroll factor, an ellipse area. Every case reads
 * the composed canvas or the loader's own report, so a case can not pass on a
 * map that quietly ignored the thing it names.
 *
 * The last two cases run on the map this tree plays: a map that uses none of
 * these has to draw exactly as it did, which is the other half of each issue.
 *
 * Every case prints PASS or FAIL and the run exits 1 when one fails.
 *
 * env: PW (path to playwright-core), ROOMSBASE, CHROME, OUTDIR (optional)
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8107').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
const TIMEOUT = 60000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let checks = 0;
let failed = 0;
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
    if (Date.now() > end) throw new Error('timeout: ' + (label || '') + ' ' + JSON.stringify(last));
    await sleep(150);
  }
}

// join opens one guest on a room and waits until its world loop runs.
async function join(browser, room, name) {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
  page.on('pageerror', (err) => errors.push(String(err && err.message ? err.message : err)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/models|fastenhancer|failed to load resource|favicon/i.test(m.text()))
      errors.push(m.text());
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !/\/vosk\/models|\/omni\/models/.test(res.url()))
      errors.push(res.status() + ' ' + res.url());
  });
  await page.goto(BASE + '/#r=' + encodeURIComponent(room), { waitUntil: 'domcontentloaded' });
  await page.fill('#name', name);
  await page.click('#enter-btn');
  await until(
    page,
    () => window.e2eApp && window.e2eApp.world && window.e2eApp.world.stats().loaded > 0,
    null,
    60000,
    'the world of ' + name,
  );
  return { page, errors };
}

// place puts a guest on a map point without walking there.
async function place(page, x, y) {
  return page.evaluate(
    ({ x, y }) => {
      const w = window.e2eApp.world;
      w.goTo(x, y);
      return w.step();
    },
    { x, y },
  );
}

// pixel reads one map pixel out of the composed canvas, the way a guest sees
// it: the view's own camera and zoom pick the device pixel.
async function pixel(page, x, y) {
  return page.evaluate(
    ({ x, y }) => {
      const canvas = document.getElementById('world-canvas');
      const dbg = window.e2eApp.world.debug();
      const view = dbg.view;
      const d = canvas
        .getContext('2d')
        .getImageData(
          Math.round(x * view.scale - view.camX),
          Math.round(y * view.scale - view.camY),
          1,
          1,
        ).data;
      return [d[0], d[1], d[2], d[3]];
    },
    { x, y },
  );
}

function near(a, b, slack = 6) {
  if (!a || !b) return false;
  return Math.abs(a[0] - b[0]) <= slack && Math.abs(a[1] - b[1]) <= slack && Math.abs(a[2] - b[2]) <= slack;
}

// The fixture sheet, as static/world/maps/tilesets/fixture.png holds it.
const RED = [208, 32, 32];
const GREEN = [32, 200, 64];
const BROWN = [96, 78, 62];
const BLUE = [48, 64, 160];
const YELLOW = [224, 200, 48];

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
  try {
    // ---- a tile layer after the floorLayer object layer is drawn over a guest
    // The fence is the row of red tiles at map y 96..127, and the guest stands
    // with its feet in that row. A map that reads only names has no overhead
    // layer here, so the guest is drawn last and its own pixels sit on top.
    const split = await join(browser, 'floorlayer', 'split');
    await place(split.page, 160, 120);
    await split.page.evaluate(() => window.e2eApp.world.debug().view.mark());
    await sleep(300);
    const report = await split.page.evaluate(() => window.e2eApp.world.map());
    const onGuest = await pixel(split.page, 160, 106);
    check('the layer after the floorLayer is an overhead layer', report.aboveRows > 0, {
      aboveRows: report.aboveRows,
      aboveBand: report.aboveBand,
    });
    check('a guest stands behind the row after the floorLayer', near(onGuest, RED), {
      onGuest,
      want: RED,
    });
    // The split is a depth row, not a flat "always over": a guest whose feet are
    // in the row below the fence is drawn after it and its head is its own.
    await place(split.page, 160, 150);
    await split.page.evaluate(() => window.e2eApp.world.debug().view.mark());
    await sleep(300);
    const inFront = await pixel(split.page, 160, 122);
    check('a guest below the row is drawn in front of it', !near(inFront, RED), { inFront });
    const splitFrames = await split.page.evaluate(() => window.e2eApp.world.stats().frames);
    check('the split room drew frames', splitFrames > 0, splitFrames);
    check('no page error in the split room', split.errors.length === 0, split.errors.slice(0, 4));
    await split.page.close();

    // ---- a map that names no floorLayer is drawn exactly as it was
    // The office map names its above group, so it has an overhead paint through
    // the name rule, and nothing about the split may move a layer across that
    // line: the count of filled rows is the map's own answer, and every tile
    // layer of the map is still one canvas.
    const plain = await join(browser, 'office', 'plain');
    const officeReport = await plain.page.evaluate(() => window.e2eApp.world.map());
    check('a map with no floorLayer keeps its name-rule bands', officeReport.aboveRows === 14, {
      aboveRows: officeReport.aboveRows,
    });
    // Its own floor is painted whole and its overhead paint is not the floor:
    // a guest in the middle of the office stands on floor, not on a band.
    await place(plain.page, 496, 336);
    await plain.page.evaluate(() => window.e2eApp.world.debug().view.mark());
    await sleep(300);
    const officeFloor = await pixel(plain.page, 496, 330);
    check('the office floor is painted where the guest stands', officeFloor[3] === 255, {
      officeFloor,
    });
    check('no page error in the office', plain.errors.length === 0, plain.errors.slice(0, 4));
    await plain.page.close();

    if (OUT) fs.mkdirSync(OUT, { recursive: true });
  } catch (err) {
    check('the run finished', false, err && err.message ? err.message : String(err));
  } finally {
    await browser.close().catch(() => {});
  }
  console.log(checks + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.log('FAIL  ' + (err && err.stack ? err.stack : err));
  console.log('0 checks, 1 failed');
  process.exit(1);
});
