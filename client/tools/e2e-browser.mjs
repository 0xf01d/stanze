/**
 * The browser gate for the client.
 *
 * Every bug this file covers shipped green through the unit suite, because they
 * were all interaction bugs across modules: a socket handler dropping frames, a
 * device guard fighting the boot, a depth band computed from the wrong pixel.
 * A unit test that bundles one module cannot see any of them. This runs two real
 * browsers against a real server and asserts what a person would see.
 *
 *   node client/tools/e2e-browser.mjs                     start a server, run all
 *   node client/tools/e2e-browser.mjs --url <URL>         run against a live host
 *   node client/tools/e2e-browser.mjs --case two-tabs     only one case
 *   node client/tools/e2e-browser.mjs --list              list the cases
 *
 * It needs a Chromium and `playwright-core`. Neither is vendored into the repo:
 * the gate is skipped with a SKIP line, never a failure, when a box has no
 * browser, so `npm test` still passes on a machine that cannot run it.
 */
'use strict';

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : '';
};
const ONLY = flag('--case');
const LIVE_URL = flag('--url');

// --------------------------------------------------------------- the browser

function findChrome() {
  const cands = [
    process.env.CHROME_PATH,
    '/opt/hermes/tools/chromium-1208/chrome-linux64/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ].filter(Boolean);
  for (const c of cands) if (fs.existsSync(c)) return c;
  return '';
}

// playwright-core is a dev convenience of this gate, not a dependency of the
// client. A box without it reports SKIP and not a broken suite.
let chromium = null;
try {
  ({ chromium } = await import('playwright-core'));
} catch {
  console.log('SKIP  playwright-core is not installed, so the browser gate did not run');
  console.log('skip: no browser driver');
  process.exit(0);
}

const CHROME = findChrome();
if (!CHROME) {
  console.log('SKIP  no Chromium found (set CHROME_PATH), so the browser gate did not run');
  console.log('skip: no browser');
  process.exit(0);
}

const LAUNCH = {
  executablePath: CHROME,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
};

// --------------------------------------------------------------- the server

// startServer builds the tree under test and serves it on a free port, so the
// gate runs the same binary a deploy would. A tree with no bin/stanze is built
// with ./build.sh; a tree that cannot build is a failure, not a skip, because
// the gate is about to claim the client works.
async function startServer() {
  const bin = path.join(root, 'bin', 'stanze');
  if (!fs.existsSync(bin)) {
    console.log('  building the server (no bin/stanze)');
    const build = spawn(path.join(root, 'build.sh'), [], { cwd: root, stdio: 'inherit' });
    await new Promise((res, rej) =>
      build.on('exit', (c) => (c === 0 ? res() : rej(new Error('build.sh exited ' + c)))),
    );
  }
  const port = 18900 + Math.floor(Math.random() * 90);
  const turn = port + 100;
  const child = spawn(
    bin,
    [
      '-listen', `127.0.0.1:${port}`,
      '-turn-port', String(turn),
      '-turn-public-ip', '127.0.0.1',
      '-turn-min-port', String(turn + 10),
      '-turn-max-port', String(turn + 40),
    ],
    { cwd: root, stdio: 'ignore' },
  );
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(url + 'version.txt');
      if (r.ok) return { url, stop: () => child.kill('SIGKILL') };
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  child.kill('SIGKILL');
  throw new Error('the server did not answer on ' + url);
}

// --------------------------------------------------------------- the cases

const failures = [];
let checks = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failures.push(name);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`);
}

async function join(page, url, room, name, mode = '', map = null) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('#name', { timeout: 20000 });
  await page.fill('#name', name);
  await page.fill('#room', room);
  if (mode) await page.selectOption('#room-mode', mode).catch(() => {});
  if (map !== null) await page.selectOption('#room-map', map).catch(() => {});
  await page.locator('form').first().evaluate((f) => (f.requestSubmit ? f.requestSubmit() : f.submit()));
  await page.waitForTimeout(4500);
}

const snap = (p) =>
  p.evaluate(() => ({
    room: window.state ? window.state.room : '',
    self: window.state ? window.state.self : '',
    peers: window.state && window.state.peers ? window.state.peers.size : -1,
    ids: window.state && window.state.peers ? [...window.state.peers.keys()] : [],
    cam: window.state ? window.state.cam : null,
    track: window.state && window.state.camTrack ? window.state.camTrack.readyState : 'none',
    // The map under the guest and the map the call joined on. A map door moves
    // the first and must leave the second alone.
    part: window.e2eApp && window.e2eApp.world ? (window.e2eApp.world.map() || {}).part : null,
    base: window.e2eApp && window.e2eApp.world ? (window.e2eApp.world.map() || {}).base : null,
    ws: window.state && window.state.ws ? window.state.ws.readyState : -1,
    mode: window.e2eApp ? window.e2eApp.roomMode().mode : null,
  }));

const CASES = {
  // A second joiner must see the guest who was already in the room. This is the
  // w2-05 regression: `own.joined` was filled only from `peer-joined`, which the
  // server sends only for later arrivals, so the two never paired.
  'two-tabs': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const a = await ctx.newPage();
    const b = await ctx.newPage();
    await join(a, url, room, 'tabA', 'call');
    await join(b, url, room, 'tabB', 'call');
    await a.waitForTimeout(3000);
    const sa = await snap(a);
    const sb = await snap(b);
    check('both tabs are in the same room', sa.room === sb.room && !!sa.room, { a: sa.room, b: sb.room });
    check('the first tab sees the second', sa.ids.includes(sb.self), sa.ids);
    check('the second tab sees the first', sb.ids.includes(sa.self), sb.ids);
    await ctx.close();
  },

  // Two isolated contexts is what two machines look like. It failed in the same
  // direction as the shared-tab case, which is how the bug was found to be in
  // the signalling path and not in shared browser storage.
  'two-contexts': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const c1 = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const c2 = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const a = await c1.newPage();
    const b = await c2.newPage();
    await join(a, url, room, 'ctxA', 'call');
    await join(b, url, room, 'ctxB', 'call');
    await a.waitForTimeout(3000);
    const sa = await snap(a);
    const sb = await snap(b);
    check('the two machines see each other', sa.ids.includes(sb.self) && sb.ids.includes(sa.self), {
      a: sa.ids,
      b: sb.ids,
    });
    await c1.close();
    await c2.close();
  },




  // A room name never picks a shipped map, and the map picker does.
  //
  // The rule used to be that a room whose id matched a shipped map walked that
  // map, so joining a room called "conference" landed on the conference map for
  // no reason a guest could see. "auto" now asks the room — its own `.wam`, or
  // the default office — and a name in the picker chooses the map while leaving
  // the room alone.
  'map-is-chosen-not-inherited': async (browser, url) => {
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    // One room for all three probes: the point is that the SAME room walks
    // whichever map is picked, so a fresh name per probe would prove nothing and
    // the room check below could never fail.
    const oneRoom = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const part = async (pick) => {
      const page = await ctx.newPage();
      await join(page, url, oneRoom, 'picker', 'world', pick);
      await page.waitForFunction(
        () => {
          const a = window.e2eApp;
          const m = a && a.world && a.world.map();
          return !!m && !!m.part;
        },
        null,
        { timeout: 20000 },
      ).catch(() => {});
      const got = await page.evaluate(() => {
        const a = window.e2eApp;
        const m = a && a.world && a.world.map();
        return { part: m && m.part, room: window.state && window.state.room };
      });
      await page.close();
      return got;
    };

    const auto = await part('');
    check('a room named like a map does not inherit it: auto is the default office', auto.part === 'office', auto);

    const conf = await part('conference');
    check('the picker chooses the conference map', conf.part === 'conference', conf);
    check('and the room is still the room that was joined', conf.room === oneRoom, conf.room);

    const off = await part('office');
    check('the picker can choose the office too', off.part === 'office', off);
    await ctx.close();
  },


  // The no-chat area at the south of the office is REACHABLE.
  //
  // Its only entrance is cell (10,18), whose head space is the wall at row 17
  // col 10. While collision tested the whole body rect, no avatar of any height
  // could enter: measured on the real map, 0 of the no-chat zone's 28 cells were
  // reachable. Collision is the footprint now, so a guest walks under the wall
  // the map drew above the doorway — which is what a one-tile corridor is.
  'garden-is-reachable': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const a = await ctx.newPage();
    await join(a, url, room, 'walker', 'world');
    await a.waitForFunction(
      () => {
        const w = window.e2eApp && window.e2eApp.world;
        const m = w && w.map();
        return !!m && !!m.part;
      },
      null,
      { timeout: 20000 },
    ).catch(() => {});

    const start = await a.evaluate(() => window.e2eApp.world.me());
    // The silent zone is (640,544) 224x128: aim at its middle.
    const goal = { x: 760, y: 610 };
    const route = await a.evaluate((g) => window.e2eApp.world.walkTo(g.x, g.y), goal);
    check('a route into the no-chat area exists', !!route, route);

    // Let the walker run, then read where it ended up.
    let end = start;
    for (let i = 0; i < 30; i++) {
      await a.waitForTimeout(400);
      end = await a.evaluate(() => window.e2eApp.world.me());
      if (Math.abs(end.x - goal.x) < 40 && Math.abs(end.y - goal.y) < 40) break;
    }
    check(
      'and the guest walks it',
      Math.abs(end.x - goal.x) < 40 && Math.abs(end.y - goal.y) < 40,
      { start, end, goal },
    );
    await ctx.close();
  },


  // A no-audio zone DEAFENS: the same deafen the button toggles, not a second
  // state beside it. And it gives back what was there — a guest who was deaf
  // before the zone stays deaf after it, and one who was not is undeafened.
  'no-audio-zone-uses-the-deafen': async (browser, url) => {
    const walk = async (page, x, y, want) => {
      await page.evaluate((g) => window.e2eApp.world.walkTo(g.x, g.y), { x, y });
      for (let i = 0; i < 40; i++) {
        await page.waitForTimeout(400);
        const now = await page.evaluate(() => ({
          deaf: !!window.state.deaf,
          label: document.querySelector('#deaf-btn').textContent.trim(),
          me: window.e2eApp.world.me(),
        }));
        if (want(now)) return now;
      }
      return page.evaluate(() => ({
        deaf: !!window.state.deaf,
        label: document.querySelector('#deaf-btn').textContent.trim(),
        me: window.e2eApp.world.me(),
      }));
    };

    const open = async (deafFirst) => {
      const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
      const a = await ctx.newPage();
      await join(a, url, 'e2e-' + Math.random().toString(36).slice(2, 8), 'quiet' + (deafFirst ? 'd' : ''), 'world');
      await a.waitForFunction(
        () => {
          const w = window.e2eApp && window.e2eApp.world;
          const m = w && w.map();
          return !!m && !!m.part;
        },
        null,
        { timeout: 20000 },
      ).catch(() => {});
      if (deafFirst) {
        await a.click('#deaf-btn');
        await a.waitForTimeout(700);
      }
      return { ctx, a };
    };

    // 1. A guest who was NOT deaf: deafened in the zone, undeafened out of it.
    {
      const { ctx, a } = await open(false);
      const before = await a.evaluate(() => !!window.state.deaf);
      check('the guest is not deaf to start with', before === false, before);
      const inside = await walk(a, 760, 610, (n) => n.deaf);
      check('walking in deafens the guest', inside.deaf === true, inside);
      // The same deafen, but the button names the reason it cannot be lifted.
      check(
        'and the button says which deafen it is',
        /undeafen|no-audio area/i.test(inside.label),
        inside.label,
      );
      // The word rides on the walk note in red, and it must not change the
      // note's height: a second row in that corner moves the window.
      const note = await a.evaluate(() => {
        const n = document.getElementById('world-note');
        const flag = n.querySelector('.world-quiet');
        return {
          text: n.textContent.trim(),
          has: !!flag,
          colour: flag ? getComputedStyle(flag).color : '',
          height: Math.round(n.getBoundingClientRect().height),
        };
      });
      const outside = await a.evaluate(() => {
        const n = document.getElementById('world-note');
        return Math.round(n.getBoundingClientRect().height);
      });
      // The place owns the silence: the button is disabled and says why, and a
      // click that gets past the disabled attribute still cannot lift it,
      // because `setDeaf` refuses while the area holds it.
      const held = await a.evaluate(() => {
        const btn = document.querySelector('#deaf-btn');
        return { disabled: btn.disabled, label: btn.textContent.trim(), deaf: !!window.state.deaf };
      });
      check('the undeafen button is disabled in the area', held.disabled === true, held);
      check('and says the area is why', /no-audio area/i.test(held.label), held.label);
      await a.evaluate(() => {
        const btn = document.querySelector('#deaf-btn');
        btn.disabled = false;
        btn.click();
      });
      await a.waitForTimeout(600);
      const after = await a.evaluate(() => ({ deaf: !!window.state.deaf, held: !!window.state.quietHeld }));
      check('and even a forced click cannot undeafen', after.deaf === true && after.held === true, after);

      check('the walk note carries the no-audio word', note.has, note.text);
      check('and it is red', /rgb\(82, 0, 0\)/.test(note.colour), note.colour);
      check('and it does not make the note taller', note.height === outside, { inside: note.height, outside });
      const out = await walk(a, 400, 300, (n) => !n.deaf && n.me.y < 450);
      check('walking out gives the hearing back', out.deaf === false, out);
      await ctx.close();
    }

    // 2. A guest who WAS deaf: the zone must not undeafen them on the way out.
    {
      const { ctx, a } = await open(true);
      const before = await a.evaluate(() => !!window.state.deaf);
      check('the guest is deaf before the zone', before === true, before);
      const inside = await walk(a, 760, 610, (n) => n.me.y > 560);
      check('and stays deaf inside it', inside.deaf === true, inside);
      const out = await walk(a, 400, 300, (n) => n.me.y < 450);
      check('walking out does NOT undeafen a guest who was deaf already', out.deaf === true, out);
      check('and the button still says undeafen', /undeafen/i.test(out.label), out.label);
      await ctx.close();
    }
  },

  // A table body is solid; the guest's HEAD is not part of collision.
  //
  // The office's table is collided on rows 11-12 and a foot line on it is
  // refused. What this case used to assert — that the sprite rect never overlaps
  // a table cell — was wrong, and chasing it is what made the garden
  // unreachable: a body tall enough to never overlap a table also cannot pass a
  // doorway the map drew one tile tall. Collision is the footprint; a tall
  // avatar is drawn over the thing above it, exactly as it is over a wall.
  'table-body-is-solid': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const a = await ctx.newPage();
    await join(a, url, room, 'tbl', 'world');
    await a.waitForFunction(
      () => {
        const w = window.e2eApp && window.e2eApp.world;
        const m = w && w.map();
        return !!m && !!m.part;
      },
      null,
      { timeout: 20000 },
    ).catch(() => {});

    const out = await a.evaluate(() => {
      const w = window.e2eApp && window.e2eApp.world;
      if (!w) return { err: 'no world hook' };
      const m = w.map();
      if (!m || m.part !== 'office') return { err: 'not on the office map: ' + (m && m.part) };
      const cells = [];
      for (let cx = 12; cx <= 17; cx++) for (let cy = 11; cy <= 12; cy++) cells.push([cx, cy]);
      const walkable = cells.filter(([cx, cy]) => w.blocked(cx * 32 + 16, cy * 32 + 20) !== true);
      return { part: m.part, walkable, checked: cells.length };
    });
    check('the guest is on the office map', out.part === 'office', out.err || out.part);
    check('every table body cell refuses a foot line', out.walkable && out.walkable.length === 0, out.walkable);
    check('and cells were actually probed', out.checked >= 12, out.checked);
    await ctx.close();
  },

  // A map door moves the guest onto another map OF THE SAME ROOM. The call is not
  // left: same socket, same pairs, same user list, and the other guest stays
  // visible and hearing. This is the behaviour that replaced "a .tmj door joins
  // the room the file is named after", which carried a guest into a different
  // call mid-conversation.
  'map-door-keeps-call': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const a = await ctx.newPage();
    const b = await ctx.newPage();
    await join(a, url, room, 'walker', 'world');
    await join(b, url, room, 'stayer', 'world');
    await a.waitForTimeout(2500);
    const before = await snap(a);
    check('the walker starts on the room own map', before.part === before.base, {
      part: before.part,
      base: before.base,
    });

    // Walk the door the way a person does: the page's own door hook fires the
    // zone's exit, which is the same code a step into it runs.
    const fired = await a.evaluate(() => {
      const hook = window.e2eApp ? window.e2eApp.world : null;
      if (!hook || !hook.doors) return 'no hook';
      const door = hook.doors().find((one) => !!one.exit);
      if (!door) return 'no door';
      return hook.door(door.id);
    });
    await a.waitForTimeout(3000);
    const after = await snap(a);
    const other = await snap(b);

    check('the door fired', fired === 'fired', fired);
    check('the guest is on a different map than it started', after.part !== before.part, {
      before: before.part,
      after: after.part,
    });
    check('and it is still the room it joined', after.base === before.base, {
      before: before.base,
      after: after.base,
    });
    check('the room did not change', after.room === before.room, {
      before: before.room,
      after: after.room,
    });
    check('the socket was never reopened', after.ws === before.ws && after.ws === 1, {
      before: before.ws,
      after: after.ws,
    });
    check('the other guest is still in the user list', after.ids.includes(other.self), after.ids);
    check('and the mover is still in the other guest list', other.ids.includes(after.self), other.ids);
    check('the pair is still there: both sides count one peer', after.peers === 1 && other.peers === 1, {
      a: after.peers,
      b: other.peers,
    });
    await ctx.close();
  },

  // The last person out takes the room with it. A room that everyone has left is
  // not kept: it is not listed, and a join with the same name starts from
  // nothing rather than walking into the state the last call left behind.
  'empty-room-is-not-kept': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const a = await ctx.newPage();
    await join(a, url, room, 'solo', 'call');
    const before = await snap(a);
    check('the guest joined and is alone', !!before.self && before.peers === 0, {
      self: before.self,
      peers: before.peers,
    });

    // Leave: closing the socket is what a browser tab closing does.
    await a.evaluate(() => {
      const ws = window.state && window.state.ws;
      if (ws) ws.close(1000, 'gone');
    });
    await a.waitForTimeout(1500);
    await a.close();

    // The server exposes no listing of its rooms, and adding one to make a test
    // read it would be a route that exists for the test. The observable a guest
    // has is the room it gets, so the check is a rejoin: a room that was kept
    // would hand the newcomer the seat, the state and the peers the last call
    // left behind. A room that was dropped gives it an empty one.
    const b = await ctx.newPage();
    await join(b, url, room, 'again', 'call');
    const fresh = await snap(b);
    check('a rejoin of the same name is a fresh room', !!fresh.self && fresh.self !== before.self, {
      was: before.self,
      now: fresh.self,
    });
    check('and it is alone, with nothing of the last call carried over', fresh.peers === 0, fresh.peers);
    await ctx.close();
  },

  // The camera asked for at boot must still be on after the boot settles.
  // `requestLocal` clears `state.cam` before it opens the device, so the adopt
  // guard stopped the track it had just been handed.
  camera: async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const p = await ctx.newPage();
    await join(p, url, room, 'camuser', 'call');
    await p.waitForTimeout(2000);
    const s = await snap(p);
    check('the camera the join asked for is on', s.cam === true, s.cam);
    check('and its track is live', s.track === 'live', s.track);
    await ctx.close();
  },

  // Deafen is about sound. Undeafen must not switch on a camera that was off.
  deafen: async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const p = await ctx.newPage();
    await join(p, url, room, 'deafuser', 'call');
    // Turn the camera off first, so "was it on" is a real question.
    await p.evaluate(() => {
      const el = document.querySelector('#cam-btn');
      if (el && window.state.cam) el.click();
    });
    await p.waitForTimeout(1200);
    const off = await snap(p);
    await p.evaluate(() => document.querySelector('#deaf-btn').click());
    await p.waitForTimeout(800);
    await p.evaluate(() => document.querySelector('#deaf-btn').click());
    await p.waitForTimeout(1500);
    const back = await snap(p);
    check('the camera was off before the deafen', off.cam === false, off.cam);
    check('undeafen did not switch it on', back.cam === false, back.cam);
    await ctx.close();
  },

  // Turning the camera off and on again must produce a LIVE track. This is the
  // one that shipped twice: the button said on, the LED blinked, and the track
  // the button asked for was stopped by the adopt guard before it could be sent.
  'camera-reenable': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const p = await ctx.newPage();
    await join(p, url, room, 'recam', 'call');
    await p.evaluate(() => document.querySelector('#cam-btn').click());
    await p.waitForTimeout(1200);
    const off = await snap(p);
    await p.evaluate(() => document.querySelector('#cam-btn').click());
    await p.waitForTimeout(3000);
    const on = await snap(p);
    check('the camera is off after the first press', off.cam === false, off.cam);
    check('the button is on after the second press', on.cam === true, on.cam);
    check('and the track behind it is live', on.track === 'live', on.track);
    await ctx.close();
  },

  // Deafen is a device switch: while it is on, the camera and microphone
  // buttons are disabled so a press cannot reopen a device it just closed.
  'deafen-disables': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const p = await ctx.newPage();
    await join(p, url, room, 'deafg', 'call');
    await p.evaluate(() => document.querySelector('#deaf-btn').click());
    await p.waitForTimeout(1000);
    const d = await p.evaluate(() => ({
      cam: document.querySelector('#cam-btn').disabled,
      mic: document.querySelector('#mic-btn').disabled,
    }));
    check('the camera button is disabled while deaf', d.cam === true, d.cam);
    check('the microphone button is disabled while deaf', d.mic === true, d.mic);
    await ctx.close();
  },

  // The guest must never stand inside furniture, and must be stopped short of
  // it walking north. The standable test is the walk's own collision, so this
  // is the same question the walker asks before every step.
  'no-standing-in-furniture': async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const p = await ctx.newPage();
    await join(p, url, room, 'furn', 'world');
    await p.waitForTimeout(3000);
    const r = await p.evaluate(() => {
      const w = window.e2eApp.world;
      const me = w.me ? w.me() : null;
      if (!me) return null;
      return { me, inside: w.blocked(me.x, me.y) };
    });
    if (!r) {
      check('the guest place is readable', false, 'no me hook');
    } else {
      check('the guest does not stand inside furniture', r.inside === false, r);
    }
    await ctx.close();
  },

  // A guest sorts at the top of its own row, so overhead furniture covers it.
  // `cover()` used to add the halo and take the band of that pixel, which lands
  // in the row below whenever the foot sits near the bottom of its tile.
  clipping: async (browser, url) => {
    const room = 'e2e-' + Math.random().toString(36).slice(2, 8);
    const ctx = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const p = await ctx.newPage();
    await join(p, url, room, 'clipuser', 'world');
    await p.waitForTimeout(3000);
    const bands = await p.evaluate(() => {
      const w = window.e2eApp && window.e2eApp.world;
      if (!w || !w.bands) return null;
      const out = [];
      for (const y of [40, 100, 160, 220, 280, 340]) out.push({ y, ...w.bands(100, y, 40, 4) });
      return out;
    });
    if (!bands) {
      check('the depth rule is readable from the page', false, 'no bands hook');
    } else {
      const below = bands.filter((s) => s && s.cover > s.row);
      check('no foot line sorts below its own row', below.length === 0, below);
    }
    await ctx.close();
  },
};

const wanted = ONLY ? [ONLY] : Object.keys(CASES);
for (const name of wanted) {
  if (!CASES[name]) {
    console.log('no such case: ' + name);
    process.exit(2);
  }
}

if (args.includes('--list')) {
  console.log(Object.keys(CASES).join('\n'));
  process.exit(0);
}

// --------------------------------------------------------------- the run

let server = null;
let url = LIVE_URL;
try {
  if (!url) {
    server = await startServer();
    url = server.url;
    console.log('  server ' + url);
  } else {
    console.log('  live ' + url);
  }

  const browser = await chromium.launch(LAUNCH);
  for (const name of wanted) {
    console.log(`\n# ${name}`);
    try {
      await CASES[name](browser, url);
    } catch (e) {
      check(name + ' ran to the end', false, String(e && e.message).slice(0, 160));
    }
  }
  await browser.close();
} catch (e) {
  console.log('FAIL  the gate could not run: ' + String(e && e.message).slice(0, 200));
  failures.push('setup');
} finally {
  if (server) server.stop();
}

console.log(`\n${checks} check(s), ${failures.length} failed`);
if (failures.length) {
  for (const f of failures) console.log('  failed: ' + f);
  console.log('RESULT: FAIL');
  process.exit(1);
}
console.log('RESULT: PASS');
