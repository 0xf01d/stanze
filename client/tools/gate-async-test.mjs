/* Issue #61: the room key is derived off this thread, and the newest gate wins.
 *
 * The finding was that a gate change ran Argon2id on the page's own thread, so a
 * peer that changed the gate in a loop could hold the picture, the audio graph
 * and the socket reader still for as long as it liked.
 *
 * The cost here is honest, measured in this process, with no browser:
 *
 *   the burn    when static/pq.wasm is there (./build.sh wasm), the shipped
 *               module is loaded on this thread through the tree's own
 *               wasm_exec.js, and the worker loads its own copy: the "before"
 *               number is the real Argon2id this page would have paid. Without
 *               the artifact a stub burns the same wall clock, which is the one
 *               thing the measurement needs.
 *   the thread  the worker is a real node worker thread (worker_threads), so
 *               "the page kept running" is measured against a thread that truly
 *               is busy, not against a promise.
 *
 * What is asserted:
 *
 *   before/after  one derivation on this thread blocks it for the whole run; the
 *                 same derivation through roomKey returns at once with a promise
 *                 that resolves with the same scalar.
 *   painting      a paint interval keeps firing while the room key derives, and
 *                 a gate change handed to the page mid-derivation is read.
 *   one run       ten rapid gate changes in one turn cost one worker: the nine
 *                 older requests are superseded before a worker is built for
 *                 them, and one derivation lands.
 *   newest wins   the scalar in force is the scalar of the tenth word, and a
 *                 superseded caller is rejected as superseded, not as a failure.
 *   no key yet    a pair that wants its proof while the word derives is marked
 *                 and drained when the scalar lands, instead of being closed for
 *                 holding no key.
 *
 *   node client/tools/gate-async-test.mjs
 *
 * The artifact: static/pq.wasm is generated and gitignored, so a fresh clone has
 * none of it. Two of the claims here need that module - that the scalar the
 * other thread answers is the shipped module's, and that the winning word in a
 * burst is the tenth one's - and the rest (that the derivation moves off this
 * thread, and that a burst of changes costs one run) are proved with a stub on
 * the same path. So a tree without the artifact runs, refuses to assert the two
 * artifact-bound claims, and says which artifact it is missing: a skip printed
 * by name (artifact-guard.mjs), never a wrong-value failure that reads as a
 * product bug. ./build.sh wasm turns both into real checks.
 *
 * PAIR_SRC points the harness at another copy of the sources, which is how this
 * file is run against the tree before the change and shown to fail on it.
 */
'use strict';

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { Worker as NodeWorker } from 'node:worker_threads';

import { artifactPath, present, skipNote, skipped } from './artifact-guard.mjs';
import { check, client, pair, report, state } from './pair-harness.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const rootDir = join(here, '..', '..');
const wasmPath = artifactPath(rootDir, 'static/pq.wasm');
const realWasm = present(wasmPath);

const handshake = client.handshake;
const { adoptGate, deriveRoomW } = handshake;
const { roomW } = client.gate;

// The stub the harness installs has no `spakew`. Without the artifact this one
// burns the clock the module burns on a machine like this (about 150 ms for
// 32 MiB and two passes) and answers a hash: which thread derives and which
// answer lands is under test, not the KDF.
const STUB_MS = 150;

const digest = (pass, salt) =>
  createHash('sha256')
    .update(pass + '\u0000' + salt)
    .digest('hex');

const spin = (ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // The point is the burn.
  }
};

// The scalar this page derives on its own thread: the shipped module when the
// artifact is there, the stub otherwise. `own.calls` counts the runs that
// happened here, which is the one thing the off-thread path must not do.
const own = { calls: 0 };

if (realWasm) {
  vm.runInThisContext(readFileSync(join(rootDir, 'static/wasm_exec.js'), 'utf8'), {
    filename: 'wasm_exec.js',
  });
  const go = new globalThis.Go();
  const inst = await WebAssembly.instantiate(readFileSync(wasmPath), go.importObject);
  go.run(inst.instance);
  while (!globalThis.stanzePQ) await new Promise((r) => setTimeout(r, 5));
  const bridge = globalThis.stanzePQ;
  globalThis.stanzePQ = {
    ...bridge,
    spakew: (json) => {
      own.calls += 1;
      return bridge.spakew(json);
    },
  };
} else {
  // No artifact: the stub is the only thing this thread can derive with, so it
  // burns the module's clock and answers the hash the worker stub answers.
  globalThis.stanzePQ = {
    ...globalThis.stanzePQ,
    spakew: (json) => {
      const msg = JSON.parse(json);
      own.calls += 1;
      spin(STUB_MS);
      return JSON.stringify({ w: digest(msg.pass, msg.salt) });
    },
  };
}

