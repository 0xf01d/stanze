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

// pairIds is the ids this page knows, waited for: a pair is established after
// the join, and a second guest is only reachable once the first sees it.
async function pairIds(one) {
  return until(
    one.page,
    () => {
      const peers = window.e2eApp.peers();
      return peers.length ? peers.map((p) => p.id) : null;
    },
    null,
    60000,
    'a pair',
  );
}

// selfId is the peer id this page joined under: the pair rule is asked by id, and
// the id a page reports for its neighbour is the neighbour's, never its own.
async function selfId(one) {
  return until(
    one.page,
    () => window.e2eApp.state.self || null,
    null,
    60000,
    'a peer id',
  );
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
    const report = await split.page.evaluate(() => window.e2eApp.world.map());
    check('the layer after the floorLayer is an overhead layer', report.aboveRows > 0, {
      aboveRows: report.aboveRows,
      aboveBand: report.aboveBand,
    });

    // A pixel of the composed window, read from a frame drawn after the guest was
    // put down: goTo and a mark are not a draw, so the frame counter is taken
    // after the mark and waited past. Nothing walks here, so a frame that is one
    // counter higher is the frame of the place just set.
    const settled = async (x, y) => {
      const before = await split.page.evaluate(
        ({ x, y }) => {
          const world = window.e2eApp.world;
          world.goTo(x, y);
          world.step();
          const view = world.debug().view;
          view.mark();
          return world.stats().frames;
        },
        { x, y },
      );
      return until(
        split.page,
        ({ x, y, before }) => {
          const world = window.e2eApp.world;
          const view = world.debug().view;
          const at = world.drawn('self');
          if (!at || Math.round(at.y) !== y || Math.round(at.x) !== x) return null;
          const frames = world.stats().frames;
          if (frames <= before) return null;
          const canvas = document.getElementById('world-canvas');
          const d = canvas
            .getContext('2d')
            .getImageData(
              Math.round(x * view.scale - view.camX),
              Math.round((y - 4) * view.scale - view.camY),
              1,
              1,
            ).data;
          return { frames, px: [d[0], d[1], d[2], d[3]] };
        },
        { x, y, before },
        20000,
        'the guest at ' + x + ',' + y,
      );
    };

    // The fence is the row of red tiles at map y 96..127, and the guest's head is
    // four pixels above its feet: at a foot of 120 that pixel is the fence, at a
    // foot of 150 it is the guest. Nothing walks and no frame is marked by hand,
    // so the two readings are the two halves of the depth rule.
    const front = await settled(160, 150);
    check('a guest below the row is drawn in front of it', !near(front.px, RED), front);
    const behind = await settled(160, 120);
    check('a guest stands behind the row after the floorLayer', near(behind.px, RED), {
      px: behind.px,
      want: RED,
    });
    check('each reading is of its own repainted window', behind.frames > front.frames, {
      front: front.frames,
      behind: behind.frames,
    });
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

    // ---- an animated gid changes frame while both guests stand still
    // The anim room has one cell whose tileset tile cycles red and green every
    // 200 ms. Nothing walks, nothing scrolls and no frame is marked by hand, so
    // the only thing that can change the pixel is the map's own clock.
    const anim = await join(browser, 'anim', 'anim');
    const animReport = await anim.page.evaluate(() => window.e2eApp.world.map());
    check('the animated gid is read from the tileset', animReport.animCells > 0, {
      animCells: animReport.animCells,
    });
    // The cell is tile (5,4) of the map: one tile square at (160,128).
    const seen = new Set();
    for (let i = 0; i < 40 && seen.size < 2; i++) {
      const one = await pixel(anim.page, 176, 144);
      seen.add(one.slice(0, 3).join(','));
      await sleep(50);
    }
    const frames = [...seen].map((one) => one.split(',').map(Number));
    check('an animated cell changes between two frames', frames.length >= 2, { frames });
    check(
      'both frames of the cycle are on screen',
      frames.some((one) => near(one, RED)) && frames.some((one) => near(one, GREEN)),
      { frames },
    );
    // The floor under the animation is still there. The repair clears a cell and
    // replays its stack, so a frame that does not cover the cell would show the
    // page background through it; the fixture sheet is opaque edge to edge, so a
    // 0x1d1d20 pixel inside the drawn window is a hole and not the letterbox
    // around the map.
    const hole = await anim.page.evaluate(() => {
      const c = document.getElementById('world-canvas');
      const view = window.e2eApp.world.debug().view;
      const world = window.e2eApp.world.debug().map;
      // The window of the map that is on screen, in device pixels.
      const x0 = Math.max(0, -view.camX);
      const y0 = Math.max(0, -view.camY);
      const x1 = Math.min(c.width, world.widthPx * view.scale - view.camX);
      const y1 = Math.min(c.height, world.heightPx * view.scale - view.camY);
      const d = c
        .getContext('2d')
        .getImageData(Math.round(x0), Math.round(y0), Math.round(x1 - x0), Math.round(y1 - y0)).data;
      let dark = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] === 0x1d && d[i + 1] === 0x1d && d[i + 2] === 0x20) dark++;
      }
      return { dark, total: d.length / 4 };
    });
    check('the animated map leaves no page background inside the map', hole.dark === 0, hole);
    const animErrors = anim.errors.filter((one) => !/favicon/i.test(one));
    check('no page error in the animated room', animErrors.length === 0, animErrors.slice(0, 4));
    await anim.page.close();

    // ---- a map with no animation is unchanged
    // The office has no animated gid, so its clock is null: the pixel over a
    // floor tile is the same two frames later with nobody walking, which is the
    // behaviour the map had before this feature existed.
    const still = await join(browser, 'office', 'still');
    const officeCells = await still.page.evaluate(() => window.e2eApp.world.map().animCells);
    check('a map with no animation reports no animated cell', officeCells === 0, { officeCells });
    await place(still.page, 496, 336);
    await sleep(200);
    const was = await pixel(still.page, 496, 330);
    await sleep(400);
    const now = await pixel(still.page, 496, 330);
    check('a still map does not change under a standing guest', near(was, now, 0), { was, now });
    check('no page error in the still room', still.errors.length === 0, still.errors.slice(0, 4));
    await still.page.close();

    // ---- an ellipse area is an ellipse, and the corner of its box is outside it
    // Two guests on the ellipse room: one inside the silent ellipse at its
    // middle, one in the corner of the bounding box but outside the ellipse. The
    // guest in the corner is the observable — the box mutes it, the ellipse does
    // not — and the guest at the middle is the control, which stays silent on
    // both readings.
    const shape = await join(browser, 'ellipse', 'in');
    const corner = await join(browser, 'ellipse', 'corner');
    await pairIds(shape);
    await pairIds(corner);
    const shapeId = await selfId(shape);
    const cornerId = await selfId(corner);

    const ellipseRects = await shape.page.evaluate(() => {
      const dbg = window.e2eApp.world.debug();
      const zone = dbg.map.zones.find((one) => one.id === 'quiet');
      return zone ? zone.rects.map((r) => ({ ...r })) : null;
    });
    check('an ellipse area is more than one rect', !!ellipseRects && ellipseRects.length > 1, {
      rects: ellipseRects && ellipseRects.length,
    });
    // The box is 192x128 at (128,96); a rect of the ellipse never covers its
    // corner pixel, which a single box rect would.
    const covers = (x, y) =>
      (ellipseRects || []).some((r) => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h);
    check('the corner of the box is outside the ellipse', !covers(130, 98), {
      corner: [130, 98],
      rects: ellipseRects,
    });
    check('the middle of the ellipse is inside it', covers(224, 160), { middle: [224, 160] });

    // The corner guest stands outside the ellipse; the guest at the middle stands
    // inside it. They are 78 px apart, inside the conversation bubble.
    await place(corner.page, 140, 110);
    await place(shape.page, 200, 160);
    const cornerWhy = await until(
      corner.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why === 'silent' || why === 'bubble' || why === 'near' ? why : null;
      },
      shapeId,
      20000,
      'the pair rule for the corner guest',
    ).catch(() => 'none');
    void cornerId;
    check('a guest in the corner of the box is not in the silent ellipse', cornerWhy !== 'silent', {
      why: cornerWhy,
    });
    const midWhy = await until(
      shape.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why === 'silent' ? why : null;
      },
      cornerId,
      20000,
      'the pair rule for the middle guest',
    ).catch(() => 'none');
    check('a guest inside the silent ellipse is silent', midWhy === 'silent', { why: midWhy });
    check('no page error in the ellipse room', shape.errors.length === 0, shape.errors.slice(0, 4));
    check(
      'no page error in the corner guest',
      corner.errors.length === 0,
      corner.errors.slice(0, 4),
    );
    await shape.page.close();
    await corner.page.close();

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
