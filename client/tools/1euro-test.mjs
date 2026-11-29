/* The drawn walk of a remote avatar: the 1 euro filter, measured on a fake frame
 * series instead of in a browser.
 *
 * `positions.ts` carries the filter (Casiez, Roussel, Vogel: "1e Filter", CHI
 * 2012) and steps it from `posAt` on the draw's own clock. What was never
 * written down is what it does to a guest walking at a known speed: a filter
 * that trails too far reads as a lagging ghost, one that over-corrects after a
 * stall jumps and snaps back, and one that keeps stepping after the sender
 * stopped creeps a pixel a frame for the rest of the evening. None of those is
 * visible in a browser without a stopwatch on another page, so the frames are
 * made here instead: a synthetic sender at the 30 Hz cadence, the real
 * `posOnMessage`, and the real `posAt` on a clock this file owns.
 *
 * The rules this test pins, one block each:
 *
 *   the walk      a constant speed at a 66 ms cadence draws a path that only
 *                 ever moves forward, in steps of a sane fraction of the true
 *                 step, and the distance it trails behind stops growing.
 *   the stall     a 200 ms gap in the frames (a stalled sender, a starved pair)
 *                 is closed without a drawn jump larger than the distance the
 *                 sender actually covered in that time: the drawing converges
 *                 on the last place it was told and never extrapolates past it,
 *                 and once the frames return it does not overshoot and snap back.
 *   the stop      a guest that stops is drawn on its true place at once and stays
 *                 there: no creep, however long the heartbeat goes on.
 *   the teleport  a forgotten pair drawn again somewhere else is drawn at the
 *                 new place on its first frame, never slid across the map from
 *                 where the last session left it.
 *   the one frame `remotePoints` keeps handing out the frame as the sender sent
 *                 it, unfiltered, so two pages judge a pairing on the same
 *                 numbers and neither can be a step ahead of the other.
 *
 * The module is bundled alone with the sealed module stubbed: the subject is the
 * filter, not the ciphertext around it, and a stub keeps the frame series the
 * only input. Both are bundled by esbuild, the client's own bundler.
 *
 *   node client/tools/1euro-test.mjs
 */
'use strict';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const srcDir = process.env.PAIR_SRC ? process.env.PAIR_SRC : join(here, '..', 'src');
const src = join(srcDir, 'positions.ts');

// The entry is a file of this test's own so the page's shared state is bundled
// beside the module under test: the leave path builds its outbound key from the
// page's own id, so a check of that path has to be able to seed one.
const entryDir = mkdtempSync(join(tmpdir(), 'stanze-1euro-entry-'));
const entryFile = join(entryDir, 'entry.ts');
writeFileSync(
  entryFile,
  `export * as positions from ${JSON.stringify(src)};\n` +
    `export { state } from ${JSON.stringify(join(srcDir, 'state.ts'))};\n`,
);

// The sealed module answers plaintext instead of ciphertext, so a frame can be
// handed in as the object it is. Three stubs, because the three jobs are three
// modules: the cipher (`sealed`), the wasm bridge with its base64 (`pqbridge`),
// and the pair rules (`pair`). `pqCall` keeps the shape the real one has: the
// module is asked for a JSON answer and a fault is null, not a throw.
const SEALED_STUB = `
export const fileAAD = () => new Uint8Array(0);
export const fileHead = () => '';
export const aadOf = () => new Uint8Array(0);
export const sendKeyB64 = () => '';
export const sealBatch = (entries: any[]) => entries.map(() => 'sealed');
export const sealBatchShared = (entries: any[]) => entries.map(() => 'sealed');
`;

// The bridge in the real tree reads document.currentScript for the build query,
// which a bare module graph in node does not have; the stub answers a fixed one.
const BRIDGE_STUB = `
export const BUILD_Q = '?v=1';
export const sealUtf8 = new TextEncoder();
export const b64e = (bytes: any) => Buffer.from(bytes).toString('base64');
export const b64d = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));
export const pqModule = () => (globalThis as any).stanzePQ;
export function pqCall(fn: any, input: any) {
  try {
    return JSON.parse(fn(JSON.stringify(input)));
  } catch {
    return null;
  }
}
`;

