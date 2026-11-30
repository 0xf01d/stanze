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
const { expectedStatus } = require('./expected-404');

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
    if (res.status() >= 400 && !expectedStatus(res.status(), new URL(res.url()).pathname))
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

// pixelAt reads one map pixel of a named canvas family out of the window: the
// camera is passed in because a parallax canvas is copied at its own factor, and
// the pixel of a map point is not where the factor 1 camera puts it.
async function pixelAt(page, x, y, sx = 1, sy = 1) {
  return page.evaluate(
    ({ x, y, sx, sy }) => {
      const canvas = document.getElementById('world-canvas');
      const view = window.e2eApp.world.debug().view;
      const ox = sx === 1 ? view.camX : Math.round(view.camX * sx);
      const oy = sy === 1 ? view.camY : Math.round(view.camY * sy);
      const d = canvas
        .getContext('2d')
        .getImageData(
          Math.round(x * view.scale - ox),
          Math.round(y * view.scale - oy),
          1,
          1,
        ).data;
      return [d[0], d[1], d[2], d[3]];
    },
    { x, y, sx, sy },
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
    const stillRoom = await join(browser, 'office', 'still');
    const officeCells = await stillRoom.page.evaluate(() => window.e2eApp.world.map().animCells);
    check('a map with no animation reports no animated cell', officeCells === 0, { officeCells });
    await place(stillRoom.page, 496, 336);
    await sleep(200);
    const was = await pixel(stillRoom.page, 496, 330);
    await sleep(400);
    const now = await pixel(stillRoom.page, 496, 330);
    check('a still map does not change under a standing guest', near(was, now, 0), { was, now });
    check('no page error in the still room', stillRoom.errors.length === 0, stillRoom.errors.slice(0, 4));
    await stillRoom.page.close();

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

    // ---- a scroll factor moves a layer at its own speed
    // The parallax room is 40 tiles wide so the camera can pan, and it carries two
    // marker columns at the *same* map column: a white one at factor 1 and a
    // yellow one written over it at factor 0.5. With the camera still they are on
    // the same window column; pan by D and they separate by D - D/2, which is the
    // only observable a scroll factor has.
    const para = await join(browser, 'parallax', 'para');
    const canvases = await para.page.evaluate(() => {
      const dbg = window.e2eApp.world.debug();
      return {
        list: dbg.map.tiles.map((one) => ({ sx: one.sx, sy: one.sy })),
        widthPx: dbg.map.widthPx,
        scale: dbg.view.scale,
      };
    });
    check('a map with a scroll factor holds more than one canvas', canvases.list.length === 2, {
      list: canvases.list,
    });
    check(
      'one canvas is the map itself and one is the slow layer',
      canvases.list.some((one) => one.sx === 1 && one.sy === 1) &&
        canvases.list.some((one) => one.sx === 0.5 && one.sy === 0.5),
      canvases.list,
    );

    // The window column that holds a marker colour, read from the middle row of
    // the window: -1 means the layer is not on screen there.
    const marker = (want) =>
      para.page.evaluate(
        (want) => {
          const c = document.getElementById('world-canvas');
          const d = c.getContext('2d').getImageData(0, Math.round(c.height / 2), c.width, 1).data;
          const hits = [];
          for (let x = 0; x < c.width; x++) {
            const i = x * 4;
            if (
              Math.abs(d[i] - want[0]) <= 6 &&
              Math.abs(d[i + 1] - want[1]) <= 6 &&
              Math.abs(d[i + 2] - want[2]) <= 6
            )
              hits.push(x);
          }
          const view = window.e2eApp.world.debug().view;
          return {
            camX: view.camX,
            first: hits.length ? hits[0] : -1,
            last: hits.length ? hits[hits.length - 1] : -1,
            width: c.width,
          };
        },
        want,
      );
    const WHITE = [232, 232, 236];
    const YELLOW = [224, 200, 48];
    const centre = (pair) => (pair[0] >= 0 ? Math.round((pair[0] + pair[1]) / 2) : -1);
    // The fixture map's two marker columns: white at map column 8 on the floor,
    // yellow at map column 12 on the slow layer. Each is on the window column its
    // own factor puts it at, the factor 1 canvas copying at camX and the factor
    // 0.5 canvas at camX/2.
    // A column is 16 px from its tile's left edge, which is the centre of the
    // 32 px cell the marker fills.
    const WHITE_X = 8 * 32 + 16;
    const YELLOW_X = 12 * 32 + 16;

    const goTo = async (x, y) => {
      const before = await para.page.evaluate(
        ({ x, y }) => {
          const world = window.e2eApp.world;
          world.goTo(x, y);
          world.step();
          world.debug().view.mark();
          return world.stats().frames;
        },
        { x, y },
      );
      await until(
        para.page,
        (before) => window.e2eApp.world.stats().frames > before,
        before,
        20000,
        'a repainted window',
      );
    };

    // Still: the camera is 0 at the left edge, so both factors are 0 and the two
    // markers are on one column, the slow one drawn over the floor one.
    await goTo(0, canvases.widthPx / 2);
    const stillWhite = await marker(WHITE);
    const stillYellow = await marker(YELLOW);
    const still = { ...stillWhite, white: [stillWhite.first, stillWhite.last], yellow: [stillYellow.first, stillYellow.last] };
    check('the camera is at the left edge', still.camX === 0, still);
    check(
      'both markers are on screen while the camera is still',
      centre(still.white) >= 0 && centre(still.yellow) >= 0,
      { white: centre(still.white), yellow: centre(still.yellow) },
    );
    const stillWhiteC = centre(still.white);
    const stillYellowC = centre(still.yellow);
    check(
      'the two markers are on their own columns',
      stillWhiteC > 0 && stillYellowC > stillWhiteC,
      { white: stillWhiteC, yellow: stillYellowC },
    );

    // Panned by a known number of pixels: the factor 1 marker is the camera away
    // from its map place, the factor 0.5 marker half of that.
    await goTo(450, canvases.widthPx / 2);
    const pannedWhite = await marker(WHITE);
    const pannedYellow = await marker(YELLOW);
    const panned = { ...pannedWhite, white: [pannedWhite.first, pannedWhite.last], yellow: [pannedYellow.first, pannedYellow.last] };
    const camX = panned.camX;
    check('the camera panned', camX > 150, { camX });
    const white = centre(panned.white);
    const yellow = centre(panned.yellow);
    check('the factor 1 marker is where the camera puts it', Math.abs(white - (WHITE_X - camX)) <= 2, {
      white,
      want: WHITE_X - camX,
      camX,
    });
    check(
      'the factor 0.5 marker is half the camera from its map place',
      Math.abs(yellow - (YELLOW_X - camX * 0.5)) <= 2,
      { yellow, want: YELLOW_X - camX * 0.5, camX },
    );
    // The distance between the two markers grew by exactly the half of the pan
    // the slow layer did not make. A layer drawn at the camera would keep the
    // distance it had while the camera was still.
    check(
      'the distance between the markers grew by half the pan',
      Math.abs(yellow - white - (stillYellowC - stillWhiteC) - camX * 0.5) <= 3,
      { white, yellow, grew: yellow - white - (stillYellowC - stillWhiteC), half: camX * 0.5 },
    );
    check('no page error in the parallax room', para.errors.length === 0, para.errors.slice(0, 4));
    await para.page.close();

    // ---- a map's event reaches the other guests, and a hostile one does not
    // WA.event is a broadcast a map script makes to every other guest running the
    // same map. Two guests on evtshare: both run the same script, so both emit a
    // tick every 400 ms and both hear the other's, and each says the first two it
    // hears in the room log so the handler is observable and not only the frame.
    const evtA = await join(browser, 'evtshare', 'evt-a');
    const evtB = await join(browser, 'evtshare', 'evt-b');
    await pairIds(evtB);
    // The two are put in opposite corners of the 12x8 map, further apart than the
    // conversation bubble, so "reaches a guest out of earshot" is a real reading
    // and not a spawn that happened to be close.
    await place(evtA.page, 24, 24);
    await place(evtB.page, 360, 232);

    // A guest never hears its own event: what B holds is what A's script sent.
    const heard = await until(
      evtB.page,
      () => {
        const s = window.e2eApp.world.script();
        if (s.phase !== 'ready') return null;
        const ticks = s.events.filter((one) => one.name === 'tick');
        return ticks.length >= 2 ? ticks : null;
      },
      null,
      40000,
      'an event from the other guest',
    ).catch(() => []);
    check('an event one guest emits reaches the other', heard.length >= 2, {
      count: heard.length,
      events: heard.slice(0, 3),
    });
    check(
      'the event arrives as the script wrote it',
      heard.length > 0 && typeof JSON.parse(heard[0].data).n === 'number',
      heard.slice(0, 2),
    );
    // The handler ran inside B's frame: the script said the count in the room.
    const evtRows = await evtB.page.evaluate(() =>
      [...document.querySelectorAll('#chat-log li')]
        .map((li) => (li.textContent || '').trim())
        .filter((one) => one.includes('heard tick')),
    );
    check('the handler of the other guest runs', evtRows.length >= 1, evtRows.slice(0, 3));
    // A broadcast goes to the room and not to the conversation: the two guests
    // were put out of earshot and still share the event. This is the decision
    // WORLD_CONTRACT §1 records for `evt`, and it is what WA does.
    const evtNear = await evtB.page.evaluate(() => ({
      near: window.e2eApp.world.near().length,
      sent: window.e2eApp.world.stats().eventsSent,
    }));
    check('an event reaches a guest out of earshot', heard.length >= 2 && evtNear.near === 0, {
      near: evtNear.near,
      events: heard.length,
    });
    check('the emitting guest counted its own broadcasts', evtNear.sent > 0, evtNear);
    check('no page error in the event guest', evtB.errors.length === 0, evtB.errors.slice(0, 4));
    check('no page error in the event source', evtA.errors.length === 0, evtA.errors.slice(0, 4));
    await evtA.page.close();
    await evtB.page.close();

    // The hostile room: a script that breaks the payload cap, the name alphabet,
    // the serialisation and the handler count. None of it may reach another guest.
    const bad = await join(browser, 'evtbad', 'evt-bad');
    const badB = await join(browser, 'evtbad', 'evt-bad-b');
    await pairIds(badB);
    const badInfo = await until(
      bad.page,
      () => {
        const s = window.e2eApp.world.script();
        return s.phase === 'ready' ? s : null;
      },
      null,
      30000,
      'the hostile script to answer',
    ).catch(() => ({ phase: 'none', said: [], events: [] }));
    check('the hostile script runs', badInfo.phase === 'ready', badInfo);
    // The one legal event of that script is the control: it does go out.
    const badHeard = await until(
      badB.page,
      () => {
        const s = window.e2eApp.world.script();
        if (s.phase !== 'ready') return null;
        const door = s.events.filter((one) => one.name === 'door');
        return door.length >= 2 ? door : null;
      },
      null,
      40000,
      'the legal event of the hostile script',
    ).catch(() => []);
    check(
      'the one legal event of a hostile script still arrives',
      badHeard.length >= 2,
      badHeard.slice(0, 3),
    );
    // Three of the four emits of that script are illegal, and they repeat. So a
    // receiver must hold only copies of the legal one: the oversized payload and
    // the unserialisable function were dropped at the sender, and the name that
    // is not a name never became a frame at all.
    check(
      'the oversized payload and the unserialisable one were dropped',
      badHeard.length >= 2 && badHeard.every((one) => one.data === '{"ok":true}'),
      badHeard.slice(0, 3),
    );
    check(
      'every event that arrived is inside the payload cap',
      badHeard.every((one) => one.data.length <= 1024),
      badHeard.map((one) => one.data.length),
    );
    const badNames = badHeard.filter((one) => !/^[a-z0-9._-]{1,32}$/i.test(one.name));
    check('no event outside the name alphabet reached the other guest', badNames.length === 0, {
      names: badHeard.map((one) => one.name),
    });
    check('no page error in the hostile room', bad.errors.length === 0, bad.errors.slice(0, 4));
    check('no page error in the hostile guest', badB.errors.length === 0, badB.errors.slice(0, 4));
    await bad.page.close();
    await badB.page.close();

    // ---- a map with no script sends and receives no event at all
    // The office names no runnable script, so there is no frame, no handler and
    // therefore no event: a room that never opted in must not pay for a delivery
    // it can not make, and nothing may appear on its pairs either.
    const plainEvt = await join(browser, 'office', 'evt-none');
    const plainScript = await plainEvt.page.evaluate(() => ({
      script: window.e2eApp.world.script(),
      sent: window.e2eApp.world.stats().eventsSent,
      frames: document.querySelectorAll('#world-view iframe').length,
    }));
    check('a map with no script receives no event', plainScript.script.events.length === 0, {
      events: plainScript.script.events,
    });
    check('a map with no script emits no event', plainScript.sent === 0, plainScript.sent);
    check('a map with no script has no frame to deliver into', plainScript.frames === 0, {
      frames: plainScript.frames,
    });
    await plainEvt.page.close();

    // ---- a map's script runs, and a map with none runs nothing
    // The scripted room names ./fixture-script.js beside its map. The script runs
    // in a sandboxed frame of an opaque origin and reaches the page only through
    // the host's channel, so what a test can see is what a guest can see: the
    // line it asked the room to say, in the room log.
    const scripted = await join(browser, 'scripted', 'scripter');
    const scriptInfo = await until(
      scripted.page,
      () => {
        const s = window.e2eApp.world.script();
        return s.phase === 'ready' ? s : null;
      },
      null,
      30000,
      'the map script to answer',
    ).catch(() => ({ url: '', phase: 'none', said: [] }));
    check('the map names a script beside itself', /\/world\/maps\/fixture-script\.js$/.test(scriptInfo.url), {
      url: scriptInfo.url,
    });
    check('the script runs and answers', scriptInfo.phase === 'ready', scriptInfo);
    check(
      'the line the script asked for reaches the room',
      (scriptInfo.said || []).includes('the map script is running'),
      scriptInfo.said,
    );
    check(
      'the script runs its whole body',
      (scriptInfo.said || []).length === 2 &&
        scriptInfo.said[1] === 'second line from the map',
      scriptInfo.said,
    );
    // The line is drawn in the room log as the map's script and not as a guest.
    const rows = await scripted.page.evaluate(() =>
      [...document.querySelectorAll('#chat-log li .who')].map((one) => one.textContent),
    );
    check('the line is drawn as the map script', rows.filter((one) => one === 'map script:').length === 2, rows);
    // The frame is sandboxed to allow-scripts alone: no same-origin flag, so it
    // can not reach this page, its storage, or its sealed pair.
    const sandbox = await scripted.page.evaluate(() => {
      const frame = document.querySelector('#world-view iframe');
      return frame ? frame.getAttribute('sandbox') : null;
    });
    check('the script frame is sandboxed to scripts alone', sandbox === 'allow-scripts', { sandbox });

    // ---- a line another guest says reaches the script, and never one of its own
    // The script of the room answers every line it hears, so the room log of the
    // scripted page is the whole of what crossed into the frame: an answer under
    // the map's name means the line arrived, and the absence of a second answer
    // after this page's own guest speaks means the feed is other guests only.
    const talker = await join(browser, 'scripted', 'talker');
    await pairIds(talker);
    await pairIds(scripted);
    const heardLine = 'hello from the second guest';
    // A pair is established after the join and its keys land after that, so the
    // line is repeated until the script answers it rather than sent once into a
    // room that may not be sealed yet.
    const say = async (page, line) => {
      await page.fill('#chat-text', line);
      await page.press('#chat-text', 'Enter');
    };
    let answered = null;
    for (let i = 0; i < 20 && !answered; i++) {
      await say(talker.page, heardLine);
      answered = await until(
        scripted.page,
        (want) => {
          const said = window.e2eApp.world.script().said;
          const hit = (said || []).filter((one) => one.startsWith('heard ') && one.includes(want));
          return hit.length ? { said, hit } : null;
        },
        heardLine,
        2000,
        'the script to answer a guest',
      ).catch(() => null);
    }
    check('a line another guest says reaches the script', !!answered, answered);
    // The name the script was handed is the guest's own, and the text is the
    // line as the room log draws it.
    check(
      'the script is handed the line and its author',
      !!answered && answered.hit[0].endsWith(heardLine) && answered.hit[0].includes(':'),
      answered && answered.hit,
    );
    // The answer is a line of the room, drawn as the map's script and not as the
    // guest that caused it.
    const drawnBack = await until(
      scripted.page,
      (want) => {
        const rows = [...document.querySelectorAll('#chat-log li')];
        return rows.length && rows.some((li) => li.textContent.includes(want)) ? rows.length : null;
      },
      'heard',
      15000,
      'the answer in the room log',
    ).catch(() => null);
    check('the answer is drawn in the room log', !!drawnBack, { rows: drawnBack });

    // This page's own guest is not part of the feed: a line it types is drawn on
    // its own page and never handed to the map's script, so a script that answers
    // every line it hears can not answer this page into a loop. The count is
    // read once the answers to the other guest have stopped arriving, so a line
    // still in flight cannot be mistaken for a reaction to the own one.
    let beforeOwn = -1;
    for (let i = 0; i < 40; i++) {
      const now = await scripted.page.evaluate(() => window.e2eApp.world.script().said.length);
      if (now === beforeOwn) break;
      beforeOwn = now;
      await sleep(250);
    }
    const ownLine = 'a line of my own';
    await say(scripted.page, ownLine);
    await until(
      scripted.page,
      (want) => [...document.querySelectorAll('#chat-log li')].some((li) => li.textContent.includes(want)),
      ownLine,
      15000,
      'the own line in the room log',
    );
    await sleep(1500);
    const afterOwn = await scripted.page.evaluate(() => window.e2eApp.world.script().said);
    check(
      'the script never hears the line of this page own guest',
      afterOwn.length === beforeOwn && !afterOwn.some((one) => one.includes(ownLine)),
      { before: beforeOwn, after: afterOwn },
    );

    // A line is bounded before it reaches the frame. The room log draws what was
    // said, and a script is handed the same text cut to 500: the fixture answers
    // a long line with its length, so the cut is the number that comes back. The
    // value is set past the input's own maxlength on purpose, because the bound
    // this case is about is the frame's and not the form's.
    let cut = null;
    for (let i = 0; i < 20 && !cut; i++) {
      await talker.page.evaluate((line) => {
        const input = document.getElementById('chat-text');
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        set.call(input, line);
        input.form.requestSubmit();
      }, 'x'.repeat(900));
      cut = await until(
        scripted.page,
        () => (window.e2eApp.world.script().said || []).find((one) => one.startsWith('a long line arrived as ')) || null,
        2000,
        'the cut of a long line',
      ).catch(() => null);
    }
    check('a line is cut to 500 before the script sees it', cut === 'a long line arrived as 500', { cut });

    // ---- the figures the script asked for are drawn, bounded, and not in the
    // conversation
    // The fixture asks for three figures: two where the author put them and one
    // at a place past the far corner with a control character in its name. What
    // the page draws is what `figures()` reports: the request names a place and
    // the map decides it, so this is the whole of the second half.
    const drawn = await until(
      scripted.page,
      () => {
        const w = window.e2eApp.world;
        const figs = w.figures();
        return figs.length === 3 ? { figs, stats: w.stats(), map: w.map() } : null;
      },
      null,
      15000,
      'the map to draw the figures the script asked for',
    );
    check('the script figures are drawn on the map', drawn.figs.length === 3, drawn.figs);
    check('the count the world reports is the count drawn', drawn.stats.npcs === 3, drawn.stats.npcs);
    const greeter = drawn.figs.find((one) => one.key === 'npc:greeter');
    // The fixture asks for `greeter` twice: the second request moves it, so the
    // figure is drawn where the latest request put it and there is still one.
    check('a figure asked for twice is one figure, at the last place', greeter && greeter.x === 64 && greeter.y === 64, greeter);
    check('a figure is not a guest id', drawn.figs.every((one) => one.key.startsWith('npc:')), drawn.figs.map((one) => one.key));
    // The map is 12 by 8 tiles of 32 px, so the far corner is 384,256: a place
    // past it is clamped to it and the name loses its control character.
    const stray = drawn.figs.find((one) => one.key === 'npc:stray');
    check(
      'a place past the map is clamped to it',
      stray && stray.x === drawn.map.widthPx && stray.y === 0,
      { stray, size: [drawn.map.widthPx, drawn.map.heightPx] },
    );
    check('a name loses its control character', stray && stray.name === 'stray', stray);
    // A figure is not a peer: it is on the map and in nobody's conversation.
    const figsNear = await scripted.page.evaluate(() =>
      window.e2eApp.world.near().filter((id) => String(id).startsWith('npc:')),
    );
    check('a figure is never in the conversation', figsNear.length === 0, figsNear);
    // Another guest sees the same figures: the map is the room's, not this
    // page's, and a figure is drawn from the map's own script on every page.
    const twinSeen = await until(
      talker.page,
      () => {
        const figs = window.e2eApp.world.figures();
        return figs.length === 3 ? figs : null;
      },
      null,
      15000,
      'the second guest to draw the same figures',
    );
    check(
      'the second guest draws the same figures',
      twinSeen.map((one) => one.key).join(',') === drawn.figs.map((one) => one.key).join(','),
      { one: twinSeen, two: drawn.figs },
    );
    // A figure never stands on a guest. This page is put on the greeter's own
    // square: the figure goes and the person stays, because a script can not
    // claim a square somebody is on.
    const greeterCell = await scripted.page.evaluate(() => {
      const g = window.e2eApp.world.figures().find((one) => one.key === 'npc:greeter');
      window.e2eApp.world.goTo(g.x, g.y);
      window.e2eApp.world.step();
      return window.e2eApp.world
        .figures()
        .some((one) => one.key === 'npc:greeter');
    });
    check('a figure is not drawn on the square a guest holds', greeterCell === false, greeterCell);

    // ---- WA.player crossed into the page, in a real browser
    // The fixture reads its own place, writes a property, reads its tags and asks
    // for a walk to the place it already stands on, so nothing here moves the
    // guest. What it proves is the chain a ported map depends on: the frame
    // published all four members, the call reached the page, and the page bounded
    // it. A host that dropped the move would leave `moves` empty, and a member
    // the frame does not publish is a TypeError and a script that never says
    // `ready` (which the phase check above already refutes).
    const playerAt = await scripted.page.evaluate(() => {
      const w = window.e2eApp.world;
      return { ...w.player(), map: w.map() };
    });
    check('the page reports the guest place WA.player reads', !!playerAt.at, playerAt);
    check('a guest with no role carries no tag', playerAt.tags.length === 0, playerAt.tags);
    const asked = await scripted.page.evaluate(() => window.e2eApp.world.script().moves);
    check('a move a script asks for reaches the page', asked.length >= 1, asked);
    check(
      'the move the page recorded is a whole place inside the map',
      asked.length >= 1 &&
        asked.every((one) => Number.isInteger(one.x) && one.x >= 0 && one.x <= playerAt.map.widthPx),
      asked,
    );
    check('no page error in the scripted room', scripted.errors.length === 0, scripted.errors.slice(0, 4));
    check('no page error in the talking room', talker.errors.length === 0, talker.errors.slice(0, 4));
    await talker.page.close();
    await scripted.page.close();

    // A map that names no script runs nothing and says nothing.
    const noScript = await join(browser, 'office', 'nosc');
    const quiet = await noScript.page.evaluate(() => window.e2eApp.world.script());
    // The office is WorkAdventure's own map and names src/main.ts, which this
    // tree does not serve: a map whose script is not there is an inert map, not
    // a room that waits on a frame. The URL is still reported, because the map
    // did name it.
    check('a map whose script is not a JS module runs nothing', quiet.phase === 'idle', quiet);
    check('a map with no runnable script says nothing', quiet.said.length === 0, quiet);
    const noFrames = await noScript.page.evaluate(
      () => document.querySelectorAll('#world-view iframe').length,
    );
    check('a map with no script adds no frame to the page', noFrames === 0, { frames: noFrames });
    check('no page error in the quiet room', noScript.errors.length === 0, noScript.errors.slice(0, 4));
    await noScript.page.close();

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
