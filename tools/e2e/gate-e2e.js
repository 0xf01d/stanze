/* Room gate test: the passphrase changed mid call, and two role assertions
 * (#68: M1 the admin root, M2 a squatted room id).
 *
 * The first half: a value typed in the lobby is only the first word. An admin
 * can set or change the room passphrase while the call runs, the new value goes
 * sealed over every pair, a page that was already inside keeps its keys, and the
 * menu says what the room holds without printing the value.
 *
 * The second half is the role's root, and it is stated in the shape main has:
 *
 *   M1  a second page joining a rooted room READS the room's role and holds no
 *       admin of its own. The room's root seeds step 0 alone; a guest adopts a
 *       step anchored on the identity the room id names (gate.ts joinsChain, and
 *       the chain walk in claimchain.ts), and adopting is not authoring: the
 *       guest's list is the room's list, and that list does not name it. So the
 *       check is both halves at once — the guest reaches the counter the root
 *       holds, and its own id is not in the list, its body carries no admin
 *       class, and the admin-gated passphrase change does land on it.
 *   M2  a page that squats a known room id seeds no step 0 while it sits there
 *       alone, and holds none when the page the id names arrives. The seed is
 *       refused twice by the same predicate — startAuthSeed's isRootOwner check
 *       and issueClaim's `n === 0` branch. What M2 may NOT assert any more is
 *       the third half it used to: the real room's claim does reach the
 *       squatter and is adopted there, because a claim is anchored on the room
 *       id and not on the page that receives it.
 *
 * Both read what the page exposes (the step counter and role list it holds, its
 * own id, its own body class) and never an internal. A role FAIL line names
 * which of M1/M2 broke and which gate.ts check to comment out to see it go red,
 * so the mutation the issue asks for is one edit away for a reviewer.
 *
 * The suite exits 1 on any failed check, and also when a role assertion it owns
 * never ran: a run that stopped early is a failure and not a quiet pass.
 *
 * env: PW (path to playwright-core), ROOMSBASE, OUTDIR (optional)
 */
'use strict';

const fs = require('fs');
const { chromium } = require(process.env.PW);
const { expectedMiss, expectedStatus } = require('./expected-404');

const BASE = (process.env.ROOMSBASE || 'http://127.0.0.1:8095').replace(/\/+$/, '');
const OUT = process.env.OUTDIR || '';
const EXPECTED_404 = ['/vosk/models', '/omni/models'];
const TIMEOUT = 45000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failed = 0;
let checks = 0;
// roleRan counts the assertions that belong to the issue, per tag. The floor at
// the end is exact: a run that stopped before the last M1 or M2 check is a
// failure, so a step that never got to the assertion can not read as a pass.
const roleRan = { M1: 0, M2: 0 };
const ROLE_FLOOR = { M1: 3, M2: 2 };

function check(name, ok, detail) {
  checks++;
  if (!ok) failed++;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// PINS is the mutation recipe, and it is exact on purpose: each line below is
// what has to change for the assertion to go red, checked by reading the code,
// because this box has no browser to run the mutant on. Line numbers are main's.
const PINS = {
  M1: "gate.ts joinsChain (the `if (!root || peer.fp !== root) return false;` line) AND the same anchor inside claimchain.ts claimWalk — with either one gone a claim the room id does not name is adopted, and the guest's list stops being the room's. Drop both to see the guest hold a list of its own; the counter half alone only moves if adoptClaim also stops writing state.auth.",
  M2: "issueClaim's `n === 0` root check (gate.ts:210) — with it gone the squatter signs its own step 0 for an id that names another identity — and startAuthSeed's isRootOwner (gate.ts:336), the earlier of the same two checks. Remove both to see the early assertion red.",
};

// roleCheck is check with the issue's own name on it: a broken assertion reads
// "FAIL  M1: ..." and the line under it says what to comment out. That is the
// one-line failure message the acceptance asks for.
function roleCheck(tag, name, ok, detail) {
  roleRan[tag]++;
  check(tag + ': ' + name, ok, detail);
  if (!ok) console.log('      BROKEN ' + tag + ': comment out ' + PINS[tag]);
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
    if (Date.now() > end) throw new Error('timeout: ' + label + ' last=' + JSON.stringify(last));
    await sleep(120);
  }
}

function attach(page, errors) {
  page.on('pageerror', (e) => errors.push('pageerror: ' + String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error' && !expectedMiss(m)) errors.push('console: ' + m.text());
  });
  page.on('response', (r) => {
    if (r.status() < 400) return;
    const path = new URL(r.url()).pathname;
    if (expectedStatus(r.status(), path)) return;
    errors.push('http ' + r.status() + ': ' + r.url());
  });
}