// The pair rule the real module owns, kept identical: the stub answers for the
// cipher, not for who may be sealed to, and the frame paths in positions.ts ask
// this of every burst and every arrival (the position channel does not pass the
// dispatcher's waiting-room guard).
const PAIR_STUB = `
export const reachable = (peer: any) => !!peer && !!peer.keys && !peer.waiting;
`;

const { build } = await import('esbuild');
const out = await build({
  entryPoints: [entryFile],
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  logLevel: 'silent',
  plugins: [
    {
      name: 'sealed-as-plaintext',
      setup(b) {
        const stubs = [
          [/^\.\/sealed\.js$/, 'sealed', SEALED_STUB],
          [/^\.\/pqbridge\.js$/, 'pqbridge', BRIDGE_STUB],
          [/^\.\/pair\.js$/, 'pair', PAIR_STUB],
        ];
        for (const [filter, path] of stubs) {
          b.onResolve({ filter }, () => ({ path, namespace: 'stub' }));
          b.onLoad({ filter: /^$/, namespace: 'stub' }, () => ({}));
        }
        b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => {
          const hit = stubs.find(([, path]) => path === args.path);
          return { contents: hit ? hit[2] : '', loader: 'ts' };
        });
      },
    },
  ],
});
// A file on disk, not a data URL: a failing assert then shows a line of this
// tree, not a kilobyte of base64.
const dir = mkdtempSync(join(tmpdir(), 'stanze-1euro-'));
const file = join(dir, 'positions.mjs');
writeFileSync(file, out.outputFiles[0].text);

const bundle = await import(pathToFileURL(file).href);
const positions = bundle.positions;
const {
  posAt,
  posForget,
  posOnMessage,
  posReset,
  posSend,
  posSeqCounts,
  remoteMoving,
  remotePoints,
} = positions;
// The page's own id: the leave path builds its outbound key from it, and the
// module is loaded the way the page loads it, so the state is the one it reads.
bundle.state.self = '111111111111';
bundle.state.room = '1euro';

const PEER = '222222222222';
// The cadence a walking guest sends at, and the speed the filter's constants
// are tuned for: at this map's scale a guest walks at about 200 px a second.
const CADENCE = 66;
const SPEED = 200;
const TRUE_STEP = (SPEED * CADENCE) / 1000;

// The clock is this file's: `posAt` takes the time it draws at, so a frame
// series can be seconds long and cost no seconds. The arrival clock
// `posOnMessage` reads is the page's own and only measures stillness.
const T0 = 1_000_000;
const Y = 200;

// walkAt is the true place of the sender `ms` after it started walking: a
// constant speed along x, one axis, so a step is arithmetic.
const walkAt = (ms) => 100 + (SPEED * ms) / 1000;

// draw is where the avatar is painted `ms` after the walk began.
const draw = (ms, smooth = true) => posAt(PEER, T0 + ms, smooth);

// put hands the pair one position frame, as the sealed channel would deliver it.
let seq = 0;
let answer = null;

globalThis.stanzePQ = {
  open: () =>
    JSON.stringify({ pt: Buffer.from(JSON.stringify(answer), 'utf8').toString('base64') }),
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
};

// peer is the one pair: keys, an identity. The filter reads only the id.
function peer() {
  return { id: PEER, keys: { sendChat: 'k', recvChat: 'k' }, pub: { id: 'peer-key' } };
}

function put(x, y = Y) {
  answer = { k: 'pos', x: Math.round(x), y: Math.round(y), d: 3, a: 1, f: 0, n: seq++ };
  const frame = posOnMessage(peer(), { s: 'c2VhbGVk' });
  assert.ok(frame, 'the frame at ' + answer.x + ',' + answer.y + ' was refused');
  return frame;
}

// fresh starts every block from a page that has never heard from the peer.
function fresh() {
  posReset();
  seq = 0;
}

