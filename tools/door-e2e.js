/* A door carries a guest: out of the room, or into another part of it.
 *
 * Two kinds, and the exitUrl says which:
 *
 *   - the office map ships WorkAdventure's own door, an area named to-conference
 *     with exitUrl conference.tmj. A guest that steps into it leaves this call and
 *     joins the room the door names, and that room puts them on its own start
 *     area, not on the default spawn. Two chromium guests start in the office, one
 *     walks into the door, and the page that was left is empty;
 *   - `part:<map>` moves the guest inside the room it is already in. The fixture
 *     maps partsa.tmj and partsb.tmj carry a door to each other, and the case that
 *     drives them checks the whole of #159 that a browser can see: the map changed,
 *     the room did not, the socket is the one it joined on, the pair survived, the
 *     guest's `WA.state` survived, and the other page draws that guest nowhere and
 *     says on its row which part it is in.
 *
 * Every case prints PASS or FAIL and the run exits 1 when one fails.
 *
 * env: PW (path to playwright-core), ROOMSBASE, OUTDIR (optional)
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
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
    if (m.type() === 'error' && !/models|fastenhancer|failed to load resource|favicon/i.test(m.text())) {
      errors.push(m.text());
    }
  });
  await page.goto(BASE + '/#r=' + encodeURIComponent(room), { waitUntil: 'domcontentloaded' });
  await page.fill('#name', name);
  await page.click('#enter-btn');
  await until(
    page,
    () => window.e2eApp && window.e2eApp.world && window.e2eApp.world.stats().loaded > 0,
    null,
    TIMEOUT,
    'the world of ' + name,
  );
  return { page, errors };
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
  });
  let a;
  let b;
  try {
    a = await join(browser, 'office', 'alpha');
    b = await join(browser, 'office', 'beta');

    const doors = await a.page.evaluate(() => window.e2eApp.world.doors());
    check(
      'the office map carries a door to the conference room',
      Array.isArray(doors) && doors.some((d) => d.room === 'conference'),
      doors,
    );
    const door = (doors || []).find((d) => d.room === 'conference');
    check('the door names a room this page knows', !!door && !!door.id, door);

    // The guest walks into the door the way the map draws it: the zone itself
    // has no walk to it, so the hook fires the same code a step runs.
    const fired = await a.page.evaluate((id) => window.e2eApp.world.door(id), door.id);
    check('the door fires', fired === 'fired', fired);

    // The page joins the room the door named, and reports it.
    const landed = await until(
      a.page,
      () => {
        const room = window.e2eApp && window.e2eApp.world ? window.e2eApp.world.map() : null;
        return room && room.room === 'conference' ? room : null;
      },
      null,
      45000,
      'the conference map',
    );
    check('the guest is in the room the door names', landed && landed.room === 'conference', landed);
    const hash = await a.page.evaluate(() => location.hash);
    check('the address carries the new room', /r=conference/.test(hash), hash);

    // The conference map marks its own start area, and that is where the guest
    // lands, not on the default spawn of the map.
    const start = await a.page.evaluate(() => window.e2eApp.world.start());
    check('the conference map marks a start area', Array.isArray(start) && start.length > 0, start);
    const pos = await a.page.evaluate(() => window.e2eApp.world.pos());
    const inside = await a.page.evaluate(
      (id) => {
        const dbg = window.e2eApp.world.debug();
        if (!dbg || !dbg.map) return null;
        const zone = (dbg.map.zones || []).find((z) => z.id === id);
        return zone ? zone.rects : null;
      },
      start && start[0],
    );
    const landedIn =
      !!pos &&
      !!inside &&
      inside.some((r) => pos.x >= r.x && pos.x < r.x + r.w && pos.y >= r.y && pos.y < r.y + r.h);
    check('the guest lands on the start area of the new room', landedIn, { pos, inside });

    // The second guest stayed in the office: a door moves one guest.
    const other = await b.page.evaluate(() => window.e2eApp.world.map());
    check('the other guest stays in the office', other && other.room === 'office', other && other.room);

    check('no page error in a', a.errors.length === 0, a.errors.slice(0, 4));
    check('no page error in b', b.errors.length === 0, b.errors.slice(0, 4));

    // ---------------------------------------------------------------- parts
    // A door inside one room: the map changes and the call does not.
    a.errors.length = 0;
    b.errors.length = 0;
    const pa = await join(browser, 'partsroom', 'gamma');
    const pb = await join(browser, 'partsroom', 'delta');
    try {
      // Both guests stand on the same map of the same room to begin with.
      const before = await pa.page.evaluate(() => window.e2eApp.world.map());
      check('the parts room opens on its first part', before && before.part === 'partsa', before && before.part);
      const doorsP = await pa.page.evaluate(() => window.e2eApp.world.doors());
      const partDoor = (doorsP || []).find((d) => d.part === 'partsb');
      check('a part door is a part and not a room', !!partDoor && partDoor.room === null, doorsP);

      // The socket and the pair are what the move must not touch. `who` is this
      // page's peer id and `pairs` is how many sealed pairs it holds: a rejoin
      // would change the first and rebuild the second.
      const idBefore = await pa.page.evaluate(() => window.e2eApp.state.self);
      const pairsBefore = await pa.page.evaluate(() => window.e2eApp.state.peers.size);
      check('the guest joined with a peer id and a pair', !!idBefore && pairsBefore === 1, {
        idBefore,
        pairsBefore,
      });

      // The role claim and the identity are the room's and a move must not touch
      // them: a host that walked through a door is still the host.
      const roleBefore = await pa.page.evaluate(() => ({
        sid: window.e2eApp.state.sid,
        admins: [...window.e2eApp.state.admins].sort().join(','),
      }));

      const firedP = await pa.page.evaluate((id) => window.e2eApp.world.door(id), partDoor.id);
      check('the part door fires', firedP === 'fired', firedP);

      const moved = await until(
        pa.page,
        () => {
          const m = window.e2eApp.world.map();
          return m && m.part === 'partsb' ? m : null;
        },
        null,
        20000,
        'the second part',
      );
      check('the guest walked onto the other part', moved && moved.part === 'partsb', moved && moved.part);
      check('the room did not change', moved && moved.room === 'partsroom', moved && moved.room);
      const hashNow = await pa.page.evaluate(() => location.hash);
      check('and the address still names the room', /r=partsroom/.test(hashNow), hashNow);
      const idAfter = await pa.page.evaluate(() => window.e2eApp.state.self);
      const pairsAfter = await pa.page.evaluate(() => window.e2eApp.state.peers.size);
      check('the socket is the one it joined on', idAfter === idBefore, { idBefore, idAfter });
      check('and the sealed pair is the same pair', pairsAfter === pairsBefore, {
        pairsBefore,
        pairsAfter,
      });
      const tracks = await pa.page.evaluate(() => ({
        cam: !!window.e2eApp.state.camTrack && window.e2eApp.state.camTrack.readyState,
        mic: !!window.e2eApp.state.micTrack && window.e2eApp.state.micTrack.readyState,
      }));
      check('no media track was stopped', tracks.cam === 'live' && tracks.mic === 'live', tracks);

      // The other page is still paired and still in the room, and it draws the
      // guest that moved nowhere — its row says which part it is in.
      const seen = await pb.page.evaluate(() => window.e2eApp.world.here());
      check('the other page sees no place for the guest on another part', seen.length === 0, seen);
      const frames = await pb.page.evaluate(() => window.e2eApp.world.points());
      check('though its frames still arrive and are paired', frames.length === 1, frames);
      const away = await pb.page.evaluate(() => window.e2eApp.world.away());
      check(
        'and its row says which part that guest is in',
        Array.isArray(away) && away.length === 1 && away[0].word === 'in partsb',
        away,
      );
      check('and the word is painted on the row', away.length === 1 && away[0].row.includes('partsb'), away);
      const roleAfter = await pa.page.evaluate(() => ({
        sid: window.e2eApp.state.sid,
        admins: [...window.e2eApp.state.admins].sort().join(','),
      }));
      check('the role claim and the identity survived the move', roleAfter.sid === roleBefore.sid && roleAfter.admins === roleBefore.admins, {
        roleBefore,
        roleAfter,
      });
      const stillPaired = await pb.page.evaluate(() => window.e2eApp.state.peers.size);
      check('the other page still holds its pair', stillPaired === 1, stillPaired);

      // The way back is shut while the guest stands in the door it came through,
      // so a landing area inside another door can not bounce it between the two.
      const back = await pa.page.evaluate(() => {
        const doors = window.e2eApp.world.doors();
        const d = doors.find((one) => one.part === 'partsa');
        return d ? window.e2eApp.world.door(d.id) : 'no door';
      });
      check('the door back does not bounce the guest', back === 'fired', back);
      await sleep(600);
      const stillB = await pa.page.evaluate(() => window.e2eApp.world.map());
      check('the guest is still on the part it walked to', stillB && stillB.part === 'partsb', stillB && stillB.part);

      check('no page error in gamma', pa.errors.length === 0, pa.errors.slice(0, 4));
      check('no page error in delta', pb.errors.length === 0, pb.errors.slice(0, 4));
      if (OUT) {
        fs.mkdirSync(OUT, { recursive: true });
        await pa.page.screenshot({ path: OUT + '/door-part-a.png' });
        await pb.page.screenshot({ path: OUT + '/door-part-b.png' });
      }
    } finally {
      await pb.page.close().catch(() => {});
      await pa.page.close().catch(() => {});
    }
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      await a.page.screenshot({ path: OUT + '/door-a.png' });
      await b.page.screenshot({ path: OUT + '/door-b.png' });
    }
  } catch (err) {
    check('the run finished', false, err && err.message ? err.message : String(err));
  } finally {
    if (b) await b.page.close().catch(() => {});
    if (a) await a.page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  console.log(checks + ' checks, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.log('FAIL  ' + (err && err.stack ? err.stack : err));
  console.log('0 checks, 1 failed');
  process.exit(1);
});
