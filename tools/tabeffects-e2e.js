/* The hidden-tab picture and the microphone on a hidden tab, two real pages.
 *
 * The bug this file pins down: a guest on another tab used to hand every peer
 * the RAW camera. A hidden tab painted nothing (`document.hidden` gated the draw,
 * the mesh and the segmenter), and `lookPark` swapped the camera track onto the
 * senders and stopped the worker frame clock. With a mask and a blur chosen, the
 * room got an unmasked, unblurred face for as long as the guest was away.
 *
 * The rule now: while an effect is on, the drawn track (`state.lookOut`) is the
 * only camera track a sender may carry. A hidden tab keeps painting on its worker
 * clock, and if a browser stalls the camera element it holds the last masked
 * frame. A held masked frame is always better than a live unmasked face. When no
 * drawn frame exists yet, NOTHING is published: the raw camera is never a
 * fallback, on any path.
 *
 * Every case reads each camera sender against every track the page knows
 * (`effects().senders` and `effects().live`/`prevCam` in boot.ts): "camera" is a
 * failure wherever a picture is sent, "other" is a failure everywhere, and a
 * check that only said "not the camera" would pass on a stale raw track.
 *
 * The pair is put in earshot by a move the way world-e2e.js does it: two guests
 * on one meeting area. A default spawn is a map point like any other, and a pair
 * that lands outside the bubble sends no picture at all (`wire().video` is
 * 'none'), which is correct and proves nothing about effects.
 *
 * env: PW, ROOMSBASE
 */
'use strict';

const { chromium } = require(process.env.PW);

const BASE = process.env.ROOMSBASE || 'http://127.0.0.1:8102';
const results = [];
function check(name, ok, detail) {
  const d = detail === undefined || detail === null ? '' : String(detail);
  results.push({ name, ok: !!ok, detail: d });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (d ? '  [' + d + ']' : ''));
}
function skip(name, why) {
  console.log('SKIP  ' + name + '  [' + why + ']');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(page, fn, arg, timeout = 30000, label = '') {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeout) {
    try {
      last = await page.evaluate(fn, arg);
    } catch (e) {
      last = 'evaluate failed: ' + e;
    }
    if (last) return last;
    await sleep(200);
  }
  throw new Error('timeout waiting for ' + (label || 'condition') + ' (last=' + JSON.stringify(last) + ')');
}

// hidden flips what the page reads as the tab state and rings the one event.
const setHidden = (page, hidden) =>
  page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

const effects = (page) => page.evaluate(() => window.e2eApp.effects());

// place puts a guest on a map point without walking there (world-e2e's helper).
const place = (page, x, y) =>
  page.evaluate(({ x, y }) => {
    const w = window.e2eApp.world;
    if (!w) return null;
    w.goTo(x, y);
    return w.step();
  }, { x, y });

// peerId is the one pair this page holds, which an effect about a sender needs.
const peerId = (page) =>
  page.evaluate(() => {
    const one = [...state.peers.values()][0];
    return one ? one.id : null;
  });

// paired is the proof in place and the sender built, which is what an effect
// about a sender needs; `connected` alone is earlier than both.
const paired = (peer) =>
  peer.state === 'connected' && !!peer.pass && peer.pass.done === true && !peer.waiting &&
  !!(peer.tx && peer.tx.video && peer.tx.video.sender);

// routed waits for both pages to send the picture, whatever their map decided
// about the spawn. The move above is what puts them in the bubble; this is the
// routing landing on the next tick, which is not the same moment.
async function routedInEarshot(pages, label) {
  for (const page of pages) {
    await until(page, () => {
      const w = window.e2eApp.wire();
      return w.length > 0 && w.every((one) => one.video !== 'none') ? w : null;
    }, null, 30000, label);
  }
}

// sendersAreDrawn polls every camera sender of a page for a stretch and fails
// on any sample that is not a drawn track. While a picture is sent it is the
// drawn one; a page that draws may hold nothing for a moment (a pipeline that
// has not painted), which reads 'none' and is allowed. 'camera' and 'other' are
// the failures: 'other' is a raw track the page no longer calls its camera.
async function sendersAreDrawn(page, ms) {
  const bad = [];
  const seen = new Set();
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const e = await effects(page);
    for (const s of e.senders) seen.add(s);
    if (e.senders.some((s) => s === 'camera' || s === 'other')) {
      bad.push('senders=' + JSON.stringify(e.senders));
      break;
    }
    await sleep(50);
  }
  return { bad, seen: [...seen] };
}