test('a constant walk draws a walk: forward, in sane steps, without growing lag', () => {
  fresh();
  const drawn = [];
  const lags = [];
  for (let i = 0; i < 20; i++) {
    const ms = i * CADENCE;
    put(walkAt(ms));
    drawn.push(draw(ms).x);
    lags.push(walkAt(ms) - drawn[i]);
  }

  // The path only ever moves forward. A filter that overshoots and comes back,
  // or that has to be caught up by the frame after it, shows up here as a step
  // that is not positive.
  for (let i = 1; i < drawn.length; i++) {
    const step = drawn[i] - drawn[i - 1];
    const ratio = step / TRUE_STEP;
    assert.ok(step > 0, 'step ' + i + ' went backwards: ' + step.toFixed(3));
    // A sane fraction of the true step: neither a stutter (a step far shorter
    // than the sender's own) nor a leap ahead of it. The lower bound is loose on
    // purpose: the first steps of a walk are the filter picking up speed from
    // rest, which is a fifth of a second and not a defect.
    assert.ok(ratio <= 1.3, 'step ' + i + ' is ' + ratio.toFixed(2) + 'x the true step');
    assert.ok(ratio >= 0.4, 'step ' + i + ' is ' + ratio.toFixed(2) + 'x the true step');
  }

  // The lag settles instead of growing: once the filter has its speed it trails
  // by less than one frame of the sender's own motion, never runs ahead of it,
  // and twenty frames later it is no further behind than it was early on.
  for (const lag of lags.slice(4)) {
    assert.ok(lag >= 0, 'the drawing ran ' + lag.toFixed(2) + ' px ahead of the sender');
    assert.ok(lag < TRUE_STEP, 'the drawing trails by ' + lag.toFixed(2) + ', a whole step');
  }
  assert.ok(
    lags[lags.length - 1] <= lags[4],
    'the lag grew from ' + lags[4].toFixed(2) + ' to ' + lags[lags.length - 1].toFixed(2),
  );
});

test('a 200 ms stall is closed without a drawn jump beyond the true distance', () => {
  fresh();
  // Walk for six frames, drawing at the animation rate, then stop sending: the
  // sender stalled and the picture keeps being drawn on a clock that never
  // stopped.
  for (let i = 0; i <= 6; i++) put(walkAt(i * CADENCE));
  const last = 6 * CADENCE;
  const told = Math.round(walkAt(last));
  let prev = draw(last).x;

  // The stall. Nothing arrives for 200 ms and the drawing is stepped anyway: it
  // may close the distance to the last place it was told (that is the filter
  // finishing its own step), and it may not pass it. A filter that extrapolates
  // a vanished sender is the one that jumps here and has to be dragged back.
  for (let d = 16; d <= 200; d += 16) {
    const held = draw(last + d).x;
    assert.ok(held >= prev - 1e-9, 'the drawing slid back to ' + held.toFixed(3));
    assert.ok(held <= told, 'the drawing ran past the last frame to ' + held.toFixed(3));
    prev = held;
  }

  // The catch up: one frame arrives with everything the sender covered in the
  // gap, and the drawn place may take a step no larger than that distance.
  const resume = last + 200;
  put(walkAt(resume));
  const after = draw(resume).x;
  const covered = walkAt(resume) - walkAt(last);
  const jump = after - prev;
  assert.ok(jump >= 0, 'the drawn place went backwards at the resume: ' + jump.toFixed(3));
  assert.ok(
    jump <= covered,
    'the resume drew a jump of ' + jump.toFixed(2) + ' for ' + covered.toFixed(2) + ' covered',
  );

  // And no snap back: with the frames coming again the drawing only moves
  // forward and never overtakes the sender, so nothing has to be undone later.
  prev = after;
  for (let i = 7; i <= 16; i++) {
    put(walkAt(i * CADENCE));
    for (let d = 0; d < CADENCE; d += 16) {
      const now = draw(i * CADENCE + d).x;
      assert.ok(now >= prev - 1e-9, 'the drawing stepped back to ' + now.toFixed(3));
      assert.ok(now <= walkAt(i * CADENCE) + 1e-9, 'the drawing ran ahead to ' + now.toFixed(3));
      prev = now;
    }
  }
  assert.ok(prev > after + TRUE_STEP * 5, 'the walk did not carry on: ' + prev.toFixed(2));
});