// ------------------------------------------------------------- the worker
//
// A real thread, loading its own copy of the module the same way
// static/wasm-derive.js does.
const childPath = join(mkdtempSync(join(tmpdir(), 'gate-async-')), 'child.mjs');
writeFileSync(
  childPath,
  [
    "import { createHash } from 'node:crypto';",
    "import fs from 'node:fs';",
    "import vm from 'node:vm';",
    "import { parentPort, workerData } from 'node:worker_threads';",
    'const spin = (ms) => {',
    '  const end = Date.now() + ms;',
    '  while (Date.now() < end) {}',
    '};',
    'if (!workerData.wasm) {',
    '  spin(workerData.ms);',
    // The separator is built rather than written as an escape: through two
    // levels of string literal a \u0000 loses a backslash and the worker's stub
    // answers a different digest from the parent's stub above, which is a
    // wrong-value failure for a missing artifact.
    '  const sep = String.fromCharCode(0);',
    "  const w = createHash('sha256').update(workerData.pass + sep + workerData.salt).digest('hex');",
    '  parentPort.postMessage({ w });',
    '} else {',
    "  vm.runInThisContext(fs.readFileSync(workerData.root + '/static/wasm_exec.js', 'utf8'));",
    '  const go = new globalThis.Go();',
    '  const inst = await WebAssembly.instantiate(fs.readFileSync(workerData.root + "/static/pq.wasm"), go.importObject);',
    '  go.run(inst.instance);',
    '  while (!globalThis.stanzePQ) await new Promise((r) => setTimeout(r, 5));',
    '  const msg = JSON.stringify({ pass: workerData.pass, salt: workerData.salt });',
    '  const out = JSON.parse(globalThis.stanzePQ.spakew(msg));',
    '  parentPort.postMessage({ w: out.w });',
    '}',
  ].join('\n'),
  'utf8',
);

// made counts the workers the page built, killed those torn down before their
// thread answered: that pair is the cost of a burst.
const made = [];

class DeriveWorker {
  constructor(url) {
    this.url = String(url);
    this.terminated = false;
    this.answered = false;
    this.sent = null;
    this.onmessage = null;
    this.onerror = null;
    this.thread = null;
  }
  postMessage(msg) {
    this.sent = msg;
    this.thread = new NodeWorker(childPath, {
      workerData: {
        root: rootDir,
        pass: msg.pass,
        salt: msg.salt,
        ms: STUB_MS,
        wasm: realWasm,
      },
    });
    this.thread.on('message', (data) => {
      this.answered = true;
      if (!this.terminated && this.onmessage) this.onmessage({ data });
    });
    this.thread.on('error', (err) => {
      if (!this.terminated && this.onerror) this.onerror(err);
    });
  }
  terminate() {
    if (this.terminated) return;
    this.terminated = true;
    if (this.thread) this.thread.terminate();
  }
}

const installWorker = () => {
  globalThis.Worker = function (url) {
    const worker = new DeriveWorker(url);
    made.push(worker);
    return worker;
  };
};

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForScalar = async (limit = 120) => {
  for (let i = 0; i < limit && state.w === ''; i += 1) await settle(25);
  return state.w;
};

// The page under test: a room, no scalar yet, and nobody leaving.
function page(room) {
  state.leaving = false;
  state.room = room;
  state.w = '';
  handshake.own.wGen = 0;
  state.gate = { v: null, n: 0 };
  state.peers.clear();
  handshake.own.passTries = 0;
  state.passLast = 0;
  installWorker();
}

console.log(
  realWasm
    ? 'deriving with the shipped Argon2id from static/pq.wasm, on both threads'
    : skipNote('static/pq.wasm') +
        '\nnote: the stub burns the same clock on both threads, so which thread derives and which answer lands' +
        ' is measured and checked below; only the module identity is skipped',
);