const readMic = (page) =>
  page.evaluate(() => ({
    mic: state.mic,
    away: state.micAway,
    gain: state.micGain ? state.micGain.gain.value : null,
    label: document.getElementById('mic-btn').textContent.trim(),
    pressed: document.getElementById('mic-btn').getAttribute('aria-pressed'),
    title: document.getElementById('mic-btn').title,
    track: state.micTrack ? state.micTrack.readyState : 'none',
    pref: localStorage.getItem('rooms.mic'),
  }));

// the remote tile of the other guest: the picture B receives from A.
const remote = (page) =>
  page.evaluate(() => {
    const t = [...document.querySelectorAll('.tile')].find((x) => x.dataset.local !== 'yes');
    const v = t ? t.querySelector('video') : null;
    return v
      ? { w: v.videoWidth, h: v.videoHeight, t: v.currentTime, paused: v.paused, state: t.dataset.state }
      : { w: 0, h: 0, t: 0, paused: true, state: '' };
  });

// rawFrame is one picture of the page's own camera, hashed the same way the
// drawn frame probe hashes its canvas, so a held masked frame can be told apart
// from the raw camera.
const rawFrame = (page) =>
  page.evaluate(async () => {
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.className = 'offstage';
    v.srcObject = new MediaStream([state.camTrack]);
    document.body.appendChild(v);
    try {
      await v.play();
    } catch {
      /* the frame may arrive anyway */
    }
    for (let i = 0; i < 40 && !v.videoWidth; i += 1) await new Promise((r) => setTimeout(r, 50));
    const c = document.createElement('canvas');
    c.width = v.videoWidth || 2;
    c.height = v.videoHeight || 2;
    const g = c.getContext('2d', { alpha: false });
    g.drawImage(v, 0, 0, c.width, c.height);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    const step = Math.max(1, Math.floor((c.width * c.height) / 64));
    let sum = 0;
    for (let i = 0; i < 64; i++) {
      const at = i * step * 4;
      sum = (sum * 31 + d[at] + d[at + 1] * 3 + d[at + 2] * 7) >>> 0;
    }
    v.srcObject = null;
    v.remove();
    return { hash: sum, w: c.width, h: c.height };
  });

const canvasSize = (page) =>
  page.evaluate(() => {
    const p = state.lookPipe;
    return p && p.canvas ? { w: p.canvas.width, h: p.canvas.height } : { w: 0, h: 0 };
  });

// joinPage lands one guest in the room and waits until its world and devices
// are up.
//
// The lobby's spawner races the map load on a loaded machine: the room form
// mints its own name while the map is still fetching, and a test that clicks
// first lands in `conference` instead of the fresh room. So the map is waited
// for first, and the room's name is typed when the form arrives without one.
async function joinPage(page, name, room) {
  await page.goto(BASE + '/', { waitUntil: 'load', timeout: 60000 });
  await until(page, () => state.wasmOk, null, 90000, name + ' pq module');
  await until(page, () => window.e2eApp && window.e2eApp.world && window.e2eApp.world.stats().loaded > 0, null,
    90000, name + ' world');
  if (room && !(await page.evaluate(() => document.getElementById('room').value))) {
    await page.fill('#room', room);
  }
  await page.fill('#name', name);
  await page.click('#enter-btn');
  await until(page, () => state.micTrack && state.camTrack, null, 60000, name + ' devices');
}