// openLobby opens a page on the join card and waits for the module and the
// long-term identity. The identity is what a rooted room id is made from
// (menu.ts suggestRoom), so a page that is about to open a room has to hold one
// before the click, or the room comes out unrooted and the role checks below
// would be measuring an unrooted room.
async function openLobby(context, room) {
  const page = await context.newPage();
  const errors = [];
  attach(page, errors);
  await page.goto(BASE + '/' + (room ? '#r=' + room : ''), { waitUntil: 'load', timeout: 60000 });
  await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test');
  await until(page, () => {
    const id = window.e2eApp.identity();
    return !!(id && id.fp);
  }, null, 45000, 'the long-term identity');
  return { page, errors };
}

// enter clicks through the join card of a page that is already on it. A page
// that ends up back in the lobby is loaded again and clicked once more: a
// refused passphrase leaves it there with a notice, and a room another page is
// still proving is a pair the click can lose.
async function enter(got, name, room, pass) {
  const { page } = got;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await page
        .goto(BASE + '/' + (room ? '#r=' + room : ''), { waitUntil: 'load', timeout: 60000 })
        .catch(() => {});
      await until(page, () => !!(window.e2eApp && window.e2eApp.state.wasmTest), null, 45000, 'wasm self test');
    }
    try {
      await page.fill('#name', name);
      if (room) await page.fill('#room', room);
      if (pass) {
        // The passphrase sits in the collapsed "advanced" block, so a test that
        // fills it has to open the block first: a hidden input cannot be filled.
        await page.evaluate(() => {
          const box = document.querySelector('details.advanced');
          if (box) box.open = true;
        });
        await page.fill('#pass', pass);
      }
      await page.click('#enter-btn', { timeout: 20000 });
      await until(page, () => window.e2eApp && window.e2eApp.state.self && !document.getElementById('stage').hidden,
        null, 25000, name + ' joined');
      return got;
    } catch (_err) {
      await sleep(500);
    }
  }
  throw new Error(name + ' could not join after retries');
}

async function joinPage(context, name, room, pass) {
  return enter(await openLobby(context, room), name, room, pass);
}

// roleOf reads what a page holds of the role: the step counter, the list, this
// page's own id, whether it is in the list, and whether its host menu is up.
// Every field comes off the page's public state or its body class.
const roleOf = () => ({
  n: window.e2eApp.state.auth.n,
  admins: window.e2eApp.state.auth.admins.slice(),
  listed: window.e2eApp.state.auth.admins.includes(window.e2eApp.state.self),
  self: window.e2eApp.state.self,
  admin: document.body.classList.contains('is-admin'),
});

// holdsNoStep is the one shape a page with no role has: no counter, no list, no
// host menu. A page that took a step of its own reads n >= 0 here.
const holdsNoStep = (one) => !!one && one.n === -1 && one.admins.length === 0 && one.admin === false;