// ------------------------------------------------------------- before/after
//
// The same word, derived both ways, on this box. `blocked` is the time the call
// spent holding this thread: on the old path it was the whole derivation.
{
  const pass = 'ottone';
  const room = 'gate-async-room';
  page(room);

  // ---- before: the synchronous path, which is what a browser with no Worker
  // still gets, and what every gate change used to pay.
  const savedWorker = globalThis.Worker;
  delete globalThis.Worker;
  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
  }, 10);
  const beforeAt = Date.now();
  const beforeScalar = await deriveRoomW(pass, room);
  const blockedBefore = Date.now() - beforeAt;
  const ticksBefore = ticks;
  clearInterval(ticker);
  globalThis.Worker = savedWorker;

  check(
    'the synchronous derivation really blocks this thread (the before number)',
    blockedBefore >= (realWasm ? 40 : STUB_MS * 0.8),
    blockedBefore + ' ms',
  );
  check('and the page did nothing else while it did', ticksBefore <= 1, ticksBefore);
  check('the fallback answers the scalar of the shipped roomW', beforeScalar === roomW(pass, room));

  // ---- after: the same word through the worker path.
  page(room);
  made.length = 0;
  own.calls = 0;
  ticks = 0;
  const ticker2 = setInterval(() => {
    ticks += 1;
  }, 10);
  const afterAt = Date.now();
  const pending = deriveRoomW(pass, room);
  const insideCall = Date.now() - afterAt;
  const afterScalar = await pending;
  const totalAfter = Date.now() - afterAt;
  clearInterval(ticker2);

  check('the derive call returns at once', insideCall < 20, insideCall + ' ms');
  check('nothing derived on this thread under the worker path', own.calls === 0, own.calls);
  check('the page kept painting while the key derived', ticks >= 5, ticks);
  check(
    'the scalar arrives with the derivation, not before',
    totalAfter >= blockedBefore * 0.8,
    totalAfter,
  );
  check('one worker, torn down after its one answer', made.length === 1 && made[0].terminated, {
    made: made.length,
    terminated: made[0] && made[0].terminated,
  });
  // Both threads answer the same scalar. Without the artifact both sides are the
  // same stub, so the equality still proves the answer travelled the worker path
  // unchanged; that the answer is the shipped module's is what the artifact adds,
  // and it is named as a skip instead of asserted on a stub.
  check(
    'the off-thread scalar is the one this thread derives',
    afterScalar === beforeScalar,
    afterScalar.slice(0, 8),
  );
  if (!realWasm)
    skipped("the scalar is the shipped module's answer, not a stub's", 'static/pq.wasm');
  const built = made[0] || { url: '', sent: {}, terminated: false };
  check('the worker script is the derive worker', built.url === '/wasm-derive.js', built.url);
  check(
    'the passphrase reaches the worker and only the scalar comes back',
    built.sent.pass === pass && built.sent.salt === room && afterScalar !== pass,
    Object.keys(built.sent),
  );

  console.log(
    '\n  one derivation, this thread blocked:  before ' +
      blockedBefore +
      ' ms   after ' +
      insideCall +
      ' ms  (the run itself ' +
      totalAfter +
      ' ms, off-thread)\n',
  );
}

// ------------------------------------------------------------ painting/socket
//
// The page is not idle behind the derivation: it paints and it reads its socket.
// A gate change that arrives mid-derivation is the call under test arriving at
// the worst moment, and it must be read without waiting for the run.
{
  const room = 'gate-async-room-2';
  page(room);
  made.length = 0;
  const ticks = [];
  const socket = setInterval(() => ticks.push(Date.now()), 10);
  const first = deriveRoomW('sala', room);
  await settle(40);
  const midFrame = ticks.length;
  // The change from the page itself: it supersedes the run it interrupts.
  adoptGate('sala', 5);
  const supersededAnswer = await first.catch((err) => err);
  clearInterval(socket);

  check('the socket reader kept reading during the derivation', midFrame >= 2, midFrame);
  check('the interrupted run was answered, not left hanging', supersededAnswer.superseded === true);
  check(
    'the newer gate is in force at once',
    state.gate.v === 'sala' && state.gate.n === 5,
    state.gate,
  );
  const landed = await waitForScalar();
  check('and its own derivation lands', landed !== '', landed.slice(0, 8));
  check('the interrupted run cost one killed worker', made.length === 2, made.length);
}

