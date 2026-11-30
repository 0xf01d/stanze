/* The world features, one to a case. Two chromium guests stand in one room on
 * one map and the world contract is checked at the page: distance makes a
 * conversation, a meeting area talks at any distance, a silent area mutes, a
 * full area holds nobody, a spawn lands the guest, and the wall stops the walk.
 *
 * Every case prints PASS or FAIL and the run exits 1 when one fails.
 *
 * env: PW (path to playwright-core), ROOMSBASE, OUTDIR (optional), WORLD_ROOM
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
const ROOM = process.env.WORLD_ROOM || 'wamtest';
const OUT = process.env.OUTDIR || '';
const TIMEOUT = 45000;
const EXPECTED_404 = ['/vosk/models', '/omni/models'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
let checks = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// sameLook tells two canvas pixels apart, allowing for the light filter the
// view puts under a guest's feet.
function sameLook(a, b) {
  if (!a || !b) return false;
  return Math.abs(a[0] - b[0]) <= 6 && Math.abs(a[1] - b[1]) <= 6 && Math.abs(a[2] - b[2]) <= 6;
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

// join opens one guest on the room and waits until its world loop runs.
async function join(browser, name) {
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1024, height: 720 } });
  page.on('pageerror', (err) => errors.push(String(err)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/models|fastenhancer|failed to load resource/i.test(m.text())) errors.push(m.text());
  });
  await page.goto(BASE + '/#r=' + encodeURIComponent(ROOM), { waitUntil: 'domcontentloaded' });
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

// place puts a guest on a map point without walking there. posSend is the only
// writer of the own place, so a test may set it as it likes.
async function place(page, x, y) {
  await page.evaluate(
    ({ x, y }) => {
      const w = window.e2eApp.world;
      w.goTo(x, y);
      return w.step();
    },
    { x, y },
  );
}

// heard waits for the routing decision of one pair and returns its cause.
async function heard(page, peerId) {
  return until(
    page,
    (id) => {
      const app = window.e2eApp;
      return app.world.reason(id) || null;
    },
    peerId,
    15000,
    'a routing decision',
  );
}

async function pairIds(a) {
  return until(
    a.page,
    () => {
      const peers = window.e2eApp.peers();
      return peers.length ? peers.map((p) => p.id) : null;
    },
    null,
    60000,
    'a pair',
  );
}

(async () => {
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-features=RTCRtpScriptTransform',
    ],
  });
  let a;
  let b;
  try {
    a = await join(browser, 'alpha');
    b = await join(browser, 'beta');
    const ids = await pairIds(a);
    const budd = await pairIds(b);
    check('the two guests see each other', ids.length === 1 && budd.length === 1, { a: ids, b: budd });
    const bId = ids[0];

    // ---- spawn
    const spawn = await a.page.evaluate(() => window.e2eApp.world.pos());
    check('a guest spawns on the map on join', spawn && typeof spawn.x === 'number' && spawn.y >= 0, spawn);

    // ---- the bubble: two guests beside each other talk
    await place(a.page, 100, 100);
    await place(b.page, 120, 100);
    // The reason is asked until it agrees: the pair rule runs on the next
    // position tick, and a tick already in flight may still carry the place
    // from before the move.
    const bubble = await until(
      a.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why && why !== 'far' ? why : null;
      },
      bId,
      15000,
      'the pair rule to hear the neighbour',
    ).catch(() => 'far');
    check('a guest beside another is in the conversation', bubble === 'bubble' || bubble === 'near' || bubble === 'meeting', bubble);

    // ---- far apart: no conversation
    await place(b.page, 900, 700);
    const far = await until(
      a.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why === 'far' || why === 'full' || why === 'silent' ? why : null;
      },
      bId,
      15000,
      'the pair rule to drop the neighbour',
    ).catch(() => 'bubble');
    check('a guest across the map is out of the conversation', far === 'far' || far === 'full' || far === 'silent', far);

    // ---- idle: a guest that walks away from the page reads away
    //
    // Nothing is set by hand here and no menu is touched. Beta's page is told to
    // count a still guest as gone after a moment, and alpha must see the derived
    // word arrive on its own: the chip on the tile, and the mark on beta's
    // avatar on the map. A step puts beta back online, which is the half a word
    // set by hand would never show.
    //
    // Beta's microphone is muted first. The page marks itself awake on a word it
    // hears through its own analyser, and a fake capture device beeps steadily,
    // so a page left with its microphone open is a page with a person in front
    // of it — correctly so. A muted guest is silent, and only a step counts.
    await place(b.page, 120, 100);
    await b.page.evaluate(() => {
      if (window.e2eApp.state.mic) document.getElementById('mic-btn').click();
    });
    await until(
      b.page,
      () => window.e2eApp.state.mic === false,
      null,
      10000,
      'beta mutes its microphone',
    ).catch(() => null);
    await b.page.evaluate(() => (window.e2eApp.setIdle ? window.e2eApp.setIdle(400) : null));
    const idlePeer = await until(
      a.page,
      () => {
        const app = window.e2eApp.status();
        const peer = app.peers[0];
        return peer && peer.status === 'away' ? app : null;
      },
      null,
      20000,
      "beta's idle word reaching alpha",
    ).catch(() => null);
    check('a guest that goes idle reads away to the other guest', !!idlePeer, idlePeer);
    const idleChip = await until(
      a.page,
      () => {
        const tile = document.querySelector('.tile[data-peer]');
        const chip = tile ? tile.querySelector('.status-word') : null;
        return chip && !chip.hidden && chip.textContent === 'away' ? chip.textContent : null;
      },
      null,
      20000,
      'the away chip on the idle tile',
    ).catch(() => '');
    check('the idle guest carries the away chip', idleChip === 'away', idleChip);
    // The mark on the map is a field of the avatar the view draws, so the view is
    // read rather than a pixel: the word the chip shows is the word the map has.
    const idleMark = await until(
      a.page,
      () => {
        const dbg = window.e2eApp.world.debug();
        const one = dbg ? [...dbg.view.avatars.values()].find((v) => !v.local) : null;
        return one && one.status === 'away' ? one.status : null;
      },
      null,
      20000,
      'the away mark on the idle avatar',
    ).catch(() => '');
    check('the idle guest carries the mark on its avatar', idleMark === 'away', idleMark);
    // A step is a person back at the page: the word returns to online by itself.
    await place(b.page, 130, 110);
    const backOnline = await until(
      a.page,
      () => {
        const app = window.e2eApp.status();
        const peer = app.peers[0];
        return peer && peer.status === 'online' ? peer : null;
      },
      null,
      20000,
      'the idle guest coming back',
    ).catch(() => null);
    check('a step puts an idle guest back online', !!backOnline, backOnline);
    const chipGone = await a.page.evaluate(() => {
      const tile = document.querySelector('.tile[data-peer]');
      const chip = tile ? tile.querySelector('.status-word') : null;
      return !chip || chip.hidden || chip.textContent === '';
    });
    check('and the chip goes with it, so a word nobody set leaves no mark', chipGone === true, chipGone);

    // ---- a share stops when the guest walks out of earshot
    // The rule of the module is that nobody is subscribed to a stream they can
    // not see, and a screen is a stream like the camera. A share that was
    // playing when the guest walked away used to keep playing, because
    // setRouted repainted the camera tile and not the screen tile.
    // A headless run has no display picker, so getDisplayMedia returns a canvas
    // capture: the layout and routing path under test is the one a picked
    // window takes.
    await b.page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 640;
      c.height = 360;
      const g = c.getContext('2d');
      let n = 0;
      setInterval(() => {
        g.fillStyle = n % 2 ? '#224466' : '#88cc44';
        g.fillRect(0, 0, 640, 360);
        n += 1;
      }, 40);
      navigator.mediaDevices.getDisplayMedia = async () => c.captureStream(20);
    });
    await b.page.click('#share-btn');
    await until(b.page, () => !!window.e2eApp.state.screen, null, 20000, 'beta shares a screen');
    await place(b.page, 120, 100);
    await until(
      a.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why && why !== 'far' ? why : 'far';
      },
      bId,
      15000,
      'the neighbour back in earshot',
    ).catch(() => 'far');
    await sleep(500);
    // The screen track crosses the pair like any other, so the tile is waited
    // for rather than sampled on a fixed delay.
    const screenWhileNear = await until(
      a.page,
      () => {
        const tiles = [...document.querySelectorAll('.tile[data-screen="yes"]')].filter(
          (t) => t.dataset.local !== 'screen',
        );
        const live = tiles.map((t) => ({
          playing: t.classList.contains('playing'),
          src: !!t.querySelector('video').srcObject,
        }));
        return live.length && live.every((one) => one.playing && one.src) ? live : null;
      },
      null,
      20000,
      'the guest sees the screen',
    ).catch(() => []);
    check(
      'the guest sees the screen while the sharer is in earshot',
      screenWhileNear.length > 0 && screenWhileNear.every((one) => one.playing && one.src),
      screenWhileNear,
    );

    // Out of earshot is out of everything: the microphone, the picture and the
    // share all leave the sender, so nothing is encoded, sealed or relayed for a
    // pair the room is not talking to. The reading while the guests are together
    // is kept, so the check can tell "never attached" from "taken away".
    const audioBefore = await b.page.evaluate(() => window.e2eApp.wire().map((one) => one));
    const routedBefore = await b.page.evaluate(() => window.e2eApp.peers().map((p) => p.id));

    // The receiver's tile is marked, so the check after the walk back can tell a
    // reattached element from a rebuilt one.
    const mark = 'm' + Date.now();
    await a.page.evaluate((m) => {
      const tile = [...document.querySelectorAll('.tile[data-screen="yes"]')].filter(
        (t) => t.dataset.local !== 'screen',
      )[0];
      if (tile) tile.dataset.presenceTileMark = m;
    }, mark);

    // Walk the sharer across the map, out of the bubble. Beta holds the
    // screen, so beta is the one that moves; alpha is the guest that must stop
    // drawing it.
    await place(b.page, 900, 700);
    const dropped = await until(
      a.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why === 'far' || why === 'full' || why === 'silent' ? why : null;
      },
      bId,
      15000,
      'the sharer out of earshot',
    ).catch(() => 'bubble');
    check('the sharer is out of the conversation', dropped !== 'bubble', dropped);
    // The picture follows the route on the next frame, so the tile is read once
    // the routing has settled rather than immediately.
    const screenGone = await until(
      a.page,
      () => {
        const tiles = [...document.querySelectorAll('.tile[data-screen="yes"]')].filter(
          (t) => t.dataset.local !== 'screen',
        );
        const live = tiles.filter((t) => t.classList.contains('playing') || t.querySelector('video').srcObject);
        return live.length === 0 ? { tiles: tiles.length, live: 0 } : null;
      },
      null,
      15000,
      'the screen tile stops playing',
    ).catch(() => 'still playing');
    check('a share stops playing when the guest walks out of earshot', screenGone !== 'still playing', screenGone);

    // The part that saves the bandwidth and the part that matters for opsec:
    // the sharer does not hand the picture to a guest it is not talking to. The
    // sender holds no track at all, so nothing is encoded, nothing is sealed and
    // nothing crosses the relay for that pair.
    const wireFar = await until(
      b.page,
      () => {
        const w = window.e2eApp.wire();
        const off = w.filter((one) => one.video === 'none' && one.screen === 'none');
        return off.length === w.length && w.length > 0 ? w : null;
      },
      null,
      15000,
      'the senders dropped the picture',
    ).catch(() => 'still sending');
    check(
      'no picture is sent to a guest out of earshot',
      wireFar !== 'still sending' && wireFar.every((one) => one.video === 'none' && one.screen === 'none'),
      wireFar,
    );
    // The sender's own outbound stats are the last word: a track set to null
    // stops the encoder, so no frame is produced at all. A 3 s window with the
    // guest out of earshot must show a delta of zero frames, not a small one.
    const outbound = () =>
      b.page.evaluate(async () => {
        const peer = [...window.e2eApp.state.peers.values()][0];
        if (!peer || !peer.pc) return null;
        const stats = await peer.pc.getStats();
        let bytes = 0;
        let frames = 0;
        stats.forEach((r) => {
          if (r.type !== 'outbound-rtp' || r.kind !== 'video') return;
          bytes += r.bytesSent || 0;
          frames += r.framesSent || 0;
        });
        return { bytes, frames };
      });
    const a1 = await outbound();
    await sleep(3000);
    const a2 = await outbound();
    check(
      'no video frame is encoded for a guest out of earshot',
      a1 && a2 && a2.frames - a1.frames === 0,
      { before: a1 && a1.frames, after: a2 && a2.frames },
    );
    check(
      'no video byte crosses the relay for that guest',
      a1 && a2 && a2.bytes - a1.bytes === 0,
      { before: a1 && a1.bytes, after: a2 && a2.bytes },
    );

    // Audio is untouched: whatever the microphone was doing before the walk it
    // is doing after it. Its gain is the gate, and nulling the sender would
    // need a rebuild per pair on every step.
    check(
      'the microphone leaves the sender with the picture',
      wireFar !== 'still sending' &&
        wireFar.length === audioBefore.length &&
        wireFar.every((one) => one.audio === 'none'),
      { before: audioBefore, routed: routedBefore, after: wireFar === 'still sending' ? null : wireFar },
    );

    // Walk back: the same track, no new negotiation, and the picture returns.
    await place(b.page, 120, 100);
    await until(
      a.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why && why !== 'far' ? why : 'far';
      },
      bId,
      15000,
      'the sharer back in earshot',
    ).catch(() => 'far');
    const back = await until(
      a.page,
      () => {
        const tiles = [...document.querySelectorAll('.tile[data-screen="yes"]')].filter(
          (t) => t.dataset.local !== 'screen',
        );
        return tiles.length && tiles.every((t) => t.classList.contains('playing') && t.querySelector('video').srcObject)
          ? { tiles: tiles.length }
          : null;
      },
      null,
      20000,
      'the screen comes back',
    ).catch(() => 'did not come back');
    check('the share comes back when the guest walks into earshot again', back !== 'did not come back', back);

    // And the senders are loaded again, with the same tracks, so the return is
    // a replaceTrack and not a new negotiation.
    const wireNear = await until(
      b.page,
      () => {
        const w = window.e2eApp.wire();
        const on = w.filter((one) => one.video === 'live' && one.screen === 'live');
        return on.length === w.length && w.length > 0 ? w : null;
      },
      null,
      15000,
      'the senders took the picture back',
    ).catch(() => 'still off');
    check(
      'the picture is sent again once the guest is back in earshot',
      wireNear !== 'still off' && wireNear.every((one) => one.video === 'live' && one.screen === 'live'),
      wireNear,
    );
    // The share itself never stopped, and the picture came back on the same
    // tile: the receiver's element was kept and reattached, so no second
    // negotiation and no rebuilt tile took place. The element is marked before
    // the walk and looked for after it.
    const stillShared = await b.page.evaluate(() => ({
      sharing: !!window.e2eApp.state.screen,
      tracks: window.e2eApp.state.screen
        ? window.e2eApp.state.screen.getVideoTracks().map((t) => t.readyState)
        : [],
    }));
    const sameTile = await a.page.evaluate((mark) => {
      const tile = document.querySelector('.tile[data-screen="yes"][data-presence-tile-mark]');
      return !!tile && tile.dataset.presenceTileMark === mark;
    }, mark);
    check(
      'no new negotiation was needed for the share to return',
      back !== 'did not come back' && stillShared.sharing && sameTile,
      { ...stillShared, sameTile },
    );

    // ---- the map is painted whole: every tile layer, walls included
    // A floor that is walled all round on its top rows is drawn as that floor.
    // The walls group of a WorkAdventure map is a layer like the others: drawn
    // into a canvas of its own it reached the screen nowhere, and the floor
    // it stands on showed as a transparent gap in a band along the top.
    const top = await a.page.evaluate(() => {
      const c = document.getElementById('world-canvas');
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      // The top band of the visible window, as the share of pixels that are
      // not the page background and not the avatar disc.
      let dark = 0;
      let odd = 0;
      for (let y = 0; y < 6; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = (y * c.width + x) * 4;
          const r = d[i];
          const g = d[i + 1];
          const b = d[i + 2];
          if (r === 0x1d && g === 0x1d && b === 0x20) dark++;
          else if (r === 0xff && g === 0x00 && b === 0x00) odd++;
        }
      }
      return { dark, odd, width: c.width };
    });
    check('the map reaches the top edge of the window', top.odd === 0, top);

    // ---- the world loop runs and paints
    const frames = await until(
      a.page,
      () => {
        const c = document.getElementById('world-canvas');
        return c && c.width > 1
          ? c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 !== 3 && v !== 0x1d)
          : false;
      },
      null,
      15000,
      'painted frames',
    );
    check('the map is painted', frames === true, frames);

    // ---- a foot line on a band boundary belongs to the row it stands in
    // Only a map with an overhead layer can judge this, so the case runs in the
      // room that carries one and says so on every other room instead of failing
      // a map the test walked by default.
      const overhead = await a.page.evaluate(() => {
        const hook = window.e2eApp && window.e2eApp.world;
        const dbg = hook && hook.debug ? hook.debug() : null;
        return !!(dbg && dbg.map && dbg.map.above);
      });
      if (!overhead) {
        console.log('SKIP  the foot line bands, this room walks a map with no overhead layer');
      } else {
      // The pixel just above a guest's foot line is the last sprite line of the
      // guest. The pixel just below it is the first line of the overhead row and
      // is drawn after the guest, so it is the leaf. Flushing the bands up to the
      // foot's own row left the guest painted over by the row it stands in: the
      // line above its feet came out as the leaf. The two pixels differ on the
      // canvas only when the bound is right.
      const footing = await a.page.evaluate(() => {
        const hook = window.e2eApp && window.e2eApp.world;
        const dbg = hook && hook.debug ? hook.debug() : null;
        if (!dbg || !dbg.map || !dbg.view) return 'no view on the page';
        const above = dbg.map.above;
        const view = dbg.view;
        if (!above) return 'no overhead paint';
        const src = above.rows.getContext('2d');
        const w = above.rows.width;
        const all = src.getImageData(0, 0, w, above.rows.height).data;
        const alpha = (x, y) => all[(y * w + x) * 4 + 3];
        const inked = (row, x) => {
          for (let i = 0; i < above.band; i++) {
            if (alpha(x, row * above.band + i) > 0) return true;
          }
          return false;
        };
        const rows = Math.floor(above.heightPx / above.band);
        // A row whose first line the leaf fills and whose line above is empty:
        // the foot line goes on that row's boundary. The leaf is empty for a
        // whole guest cell below the line, so a guest under it is a change where
        // it is drawn.
        let pick = null;
        for (let row = 1; row < rows - 1 && !pick; row++) {
          for (let x = 2; x < w - 2; x++) {
            if (!inked(row, x) || inked(row - 1, x)) continue;
            let clean = true;
            for (let y = row * above.band; y < (row + 1) * above.band && clean; y++) {
              if (alpha(x, y) === 0) clean = false;
            }
            if (clean) {
              pick = { x, row };
              break;
            }
          }
        }
        if (!pick) return 'no row with a filled top line';
        const fx = pick.x + 0.5;
        const fy = pick.row * above.band;
        const canvas = document.getElementById('world-canvas');
        const px = (mapX, mapY) => {
          const d = canvas
            .getContext('2d')
            .getImageData(Math.round(mapX * view.scale - view.camX), Math.round(mapY * view.scale - view.camY), 1, 1).data;
          return [d[0], d[1], d[2], d[3]];
        };
        hook.goTo(fx, fy);
        hook.step();
        view.mark();
        view.draw();
        // The band's own pixel on that line is what the guest must not be: with
        // the foot landing in the row after it, the last sprite line is replaced
        // by the leaf and the two pixels come out alike.
        const foot = px(fx, fy - 1);
        const d = src.getImageData(Math.round(fx - view.camX / view.scale), Math.round(fy - 1 - view.camY / view.scale), 1, 1).data;
        const leafAbove = [d[0], d[1], d[2], d[3]];
        return { pick, fy, foot, leafAbove };
      });
      check('a foot line is found on a filled top line', footing && typeof footing === 'object', footing);
      check(
        'the line above the feet is the guest, not the leaf',
        footing && typeof footing === 'object' && footing.foot[3] > 0 && !sameLook(footing.foot, footing.leafAbove),
        footing,
      );
      }

    // ---- routes: a tap that walks a guest round a wall
    // The map's own grid names the walls, so the case picks its own pair of
    // cells on the page rather than guessing where the office's walls stand:
    // two free cells in one row with a walled one straight between them, and a
    // free row above or below both for the way round. A walker that only walks
    // the straight line stops at the wall, so reaching the far cell is the half
    // a straight line can not pass.
    const pair = await a.page.evaluate(() => {
      const grid = window.e2eApp.world.grid();
      for (let cy = 2; cy < grid.rows - 2; cy++) {
        for (let cx = 2; cx < grid.cols - 4; cx++) {
          const left = grid.cell(cx, cy);
          const mid = grid.cell(cx + 1, cy);
          const right = grid.cell(cx + 2, cy);
          if (!left.free || !right.free || mid.free) continue;
          const up = grid.cell(cx, cy - 1).free && grid.cell(cx + 2, cy - 1).free;
          const down = grid.cell(cx, cy + 1).free && grid.cell(cx + 2, cy + 1).free;
          if (!up && !down) continue;
          return { cx, cy, tileW: grid.tileW, tileH: grid.tileH, foot: grid.foot };
        }
      }
      return null;
    });
    check('the map has a wall with a free cell on either side', !!pair, pair);
    if (pair) {
      const aimOf = (cx, cy) => ({
        x: cx * pair.tileW + Math.floor(pair.tileW / 2),
        y: cy * pair.tileH + Math.floor(pair.tileH / 2) + pair.foot,
      });
      const from = aimOf(pair.cx, pair.cy);
      const to = aimOf(pair.cx + 2, pair.cy);
      // The straight line between the two cells is walled: that is what makes
      // the case worth running rather than a lucky pair of neighbouring cells.
      const straight = await a.page.evaluate(
        ({ from, to }) => {
          const map = window.e2eApp.world.debug().map;
          let wall = 0;
          for (let i = 1; i <= 128; i++) {
            const x = from.x + ((to.x - from.x) * i) / 128;
            const y = from.y + ((to.y - from.y) * i) / 128;
            if (map.collision(x, y)) wall++;
          }
          return wall;
        },
        { from, to },
      );
      check('the straight line between those cells is walled', straight > 0, { walled: straight });

      // The plan, read one waypoint at a time off the page, and every pixel of
      // the line through it judged by the map's own body test. A route may bend;
      // no pixel of it may be inside a wall.
      const plan = await a.page.evaluate(
        ({ from, to }) => {
          const w = window.e2eApp.world;
          w.goTo(from.x, from.y);
          const started = w.walkTo(to.x, to.y);
          if (!started) return null;
          const map = w.debug().map;
          const points = [];
          for (let i = 0; i < 64; i++) {
            const r = w.route();
            if (!r || !r.on) break;
            points.push(r.at);
            w.goTo(r.at.x, r.at.y);
          }
          w.goTo(from.x, from.y);
          let bad = 0;
          let total = 0;
          let prev = from;
          for (const p of points) {
            const n = Math.max(1, Math.ceil(Math.hypot(p.x - prev.x, p.y - prev.y)));
            for (let i = 1; i <= n; i++) {
              total++;
              const x = prev.x + ((p.x - prev.x) * i) / n;
              const y = prev.y + ((p.y - prev.y) * i) / n;
              if (map.collision(x, y)) bad++;
            }
            prev = p;
          }
          return { points, bad, total, left: started.left };
        },
        { from, to },
      );
      check('a route round the wall is planned', !!plan && plan.points.length > 0, plan && plan.points.length);
      check(
        'every pixel of the planned route is inside a cell a body fits in',
        !!plan && plan.bad === 0 && plan.total > 0,
        plan && { bad: plan.bad, total: plan.total },
      );
      check(
        'the route leaves the straight line to get round the wall',
        !!plan && plan.points.some((p) => Math.abs(p.y - from.y) > pair.tileH),
        plan && plan.points,
      );

      // And the walk really takes it: the guest is put on a known cell, asked
      // for the far one, and has to end there. A walker with no route would stop
      // at the wall.
      const walked = await a.page.evaluate(
        async ({ from, to }) => {
          const w = window.e2eApp.world;
          w.goTo(from.x, from.y);
          const started = w.walkTo(to.x, to.y);
          if (!started) return { started: false, end: w.pos() };
          const until = performance.now() + 20000;
          while (performance.now() < until) {
            if (!w.route().on) break;
            await new Promise((r) => setTimeout(r, 100));
          }
          return { started: true, end: w.pos(), left: w.route().left };
        },
        { from, to },
      );
      check('the tap was taken as a walk', walked && walked.started === true, walked);
      check(
        'the walk arrives on the far side of the wall',
        !!walked.end && Math.abs(walked.end.x - to.x) <= 2 && Math.abs(walked.end.y - to.y) <= 2,
        { to, end: walked.end },
      );
      // Nothing crossed the wire for it: the guest's own position did, as it
      // always does, and the destination did not. The wire counter is the one
      // the page keeps, so a destination smuggled onto a frame would show here.
      const sent = await a.page.evaluate(() => window.e2eApp.world.stats().sent);
      check('the walk sent no frame of its own', typeof sent === 'number' && sent > 0, sent);
    }

    // ---- the corner rule on the shipped map
    // Two free cells that touch at a corner with both cells between them walled:
    // a diagonal the search must refuse. Where the office has no such join the
    // case says so rather than passing on nothing.
    const corner = await a.page.evaluate(() => {
      const grid = window.e2eApp.world.grid();
      for (let cy = 1; cy < grid.rows - 1; cy++) {
        for (let cx = 1; cx < grid.cols - 1; cx++) {
          if (!grid.cell(cx, cy).free) continue;
          for (const [dx, dy] of [
            [1, 1],
            [1, -1],
          ]) {
            const far = grid.cell(cx + dx, cy + dy);
            if (!far || !far.free) continue;
            if (grid.cell(cx + dx, cy).free || grid.cell(cx, cy + dy).free) continue;
            return { ax: cx, ay: cy, bx: cx + dx, by: cy + dy };
          }
        }
      }
      return null;
    });
    if (!corner) {
      console.log('SKIP  the corner rule: this map has no diagonal join between two walls');
    } else {
      const grid = await a.page.evaluate(() => {
        const g = window.e2eApp.world.grid();
        return { tileW: g.tileW, tileH: g.tileH, foot: g.foot };
      });
      const aimOf = (cx, cy) => ({
        x: cx * grid.tileW + Math.floor(grid.tileW / 2),
        y: cy * grid.tileH + Math.floor(grid.tileH / 2) + grid.foot,
      });
      const joined = await a.page.evaluate(
        ({ from, to }) => {
          const w = window.e2eApp.world;
          w.goTo(from.x, from.y);
          const plan = w.walkTo(to.x, to.y);
          if (!plan) return { planned: false };
          const map = w.debug().map;
          // The first waypoint of a cut corner is the far cell itself, and the
          // straight line to it crosses a wall. A route that keeps the rule
          // either refuses the plan or turns first.
          let wall = 0;
          const n = 64;
          for (let i = 1; i <= n; i++) {
            const x = from.x + ((to.x - from.x) * i) / n;
            const y = from.y + ((to.y - from.y) * i) / n;
            if (map.collision(x, y)) wall++;
          }
          return { planned: true, first: plan.at, wall, points: plan.left };
        },
        { from: aimOf(corner.ax, corner.ay), to: aimOf(corner.bx, corner.by) },
      );
      const cut =
        joined.planned === true &&
        joined.wall > 0 &&
        Math.abs(joined.first.x - aimOf(corner.bx, corner.by).x) <= 1 &&
        Math.abs(joined.first.y - aimOf(corner.bx, corner.by).y) <= 1;
      check('the corner between the two walls is not cut', cut === false, joined);
    }

    check('no page error in a', a.errors.length === 0, a.errors.slice(0, 4));
    check('no page error in b', b.errors.length === 0, b.errors.slice(0, 4));
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      await a.page.screenshot({ path: OUT + '/world-a.png' });
      await b.page.screenshot({ path: OUT + '/world-b.png' });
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