test('a stop settles on the true place at once and does not creep', () => {
  fresh();
  // A page draws every animation frame, so the filter is stepped as it is in
  // the browser: three draws per frame of the sender's own cadence.
  for (let i = 0; i < 20; i++) {
    put(walkAt(i * CADENCE));
    for (let d = 0; d < CADENCE; d += 16) draw(i * CADENCE + d);
  }
  const stopAt = 19 * CADENCE;
  const truth = Math.round(walkAt(stopAt));
  // The drawing was still a little behind when the walk ended: that is the lag
  // the test above measures, and the stop frame is what closes it.
  assert.ok(draw(stopAt).x < truth);

  // A stop goes out at once, with the place the walk ended on, and the same
  // frame is then repeated as the once-a-second heartbeat.
  put(truth);
  assert.equal(remoteMoving(PEER), false, 'a frame that did not move is still a walk');

  // Two frame intervals after the stop the drawing is the sender's own place,
  // and it is still there on every heartbeat after that.
  for (const d of [0, CADENCE, 2 * CADENCE, 1000, 1033, 2000, 5000]) {
    const at = draw(stopAt + d);
    assert.equal(at.x, truth, 'at +' + d + ' ms the drawing is at ' + at.x + ', not ' + truth);
    assert.equal(at.y, Y);
  }

  // A heartbeat that arrives while the guest stands still moves nothing: the
  // frame was already drawn, so no creep and no jitter either.
  put(truth);
  assert.equal(draw(stopAt + 6000).x, truth);
  assert.equal(draw(stopAt + 6000).y, Y);

  // A guest that stood still and then walks again starts from where it stood.
  // The stop cleared the filter with the frame, so the new walk begins on its
  // own first frame instead of dragging the old one along.
  put(truth + 20);
  const moved = draw(stopAt + 6066).x;
  assert.ok(moved >= truth, 'the new walk started behind the stop: ' + moved.toFixed(2));
  assert.ok(moved <= truth + 20, 'the new walk started past its frame: ' + moved.toFixed(2));
  put(truth + 40);
  const next = draw(stopAt + 6132).x;
  assert.ok(next > moved && next <= truth + 40, 'the second step is ' + next.toFixed(2));
});

test('a teleport is drawn at the new place on its first frame', () => {
  fresh();
  for (let i = 0; i <= 5; i++) {
    put(walkAt(i * CADENCE));
    draw(i * CADENCE);
  }
  const before = draw(5 * CADENCE).x;
  assert.ok(before < 200, 'the walk did not get anywhere: ' + before);

  // The pair is forgotten (the peer left its zone, or the pair was rebuilt) and
  // the same id comes back on another part of the map.
  posForget(PEER);
  assert.deepEqual(posAt(PEER, T0 + 400, true), { x: 0, y: 0 }, 'a forgotten peer was drawn');
  const now = 5 * CADENCE + 66;
  put(4000, 900);
  // Exact, on the first frame: no interpolation from the old place, and no
  // filter seeded on the old history at all.
  assert.deepEqual(draw(now), { x: 4000, y: 900 });
  assert.deepEqual(draw(now + 16), { x: 4000, y: 900 });
  assert.deepEqual(draw(now + 33), { x: 4000, y: 900 });

  // The walk from the new place is a walk from the new place: one step of the
  // sender, not a slide of the map's width.
  put(4100, 900);
  const first = draw(now + 66).x;
  assert.ok(first > 4000 && first <= 4100, 'the new walk was drawn at ' + first.toFixed(2));
});