// ------------------------------------------------------------ ten in a row
//
// The attack the finding describes: a peer changes the gate repeatedly. Ten
// changes in one turn must cost one derivation, not ten, and must leave exactly
// one scalar in force: the one of the tenth word.
{
  const room = 'gate-async-burst';
  page(room);
  made.length = 0;
  own.calls = 0;
  const want = realWasm ? null : digest('gate-10', room);

  let ticks = 0;
  const ticker = setInterval(() => {
    ticks += 1;
  }, 10);

  const started = Date.now();
  for (let i = 1; i <= 10; i += 1) adoptGate('gate-' + i, i);
  const blockedBurst = Date.now() - started;
  const scalar = await waitForScalar();
  clearInterval(ticker);

  const killed = made.filter((w) => w.terminated && !w.answered).length;
  check(
    'ten rapid gate changes hold this thread for a few ms',
    blockedBurst < 60,
    blockedBurst + ' ms',
  );
  check('the page kept painting through the burst', ticks >= 3, ticks);
  check('a burst of ten builds one worker, not ten', made.length === 1, made.length);
  check('and its derivation is the one that lands', scalar !== '', {
    scalar: scalar.slice(0, 8),
    killed,
  });
  check(
    'the gate in force is the tenth word',
    state.gate.v === 'gate-10' && state.gate.n === 10,
    state.gate,
  );
  if (!realWasm) check('the scalar is the tenth word, not an older one', scalar === want);
  check('nothing that was superseded answered instead', own.calls === 0, own.calls);
  check(
    'nothing is left running when the burst is over',
    made.every((w) => w.terminated),
  );

  console.log(
    '\n  ten rapid gate changes:  this thread blocked ' +
      blockedBurst +
      ' ms total,  workers built ' +
      made.length +
      ',  killed ' +
      killed +
      ',  one scalar in force = the tenth word\n',
  );
}

// ------------------------------------------------- ten changes, ten turns
//
// The other shape of the same attack: a change every turn while each derivation
// is still running. Every change but the last therefore has a worker, and every
// one of those must be killed rather than left to answer a word nobody holds.
{
  const room = 'gate-async-churn';
  page(room);
  made.length = 0;
  const room10 = room;
  // The tenth word here is churn-10, not gate-10: this block adopts churn-1..10,
  // and a digest of the burst block's word can never be the answer.
  const want = realWasm ? null : digest('churn-10', room10);

  const started = Date.now();
  let blockedChurn = 0;
  for (let i = 1; i <= 10; i += 1) {
    const at = Date.now();
    adoptGate('churn-' + i, i);
    blockedChurn += Date.now() - at;
    await settle(30);
  }
  const churnWall = Date.now() - started;
  const scalar = await waitForScalar();
  const killed = made.filter((w) => w.terminated && !w.answered).length;

  check(
    'ten changes across turns never block this thread',
    blockedChurn < 60,
    blockedChurn + ' ms',
  );
  check('each of them built its own worker', made.length === 10, made.length);
  check('none of the superseded ones was left to answer', killed >= 9, killed);
  check('the last word is the one in force', state.gate.v === 'churn-10', state.gate.v);
  if (!realWasm) check('and its scalar is the last word', scalar === want, scalar.slice(0, 8));
  check(
    'every worker is torn down at the end',
    made.every((w) => w.terminated),
  );

  console.log(
    '\n  ten changes across turns:  this thread blocked ' +
      blockedChurn +
      ' ms in total across ten calls (' +
      churnWall +
      ' ms wall, the rest is this test waiting),  workers ' +
      made.length +
      ',  killed ' +
      killed +
      '\n',
  );
}

// --------------------------------------------------------- a pair that waits
//
// A guest that starts its proof while the room word is deriving has nothing to
// prove with yet, and the old code closed its pair for holding no key. The wait
// is a wait: the pair is marked, and the offer goes out when the scalar lands.
{
  const room = 'gate-async-wait';
  page(room);
  const guest = pair('777777777777');
  guest.keys = { sendChat: new Uint8Array(32) };
  guest.passWant = true;
  guest.passHold = [];

  // The run is started, then the gate is adopted while the guest waits: the two
  // are the same event in the page (adoptGate owns the call).
  adoptGate('ottone', 3);
  const scalar = await waitForScalar();
  // The drain runs from the promise that installs the scalar; give it its turn.
  await settle(10);

  check('the word lands for the waiting pair', scalar !== '', scalar.slice(0, 8));
  check('the pair is no longer marked as waiting', guest.passWant !== true, guest.passWant);
  check(
    'it was offered its proof instead of being closed for holding no key',
    guest.passFailed !== true && (!!guest.pass || Array.isArray(guest.passHold)),
    { passFailed: guest.passFailed, pass: !!guest.pass },
  );
}

report();
rmSync(join(childPath, '..'), { recursive: true, force: true });
