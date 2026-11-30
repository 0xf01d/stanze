/* Following a guest, through the click a person makes (issue #18).
 *
 * The headless half is client/tools/follow-test.mjs and follow-earshot-test.mjs:
 * they drive `follow.ts` against a stand-in walker and pin the budget, the cut
 * and the give-up rule. What they can not prove is that the page offers the
 * follow at all, that the tap on a drawn guest is the way in, that the follower
 * really tracks the guest across a map, and that the word on the line is the
 * one the guest reads. That is this suite, with two chromium guests:
 *
 *   the tap        a press and release on the point the other guest is drawn
 *                  at is a it follow: `world.ts` `guestAt` names the guest under
 *                  the finger and `roomworld.ts` `tapGuest` starts it, the way
 *                  a person does it. The map's note line says it in words.
 *   the tracking   the followed guest walks, and the follower's drawn place
 *                  moves toward it and lands beside it: the follower's own
 *                  `drawn('self')` is the observable, and it has to move.
 *   the stop       the same tap again lets the guest go, the note line is back
 *                  to the walking line, and the follower stops moving.
 *   the other part a guest that follows is not followed across a door: a
 *                  follower whose guest walked through a part door ends the
 *                  follow and says why on the line, because this page holds no
 *                  drawing of that guest any more.
 *
 * Every check reads the page: the painted note (`#world-note`), the drawn place
 * (`world.drawn`), and the follow as the page reports it (`world.follow()`).
 *
 * env: PW (path to playwright-core), CHROME (optional browser), ROOMSBASE, OUTDIR
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);
const { until, join, screenPoint, tapGuest, note, sleep } = require('./browser-kit');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
const TIMEOUT = 45000;
const ROOM = 'follow-' + Math.random().toString(36).slice(2, 8);

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// place puts a guest at a map point without walking there, the way the other
// suites do: posSend is the only writer of the own place, so a test may set it.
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

// openRow picks two places this map really walks on: two cells the router's own
// grid calls fit, six to ten cells apart on one row with every cell between them
// fit too, and the first near the left of the window so the second is on screen.
// A hand chosen point on a map is a guess at which cells a body fits in; this is
// the map's own answer.
async function openRow(page) {
  return page.evaluate(() => {
    const g = window.e2eApp.world.grid();
    const tw = g.tileW;
    const th = g.tileH;
    const fit = (cx, cy) => !!g.cell(cx, cy) && g.cell(cx, cy).free;
    for (let cy = 1; cy < g.rows - 1; cy++) {
      for (let cx = 1; cx < g.cols - 1; cx++) {
        if (!fit(cx, cy)) continue;
        for (let dx = 6; dx <= 10; dx++) {
          const bx = cx + dx;
          if (!fit(bx, cy)) continue;
          let open = true;
          for (let k = cx; k <= bx; k++) if (!fit(k, cy)) open = false;
          if (!open || cx * tw > 380) continue;
          const at = (n) => ({ x: n * tw + Math.floor(tw / 2), y: cy * th + Math.floor(th / 2) + (g.foot || 0) });
          return { first: at(cx), second: at(bx), row: cy };
        }
      }
    }
    return null;
  });
}

// drawnAt waits until the follower's page draws the two guests: its own avatar
// at the place `goTo` put it, and the peer at all. The peer is drawn from the
// frames that arrive, and where the walker asked to stand and where its last
// frame said it stands can differ by the step it took in between, so only the
// follower's own place is required to be exact — the tap is aimed at the drawn
// place either way. A timeout carries what the page showed, so a missing peer
// drawing reads as that and not as a bare null.
async function drawnAt(page, self) {
  await until(
    page,
    (self) => {
      const w = window.e2eApp.world;
      const one = window.e2eApp.peers()[0];
      const mine = w.drawn('self');
      const them = one ? w.drawn(one.id) : null;
      if (!mine || !them) return null;
      const mineOk = Math.abs(mine.x - self.x) <= 2 && Math.abs(mine.y - self.y) <= 2;
      return mineOk ? { mine, them } : null;
    },
    self,
    30000,
    'the follower draws itself and the guest',
  ).catch(async (err) => {
    const seen = await page
      .evaluate(() => ({
        peers: window.e2eApp.peers().map((p) => p.id),
        mine: window.e2eApp.world.drawn('self'),
        them: window.e2eApp.peers()[0] ? window.e2eApp.world.drawn(window.e2eApp.peers()[0].id) : null,
        pos: window.e2eApp.world.pos(),
      }))
      .catch((e) => String(e));
    throw new Error(err.message + ' seen ' + JSON.stringify({ seen, want: self }));
  });
}

async function selfId(page) {
  return page.evaluate(() => window.e2eApp.state.self || '');
}

// followState is the follow as the page reports it, with the note line it
// paints, so a check can name both halves of what a person reads.
async function followState(page) {
  return page.evaluate(() => ({ ...window.e2eApp.world.follow(), line: (document.getElementById('world-note') || {}).textContent || '' }));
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
  let a = null;
  let b = null;
  let p = null;
  let q = null;
  try {
    // ---- the tap
    a = await join(browser, BASE, ROOM, 'walker');
    b = await join(browser, BASE, ROOM, 'follower');
    const aId = await selfId(a.page);
    const bId = await selfId(b.page);
    const seen = await until(
      a.page,
      () => {
        const list = window.e2eApp.peers();
        return list.length === 1 ? list : null;
      },
      null,
      TIMEOUT,
      'the follower sees the walker',
    );
    check('the two guests see each other', !!seen && seen[0].id === bId, seen);

    // Both stand on cells this map really walks on, several apart, with the
    // follower's camera holding both: the follower is the one that has to see
    // the guest it is asked to follow.
    const spots = await openRow(b.page);
    check('the map has two open cells a follow can cross', !!spots, spots);
    if (!spots) throw new Error('no open row on this map');
    await place(b.page, spots.first.x, spots.first.y);
    await place(a.page, spots.second.x, spots.second.y);
    await drawnAt(b.page, spots.first);

    const before = await followState(b.page);
    check('a page follows nobody until it is asked', before.on === false, before);
    const walkNote = await note(b.page);
    check('the map line says how to walk before any follow', /walk with/.test(walkNote), walkNote);

    // The follower taps the walker where it is drawn. This is the whole entry
    // point: a press and release within the tap slop on a drawn guest.
    const target = await b.page.evaluate(() => {
      const one = window.e2eApp.peers()[0];
      return one ? window.e2eApp.world.drawn(one.id) : null;
    });
    const at = await screenPoint(b.page, target.x, target.y);
    check('the guest to follow is inside the window', at.inside === true, at);
    await tapGuest(b.page, at);
    const started = await until(
      b.page,
      (id) => {
        const f = window.e2eApp.world.follow();
        return f.on && f.id === id ? f : null;
      },
      aId,
      TIMEOUT,
      'the tap starts a follow',
    ).catch(() => null);
    check('a tap on a drawn guest starts a follow', !!started && started.id === aId, started);
    const said = await until(
      b.page,
      () => {
        const el = document.getElementById('world-note');
        const text = el && !el.hidden ? el.textContent || '' : '';
        return /^following walker, tap them again to stop/.test(text) ? text : null;
      },
      null,
      TIMEOUT,
      'the line names the follow and the way out',
    ).catch(() => null);
    check('the map line names the guest and how to stop', !!said, said);

    // ---- the tracking
    // The walker walks further along the open row, away from the follower. Its
    // own page sends the place; the follower's walker is the one under test, and
    // it has to set off after it. The direction is away from the follower so the
    // two never meet on the row: a follower that walks into the guest would be
    // showing the walk, not the follow.
    const start = await b.page.evaluate(() => window.e2eApp.world.drawn('self'));
    await a.page.evaluate(() => window.e2eApp.world.walk('d', 900));
    const moved = await until(
      b.page,
      (from) => {
        const now = window.e2eApp.world.drawn('self');
        if (!now || !from) return null;
        const travelled = Math.hypot(now.x - from.x, now.y - from.y);
        return travelled > 24 ? { from, now, travelled: Math.round(travelled) } : null;
      },
      start,
      TIMEOUT,
      'the follower walks after the guest',
    ).catch(() => null);
    check('the follower walks after the guest it follows', !!moved && moved.travelled > 24, moved);

    // It stops beside the guest rather than on top of it. The follower lands
    // inside the pair's earshot (`parkGap`), which for a plain bubble is 36 px
    // plus the slack and can only be exactly that when the guest has stopped:
    // a follower still closing on a guest that walked on trails the step it was
    // taking. So the check settles when the follower has held one place, and
    // what it measures is that the follower is not inside the guest (standing on
    // them) and never further than the bubble can reach.
    const trail = await until(
      b.page,
      () => {
        const w = window.e2eApp.world;
        const one = window.e2eApp.peers()[0];
        if (!one) return null;
        const mine = w.drawn('self');
        const them = w.drawn(one.id);
        if (!mine || !them) return null;
        const route = w.route();
        const gap = Math.round(Math.hypot(mine.x - them.x, mine.y - them.y));
        const stop = (w.history = w.history || []);
        stop.push({ x: Math.round(mine.x), y: Math.round(mine.y), gap, on: !!(route && route.on) });
        if (stop.length > 6) stop.shift();
        const last = stop.slice(-3);
        const held = last.length === 3 && last.every((p) => p.x === last[0].x && p.y === last[0].y);
        return held && !(route && route.on) ? { gap, mine, them } : null;
      },
      null,
      TIMEOUT,
      'the follower holds one place beside the guest',
    ).catch(() => null);
    check(
      'the follower stops beside the guest, not on them and inside the bubble',
      !!trail && trail.gap > 4 && trail.gap <= 96,
      trail,
    );

    // ---- the stop
    const atB = await screenPoint(b.page, trail ? trail.them.x : 700, trail ? trail.them.y : 340);
    await tapGuest(b.page, atB);
    const stopped = await until(
      b.page,
      () => {
        const f = window.e2eApp.world.follow();
        return f.on ? null : f;
      },
      null,
      TIMEOUT,
      'the second tap lets the guest go',
    ).catch(() => null);
    check('a second tap stops the follow', !!stopped && stopped.on === false, stopped);
    const back = await until(
      b.page,
      () => {
        const el = document.getElementById('world-note');
        const text = el && !el.hidden ? el.textContent || '' : '';
        return /^walk with/.test(text) ? text : null;
      },
      null,
      TIMEOUT,
      'the line is the walking line again',
    ).catch(() => null);
    check('the map line goes back to the walking line', !!back, back);

    // And nothing walks after the walker now: place the walker far away and the
    // follower must not move a pixel.
    const park = await b.page.evaluate(() => window.e2eApp.world.drawn('self'));
    await place(a.page, 760, 380);
    await sleep(900);
    const still = await b.page.evaluate(() => window.e2eApp.world.drawn('self'));
    const drift = park && still ? Math.hypot(still.x - park.x, still.y - park.y) : Infinity;
    check('a guest that is not followed drags nobody after it', drift < 4, { park, still, drift: Math.round(drift) });

    // ---- the other part
    // A follow is this page's drawing of the guest. When the guest walks to
    // another part of the room, this page holds no drawing of it, and the line
    // says so instead of the follower setting off toward the last place it saw.
    //
    // The room that carries two parts is `partsroom`, whose maps are partsa and
    // partsb. When this build serves no such room the case can not run, and it
    // is said out loud rather than passed: `make maps` and door-e2e name the
    // same fixture, so a room that stopped serving it is a room three suites
    // lost at once.
    p = await join(browser, BASE, 'partsroom', 'stepper');
    q = await join(browser, BASE, 'partsroom', 'watcher');
    const pId = await selfId(p.page);
    const pPart = await p.page.evaluate(() => window.e2eApp.world.map().part);
    const doors = await p.page.evaluate(() => window.e2eApp.world.doors());
    const partDoor = (doors || []).find((d) => d.part === 'partsb');
    if (!partDoor) {
      check(
        'the parts room serves its two parts, so a follow can be lost across one',
        false,
        { room: 'partsroom', opened: pPart, doors },
      );
    } else {
      // The watcher follows the stepper while both are on the same part.
      await until(
        q.page,
        () => window.e2eApp.peers().length === 1,
        null,
        TIMEOUT,
        'the watcher sees the stepper',
      );
      const stepperAt = await q.page.evaluate(() => {
        const one = window.e2eApp.peers()[0];
        return one ? window.e2eApp.world.drawn(one.id) : null;
      });
      const atP = stepperAt ? await screenPoint(q.page, stepperAt.x, stepperAt.y) : { inside: false };
      check('the stepper to follow is inside the watcher window', atP.inside === true, atP);
      if (atP.inside) await tapGuest(q.page, atP);
      const following = await until(
        q.page,
        (id) => {
          const f = window.e2eApp.world.follow();
          return f.on && f.id === id ? f : null;
        },
        pId,
        TIMEOUT,
        'the watcher follows the stepper',
      ).catch(() => null);
      check('the watcher starts following the guest beside it', !!following, following);

      // The stepper walks onto the other part through the door the map draws.
      const fired = await p.page.evaluate((id) => window.e2eApp.world.door(id), partDoor.id);
      check('the stepper walks onto the other part', fired === 'fired', fired);
      await until(
        p.page,
        () => {
          const m = window.e2eApp.world.map();
          return m && m.part === 'partsb' ? m : null;
        },
        null,
        TIMEOUT,
        'the stepper is on the other part',
      );

      const ended = await until(
        q.page,
        () => {
          const f = window.e2eApp.world.follow();
          const el = document.getElementById('world-note');
          const text = el && !el.hidden ? el.textContent || '' : '';
          return !f.on && /left the room/.test(text) ? { ...f, line: text } : null;
        },
        null,
        TIMEOUT,
        'the follow ends when the guest leaves this part',
      ).catch(() => null);
      check('a guest on another part is not followed', !!ended, ended);
    }

    check('no page error in the walker', a.errors.length === 0, a.errors.slice(0, 4));
    check('no page error in the follower', b.errors.length === 0, b.errors.slice(0, 4));
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      await b.page.screenshot({ path: OUT + '/follow-b.png' });
    }
  } catch (err) {
    check('the run finished', false, err && err.message ? err.message : String(err));
  } finally {
    for (const one of [a, b, p, q]) if (one) await one.page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  console.log('SUMMARY ' + (checks - failed) + '/' + checks + ' pass');
  if (failed) process.exitCode = 1;
})();