test('remotePoints hands out the exact frame, so two pages agree', () => {
  fresh();
  put(100);
  const first = remotePoints().get(PEER);
  assert.deepEqual({ x: first.x, y: first.y }, { x: 100, y: Y });

  // A walking frame. The drawing is a little behind it, and the pairing rule is
  // judged on the frame itself: a filtered place leaking in here would put two
  // pages a step apart on the same pair, decided by whose animation frame ran
  // first.
  put(walkAt(CADENCE));
  draw(CADENCE);
  put(walkAt(2 * CADENCE));
  const filtered = draw(2 * CADENCE).x;
  const exact = Math.round(walkAt(2 * CADENCE));
  const second = remotePoints().get(PEER);
  assert.deepEqual({ x: second.x, y: second.y }, { x: exact, y: Y });
  assert.notEqual(filtered, exact, 'the filtered place reached the pairing rule');

  // The map is refilled in place and the same object comes back, so the call on
  // every animation frame allocates nothing; a value may only be read until the
  // next call, and every value in it is the sender's own number.
  assert.equal(remotePoints(), remotePoints());
  assert.equal(remotePoints().get(PEER), second);

  // The unfiltered answer is the frame even for a page that draws unsmoothed: a
  // pair that is not talking puts the avatar exactly where the sender said.
  assert.deepEqual(draw(2 * CADENCE, false), { x: exact, y: Y });

  // A peer that left is not in it any more, so a page does not pair with a ghost
  // of the last session.
  posForget(PEER);
  assert.equal(remotePoints().has(PEER), false);
});

