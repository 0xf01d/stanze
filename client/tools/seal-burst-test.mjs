/* A burst of position frames crosses the wasm boundary once, not forty times.
 *
 * The seal is flat in payload size: a sixteen byte frame and a sixty byte frame
 * cost the same, and most of that is the crossing (a JSON string in, a JSON
 * string out, base64 of every field). So a forty-guest room pays forty floors
 * per burst, and the room's own arithmetic says a walking guest seals about
 * 1300 frames a second on the main thread. The three things measured here are
 * the ones that decide what that costs:
 *
 *   crossings   how many calls into the module one burst makes, which is the
 *               floor multiplied by that number and nothing else;
 *   constants   how often a value that can not change while a pair's keys and
 *               identities live is rebuilt, which is the per-frame cost that is
 *               neither crossing nor cipher;
 *   the cost    the same burst as a batch and as forty separate calls, in one
 *               process, so the ratio survives a machine unlike this one.
 *
 * The module under test is not a stand-in: `static/pq.wasm` is loaded through
 * the tree's own `static/wasm_exec.js`, so these are the shipped module's
 * numbers. The client is the client's own sources, bundled by the client's own
 * esbuild, driven through the real `posSend` and the real `toSealed`. A frame
 * sealed here is opened here with the receiving pair's own key and the AAD the
 * receiver builds itself, which is what would fail first if a batch crossed its
 * pairs.
 *
 * The counts are the gate. The microseconds are printed, and compared as a
 * ratio taken in this process. On a tree from before the change the counts fail
 * and the ratio inverts, which is how the change is shown to pay.
 *
 *   node client/tools/seal-burst-test.mjs
 *   PAIR_SRC=/path/to/an/older/src node client/tools/seal-burst-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const rootDir = path.resolve(clientDir, '..');

const wasmPath = path.join(rootDir, 'static/pq.wasm');
if (!fs.existsSync(wasmPath)) {
  // The same shape the Go tests use: the artifact is generated and gitignored,
  // so a checkout that has never run ./build.sh says so and moves on rather
  // than failing a tree it never built. A module that is there but has no
  // `sealMany` is not that case and fails below.
  console.log('skip: no static/pq.wasm in this tree; run ./build.sh wasm to enable this test');
  process.exit(0);
}

// The fixture the pair tests share: a DOM, the browser globals a module-level
// read touches, and the client bundled from its own sources. It installs a stub
// module, which the real one below replaces.
const { check, client, pair, report, state, useState } = await import('./pair-harness.mjs');
const { gate, seal, positions, sealed, pqbridge } = client;

// ---------------------------------------------------------------- the module
//
// wasm_exec.js is a classic script that defines globalThis.Go, so it is run in
// this context rather than imported. `Go.run` parks on the module's own
// `select {}` and never resolves, which is what the page wants too: the entry
// points are installed before it waits.
vm.runInThisContext(fs.readFileSync(path.join(rootDir, 'static/wasm_exec.js'), 'utf8'), {
  filename: 'wasm_exec.js',
});
const go = new globalThis.Go();
const started = await WebAssembly.instantiate(fs.readFileSync(wasmPath), go.importObject);
go.run(started.instance);

// A counter in front of the module the page calls, so a crossing is counted
// whether it comes from posSend, from toSealed or from the baseline below.
const calls = { seal: 0, sealMany: 0, open: 0 };
const bridge = globalThis.stanzePQ;
const counted = {};
for (const name of Object.keys(bridge)) counted[name] = bridge[name];
for (const name of Object.keys(calls)) {
  const real = bridge[name];
  if (typeof real !== 'function') continue;
  counted[name] = (json) => {
    calls[name]++;
    return real.call(bridge, json);
  };
}
globalThis.stanzePQ = counted;

// A page whose wasm is older than its app.js is exactly the tree this replaces:
// the module is there and has no `sealMany`, and the checks below say what that
// costs rather than skipping them.
if (typeof bridge.sealMany !== 'function') {
  console.log('note: this static/pq.wasm predates sealMany; measuring the fallback');
}

// ---------------------------------------------------------------- the room
useState();
const GUESTS = 40;
const decoder = new TextDecoder();

// The socket, in the sense the page has one: a record of what the relay sees.
const wire = [];
state.ws = { readyState: 1, send: (raw) => wire.push(JSON.parse(raw)) };

// A pair laid out the way a burst needs it: real bytes in the chat keys so a
// frame sealed here opens here, a distinct key and identity per guest, and a
// data channel that records what was sent on it.
function guest(i) {
  const p = pair(String(200000000000 + i));
  const key = crypto.getRandomValues(new Uint8Array(32));
  p.keys = { sendMedia: key.slice(), recvMedia: key.slice(), sendChat: key, recvChat: key.slice() };
  p.pub = { id: 'idkey-' + i, m: 'peer-m', sid: 'sid-' + i };
  p.waiting = false;
  p.sent = [];
  p.dc = { readyState: 'open', send: (raw) => p.sent.push(JSON.parse(raw)) };
  return p;
}

function room() {
  state.peers.clear();
  positions.posReset();
  const peers = [];
  for (let i = 0; i < GUESTS; i++) {
    const p = guest(i);
    state.peers.set(p.id, p);
    peers.push(p);
  }
  return peers;
}

const frame = positions.posFrame(120, 240, 2, 3, 1, '');

// The real receive path, minus the counter table: this opens one frame with the
// AAD the *receiver* would build for that number and answers the body.
function openAs(peer, blob, n) {
  const answer = JSON.parse(
    counted.open(
      JSON.stringify({
        key: pqbridge.b64e(peer.keys.recvChat),
        aad: pqbridge.b64e(
          sealed.fileAAD(peer.id, state.self, 'pos', n, state.idKey.pub, peer.pub.id),
        ),
        b: blob,
      }),
    ),
  );
  if (!answer || typeof answer.pt !== 'string') return null;
  return JSON.parse(decoder.decode(pqbridge.b64d(answer.pt)));
}

function burstCount(peers) {
  calls.seal = 0;
  calls.sealMany = 0;
  const t0 = performance.now();
  positions.posSend(peers, frame);
  const ms = performance.now() - t0;
  return { ms, crossings: calls.seal + calls.sealMany };
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// A first call into a fresh instance pages the module in; it is not the price
// of a frame and it is not what this measures.
positions.posSend(room(), frame);

// ---- 1. one burst of forty pairs crosses the boundary once
{
  const peers = room();
  const one = burstCount(peers);
  const sent = peers.reduce((n, p) => n + p.sent.length, 0);
  check('a 40-pair position burst sends one frame per pair', sent === GUESTS, { sent });
  check('a 40-pair position burst crosses the boundary once', one.crossings === 1, {
    crossings: one.crossings,
  });

  // ---- 1b. a cached head is byte for byte the AAD it replaces
  //
  // A head is only worth holding if appending the counter to it gives exactly
  // what chatAAD/fileAAD would have written: anything else is a frame the far
  // side can not open, and it would fail there as "authentication failed" with
  // nothing to say about which half disagreed. Both ends build the AAD the old
  // way, so this is checked against the old way on every pair of the room.
  const heads = typeof sealed.chatHead === 'function' && typeof sealed.fileHead === 'function';
  check('the cached-head helpers exist', heads, { heads });
  let same = 0;
  let differ = 0;
  if (heads) {
    for (const p of peers) {
      for (const n of [0, 1, 7, 12345]) {
        const chatWant = decoder.decode(sealed.chatAAD(p.id, n, state.idKey.pub, p.pub.id));
        const chatGot = decoder.decode(sealed.aadOf(sealed.chatHead(p), n));
        const fileWant = decoder.decode(
          sealed.fileAAD(p.id, state.self, 'pos', n, state.idKey.pub, p.pub.id),
        );
        const fileGot = decoder.decode(sealed.aadOf(sealed.fileHead(p, state.self, 'pos'), n));
        if (chatWant === chatGot && fileWant === fileGot) same++;
        else differ++;
      }
    }
  }
  check(
    'a cached head is byte for byte the AAD it replaces',
    heads && !differ && same === 4 * GUESTS,
    {
      same,
      differ,
    },
  );

  // ---- 2. every frame of the burst opens for the pair it was sealed to
  //
  // The AAD names the pair, both identities and the number, and the number is
  // in the plaintext too: a batch that reused one pair's AAD across the burst,
  // or one pair's text, fails here. Each frame is opened with the receiving
  // pair's own key and the AAD built from the pair, never from a cache.
  let opened = 0;
  let refused = 0;
  let numbered = true;
  for (const p of peers) {
    p.sent.forEach((msg, at) => {
      const body = openAs(p, msg.s, at);
      if (!body || body.k !== 'pos') {
        refused++;
        return;
      }
      if (body.n !== at || body.x !== frame.x || body.y !== frame.y) numbered = false;
      opened++;
    });
  }
  check('every frame of the burst opens for its own pair', opened === GUESTS && !refused, {
    opened,
    refused,
  });
  check('every frame of the burst carries its own counter and place', numbered, { opened });
}

// ---- 3. a pair's constants are built once, not once per frame
{
  // A burst over a fresh room builds two things per pair and no more: the
  // base64 of its key and the head of its AAD. A second burst builds nothing,
  // which is the cost a walking guest pays thirteen hundred times a second. On
  // a tree from before the cache the counter is absent, and the first check
  // below says so rather than passing on two absent numbers.
  const counting = typeof sealed.sealedCacheBuilds === 'function';
  const heads = typeof sealed.chatHead === 'function' && typeof sealed.fileHead === 'function';
  const builds = () => (counting ? sealed.sealedCacheBuilds() : 0);
  check('the pair cache counts what it builds', counting, { counting });
  const before = builds();
  const fresh = room();
  positions.posSend(fresh, frame);
  const cold = builds() - before;
  const afterCold = builds();
  positions.posSend(fresh, frame);
  const warm = builds() - afterCold;
  check('a fresh pair builds its two constants once each', cold === 2 * GUESTS, {
    builds: cold,
    want: 2 * GUESTS,
  });
  check('a warm pair builds nothing per frame', warm === 0, { builds: warm });

  // ---- 3b. a re-handshake is a miss, not a stale hit
  //
  // The cache is keyed by the values it was made from, so a pair that installs
  // new keys must not seal with the old ones and must not reuse the old head.
  // A stale hit here is the worst failure in this file: two frames of a pair
  // sealed under two different keys, with the far side unable to say which.
  if (heads) {
    const p = fresh[0];
    const oldKey = p.keys.sendChat;
    const oldHead = sealed.fileHead(p, state.self, 'pos');
    const key = crypto.getRandomValues(new Uint8Array(32));
    p.keys = {
      sendMedia: key.slice(),
      recvMedia: key.slice(),
      sendChat: key,
      recvChat: key.slice(),
    };
    p.pub = { id: 'rekeyed', m: 'peer-m', sid: 'sid-new' };
    const newHead = sealed.fileHead(p, state.self, 'pos');
    check(
      'a new key is a new base64, not the old one',
      sealed.sendKeyB64(p) === pqbridge.b64e(key) && sealed.sendKeyB64(p) !== pqbridge.b64e(oldKey),
      { key: sealed.sendKeyB64(p) === pqbridge.b64e(key) },
    );
    check('a new session is a new head, not the old one', newHead !== oldHead, {
      same: newHead === oldHead,
    });
    const want = decoder.decode(
      sealed.fileAAD(p.id, state.self, 'pos', 3, state.idKey.pub, p.pub.id),
    );
    check(
      'the new head still makes the AAD the receiver builds',
      decoder.decode(sealed.aadOf(newHead, 3)) === want,
      { want },
    );
  }
}

// ---- 4. a broadcast seals forty pairs in one crossing too
{
  room();
  seal.toSealed({ k: 'chat', n: 'alpha', x: 'ciao', ts: 1 });
  wire.length = 0;
  calls.seal = 0;
  calls.sealMany = 0;
  seal.toSealed({ k: 'chat', n: 'alpha', x: 'ciao', ts: 1 });
  const crossings = calls.seal + calls.sealMany;
  check('a 40-pair broadcast writes one frame per pair', wire.length === GUESTS, {
    frames: wire.length,
  });
  check('a 40-pair broadcast crosses the boundary once', crossings === 1, { crossings });
}

// ---- 5. the burst is cheaper than one crossing per pair, same process
//
// Both arms are the real code path: the batch is `posSend` itself, and the
// separate arm is `posSend` against a module that has no `sealMany`, which is
// the fallback a page whose wasm is older than its app.js runs. That is the
// same forty crossings this replaced, measured through the same code, so the
// ratio is a property of the bridge and not of a copy of it.
{
  const peers = room();
  const batched = [];
  const separate = [];
  const realMany = counted.sealMany;
  for (let round = 0; round < 7; round++) {
    batched.push(burstCount(peers).ms);
    delete counted.sealMany;
    separate.push(burstCount(peers).ms);
    counted.sealMany = realMany;
  }
  const one = median(batched);
  const many = median(separate);
  const perFrame = (ms) => ((ms * 1000) / GUESTS).toFixed(1);
  console.log(
    '     40 pairs, one burst: ' +
      many.toFixed(2) +
      ' ms as 40 crossings (' +
      perFrame(many) +
      ' us/frame), ' +
      one.toFixed(2) +
      ' ms as one (' +
      perFrame(one) +
      ' us/frame)',
  );
  console.log(
    '     saved per burst: ' +
      ((many - one) * 1000).toFixed(0) +
      ' us, ' +
      ((100 * (many - one)) / many).toFixed(0) +
      '%',
  );
  // The gate is a ratio with room in it: a batch is a fifth of the work of forty
  // crossings in the crossing alone, and a run on a machine loaded by another
  // job can cost a factor but not a factor of three.
  check('one burst is cheaper than one crossing per pair', one < many * 0.85, {
    separateUs: Math.round(many * 1000),
    batchedUs: Math.round(one * 1000),
  });
}

report();
