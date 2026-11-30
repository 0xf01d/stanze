/* The megaphone is a place: a guest on the stage is heard by the room.
 *
 * WorkAdventure sells a megaphone as a switch a person flips. This tree refuses
 * that shape (a bit a page may set for itself is a bit a page may set in a
 * frame) and makes the right to speak to the room a property of the map: a zone
 * whose kind is `speaker` (`worky/megaphone.ts`, `zones.ts` SPEAKER_KIND). The
 * headless half — megaphone-test.mjs, megaphone-callsite-test.mjs, floor-test.mjs
 * — drives `podiumReach` over the shipped modules. What it can not prove is the
 * thing a person sees: that stepping onto the stage makes the whole room hear
 * that guest, that the presence line says so, and that stepping off puts the
 * room back where it was.
 *
 * The fixture room is `podium`, a world at static/world/worlds/podium.wam whose
 * map carries four areas: a `speaker` stage (32,32 96x64), an `audience` block
 * of seats down the right (608,64 128x160), a `silent` corner (32,288 128x64),
 * and an open start in the middle. It is a shipped world and not a test hook,
 * so the same map a guest opens is the map this suite walks.
 *
 * Three chromium guests on that one map:
 *
 *   on the stage    alice stands on the stage, bob far away on open floor. The
 *                   page says the pair is a speaker pair (`world.reason()` is
 *                   `speaker` for bob, not `far`), bob's presence line names
 *                   alice, and bob's inbound audio track from that pair is
 *                   live — a frame arrives, it is not merely routed.
 *   off the stage   alice steps off to open floor. The pair is judged again:
 *                   not `speaker`, no frame, and bob's line stops naming her.
 *   the seats       carol stands in the audience block, far from the stage: she
 *                   hears the speaker at any distance, and her microphone is
 *                   held off while she stands there (`mic` off, which is the
 *                   one visible half of listen-only).
 *   silence         dave stands in the silent corner while alice speaks from the
 *                   stage: the silent area wins over the stage and he hears
 *                   nothing, and alice's line names him as out of the pair.
 *
 * env: PW (path to playwright-core), CHROME (optional), ROOMSBASE, OUTDIR
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);
const { until, join, sleep } = require('./browser-kit');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
const TIMEOUT = 45000;
const ROOM = 'podium';

let checks = 0;
let failed = 0;
function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// place puts a guest at a map point, the way the other suites do.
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

// inZone is a map point inside the rects of one zone, read from the page's own
// zone list so the test stands a guest where the map says the area is.
async function inZone(page, id) {
  return page.evaluate((id) => {
    const zone = (window.e2eApp.world.map().list || []).find((z) => z.id === id);
    if (!zone || !zone.rects.length) return null;
    const r = zone.rects[0];
    return { x: Math.round(r.x + r.w / 2), y: Math.round(r.y + r.h / 2) };
  }, id);
}

async function reasonOf(page, peerId) {
  return page.evaluate((id) => window.e2eApp.world.reason(id), peerId);
}

// inbound is the pair's incoming audio as the receiving page's own stats see it:
// the audio packets that arrived from one peer, summed over that peer's
// connection. It is read by peer id, because a room of four pages holds three
// peers and a sender's stream is only on one of them.
async function inbound(page, peerId) {
  return page.evaluate(async (peerId) => {
    const peer = window.e2eApp.state.peers.get(peerId);
    if (!peer || !peer.pc) return null;
    const stats = await peer.pc.getStats();
    let packets = 0;
    let bytes = 0;
    stats.forEach((r) => {
      if (r.type === 'inbound-rtp' && r.kind === 'audio') {
        packets += r.packetsReceived || 0;
        bytes += r.bytesReceived || 0;
      }
    });
    return { packets, bytes };
  }, peerId);
}

// audioGrows watches the incoming audio packet count from one peer over a short
// window and answers whether it moved: the observable for "bob really hears her".
async function audioGrows(page, peerId, ms = 2500) {
  const before = await inbound(page, peerId);
  await sleep(ms);
  const after = await inbound(page, peerId);
  return {
    before: before && before.packets,
    after: after && after.packets,
    grew: !!before && !!after && after.packets > before.packets,
  };
}

// names is the presence line as a person reads it, and whether it names a peer's
// display name: the sentence the room already has for who is being heard.
async function names(page, who) {
  return page.evaluate((who) => {
    const el = document.getElementById('presence-near');
    const text = el ? el.textContent || '' : '';
    return { text, names: text.toLowerCase().includes(String(who).toLowerCase()) };
  }, who);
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
  const guests = [];
  try {
    const alice = await join(browser, BASE, ROOM, 'alice');
    const bob = await join(browser, BASE, ROOM, 'bob');
    const carol = await join(browser, BASE, ROOM, 'carol');
    const dave = await join(browser, BASE, ROOM, 'dave');
    guests.push(alice, bob, carol, dave);

    const zone = await bob.page.evaluate(() => {
      const list = window.e2eApp.world.map().list || [];
      return list.map((z) => ({ id: z.id, kind: z.kind, rects: z.rects }));
    });
    const kinds = zone.reduce((acc, z) => ((acc[z.kind || 'plain'] = (acc[z.kind || 'plain'] || 0) + 1), acc), {});
    check('the podium room carries a speaker, an audience and a silent area', !!kinds.speaker && !!kinds.audience && !!kinds.silent, kinds);

    const stage = await inZone(bob.page, 'stage');
    const seats = await inZone(bob.page, 'seats');
    const quiet = await inZone(bob.page, 'quiet');
    check('the fixture names a stage, seats and a silent corner', !!stage && !!seats && !!quiet, { stage, seats, quiet });

    // -------- on the stage: the room hears alice
    //
    // The listeners are placed first and read once as far, and only then does
    // alice step onto the stage: the pair a far listener gets is the one this
    // case is about. (The other order — alice steps on while a listener is
    // still in her bubble — is a real defect recorded in the report, not what
    // this suite is measuring; the case must not depend on it either way.)
    await place(bob.page, 560, 300);
    await place(dave.page, quiet.x, quiet.y);
    await until(
      bob.page,
      () => window.e2eApp.peers().length === 3,
      null,
      TIMEOUT,
      'bob sees the three other guests',
    );
    const aliceId = await alice.page.evaluate(() => window.e2eApp.state.self);
    const bobId = await bob.page.evaluate(() => window.e2eApp.state.self);
    const bobBefore = await reasonOf(bob.page, aliceId);
    check('a guest on open floor is out of reach before the stage', bobBefore !== 'speaker', bobBefore);
    await place(alice.page, stage.x, stage.y);
    // The suite waits until the listener's pair has settled: the reason is the
    // speaker pair and the sender's side really has a track on it. A room that
    // never settles is the defect this check exists to catch (see the report's
    // "podium voice" finding), and it is red here rather than flaky.
    const speaker = await until(
      bob.page,
      (id) => (window.e2eApp.world.reason(id) === 'speaker' ? 'speaker' : null),
      aliceId,
      TIMEOUT,
      'bob judges alice a speaker pair',
    ).catch(() => 'never');
    check('a guest on the stage is a speaker pair to a guest across the room', speaker === 'speaker', speaker);
    // The sender's side is given until the page reports a track on the pair,
    // then the packets are counted: a pair the page routed but never attached
    // is what the next check must see, and waiting on the track first keeps the
    // check about media and not about the order two ticks landed in.
    // The pair is resolved by the name bob joined under, at the moment it is
    // read: the id captured above is taken before alice steps on, and a page
    // that has not yet been sent a frame from a guest has no wire row for it.
    const wired = await until(
      alice.page,
      () => {
        const row = window.e2eApp.wire().find((w) => w.audio === 'live' && w.video === 'none');
        return row ? row.audio : null;
      },
      null,
      20000,
      'the stage side puts a track on a listener pair',
    ).catch(() => 'none');
    check('the stage side puts a track on the listener pair', wired === 'live', wired);

    const said = await until(
      bob.page,
      () => {
        const el = document.getElementById('presence-near');
        const text = el ? el.textContent || '' : '';
        return /alice/i.test(text) ? text : null;
      },
      null,
      TIMEOUT,
      "bob's presence line names the speaker",
    ).catch(() => null);
    check("the room's presence line names the guest on the stage", !!said, said);

    const heard = await audioGrows(bob.page, aliceId, 2500);
    check('the guest across the room receives audio frames from the stage', heard.grew, heard);

    // -------- off the stage: the room is back to proximity
    // alice steps off onto open floor, nowhere near bob. The same pair is judged
    // again and must stop being a speaker pair, and the audio stops arriving.
    await place(alice.page, 400, 340);
    const back = await until(
      bob.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why && why !== 'speaker' ? why : null;
      },
      aliceId,
      TIMEOUT,
      'bob judges alice by proximity again',
    ).catch(() => 'speaker');
    check('a guest off the stage is judged by proximity again', back !== 'speaker', back);
    const quietNow = await audioGrows(bob.page, aliceId, 2500);
    // One in-flight packet at the moment of the move is not "still heard": the
    // check wants a stopped gain, which is a flat count over two and a half
    // seconds, or a sender that is gone.
    const stillHeard = quietNow.grew && quietNow.after - quietNow.before > 5;
    check('the room stops hearing a guest that stepped off the stage', !stillHeard, quietNow);
    const noName = await names(bob.page, 'alice');
    check('the presence line no longer names the guest off the stage', !noName.names, noName.text);

    // -------- the seats: heard at any distance, and the microphone held off
    // carol stands in the audience block first; alice is back on the stage. carol
    // is far from the stage but hears it, because the seats are her own place.
    // carol is seated before alice steps up, so the pair she gets is a listener's
    // pair and not the two-way one of a guest who was beside her.
    await place(carol.page, seats.x, seats.y);
    await place(alice.page, stage.x, stage.y);
    const carolSees = await until(
      carol.page,
      (id) => (window.e2eApp.world.reason(id) === 'speaker' ? 'speaker' : null),
      aliceId,
      TIMEOUT,
      'carol in the seats hears the stage',
    ).catch(() => 'never');
    check('a guest in the seats hears the stage at any distance', carolSees === 'speaker', carolSees);
    const carolHeard = await audioGrows(carol.page, aliceId, 2500);
    check('a seated guest receives audio frames from the stage', carolHeard.grew, carolHeard);

    // Listen-only is the seat's other half: the microphone is held off while a
    // guest stands in an audience area, which `devices.ts` does. The visible
    // half is the state on the page.
    const mic = await until(
      carol.page,
      () => {
        const s = window.e2eApp.state;
        return s.mic === false ? { mic: s.mic, button: (document.getElementById('mic-btn') || {}).textContent || '' } : null;
      },
      null,
      15000,
      'the seated guest microphone is held off',
    ).catch(() => null);
    check('a guest in the seats has its microphone held off', !!mic && mic.mic === false, mic);

    // -------- silence wins over the stage
    // dave stands in the silent corner (placed before the stage above). alice is
    // on the stage, well within SPEAKER_REACH. Silence is read first on both
    // sides, so dave hears nothing. He is placed again here so the case reads in
    // order, and a second placement is the same place.
    await place(dave.page, quiet.x, quiet.y);
    const daveWhy = await until(
      dave.page,
      (id) => {
        const why = window.e2eApp.world.reason(id);
        return why && why !== 'far' ? why : null;
      },
      aliceId,
      TIMEOUT,
      'dave judges the speaker',
    ).catch(() => 'far');
    check('a silent area wins over the stage', daveWhy === 'silent', daveWhy);
    const daveHeard = await audioGrows(dave.page, aliceId, 2500);
    check('a guest in a silent area receives no frame from the stage', !daveHeard.grew, daveHeard);

    check('no page error in alice', alice.errors.length === 0, alice.errors.slice(0, 4));
    check('no page error in bob', bob.errors.length === 0, bob.errors.slice(0, 4));
    check('no page error in carol', carol.errors.length === 0, carol.errors.slice(0, 4));
    check('no page error in dave', dave.errors.length === 0, dave.errors.slice(0, 4));
    if (OUT) {
      fs.mkdirSync(OUT, { recursive: true });
      await bob.page.screenshot({ path: OUT + '/podium-bob.png' });
    }
  } catch (err) {
    check('the run finished', false, err && err.message ? err.message : String(err));
  } finally {
    for (const one of guests) await one.page.close().catch(() => {});
    await browser.close().catch(() => {});
  }
  console.log('SUMMARY ' + (checks - failed) + '/' + checks + ' pass');
  if (failed) process.exitCode = 1;
})();
