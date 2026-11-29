/* The room key is derived off the main thread, the fallback agrees with it, and
 * a superseded derivation never installs its scalar.
 *
 * What the path is today, read at db65000:
 *
 *   handshake.ts:1055  deriveRoomW(pass, room): '' becomes the fixed open-room
 *                      label (1056), then a promise executor. With no Worker
 *                      (1058) it calls roomW on the calling thread (1060) and
 *                      that is the old stall, kept on purpose. Otherwise it
 *                      builds one worker from trust.ts scriptURL of
 *                      '/wasm-derive.js' (1068), answers through onmessage
 *                      (1082: an error field or a non-string w rejects, else
 *                      the scalar resolves), terminates the worker in done
 *                      (1073-1081), and posts {pass, salt} (1088).
 *   gate.ts:679        roomW(pass, room): the same '' mapping (683), then
 *                      pqCall of the module's spakew over {pass, salt} (684),
 *                      and a throw unless w is a non-empty string (685-687).
 *   handshake.ts:1033  adoptGate(v, n): installs {v, n} (1034), advances
 *                      state.wGen (1037), clears state.w (1038), and installs
 *                      the answer only for the newest generation (1041); a
 *                      rejection blanks the scalar only under the same
 *                      generation (1045), then paintGate (1047).
 *   state.ts:128       wGen starts at 0; state.ts:127 holds the scalar.
 *   room.ts:110-113    the join path awaits the same helper and keeps roomW as
 *                      its last resort.
 *   static/wasm-derive.js:64-66  the worker answers {w} and nothing else.
 *
 * So three things are pinned here, in that order:
 *
 *   off the thread   the call returns to the caller at once and timers keep
 *                    firing until the scalar comes back. The module is stubbed
 *                    with a synchronous busy loop so the cost is observable:
 *                    a derivation back on this thread fails the first check.
 *   the same value   the worker answer equals roomW for the same inputs, the
 *                    open room included, and the no-Worker fallback answers
 *                    the same scalar.
 *   newest wins      two changes open two derivations; the older answer, and a
 *                    late error from it, leave the newer key alone.
 *
 * The worker stub is a real node worker thread running the same busy loop, so
 * "the page kept painting" is measured against a thread that really is busy.
 * The scalar the stub module computes is a hash rather than Argon2id: what is
 * under test is which thread derives and which answer lands, not the KDF.
 *
 *   node client/tools/derive-room-test.mjs
 */
'use strict';

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker as NodeWorker } from 'node:worker_threads';

import { check, client, report, state } from './pair-harness.mjs';

const { gate, handshake, roomkey } = client;
const { deriveRoomW, adoptGate } = handshake;

// ---------------------------------------------------------------- the stub
//
// The cost of one derivation, in the stub and in the worker thread alike.
const DERIVE_MS = 250;

const digest = (msg) =>
  createHash('sha256')
    .update(msg.pass + '\u0000' + msg.salt)
    .digest('hex');

const spin = (ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // The point is the burn: the answer must not exist before the clock does.
  }
};

// syncCalls counts the derivations that ran on this thread, which is the one
// thing the off-thread path must not do.
let syncCalls = 0;

globalThis.stanzePQ = {
  ...globalThis.stanzePQ,
  spakew: (json) => {
    const msg = JSON.parse(json);
    syncCalls += 1;
    spin(DERIVE_MS);
    return JSON.stringify({ w: digest(msg) });
  },
};

// The worker thread runs the same busy loop the module stub does, then answers
// the scalar for the message it was handed.
const childPath = join(mkdtempSync(join(tmpdir(), 'derive-room-')), 'child.mjs');
writeFileSync(
  childPath,
  [
    "import { createHash } from 'node:crypto';",
    "import { parentPort, workerData } from 'node:worker_threads';",
    'const end = Date.now() + workerData.ms;',
    'while (Date.now() < end) {',
    '  // Burn the thread, as the module does.',
    '}',
    "const h = createHash('sha256');",
    "h.update(workerData.pass + '\\u0000' + workerData.salt);",
    'parentPort.postMessage({ w: h.digest("hex") });',
  ].join('\n'),
  'utf8',
);

// ThreadDeriveWorker is the browser Worker the page builds: the message goes to
// another thread, the answer comes back on this one, and terminate ends it.
class ThreadDeriveWorker {
  constructor(url) {
    this.url = String(url);
    this.terminated = false;
    this.thread = null;
    this.onmessage = null;
    this.onerror = null;
  }
  postMessage(msg) {
    this.thread = new NodeWorker(childPath, {
      workerData: { pass: msg.pass, salt: msg.salt, ms: DERIVE_MS },
    });
    this.thread.on('message', (data) => {
      if (!this.terminated && this.onmessage) this.onmessage({ data });
    });
    this.thread.on('error', (err) => {
      if (!this.terminated && this.onerror) this.onerror(err);
    });
  }
  terminate() {
    this.terminated = true;
    if (this.thread) this.thread.terminate();
  }
}

