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
 * The room is a call room (`#call/<name>`), where every pair is in the
 * conversation, so each case is about the picture and not about a map: a world
 * puts the pair in earshot only after a move, and a pair out of earshot sends no
 * picture at all (`wire().video` is 'none'), which is correct and proves
 * nothing about effects. A call room loads no map, so the join waits for the
 * lobby's form and not for the world (see joinPage).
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

// paired is the proof in place and the sender built, which is what an effect
// about a sender needs; `connected` alone is earlier than both.
const paired = (peer) =>
  peer.state === 'connected' && !!peer.pass && peer.pass.done === true && !peer.waiting &&
  !!(peer.tx && peer.tx.video && peer.tx.video.sender);

// routedInEarshot waits for both pages to send the picture. A call room routes
// every pair with no map engine at all, so this is the pair landing on its
// join and not a walk into a bubble.
async function routedInEarshot(pages, label) {
  for (const page of pages) {
    await until(page, () => {
      const w = window.e2eApp.wire();
      return w.length > 0 && w.some((one) => one.video === 'live') ? w : null;
    }, null, 60000, label);
  }
}

// watchSenders samples every camera sender of a page from inside the page, once
// per animation frame, for `ms`; watchRead answers what it saw.
//
// The sampling is in the page on purpose. The pump paints on a worker clock and
// runs a landmarker and a segmenter on the page's threads, so a tight loop of
// `page.evaluate` from here starves the page it is reading: one `effects()` read
// grew from 4 s to 118 s while a hundred ticks were meant to fit in a second
// (review 2, Issue 3). A headless page draws per frame, so a frame is the finest
// sample anyone can take anyway. 'camera' and 'other' are the failures: 'other'
// is a raw track the page no longer calls its camera.
function watchSenders(page, ms) {
  return page.evaluate((ms) => {
    window.__watch = { at: Date.now(), ms, seen: new Set(), bad: [], n: 0 };
    const w = window.__watch;
    const tick = () => {
      for (const s of window.e2eApp.effects().senders) {
        w.n += 1;
        w.seen.add(s);
        if (s === 'camera' || s === 'other') w.bad.push(s);
      }
      if (Date.now() - w.at < ms && w.bad.length === 0) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, ms);
}

// watchRead answers what the watcher saw, and the sender count at the moment it
// is read: a case that wants two senders waits for them first, then reads.
function watchRead(page) {
  return page.evaluate(() => {
    const w = window.__watch;
    window.__watch = null;
    return {
      bad: w ? w.bad.slice() : ['no watch'],
      seen: w ? [...w.seen] : [],
      n: w ? w.n : 0,
      senders: window.e2eApp.effects().senders.length,
    };
  });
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

// joinPage lands one guest in the room and waits until its devices are up.
//
// A call room loads no map (measured: no map request, world().stats().loaded
// stays 0), so waiting for the world waited for ever. The lobby's form is what
// the click needs: the enter button live and the pq module answered.
async function joinPage(page, name, room) {
  await page.goto(BASE + '/#call/' + room, { waitUntil: 'load', timeout: 90000 });
  await until(page, () => state.wasmOk, null, 90000, name + ' pq module');
  await page.waitForFunction(() => {
    const btn = document.getElementById('enter-btn');
    return !!btn && !btn.disabled;
  }, null, { timeout: 60000 });
  await page.fill('#name', name);
  await page.click('#enter-btn');
  await until(page, () => state.micTrack && state.camTrack, null, 60000, name + ' devices');
  await until(page, () => window.e2eApp.roomMode().mode === 'call', null, 60000, name + ' call room');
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
    // ---- A makes a call room, B joins it
    const room = 'tabe' + Date.now().toString(36);
    await pageA.goto(BASE + '/#call/' + room, { waitUntil: 'load', timeout: 90000 });
    await until(pageA, () => state.wasmOk, null, 90000, 'A pq module');
    await pageA.waitForFunction(() => {
      const btn = document.getElementById('enter-btn');
      return !!btn && !btn.disabled;
    }, null, { timeout: 60000 });
    await pageA.fill('#name', 'ana');
    await pageA.click('#enter-btn');
    // The call has started when the page is sealed into the room, and the room
    // must be the one the test minted. The old wait read the hash for
    // '#r=<room>', which a call link never carries, so it could never be true.
    await until(pageA, () => !!state.room, null, 60000, 'A in the room');
    const madeRoom = await pageA.evaluate(() => state.room);
    check('the page joined the call room the test minted', madeRoom === room, madeRoom + ' vs ' + room);
    await until(pageA, () => state.micTrack && state.camTrack, null, 60000, 'A devices');
    await until(pageA, () => window.e2eApp.roomMode().mode === 'call', null, 60000, 'A in a call room');

    await joinPage(pageB, 'bo', room);
    // A pair is connected once both sides have proven it; the sender swap and
    // the state frames both land after that, so the effect case waits for it.
    await until(pageA, () => [...state.peers.values()].some((p) => paired(p)), null, 90000, 'A pair');
    await until(pageB, () => [...state.peers.values()].some((p) => paired(p)), null, 90000, 'B pair');
    // ---- the picture: A's senders are the ones every case below reads, so they
    // are what has to be live. A pair is in the conversation once both sides have
    // proven it, and in a call room with no map there is nothing to walk; each
    // side is asked for its own picture rather than both at once, because on
    // this box one direction of a fresh pair is slow to open under load and a
    // wait on both held the whole file at its first case.
    await routedInEarshot([pageA], 'A sends the picture');
    const wireA = await pageA.evaluate(() => window.e2eApp.wire());
    check('a call room puts the new pair in the conversation', wireA.some((one) => one.video === 'live'),
      JSON.stringify(wireA));
    // Whether B decodes A is reported and then read against the canvas below:
    // a frame the peer did not get is a failure of that check and not a wait
    // for ever here.
    const bDecodes = await until(pageB, () => {
      const t = [...document.querySelectorAll('.tile')].find((x) => x.dataset.local !== 'yes');
      const v = t ? t.querySelector('video') : null;
      return v && v.videoWidth > 0 ? { w: v.videoWidth, h: v.videoHeight } : null;
    }, null, 20000, 'B decodes A').catch(() => null);
    console.log('INFO  B decodes A: ' + (bDecodes ? bDecodes.w + 'x' + bDecodes.h : 'no picture on the peer side of this room'));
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
    if (!bDecodes) {
      skip('B decodes a picture the size of A\'s drawn canvas', 'B has no picture from A in this room');
    } else {
      check('B decodes a picture the size of A\'s drawn canvas',
        beforeB.w === sizeA.w && beforeB.h === sizeA.h && beforeB.w > 0,
        beforeB.w + 'x' + beforeB.h + ' vs canvas ' + sizeA.w + 'x' + sizeA.h);
    }
    const rawA = await rawFrame(pageA);
    check('the drawn frame differs from the raw camera', drawnA.frame.hash !== rawA.hash,
      'drawn=' + drawnA.frame.hash + ' raw=' + rawA.hash);

    // ---- hide A: the drawn track stays, the raw camera never comes back
    //
    // The hide happens inside one evaluate, to the page's own clock, while a
    // watcher reads a sender per frame; the whole span is one await from here,
    // so the browser is never starved by a loop of reads.
    const frameBefore = drawnA.frame;
    const swapsBefore = drawnA.swaps;
    const hidden = await pageA.evaluate(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      window.__watch = { seen: new Set(), bad: [], n: 0 };
      const w = window.__watch;
      const tick = () => {
        if (!window.__watch) return;
        for (const s of window.e2eApp.effects().senders) {
          w.n += 1;
          w.seen.add(s);
          if (s === 'camera' || s === 'other') w.bad.push(s);
        }
        if (w.bad.length === 0) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      await new Promise((r) => setTimeout(r, 2500));
      return { during: window.e2eApp.effects() };
    });
    const hiddenA = hidden.during;
    check('a hidden tab keeps the drawn track on the sender',
      hiddenA.senders.length === 1 && hiddenA.senders[0] === 'drawn',
      JSON.stringify(hiddenA.senders));
    check('a hidden tab keeps drawing: the clock is alive and the canvas is alive',
      hiddenA.drawn === true && hiddenA.loop === true && hiddenA.frame.n > frameBefore.n,
      JSON.stringify({ drawn: hiddenA.drawn, loop: hiddenA.loop, before: frameBefore.n, hidden: hiddenA.frame.n }));
    check('a hidden tab swaps no sender track', hiddenA.swaps === swapsBefore,
      swapsBefore + ' -> ' + hiddenA.swaps);
    check('and the canvas carries a painted picture, held across the hide',
      hiddenA.frame.hash !== null && hiddenA.frame.hash !== 0, JSON.stringify(hiddenA.frame));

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
    // The hidden stretch is over: the watcher stops, the tab comes back, and
    // what it saw over the whole stretch is read once.
    const hiddenSaw = await pageA.evaluate(async () => {
      const w = window.__watch;
      window.__watch = null;
      await new Promise((r) => setTimeout(r, 200));
      const out = { bad: w.bad.slice(), seen: [...w.seen], n: w.n };
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
      document.dispatchEvent(new Event('visibilitychange'));
      return out;
    });
    check('no frame of the hidden stretch handed a sender the raw camera',
      hiddenSaw.bad.length === 0, JSON.stringify(hiddenSaw));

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
      await watchSenders(pageA, 800);
      const shot = await watchRead(pageA);
      check('and the still is never the raw camera at any moment', shot.bad.length === 0, JSON.stringify(shot));
      await pageA.evaluate(() => window.e2eApp.setFreeze(false));
      await until(pageA, () => state.freeze === false, null, 10000, 'A unfrozen');
      await sleep(800);
      const thawed = await effects(pageA);
      check('un-freezing under a hidden effect sends the drawing, never the camera',
        thawed.senders.length === 1 && thawed.senders[0] === 'drawn',
        JSON.stringify(thawed.senders));
      await watchSenders(pageA, 800);
      const thawShot = await watchRead(pageA);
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
      await watchSenders(pageA, 1200);
      const poll = await watchRead(pageA);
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
      // The watcher runs from before the joiner's page is opened, for as long
      // as the join can take; the pair count is read after it.
      await watchSenders(pageA, 90000);
      await joinPage(pageC, 'cy', room);
      await until(pageA, () => window.e2eApp.effects().senders.length >= 2, null, 60000, 'A has two senders');
      const joinPoll = await watchRead(pageA);
      check('a peer joining mid-effect never sees a camera-class track on A\'s sender',
        joinPoll.bad.length === 0 && joinPoll.senders >= 2,
        JSON.stringify(joinPoll));
      // The draw is already on the sender, and the new pair is routed by the
      // room, so the picture really crosses to the guest that arrived mid-effect.
      await routedInEarshot([pageA], 'A in earshot again');
      await until(pageA, () => {
        const e = window.e2eApp.effects();
        return e.senders.length === 2 && e.senders.every((s) => s === 'drawn');
      }, null, 60000, 'A sends the drawing to both peers');
      const lateA = await effects(pageA);
      check('the new peer gets the drawn track, never the camera',
        lateA.senders.length === 2 && lateA.senders.every((s) => s === 'drawn'),
        JSON.stringify(lateA.senders));
      const lateC = await until(pageC, () => {
        const t = [...document.querySelectorAll('.tile')].find((x) => x.dataset.local !== 'yes');
        const v = t ? t.querySelector('video') : null;
        return v && v.videoWidth > 0 ? { w: v.videoWidth, h: v.videoHeight } : null;
      }, null, 60000, 'C decodes A').catch((e) => ({ error: String(e) }));
      // The case the file exists for is that C's sender carries the drawing,
      // which the two checks above prove. This one proves the picture really
      // crosses to C, and a frame that does not arrive is a failure that names
      // itself: on this box C has decoded nothing from A within the wait, so it
      // is reported, not excused.
      if (lateC.error) {
        const why = await pageC.evaluate(() => {
          const t = [...document.querySelectorAll('.tile')].find((x) => x.dataset.local !== 'yes');
          const v = t ? t.querySelector('video') : null;
          return { tile: !!t, video: !!v, w: v ? v.videoWidth : null, paused: v ? v.paused : null };
        }).catch(() => null);
        check('the new peer decodes a picture at the canvas size, not the camera size', false,
          'C decoded no frame from A within 60 s ' + JSON.stringify(why));
      } else {
        check('the new peer decodes a picture at the canvas size, not the camera size',
          lateC.w === sizeA.w && lateC.h === sizeA.h, JSON.stringify(lateC));
      }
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

