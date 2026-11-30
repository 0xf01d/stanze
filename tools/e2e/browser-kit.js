// The three helpers the newer suites share: a join that waits for the page's
// world loop, a bounded until, and the screen point of one guest on a map, the
// arithmetic a person's tap travels (view.scale and view.camX, exactly the
// transform `world.ts` `walkTap` reads).
//
// It is a module because three suites need the same three functions and a
// fourth that does not is free to copy its own: nothing here is a second rule
// about the page, only the same wait and the same geometry written once.
//
// Not a suite: tools/e2e/run-all.js names it as a helper and does not run it.

'use strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// until polls the page until `fn` answers something truthy, and throws with the
// last answer when the bound runs out. Every wait in these suites is one of
// these: a fixed sleep guesses at the machine, and a wait on a real condition
// does not.
async function until(page, fn, arg, timeout, label) {
  const end = Date.now() + (timeout || 45000);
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

// join opens one guest on a room and waits until its world loop has run, so a
// caller reads a page that is ready rather than a page that is about to be.
// The errors list is filled from pageerror and console errors and is the
// caller's to assert on.
async function join(browser, base, room, name) {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/models|fastenhancer|failed to load resource|favicon/i.test(m.text())) {
      errors.push(m.text());
    }
  });
  await page.goto(base + '/#r=' + encodeURIComponent(room), { waitUntil: 'domcontentloaded' });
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

// screenPoint is where a map point is on the page, in CSS pixels of the canvas
// box: the window's own transform, read off the drawn frame, and the inverse of
// `world.ts` `walkTap` exactly — the point is scaled into canvas pixels and the
// camera comes off it there, so a tap lands on the guest the caller means and
// not on the tile behind them. A point the camera does not hold has no place on
// the page, and the answer says so rather than returning one off the canvas.
async function screenPoint(page, x, y) {
  return page.evaluate(
    ({ x, y }) => {
      const canvas = document.getElementById('world-canvas');
      const view = window.e2eApp.world.debug().view;
      const box = canvas.getBoundingClientRect();
      const sx = canvas.width / box.width;
      const sy = canvas.height / box.height;
      const cx = x * view.scale - view.camX;
      const cy = y * view.scale - view.camY;
      return {
        x: box.left + cx / sx,
        y: box.top + cy / sy,
        scale: view.scale,
        inside: cx >= 0 && cy >= 0 && cx < canvas.width && cy < canvas.height,
      };
    },
    { x, y },
  );
}

// tapGuest presses and releases on the point a guest is drawn at, the gesture
// `world.ts` `endPan` turns into `guestAt` and then `onTapGuest`: the same
// click a person makes on an avatar, never the hook behind it. The press is on
// the sprite's middle, a head above the feet, because `guestAt` tests the body
// from the foot up and the feet of two guests on one row overlap the floor.
async function tapGuest(page, where) {
  const height = await page.evaluate(() => 16);
  await page.mouse.move(where.x, where.y - height * (where.scale || 1));
  await page.mouse.down();
  await page.mouse.up();
}
// note is the map's note line as the page paints it — the line a follow says
// its own word on — read from the document and not from a hook.
async function note(page) {
  return page.evaluate(() => {
    const el = document.getElementById('world-note');
    return el && !el.hidden ? el.textContent || '' : '';
  });
}

module.exports = { sleep, until, join, screenPoint, tapGuest, note };