(async () => {
  if (OUT) fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-features=RTCRtpScriptTransform',
    ],
  });
  const opts = { viewport: { width: 1280, height: 820 }, permissions: ['camera', 'microphone'] };
  const ctxA = await browser.newContext(opts);
  const ctxB = await browser.newContext(opts);
  // The squat is its own room and two identities: the page that takes the id
  // first, and the page whose fingerprint the id names, arriving after it.
  const ctxC = await browser.newContext(opts);
  const ctxD = await browser.newContext(opts);

  const run = Date.now().toString(36);
  let room = 'gate-' + run;

  let a = null;
  let b = null;
  let squat = null;
  let keep = null;
  try {
    // Alice opens the room, so her join must not name one: a page that names a
    // room only joins it, and the page that opened it is the root that can hand
    // out the first role. The room is read back from her page and bob joins it.
    a = await joinPage(ctxA, 'alice', '', 'one');
    room = await a.page.evaluate(() => window.e2eApp.state.room);
    b = await joinPage(ctxB, 'bob', room, 'one');

    // ---- M1: a second page in a rooted room reads the role and holds no admin
    //
    // Alice opened the room from an empty field, so the id it got carries her
    // identity fingerprint (gate.ts ROOTED, menu.ts suggestRoom) and her page
    // alone may seed step 0. Bob proves the same passphrase over the same pair
    // and asks who holds the role; a page that adopts a claim pushes it onto
    // every proved pair, so the answer reaches him.
    //
    // What main does with it is adopt: sealedOnClaim anchors a claim on the
    // identity the room id names (joinsChain, and the chain walk in
    // claimchain.ts), so a guest holds the room's step and every admin-gated
    // frame works there. What main does NOT do is let him author one: issueClaim
    // still asks isRootOwner for a seed, so the list bob reads is alice's list,
    // it does not name him, and his page carries no admin class.
    //
    // So M1 is asserted in both directions, and neither is a skipped check: the
    // guest reaches the counter alice holds (adoption, which a page that refused
    // every step could not do), and the guest is not in the list and is not an
    // admin (authorship, which is the security property the issue names).
    const aliceAuth = await until(a.page, () => {
      const st = window.e2eApp.state.auth;
      if (st.n < 0) return null;
      return {
        n: st.n,
        admins: st.admins.slice(),
        self: window.e2eApp.state.self,
        room: window.e2eApp.state.room,
        fp: (window.e2eApp.identity() || {}).fp || '',
      };
    }, null, 25000, 'alice holds a step').catch(() => null);
    check('the room alice opened is rooted in her own identity', !!aliceAuth && !!aliceAuth.fp, aliceAuth);
    check(
      'the room id carries the fingerprint of the page that made it',
      !!aliceAuth && !!aliceAuth.fp && String(aliceAuth.room).indexOf(String(aliceAuth.fp).toLowerCase()) === 0,
      aliceAuth && { room: aliceAuth.room, fp: aliceAuth.fp },
    );
    check(
      'the root seeds step 0 with itself first in the list',
      !!aliceAuth && aliceAuth.n === 0 && aliceAuth.admins[0] === aliceAuth.self,
      aliceAuth && { n: aliceAuth.n, admins: aliceAuth.admins, self: aliceAuth.self },
    );
    // The menu entry is what the rest of the suite drives, and it follows the
    // list, so it is waited for rather than sampled.
    await until(a.page, () => document.body.classList.contains('is-admin'), null, 20000, 'alice holds the role');

    // Bob's own pair has to prove the room before the claim can reach him, so
    // the wait is on his side and then a pause for the frame to land.
    const bobRoom = await b.page.evaluate(() => window.e2eApp.state.room);
    check('the second page joined the same rooted id', bobRoom === room, { bob: bobRoom, room });
    await until(b.page, () => {
      const ps = window.e2eApp.peers();
      return ps.length >= 1 && ps.every((p) => p.proven);
    }, null, 30000, 'bob proves the room').catch(() => null);
    // The claim is announced on the proof, so this waits for the counter rather
    // than sleeping past it: a guest page that adopts nothing would otherwise
    // read as a pass on the samples below.
    const bobSees = await until(b.page, (want) => {
      const st = window.e2eApp.state.auth;
      return st.n === want ? { n: st.n, admins: st.admins.slice() } : null;
    }, aliceAuth ? aliceAuth.n : -1, 30000, 'bob reaches the room step').catch(() => null);
    roleCheck(
      'M1',
      'a second page joining a rooted room reads the step the root seeded',
      !!bobSees && !!aliceAuth && bobSees.n === aliceAuth.n && bobSees.admins.join(',') === aliceAuth.admins.join(','),
      { got: bobSees, want: aliceAuth && { n: aliceAuth.n, admins: aliceAuth.admins } },
    );

    const bobOwn = await b.page.evaluate(roleOf);
    // The guest holds the room's list and is not on it. That is the whole of
    // authorship: a page that adopted a step naming itself, or that minted one,
    // reads as listed here, and this line goes red.
    roleCheck(
      'M1',
      'a second page reading the room step is not admin, and holds no list of its own',
      !!aliceAuth &&
        bobOwn.n === aliceAuth.n &&
        bobOwn.admins.join(',') === aliceAuth.admins.join(',') &&
        bobOwn.listed === false &&
        bobOwn.admin === false,
      bobOwn,
    );
    // The menu follows the list and nothing else, in both directions: a guest
    // the list does not name never gets the host entries, and the entries it is
    // not given are the admin-only ones.
    roleCheck(
      'M1',
      'a second page is not the admin, and its menu agrees with the list it holds',
      bobOwn.admin === false && bobOwn.admin === bobOwn.listed,
      bobOwn,
    );

    // Both sides start from the typed value, with no change yet.
    const start = await a.page.evaluate(() => window.e2eApp.state.gate);
    check('the first value is the one typed', start.v === 'one' && start.n === 0, start);

    const note = await a.page.evaluate(() => (document.getElementById('gate-note') || {}).textContent || '');
    check('the menu names the state, never the value', note.includes('set') && !note.includes('one'), note);

    // The admin changes it through the real menu and the real prompt.
    a.page.once('dialog', (d) => d.accept('two'));
    await a.page.click('#menu-settings-btn');
    await a.page.click('#gate-pick');

    const local = await until(a.page, () => {
      const g = window.e2eApp.state.gate;
      return g.n === 1 ? g : null;
    }, null, 15000, 'alice holds the new value');
    check('the admin holds the new value with the next counter', local.v === 'two' && local.n === 1, local);

    // The change is one sealed frame per pair, and a page applies one only from
    // a sender its own role list names (handshake.ts sealedOnGate). Bob holds the
    // room's list now, and that list names the root, so the new value must land
    // on his page: this is the direction main implements, and it is the one that
    // proves the guest's list is really the room's and not an empty one. The old
    // line here read "the new value does not land on a guest the role list does
    // not name", which pinned the opposite behaviour — a guest at n = -1 with no
    // list — and could only pass on a tree that refused every claim a guest was
    // delivered. It is replaced rather than kept red, and it is not softened: the
    // check below is what a guest whose list is empty or foreign fails.
    const bobTwo = await until(b.page, () => {
      const g = window.e2eApp.state.gate;
      return g.n === 1 ? g : null;
    }, null, 20000, 'the new value reaching bob').catch(() => null);
    check(
      'the new value lands on a guest whose list names the admin',
      !!bobTwo && bobTwo.v === 'two' && bobTwo.n === 1,
      { got: bobTwo, bob: await b.page.evaluate(() => window.e2eApp.state.gate) },
    );

    // The open pair is untouched: a chat line still crosses the room.
    const line = 'still here ' + run;
    await a.page.fill('#chat-text', line);
    await a.page.press('#chat-text', 'Enter');
    const got = await until(b.page, (want) => {
      return [...document.querySelectorAll('#chat-log li')].some((li) => li.textContent.includes(want));
    }, line, 15000, 'the old pair still carries chat');
    check('a pair that was open keeps working after the change', !!got, true);

    // By now the room has carried a chat line and several seconds have passed,
    // so a claim that was going to reach bob has had every chance. This sample
    // is the one a widened gate would have changed: it is the same reading as
    // M1's first two, taken late, and a page that let the guest into its own
    // list would be red here whatever happened early.
    const bobLate = await b.page.evaluate(roleOf);
    roleCheck(
      'M1',
      "the second page is still not an admin once the room has talked",
      !!aliceAuth && bobLate.n === aliceAuth.n && bobLate.listed === false && bobLate.admin === false,
      bobLate,
    );

    // ---- a frame the relay would refuse is refused here first
    // The relay carries 96 KiB of base64 per sealed frame. A page that spends a
    // sequence number on a larger one desyncs both counters for the rest of the
    // call, and the restart that follows reports a link that keeps failing
    // rather than a payload that is too large. So the page checks the sealed
    // length itself, before the frame reaches the socket.
    const big = await a.page.evaluate(() => window.e2eApp.sealedSize(200 * 1024));
    check('an over-large frame is refused on the sending page', big && big.refused === true, big);
    check(
      'a refused frame spends no sequence number',
      big && big.seqOut === big.seqBefore,
      big && { before: big.seqBefore, after: big.seqOut },
    );

    // Just under the bound still goes, and it does spend a number.
    const small = await a.page.evaluate(() => window.e2eApp.sealedSize(48 * 1024));
    check('a frame under the bound is sent', small && small.refused === false, small);
    check(
      'a sent frame spends exactly one sequence number',
      small && small.seqOut === small.seqBefore + 1,
      small && { before: small.seqBefore, after: small.seqOut },
    );

    const gaps = await a.page.evaluate(() => window.e2eApp.counters().seqGaps);
    check('no sequence gap was recorded', gaps === 0, gaps);

    // ---- M2: a squatted room id gives its squatter no step it signed
    //
    // A room id is the one thing about a call that is known before it starts,
    // and the relay makes a room for whoever arrives first (hub.go join), so a
    // page that takes a rooted id first sits in it alone. That is exactly the
    // state in which startAuthSeed's 1.2 s timer fires, so the seed is what is
    // under test: the id names the real room's fingerprint and the squatter
    // holds another identity, so startAuthSeed's isRootOwner check returns and
    // issueClaim's `n === 0` branch refuses again.
    //
    // What M2 does NOT assert is that the squatter refuses the real room's
    // claim when it arrives. It adopts it, and must: a claim is anchored on the
    // identity the room id names, not on the page that receives it, so a page
    // inside the id — squatter or not — reads the room's role and is named by
    // it only if the room says so. The squatter's own id is not in the list the
    // root seeded, so what the late sample pins is authorship: the squatter ends
    // the run holding the room's step and still not holding an admin of its own.
    keep = await openLobby(ctxD);
    const rootFp = String(
      await until(keep.page, () => {
        const id = window.e2eApp.identity();
        return id && id.fp ? id.fp : '';
      }, null, 45000, 'the identity the squatted id names'),
    ).toLowerCase();
    const squatRoom = rootFp + '-squat-' + run;
    // A rooted id is the whole premise of M2: if the fingerprint does not have
    // the five-groups-of-four shape ROOTED matches (gate.ts:77-78), the id comes
    // out unrooted and neither assertion below is about anything. Say so here,
    // once, instead of reporting a pass on an unrooted room.
    check(
      'the identity the squatted id names has the rooted shape gate.ts matches',
      /^[a-z2-7]{4}(-[a-z2-7]{4}){4}$/.test(rootFp),
      rootFp,
    );
    squat = await enter(await openLobby(ctxC), 'squat', squatRoom, '');

    const squatSelf = await squat.page.evaluate(() => {
      const id = window.e2eApp.identity() || {};
      return { fp: id.fp || '', self: window.e2eApp.state.self, room: window.e2eApp.state.room };
    });
    check(
      'the squatter sits in the id it took, and does not hold the identity that id names',
      squatSelf.room === squatRoom && !!squatSelf.fp && squatSelf.fp !== rootFp,
      squatSelf,
    );

    // The seed is a 1.2 s timer after the join, so one sample straight away
    // would read the page before the seed could have fired at all.
    await sleep(3200);
    const squatEarly = await squat.page.evaluate(roleOf);
    roleCheck('M2', 'a page alone in a room id it does not root seeds no step 0', holdsNoStep(squatEarly), squatEarly);

    keep = await enter(keep, 'root', squatRoom, '');
    const rootHolds = await until(
      keep.page,
      () => document.body.classList.contains('is-admin'),
      null,
      30000,
      'the page the id names holds step 0',
    ).catch(() => false);
    check('the page the id names holds step 0 in the room the squatter made', rootHolds === true, rootHolds);

    // The real room's claim is pushed to every proved pair, the squatter's
    // included, and it is adopted there: the anchor is the room id. What no
    // frame can do is put the squatter in the list, so the late sample reads
    // authorship and not silence.
    await sleep(2500);
    const squatLate = await squat.page.evaluate(roleOf);
    const rootSelf = await keep.page.evaluate(() => window.e2eApp.state.self);
    roleCheck(
      'M2',
      'the squatter reads the room step and holds no admin of its own',
      squatLate.n >= 0 && squatLate.admins.length > 0 && squatLate.listed === false && squatLate.admin === false,
      { squat: squatLate, root: rootSelf },
    );

    check('alice page had no uncaught error', a.errors.length === 0, a.errors);
    check('bob page had no uncaught error', b.errors.length === 0, b.errors);
    check('squatter page had no uncaught error', squat.errors.length === 0, squat.errors);
    check('the real room page had no uncaught error', keep.errors.length === 0, keep.errors);
  } catch (err) {
    check('gate run completed', false, String(err));
    if (a) check('alice page had no uncaught error', a.errors.length === 0, a.errors);
    if (b) check('bob page had no uncaught error', b.errors.length === 0, b.errors);
    if (squat) check('squatter page had no uncaught error', squat.errors.length === 0, squat.errors);
    if (keep) check('the real room page had no uncaught error', keep.errors.length === 0, keep.errors);
  } finally {
    if (OUT && a) await a.page.screenshot({ path: OUT + '/gate-a.png' }).catch(() => {});
    if (OUT && b) await b.page.screenshot({ path: OUT + '/gate-b.png' }).catch(() => {});
    if (OUT && squat) await squat.page.screenshot({ path: OUT + '/gate-squat.png' }).catch(() => {});
    if (OUT && keep) await keep.page.screenshot({ path: OUT + '/gate-root.png' }).catch(() => {});
    await ctxA.close().catch(() => {});
    await ctxB.close().catch(() => {});
    await ctxC.close().catch(() => {});
    await ctxD.close().catch(() => {});
    await browser.close().catch(() => {});
  }

  // A run that stopped before the role assertions is a failure, not a short
  // pass: the whole point of this suite is M1 and M2, and a suite that reached
  // neither has proved nothing however green its few lines are.
  for (const tag of Object.keys(ROLE_FLOOR)) {
    if (roleRan[tag] < ROLE_FLOOR[tag]) {
      check('the ' + tag + ' assertions ran', false, { ran: roleRan[tag], want: ROLE_FLOOR[tag] });
    }
  }
  console.log('SUMMARY ' + JSON.stringify({ checks, failed, role: roleRan }));
  if (failed) process.exitCode = 1;
})();