// HeldWorker is the same worker with the answer under the test's hand, so two
// derivations can be answered out of order.
class HeldWorker {
  constructor(url) {
    this.url = String(url);
    this.terminated = false;
    this.sent = null;
    this.onmessage = null;
    this.onerror = null;
  }
  postMessage(msg) {
    this.sent = msg;
  }
  terminate() {
    this.terminated = true;
  }
  answer(w) {
    if (this.onmessage) this.onmessage({ data: { w } });
  }
  fail(reason) {
    if (this.onmessage) this.onmessage({ data: { error: reason } });
  }
  crash() {
    if (this.onerror) this.onerror(new Error('worker gone'));
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let created = [];
globalThis.Worker = function (url) {
  const worker = new ThreadDeriveWorker(url);
  created.push(worker);
  return worker;
};

// ------------------------------------------------- off the main thread
//
// The regression this pins is a synchronous derivation back on the page: the
// call itself would spend the whole run before returning, and no timer could
// fire in between. So the measured facts are the time spent inside the call and
// the ticks that happened while the promise was open.
{
  state.leaving = false;
  const pass = 'ottone';
  const room = 'room-off-thread';

  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 20);

  const started = Date.now();
  const pending = deriveRoomW(pass, room);
  const insideCall = Date.now() - started;
  const scalar = await pending;
  const total = Date.now() - started;
  clearInterval(timer);

  check('the derive call returns to the caller at once', insideCall < DERIVE_MS / 2, insideCall);
  check('nothing derived on this thread under the worker path', syncCalls === 0, syncCalls);
  check('timers kept firing while the key was derived', ticks >= 5, ticks);
  check('the scalar arrives with the derivation, not before', total >= DERIVE_MS * 0.8, total);
  const only = created[0] || { url: '', terminated: false };
  check('one worker per derivation, from the derive script', created.length === 1, created.length);
  check('the worker script is /wasm-derive.js', only.url === '/wasm-derive.js', only.url);
  check('the worker is torn down after its one answer', only.terminated === true, only.terminated);
  check(
    'the answer is a scalar and not the passphrase',
    typeof scalar === 'string' && scalar !== pass,
    typeof scalar,
  );
}

// ------------------------------------------------------ the same scalar
//
// The worker and the fallback must agree, or a page with a worker and a page
// without one would prove different words to the room.
{
  const cases = [
    ['ottone', 'room-off-thread'],
    ['ottone', 'room-other'],
    ['', 'room-open'],
  ];
  for (const [pass, room] of cases) {
    const label = pass === '' ? 'the open room' : JSON.stringify(pass);
    const fallback = roomkey.roomW(pass, room);
    created = [];
    const fromWorker = await deriveRoomW(pass, room);
    check(
      'the worker answer equals the synchronous fallback for ' + label,
      fromWorker === fallback,
      { fromWorker, fallback, room },
    );
  }
}

// --------------------------------------------------- no worker, same value
//
// A browser without Worker derives on the page: slow, never wrong. This also
// proves the latency stub is genuinely slow, so the checks above are not green
// because nothing was ever at stake.
{
  const saved = globalThis.Worker;
  delete globalThis.Worker;
  const started = Date.now();
  const fallbackAnswer = await deriveRoomW('ottone', 'room-off-thread');
  const blocked = Date.now() - started;
  globalThis.Worker = saved;

  check(
    'the no-worker fallback answers the same scalar',
    fallbackAnswer === roomkey.roomW('ottone', 'room-off-thread'),
    fallbackAnswer,
  );
  check(
    'the fallback really does block this thread, so the stub bites',
    blocked >= DERIVE_MS * 0.8,
    blocked,
  );
}

// ------------------------------------------------------------- newest wins
//
// A second gate change while the first derives must not be undone by the slower
// answer: the older worker's scalar, and a late error from it, are both dropped.
//
// The two changes are one turn apart, because a burst inside one turn is one
// derivation by design (roomkey.ts starts its worker on a timer, so a change
// before that timer fires replaces the request instead of adding a run). A turn
// apart is the case this section is about: two workers, and the older one
// answering last.
{
  state.leaving = false;
  const held = [];
  globalThis.Worker = function (url) {
    const worker = new HeldWorker(url);
    held.push(worker);
    return worker;
  };

  adoptGate('prima', 1);
  await settle();
  adoptGate('dopo', 2);
  await settle();
  const ready = held.length === 2;
  check('two changes a turn apart open two derivations', ready, held.length);
  check('the page holds no scalar while both derive', state.w === '', state.w);
  check(
    'the gate in force is the newer one',
    state.gate.v === 'dopo' && state.gate.n === 2,
    state.gate,
  );

  // With no worker opened there is nothing to answer out of order: the checks
  // above have said so, and the block stops rather than lying about the rest.
  if (ready) {
    const stale = digest(held[0].sent);
    const newest = digest(held[1].sent);
    check('the two derivations were asked about different words', stale !== newest);

    // The older derivation answers last, which is the case the counter exists for.
    held[1].answer(newest);
    await settle();
    check('the newer answer installs its scalar', state.w === newest, state.w);
    check('an answered worker is terminated', held[1].terminated === true);

    held[0].answer(stale);
    await settle();
    check('a superseded answer does not replace the key', state.w === newest, state.w);
    check('the superseded worker is terminated too', held[0].terminated === true);

    held[0].crash();
    await settle();
    check(
      'a late error from a superseded worker does not blank the key',
      state.w === newest,
      state.w,
    );

    // And the newest worker's own failure does blank it, so the guard is not a
    // blanket ignore.
    adoptGate('terza', 3);
    await settle();
    check('a fresh change clears the scalar while it derives', state.w === '', state.w);
    held[2].fail('no module');
    await settle();
    check('a failure under the newest generation leaves no scalar', state.w === '', state.w);
  }
}

report();
rmSync(join(childPath, '..'), { recursive: true, force: true });
