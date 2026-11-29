/* Issue #197: the padding ladder, measured on the real page.
 *
 * Every sealed application frame is padded to a fixed bucket before it is
 * sealed, and the bucket is the only size the relay can observe. The question
 * this file answers is not "is the code right" but "what does the relay learn",
 * so it drives the real `sealedSend` and reads the bytes that reach the socket,
 * not an estimate of them.
 *
 * The chain is three encodes deep: the plaintext is padded, sealed (blob =
 * plaintext + 1 version byte + 12 nonce + 16 tag), base64'd into the app frame
 * `{k:'app',q,b}`, and that app frame is base64'd again inside the socket frame
 * `{t:'enc',to,b}`. A small frame pays base64 twice, which is why a 128-byte
 * plaintext leaves as a 354-byte socket frame and a 512-byte one as 1038.
 *
 * The sealer is a stub that answers a blob of exactly the size the real module
 * answers -- the plaintext plus the 29 fixed bytes of the sealed shape -- so the
 * sizes are the real sizes and this file runs without the generated artifacts.
 * When `static/pq.wasm` is there it is loaded over the stub and every measured
 * frame is sealed a second time by the real module: the two must agree byte for
 * byte, or the stub has drifted from the shape it stands in for.
 *
 * What is asserted:
 *
 *   1. A 40-character chat line leaves the page under 200 bytes of blob and
 *      under 400 bytes on the socket -- the issue's acceptance, in real bytes.
 *   2. Two payloads that differ in the clear, on the same rung, leave the page
 *      as the same bytes: a hand raise (18 B) and a twenty-character chat (70 B)
 *      are one frame to the relay, and so are a file offer and a file accept.
 *   3. The class split is what the ladder says it is: the short kinds are one
 *      size, and every kind on a larger rung really is larger in the clear.
 *   4. The set of observable sizes is bounded by the ladder, not by the payload:
 *      a handful of sizes for a whole population of frame kinds.
 *   5. padRoundTripOk still passes, and every frame reads back whole: the filler
 *      is dropped by the receiver and the payload is untouched.
 *
 *   node client/tools/pad-ladder-test.mjs
 *
 * PAIR_SRC points the harness at another copy of the sources, which is how this
 * file is run against the tree before a change and shown to fail on it.
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const treeDir = path.resolve(here, '..', '..');
const wasmPath = path.join(treeDir, 'static', 'pq.wasm');
const execPath = path.join(treeDir, 'static', 'wasm_exec.js');

const sealed = client.sealed;
useState();

// The socket is a string in this test: `send` puts the frame it is handed here,
// so the measurement is the frame the relay parses, not one this file rebuilt.
let socketFrame = '';
state.ws = {
  readyState: 1,
  send: (text) => {
    socketFrame = String(text);
  },
};

const peer = pair('aaaaaaaaaaaa');
peer.keys = {
  sendMedia: new Uint8Array(32).fill(1),
  recvMedia: new Uint8Array(32).fill(1),
  sendChat: new Uint8Array(32).fill(1),
  recvChat: new Uint8Array(32).fill(1),
};
peer.waiting = false;

const NOW = 1750000000000;
const id = (n) => String(n).padStart(12, 'a');

// ---- the sealer, and the plaintext it was handed
//
// SEALED_OVERHEAD is the shape `pq.Seal` writes: one version byte, a 12-byte
// nonce and a 16-byte tag, in front of and behind the plaintext. The stub
// answers that size, so every length below is the length the real module gives.
const SEALED_OVERHEAD = 1 + 12 + 16;

let handed = null;

function stubSeal(json) {
  const input = JSON.parse(json);
  const blob = Buffer.alloc(Buffer.from(input.pt, 'base64').length + SEALED_OVERHEAD, 7);
  blob[0] = 1;
  return JSON.stringify({ b: blob.toString('base64') });
}

globalThis.stanzePQ = { ...globalThis.stanzePQ, seal: stubSeal };

// sealOne sends one frame and reads the chain back out of the socket frame.
function sealOne(obj) {
  socketFrame = '';
  sealed.sealedSend(peer, obj);
  if (!socketFrame) throw new Error('no frame reached the socket');
  const outer = JSON.parse(socketFrame);
  const appText = Buffer.from(outer.b, 'base64').toString('utf8');
  const app = JSON.parse(appText);
  const blob = Buffer.from(app.b, 'base64');
  return {
    clear: Buffer.byteLength(JSON.stringify(obj), 'utf8'),
    socket: socketFrame.length,
    charged: appText.length, // what the relay charges: len(m.B)
    blob: blob.length,
  };
}

function frame(seal, obj) {
  globalThis.stanzePQ.seal = (json) => {
    handed = Buffer.from(JSON.parse(json).pt, 'base64');
    return seal(json);
  };
  handed = null;
  const m = sealOne(obj);
  m.padded = handed.length;
  m.text = handed.toString('utf8');
  return m;
}

// ------------------------------------------------------------ the frame kinds
//
// The application channel's population, each at a realistic size. A kind that is
// missing here is a kind whose size nothing in this tree pins, so this map is the
// place to add one.
const KINDS = {
  hand: { k: 'hand', v: 0 },
  lower: { k: 'lower' },
  gateq: { k: 'gateq' },
  claimq: { k: 'claimq' },
  mute: { k: 'mute', of: id(2) },
  kick: { k: 'kick', of: id(2) },
  gate: { k: 'gate', v: 'v'.repeat(8), n: 3 },
  name: { k: 'name', n: 'alpha' },
  'asr s:on': { k: 'asr', s: 'on' },
  'file offer': {
    k: 'file',
    a: 'offer',
    x: '0123456789abcdef',
    n: 'p.png',
    z: 4096,
    m: 'image/png',
  },
  'file accept': { k: 'file', a: 'accept', x: '0123456789abcdef' },
  'file cancel': { k: 'file', a: 'cancel', x: '0123456789abcdef' },
  st: { k: 'st', n: 'door', v: 1, c: 1 },
  evt: { k: 'evt', n: 'door', d: { n: 'a' } },
  cand: {
    k: 'cand',
    c: {
      candidate: 'candidate:1 1 udp 2122260223 192.168.1.10 54321 typ host',
      sdpMid: '0',
      sdpMLineIndex: 0,
    },
  },
  'chat 20': { k: 'chat', n: 'alpha', x: 'a'.repeat(20), ts: NOW },
  'chat 40': { k: 'chat', n: 'alpha', x: 'a'.repeat(40), ts: NOW },
  'talks 4': { k: 'talks', ids: [id(1), id(2), id(3), id(4)] },
  'chat 200': { k: 'chat', n: 'alpha', x: 'a'.repeat(200), ts: NOW },
  'talks 16': { k: 'talks', ids: Array.from({ length: 16 }, (_, i) => id(i)) },
  state: {
    k: 'state',
    mic: false,
    cam: false,
    deaf: false,
    screen: false,
    hand: false,
    ts: NOW,
    status: 'online',
    pad: 1,
    outFilter: 'off',
    inFilter: 'off',
  },
  'asr 400': { k: 'asr', n: 'c', x: 'z'.repeat(400) },
  'chat 500': { k: 'chat', n: 'alpha', x: 'a'.repeat(500), ts: NOW },
};

const measured = {};
for (const [name, obj] of Object.entries(KINDS)) measured[name] = frame(stubSeal, obj);

// ---- the stub agrees with the real module, when the module is there
if (fs.existsSync(wasmPath) && fs.existsSync(execPath)) {
  vm.runInThisContext(fs.readFileSync(execPath, 'utf8'), { filename: 'wasm_exec.js' });
  const go = new globalThis.Go();
  const instantiated = await WebAssembly.instantiate(fs.readFileSync(wasmPath), go.importObject);
  go.run(instantiated.instance); // the Go runtime does not return
  const started = Date.now();
  while (!globalThis.stanzePQ.real && Date.now() - started < 20000) {
    await new Promise((r) => setTimeout(r, 20));
    if (globalThis.stanzePQ.seal && globalThis.stanzePQ.seal !== stubSeal)
      globalThis.stanzePQ.real = true;
  }
  if (!globalThis.stanzePQ.real) {
    console.log("SKIP  the wasm module did not start; the sizes are the stub's");
  } else {
    const realSeal = globalThis.stanzePQ.seal;
    let agree = 0;
    let disagree = null;
    for (const [name, obj] of Object.entries(KINDS)) {
      const real = frame(realSeal, obj);
      if (real.socket === measured[name].socket && real.blob === measured[name].blob) agree++;
      else if (!disagree) disagree = { name, real: real.blob, stub: measured[name].blob };
    }
    check(
      'the size stub agrees with the real pq.wasm on every frame kind',
      agree === Object.keys(KINDS).length,
      disagree || { agree },
    );
  }
}

// ---- 1. the issue's own acceptance, in real bytes
{
  const chat = measured['chat 40'];
  check('a 40-character chat line leaves the page under 200 bytes of blob', chat.blob < 200, {
    blob: chat.blob,
  });
  check('the same line is under 400 bytes on the socket', chat.socket < 400, {
    socket: chat.socket,
  });
  check('and it is the smallest rung, not a 512-byte plaintext', chat.padded === 128, {
    padded: chat.padded,
  });
}

// ---- 2. two payloads that differed in the clear are one frame on the wire
{
  const hand = measured.hand;
  const one = measured['chat 20'];
  const accept = measured['file accept'];
  const offer = measured['file offer'];
  check('a hand raise and a twenty-character chat differ in the clear', hand.clear !== one.clear, {
    hand: hand.clear,
    chat: one.clear,
  });
  check(
    'and the relay sees one size for both',
    hand.socket === one.socket && hand.padded === one.padded,
    { hand: hand.socket, chat: one.socket },
  );
  check(
    'a file offer of a real name and type and a file accept are one frame too',
    accept.socket === offer.socket && accept.padded === offer.padded,
    { accept: accept.socket, offer: offer.socket },
  );
  check(
    'a candidate and a name are the same frame as a hand raise',
    measured.cand.socket === hand.socket && measured.name.socket === hand.socket,
    { cand: measured.cand.socket, name: measured.name.socket },
  );
}

// ---- 3. the class split is bounded by the ladder, not by the payload
{
  const sizes = new Set(Object.values(measured).map((m) => m.socket));
  check('the observable sizes are a short list', sizes.size <= 6, {
    sizes: [...sizes].sort((a, b) => a - b),
  });
  const short = Object.entries(measured).filter(([, m]) => m.padded === 128);
  const long = Object.entries(measured).filter(([, m]) => m.padded > 128);
  check('most kinds share the smallest rung', short.length >= 15, {
    short: short.length,
    long: long.length,
  });
  check(
    'every kind on a larger rung really is longer in the clear than that rung',
    long.every(([, m]) => m.clear + 6 > 128),
    long.map(([n, m]) => n + ':' + m.clear),
  );
  check(
    'the smallest rung is not bigger than a 128-byte frame needs',
    Math.max(...short.map(([, m]) => m.clear)) + 6 <= 128,
    { widest: Math.max(...short.map(([, m]) => m.clear)) },
  );
}

// ---- 4. the round trip: nothing on a rung is lost or reshaped
{
  check('padRoundTripOk still passes', sealed.padRoundTripOk() === true);
  let all = true;
  for (const [name, obj] of Object.entries(KINDS)) {
    const back = JSON.parse(measured[name].text);
    delete back[sealed.PAD_KEY];
    if (JSON.stringify(back) !== JSON.stringify(obj)) all = false;
  }
  check('every padded frame reads back as the object it was', all);
}

// ---- 5. the filler key cannot be forged
{
  let threw = false;
  try {
    sealed.sealedSend(peer, { k: 'chat', p: 'A'.repeat(10) });
  } catch {
    threw = true;
  }
  check('a frame may not use the filler key for content', threw);
}

report();