(async () => {
  const browser = await chromium.launch({
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-features=RTCRtpScriptTransform',
    ],
  });
  const ctxA = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const ctxB = await browser.newContext({ permissions: ['camera', 'microphone'] });
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  try {
    // ---- A makes the room, B joins it
    // The name is typed after the map is up, so the click names a room instead
    // of landing in the lobby's own spawn (see joinPage).
    await pageA.goto(BASE + '/', { waitUntil: 'load', timeout: 60000 });
    await until(pageA, () => state.wasmOk, null, 90000, 'A pq module');
    await until(pageA, () => window.e2eApp && window.e2eApp.world && window.e2eApp.world.stats().loaded > 0, null,
      90000, 'A world');
    const room = 'tabe' + Date.now().toString(36);
    await pageA.fill('#room', room);
    await pageA.fill('#name', 'ana');
    await pageA.click('#enter-btn');
    await until(pageA, () => location.hash.replace('#r=', '') === room, null, 60000, 'the room A made');
    await until(pageA, () => state.micTrack && state.camTrack, null, 60000, 'A devices');

    await joinPage(pageB, 'bo', room);
    // A pair is connected once both sides have proven it; the sender swap and
    // the state frames both land after that, so the effect case waits for it.
    await until(pageA, () => [...state.peers.values()].some((p) => paired(p)), null, 90000, 'A pair');
    await until(pageB, () => [...state.peers.values()].some((p) => paired(p)), null, 90000, 'B pair');
    // ---- earshot: the two guests on one meeting area, as world-e2e moves them
    await place(pageA, 100, 100);
    await place(pageB, 120, 100);
    await routedInEarshot([pageA, pageB], 'the pair in earshot');
    const idA = await peerId(pageA);
    const why = await until(pageA, (id) => window.e2eApp.world.reason(id) || null, idA, 15000, 'the routing rule');
    check('the pair is in the conversation, and the picture is what is tested below',
      why === 'bubble' || why === 'near' || why === 'meeting' || why === 'full', why);
    await until(pageB, () => {
      const t = [...document.querySelectorAll('.tile')].find((x) => x.dataset.local !== 'yes');
      const v = t ? t.querySelector('video') : null;
      return v && v.videoWidth > 0;
    }, null, 60000, 'B decodes A');
    await sleep(1000);

    const plain = await effects(pageA);
    check('before any effect the sender carries the camera',
      plain.on === false && plain.senders.length === 1 && plain.senders[0] === 'camera',
      JSON.stringify({ on: plain.on, senders: plain.senders }));

    // ---- A: a mask and a blur, both drawn things on the same canvas
    await pageA.evaluate(() => window.e2eApp.setMask(['shades']));
    await pageA.evaluate(() => window.e2eApp.setLook('mono'));
    await until(pageA, () => {
      const e = window.e2eApp.effects();
      return e.drawn && e.loop && e.senders.length === 1 && e.senders[0] === 'drawn';
    }, null, 15000, 'A sends the drawn track');
    const drawnA = await effects(pageA);
    check('the happy path: a mask makes the drawn (masked) track the one the peer receives',
      drawnA.drawn === true && drawnA.loop === true && drawnA.senders[0] === 'drawn' && drawnA.masks[0] === 'shades',
      JSON.stringify({ drawn: drawnA.drawn, loop: drawnA.loop, senders: drawnA.senders, masks: drawnA.masks }));
    const sizeA = await canvasSize(pageA);
    await sleep(1500);
    const beforeB = await remote(pageB);
    check('B decodes a picture the size of A\'s drawn canvas',
      beforeB.w === sizeA.w && beforeB.h === sizeA.h && beforeB.w > 0,
      beforeB.w + 'x' + beforeB.h + ' vs canvas ' + sizeA.w + 'x' + sizeA.h);
    const rawA = await rawFrame(pageA);
    check('the drawn frame differs from the raw camera', drawnA.frame.hash !== rawA.hash,
      'drawn=' + drawnA.frame.hash + ' raw=' + rawA.hash);

    // ---- hide A: the drawn track stays, the raw camera never comes back
    const frameBefore = drawnA.frame;
    const swapsBefore = drawnA.swaps;
    const tB0 = beforeB.t;
    await setHidden(pageA, true);
    await sleep(1500);
    const hiddenA = await effects(pageA);
    check('a hidden tab keeps the drawn track on the sender',
      hiddenA.senders.length === 1 && hiddenA.senders[0] === 'drawn',
      JSON.stringify(hiddenA.senders));
    check('a hidden tab never hands the raw camera back',
      hiddenA.senders.length === 1 && hiddenA.senders[0] === 'drawn' && hiddenA.swaps === swapsBefore,
      'senders=' + JSON.stringify(hiddenA.senders) + ' swaps=' + swapsBefore + ' -> ' + hiddenA.swaps);
    check('a hidden tab keeps drawing: the clock is alive and the canvas is alive',
      hiddenA.drawn === true && hiddenA.loop === true && hiddenA.frame.n > frameBefore.n,
      JSON.stringify({ drawn: hiddenA.drawn, loop: hiddenA.loop, before: frameBefore.n, hidden: hiddenA.frame.n }));
    check('and the painted frame is not the raw camera', hiddenA.frame.hash !== rawA.hash,
      'drawn=' + hiddenA.frame.hash + ' raw=' + rawA.hash);
    await sleep(1500);
    const hiddenB = await remote(pageB);
    check('B keeps receiving the hidden tab\'s picture at the canvas size',
      hiddenB.w === sizeA.w && hiddenB.h === sizeA.h,
      hiddenB.w + 'x' + hiddenB.h);
    check('B\'s picture from the hidden tab keeps playing or holds a decoded frame',
      hiddenB.paused === false || hiddenB.w > 0,
      't ' + tB0.toFixed(2) + ' -> ' + hiddenB.t.toFixed(2) + ' paused=' + hiddenB.paused);

    // ---- the microphone still mutes on a hidden tab
    const micHidden = await readMic(pageA);
    check('a hidden tab still drops the microphone gain to zero',
      micHidden.mic === false && micHidden.gain === 0 && micHidden.away === true,
      JSON.stringify(micHidden));
    check('the mic button still says off while the effects stay on',
      micHidden.label === 'mic off' && micHidden.pressed === 'false' && /hidden/.test(micHidden.title),
      JSON.stringify({ label: micHidden.label, title: micHidden.title }));
    const stillDrawn = await effects(pageA);
    check('the video effects are untouched by the microphone mute',
      stillDrawn.senders.length === 1 && stillDrawn.senders[0] === 'drawn', JSON.stringify(stillDrawn.senders));

    // ---- freeze on and off while an effect is on, from a hidden tab
    const freezeOn = await pageA.evaluate(() => {
      const box = document.getElementById('freeze');
      return !!box;
    });
    if (!freezeOn) {
      skip('freeze on/off under a hidden effect', 'this page carries no freeze switch');
    } else {
      await pageA.evaluate(() => window.e2eApp.setFreeze(true));
      await until(pageA, () => state.freeze === true, null, 10000, 'A frozen');
      await sleep(800);
      const frozenA = await effects(pageA);
      check('a frozen hidden tab sends the still, and it is not the camera',
        frozenA.senders.length === 1 && frozenA.senders[0] === 'drawn',
        JSON.stringify(frozenA.senders));
      const shot = await sendersAreDrawn(pageA, 800);
      check('and the still is never the raw camera at any moment', shot.bad.length === 0, JSON.stringify(shot));
      await pageA.evaluate(() => window.e2eApp.setFreeze(false));
      await until(pageA, () => state.freeze === false, null, 10000, 'A unfrozen');
      await sleep(800);
      const thawed = await effects(pageA);
      check('un-freezing under a hidden effect sends the drawing, never the camera',
        thawed.senders.length === 1 && thawed.senders[0] === 'drawn',
        JSON.stringify(thawed.senders));
      const thawShot = await sendersAreDrawn(pageA, 800);
      check('and the thaw is never the raw camera at any moment', thawShot.bad.length === 0, JSON.stringify(thawShot));
    }

    // ---- a camera switch while an effect is on
    const cams = await pageA.evaluate(async () => {
      const list = await navigator.mediaDevices.enumerateDevices();
      return list.filter((d) => d.kind === 'videoinput').map((d) => d.deviceId);
    });
    const switchNow = await pageA.evaluate(async (ids) => {
      const now = state.camTrack && state.camTrack.getSettings ? state.camTrack.getSettings().deviceId : '';
      const other = ids.find((id) => id && id !== now);
      if (!other) return 'one camera';
      const got = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: other } } });
      const track = got.getVideoTracks()[0];
      if (!track) return 'no track';
      if (!window.e2eApp.switchCam) return 'no seam';
      await window.e2eApp.switchCam(track);
      return 'switched';
    }, cams).catch((e) => 'error ' + e);
    if (cams.length < 2 || switchNow !== 'switched') {
      skip('a camera switch under a hidden effect', 'no second camera: ' + switchNow + ' (' + cams.length + ' inputs)');
    } else {
      const poll = await sendersAreDrawn(pageA, 1200);
      check('a camera switch under an effect never puts the camera on the sender',
        poll.bad.length === 0, JSON.stringify(poll));
      await until(pageA, () => {
        const e = window.e2eApp.effects();
        return e.drawn && e.loop && e.senders.length === 1 && e.senders[0] === 'drawn';
      }, null, 15000, 'A draws from the new camera');
      const after = await effects(pageA);
      check('and the new pipeline sends the drawing again', after.senders[0] === 'drawn',
        JSON.stringify(after.senders));
    }

    // ---- back in front: still drawn, and painting again
    await setHidden(pageA, false);
    await until(pageA, () => {
      const e = window.e2eApp.effects();
      return e.drawn && e.loop && e.senders.length === 1 && e.senders[0] === 'drawn';
    }, null, 10000, 'A draws again');
    await sleep(1000);
    const backA = await effects(pageA);
    check('the return keeps the drawn track and swaps nothing',
      backA.senders[0] === 'drawn',
      'senders=' + JSON.stringify(backA.senders));
    check('the return paints again', backA.frame.n > hiddenA.frame.n,
      hiddenA.frame.n + ' -> ' + backA.frame.n);
    const micBack = await readMic(pageA);
    check('the return puts the microphone back',
      micBack.mic === true && micBack.gain === 1 && micBack.away === false && micBack.label === 'mic on',
      JSON.stringify(micBack));

    // ---- a peer joining while the effect is on: it must never see the camera
    // A fresh third guest joins the room while A still draws, and its first
    // sender is polled from the moment the pair exists: a camera-class track at
    // any tick of the join is the leak this case is about.
    await setHidden(pageA, true);
    const ctxC = await browser.newContext({ permissions: ['camera', 'microphone'] });
    const pageC = await ctxC.newPage();
    try {
      const joiner = joinPage(pageC, 'cy', room);
      const joinPoll = await (async () => {
        const bad = [];
        const end = Date.now() + 90000;
        let seen = 0;
        while (Date.now() < end) {
          const e = await effects(pageA);
          seen = Math.max(seen, e.senders.length);
          for (const s of e.senders) if (s === 'camera' || s === 'other') bad.push(s);
          if (bad.length) break;
          if (e.senders.length >= 2) break;
          await sleep(50);
        }
        return { bad, seen };
      })();
      await joiner;
      check('a peer joining mid-effect never sees a camera-class track on A\'s sender',
        joinPoll.bad.length === 0 && joinPoll.seen >= 2,
        JSON.stringify(joinPoll));
      // Both guests move onto the meeting area, so the picture really crosses to
      // the guest that arrived mid-effect, and it is the drawn one.
      await place(pageA, 100, 100);
      await place(pageB, 120, 100);
      await place(pageC, 110, 110);
      await routedInEarshot([pageA], 'A in earshot again');
      await until(pageA, () => {
        const e = window.e2eApp.effects();
        return e.senders.length === 2 && e.senders.every((s) => s === 'drawn');
      }, null, 30000, 'A sends the drawing to both peers');
      const lateA = await effects(pageA);
      check('the new peer gets the drawn track, never the camera',
        lateA.senders.length === 2 && lateA.senders.every((s) => s === 'drawn'),
        JSON.stringify(lateA.senders));
      const lateC = await until(pageC, () => {
        const t = [...document.querySelectorAll('.tile')].find((x) => x.dataset.local !== 'yes');
        const v = t ? t.querySelector('video') : null;
        return v && v.videoWidth > 0 ? { w: v.videoWidth, h: v.videoHeight } : null;
      }, null, 60000, 'C decodes A').catch((e) => ({ error: String(e) }));
      check('the new peer decodes a picture at the canvas size, not the camera size',
        lateC.w === sizeA.w && lateC.h === sizeA.h, JSON.stringify(lateC));
    } finally {
      await ctxC.close();
    }
    await setHidden(pageA, false);
  } catch (e) {
    console.log('FATAL ' + String(e));
    results.push({ name: 'fatal', ok: false, detail: String(e) });
  } finally {
    await browser.close();
  }

  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(failed.length === 0
    ? 'RESULT: PASS (' + results.length + ' checks)'
    : 'RESULT: FAIL (' + failed.length + ' of ' + results.length + ' checks)');
  if (failed.length) process.exitCode = 1;
})();