// The bundle and the frames are this test's only litter: drop them when it is
// done, the same way the other tools do.
process.on('exit', () => {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

test('the frame series is refused, not drawn, when it is not a legal one', () => {
  fresh();
  put(100);
  // The counter is the pair's own: a repeat is a replay, and a page that drew it
  // would rewind an avatar on its second copy.
  answer = { k: 'pos', x: 500, y: 500, d: 3, a: 1, f: 0, n: seq - 1 };
  assert.equal(posOnMessage(peer(), { s: 'c2VhbGVk' }), null);
  assert.deepEqual(
    { x: remotePoints().get(PEER).x, y: remotePoints().get(PEER).y },
    { x: 100, y: Y },
  );
});

// ------------------------------------------- the leave path, and a rejoin
//
// Issue 172. `seqIn` was keyed by peer id and cleared only by `posReset`, which
// only a room change calls; a leave is `worldDrop` -> `posForget`, which
// touched the remote sample alone. The server mints one id per socket, so a
// guest that comes back is handed the same id with a NEW session id
// (`handshake.ts` `sealedOnPub` restarts a pair on exactly that change) and its
// numbers start again at zero. Measured against the old high-water mark, every
// frame of the returning guest was "a repeat": the avatar stayed where it left
// for as long as it had stood there, and the tables grew a row per join.
//
// The two halves of the rule, and both are checked below:
//
//   a rejoin moves     the same peer id, a new session, frame 0 accepted at once
//   a replay does not  a duplicate of a frame of the LIVE session is still refused

// session is one pair of the page: an id, the session id the handshake agreed
// on, and a data channel that counts what was put on it.
let sidSeq = 0;
function session(id = PEER, sid) {
  const sent = [];
  const tag = sid || 'sid-' + ++sidSeq;
  return {
    id,
    dc: { readyState: 'open', send: (raw) => sent.push(JSON.parse(raw)) },
    keys: { sendChat: new Uint8Array(32), recvChat: new Uint8Array(32) },
    pub: { id: 'peer-key', sid: tag },
    sent,
  };
}

// speak hands one session one frame with this number.
function speak(one, n, x = 100) {
  answer = { k: 'pos', x, y: Y, d: 3, a: 1, f: 0, n };
  return posOnMessage(one, { s: 'c2VhbGVk' });
}

test('a guest that rejoins is not frozen for as long as it had stayed', () => {
  posReset();
  const first = session();
  // A guest standing still sends one frame a second, so thirty frames is the
  // half-minute before it left: the old code froze the next visit for all of it.
  for (let i = 0; i < 30; i++) assert.ok(speak(first, i), 'the first stay was refused at ' + i);
  posForget(PEER);
  const back = session();
  assert.ok(speak(back, 0, 4000), 'the rejoined guest was refused frame 0: it is frozen');
  assert.deepEqual(
    { x: remotePoints().get(PEER).x, y: remotePoints().get(PEER).y },
    { x: 4000, y: Y },
    'the rejoined guest is not drawn where it says',
  );
  posForget(PEER);
});

test('the freeze did not grow with the length of the stay', () => {
  // Ten minutes of standing still is 600 heartbeat frames. Nothing about one
  // stay may be owed by the next one, however long the first was.
  posReset();
  const first = session();
  for (let i = 0; i < 600; i++) assert.ok(speak(first, i), 'the first stay was refused at ' + i);
  posForget(PEER);
  assert.ok(speak(session(), 0, 4000), 'a ten minute stay froze the next one');
  posForget(PEER);
});

test('a replayed frame of the live session is still refused', () => {
  posReset();
  const live = session();
  assert.ok(speak(live, 0), 'frame 0 of the live session was refused');
  assert.ok(speak(live, 1, 140), 'frame 1 of the live session was refused');
  // The other half of the rule, and the reason the fix is not "clear on leave":
  // a number this live session already sent is a replay, and a page that drew
  // it would rewind an avatar onto an older place.
  assert.equal(speak(live, 0), null, 'a replayed frame 0 was accepted');
  assert.equal(speak(live, 1, 140), null, 'a replayed frame 1 was accepted');
  assert.ok(speak(live, 2, 180), 'the next real frame was refused');
  assert.deepEqual(
    { x: remotePoints().get(PEER).x, y: remotePoints().get(PEER).y },
    { x: 180, y: Y },
    'a replay moved the avatar',
  );
  posForget(PEER);
});

test('one peer leaving does not give another peer its numbers back', () => {
  posReset();
  const kept = session('333333333333');
  assert.ok(speak(kept, 0), 'the kept pair was refused');
  assert.ok(speak(kept, 1), 'the kept pair was refused');
  assert.ok(speak(session(PEER), 0), 'the other pair was refused');
  posForget(PEER);
  assert.equal(speak(kept, 0), null, 'a forget of one peer cleared another peer');
  assert.equal(speak(kept, 1), null, 'a forget of one peer cleared another peer');
  assert.ok(speak(kept, 2), 'the kept pair could not go on');
  posForget('333333333333');
});

test('a join cycle gives its bytes back instead of leaving a row', () => {
  // The leak, as a size: a cycle that spoke in both directions must end with
  // the tables exactly as it found them, not one row per id larger.
  posReset();
  const before = posSeqCounts();
  for (let i = 0; i < 50; i++) {
    const one = session();
    assert.ok(speak(one, 0, 10 + i), 'frame 0 of cycle ' + i + ' was refused');
    assert.ok(speak(one, 1, 10 + i), 'frame 1 of cycle ' + i + ' was refused');
    posSend([one], { x: 10, y: 20, d: 0, a: 1, f: 0, n: 0 });
    posForget(PEER);
  }
  assert.deepEqual(posSeqCounts(), before, 'the tables kept a row per join cycle');
});

test('the outbound count restarts for a rejoined guest, and its key is swept', () => {
  posReset();
  const first = session();
  for (let i = 0; i < 4; i++) posSend([first], { x: 10, y: 20, d: 0, a: 1, f: 0, n: 0 });
  assert.equal(first.sent.length, 4, 'the first session sent ' + first.sent.length);
  posForget(PEER);
  // The row the old key left is gone, so only the rejoined pair's own remains.
  const back = session();
  posSend([back], { x: 10, y: 20, d: 0, a: 1, f: 0, n: 0 });
  assert.equal(back.sent.length, 1, 'the rejoined pair did not send');
  assert.deepEqual(posSeqCounts(), { in: 0, out: 1, places: 0 }, 'the old outbound row survived');
  posForget(PEER);
  assert.deepEqual(posSeqCounts(), { in: 0, out: 0, places: 0 }, 'the outbound key was not swept');
});
