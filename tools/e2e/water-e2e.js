/* Water meter test: the map says what a long call costs a body.
 *
 * The meter counts from the join, from a small panel over the world map. Twelve
 * minutes of call at 250 ml an hour is one 50 ml step, so the test reads the
 * number through the hook at a shortened rate rather than waiting twelve
 * minutes, and presses the real button to prove the count starts again from the
 * press.
 *
 * The element is the point of the first checks: a page from before the meter
 * has no #call-water at all, so this suite fails there rather than passing on
 * something else that happens to be in the header.
 *
 * The meter is a panel over the map and not a strip in the title bar: it is in
 * #world-view, inside the map box at 1280 px and still inside it at 360 px, and
 * the title bar carries the clock and the peer count and no meter.
 *
 * env: PW (path to playwright-core), ROOMSBASE, CHROME, OUTDIR (optional)
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);
const { expectedMiss } = require('./expected-404');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8131').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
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

// meterText is the painted readout and the fill height, read from the document
// and not from the hook: the test proves the tick wrote to the element.
function meterText() {
  const box = document.getElementById('call-water');
  const num = document.getElementById('call-water-num');
  const fill = box && box.querySelector('.water-fill');
  return {
    present: !!box,
    text: num ? num.textContent : null,
    fill: fill ? fill.style.height : null,
    title: box ? box.getAttribute('title') || '' : '',
    shown: (() => {
      if (!box) return false;
      const r = box.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })(),
  };
}

(async () => {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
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

  const run = Date.now().toString(36);
  try {
    await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60000 });
    await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test');
    await page.fill('#name', 'water');
    await page.fill('#room', 'water-' + run);
    await page.click('#enter-btn', { timeout: 20000 });
    await until(
      page,
      () => !!(window.e2eApp.state.self && !document.getElementById('stage').hidden),
      null,
      25000,
      'joined',
    );

    // ---- the element is a panel over the map, and the title bar has no meter
    const atJoin = await page.evaluate(meterText);
    check('the page carries the meter', atJoin.present, atJoin);
    check('the meter opens at zero', atJoin.text === '0 ml', atJoin.text);
    check('the glass starts empty', atJoin.fill === '0%' || atJoin.fill === '', atJoin.fill);
    // The OpenMoji tumbler is the drawing on the panel, not a second faint shape.
    const glyph = await page.evaluate(() => {
      const img = document.querySelector('.water-glyph');
      if (!img) return null;
      return { src: img.getAttribute('src'), done: img.complete && img.naturalWidth > 0 };
    });
    check('the glass is drawn', !!glyph && glyph.src === '/openmoji/1F95B.svg' && glyph.done, glyph);
    // The home is the map: a panel inside #world-view, and the header keeps the
    // clock and the peer count and nothing else.
    const home = await page.evaluate(() => {
      const view = document.getElementById('world-view');
      const water = document.getElementById('call-water');
      const bar = document.querySelector('.stage > .titlebar');
      return {
        inWorld: !!(view && water && view.contains(water)),
        hud: !!(water && water.classList.contains('water-hud')),
        mapShown: !!(view && !view.hidden),
        headerWater: !!(bar && bar.querySelector('#call-water, .water')),
      };
    });
    check('the meter is a panel inside the map', home.inWorld && home.hud && home.mapShown, home);
    check('the title bar carries no meter', !home.headerWater, home);
    check('the title says it is a nudge, not advice', /nudge|advice/i.test(atJoin.title), atJoin.title);

    // ---- a panel over the map sits inside the map box, and above the canvas
    const inBox = await page.evaluate(() => {
      const view = document.getElementById('world-view');
      const water = document.getElementById('call-water');
      const canvas = document.getElementById('world-canvas');
      const v = view.getBoundingClientRect();
      const w = water.getBoundingClientRect();
      return {
        inside: w.left >= v.left - 0.5 && w.right <= v.right + 0.5 && w.top >= v.top - 0.5 && w.bottom <= v.bottom + 0.5,
        shown: w.width > 0 && w.height > 0,
        overCanvas: Number(getComputedStyle(water).zIndex) > 0 && getComputedStyle(canvas).zIndex !== 'auto'
          ? Number(getComputedStyle(water).zIndex) > Number(getComputedStyle(canvas).zIndex)
          : Number(getComputedStyle(water).zIndex) > 0,
        panel: getComputedStyle(water).backgroundColor,
        border: getComputedStyle(water).borderStyle,
        rect: [Math.round(w.left), Math.round(w.top), Math.round(w.width), Math.round(w.height)],
        box: [Math.round(v.left), Math.round(v.top), Math.round(v.width), Math.round(v.height)],
      };
    });
    check('the meter is inside the map box', inBox.inside && inBox.shown, inBox);
    check('the meter is a raised panel over the canvas', inBox.overCanvas && inBox.border !== 'none', inBox);
    // ---- the wide box also keeps it off the strip of pictures, when there is one
    const clearOfRail = await page.evaluate(() => {
      const rail = document.getElementById('world-rail');
      const water = document.getElementById('call-water');
      const r = rail && !rail.hidden ? rail.getBoundingClientRect() : null;
      const w = water.getBoundingClientRect();
      return { railShown: !!r, clears: r ? w.right <= r.left + 0.5 : true };
    });
    check('the meter keeps clear of the pictures', clearOfRail.clears, clearOfRail);

    // ---- the acceptance numbers, read at the real rate
    const readings = await page.evaluate(() => ({
      twelve: window.e2eApp.waterReading(12 * 60 * 1000),
      seventyEight: window.e2eApp.waterReading(78 * 60 * 1000),
      day: window.e2eApp.waterReading(24 * 60 * 60 * 1000),
    }));
    check('twelve minutes reads 50 ml', readings.twelve.ml === 50, readings.twelve);
    check('seventy eight minutes reads 350 ml', readings.seventyEight.ml === 350, readings.seventyEight);
    check('a whole day is capped, with a plus', readings.day.text === '3 l+', readings.day);

    // ---- the tick paints it, at a rate the test can wait for: 180 l/h is a
    // step every two seconds, so a 20 s watch sees several of them.
    await page.evaluate(() => window.e2eApp.waterRate(180000));
    const grew = await until(
      page,
      () => {
        const num = document.getElementById('call-water-num');
        const ml = parseInt((num && num.textContent) || '0', 10);
        return ml >= 150 ? { text: num.textContent, fill: document.querySelector('.water-fill').style.height } : null;
      },
      null,
      30000,
      'the meter counts up on its own',
    );
    check('the tick paints a rising number', grew && grew.text === '150 ml', grew);
    check('the glass fills as the number rises', grew && grew.fill !== '0%' && grew.fill !== '', grew && grew.fill);

    // ---- the drink press: the readout goes back to zero and counts from there
    const pressed = await page.evaluate(() => {
      document.getElementById('call-water-drink').click();
      return {
        text: document.getElementById('call-water-num').textContent,
        hook: window.e2eApp.water(),
      };
    });
    check('the drink press resets the readout', pressed.text === '0 ml', pressed.text);
    check('the press also empties the glass', pressed.hook.ml === 0, pressed.hook);
    check('the press is remembered as a moment', pressed.hook.drankAt > 0, pressed.hook.drankAt);

    const again = await until(
      page,
      () => {
        const num = document.getElementById('call-water-num');
        const ml = parseInt((num && num.textContent) || '0', 10);
        return ml >= 50 ? num.textContent : null;
      },
      null,
      20000,
      'the count starts again from the press',
    );
    check('the count starts again from the press', again === '50 ml', again);

    // The press is the button a person presses, not only the hook.
    await page.click('#call-water-drink');
    const after = await page.evaluate(meterText);
    check('the real button is the press', after.text === '0 ml', after.text);

    // ---- a narrow screen still holds the panel inside the map box. A phone
    // opens the call on the picture alone, so the frame comes back through its
    // own handle first: a meter the frame hid has not proved that it fits.
    await page.setViewportSize({ width: 360, height: 740 });
    await sleep(300);
    const folded = await page.evaluate(() => {
      const bar = document.querySelector('.stage > .titlebar');
      return getComputedStyle(bar).display === 'none';
    });
    if (folded) {
      await page.click('#chrome-btn');
      await sleep(300);
    }
    const narrow = await page.evaluate(() => {
      const view = document.getElementById('world-view');
      const water = document.getElementById('call-water');
      const drink = document.getElementById('call-water-drink');
      const v = view.getBoundingClientRect();
      const w = water.getBoundingClientRect();
      const d = drink.getBoundingClientRect();
      return {
        inside: w.right <= v.right + 0.5 && w.left >= v.left - 0.5 && w.top >= v.top - 0.5 && w.bottom <= v.bottom + 0.5,
        shown: w.width > 0 && w.height > 0,
        drinkShown: d.width > 0 && d.height > 0,
        width: Math.round(w.width),
        viewport: window.innerWidth,
        rect: [Math.round(w.left), Math.round(w.top), Math.round(w.width), Math.round(w.height)],
        box: [Math.round(v.left), Math.round(v.top), Math.round(v.width), Math.round(v.height)],
      };
    });
    check('the meter stays inside the map box at 360 px', narrow.inside && narrow.shown, narrow);
    check('the drink press is in the panel at 360 px', narrow.drinkShown, narrow);
    if (OUT) await page.screenshot({ path: OUT + '/water-narrow.png' }).catch(() => {});

    // ---- a page from an older build has no meter: the tick must not throw.
    // The node is taken out of the document and a tick is waited for, so the
    // page is in exactly the state an older markup leaves it in.
    const before = errors.length;
    const survived = await page.evaluate(async () => {
      const box = document.getElementById('call-water');
      if (box) box.remove();
      const timer = document.getElementById('call-timer');
      const first = timer.textContent;
      await new Promise((r) => setTimeout(r, 1600));
      return { gone: !document.getElementById('call-water'), ticking: timer.textContent !== first };
    });
    check('a page with no meter still ticks', survived.gone && survived.ticking, survived);
    check('a page with no meter raises nothing', errors.length === before, errors.slice(before));

    check('no console error on the join', errors.length === 0, errors);
  } catch (err) {
    check('water run completed', false, String(err));
    check('no console error on the join', errors.length === 0, errors);
  } finally {
    if (OUT) await page.screenshot({ path: OUT + '/water.png' }).catch(() => {});
    await ctx.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  console.log('SUMMARY ' + JSON.stringify({ checks, failed }));
  if (failed) process.exitCode = 1;
})();
