/* Issue #239: what the no-X25519 fallback actually does.
 *
 * The comments promised that a page without WebCrypto X25519 "keeps the old
 * shape" and that "a mixed room still pairs". The code says otherwise, and the
 * only way to keep the prose honest is to drive the shipped modules and read
 * the frames back.
 *
 * What this pins, on the shipped modules and the real pq.wasm:
 *
 *   the bundle   on a page whose `crypto` has no `subtle`, `sealedSendPub` puts
 *                the long-term Ed25519 key in the bundle, and one base64 decode
 *                of the blob the relay forwards spells it: the fallback page is
 *                in the clear exactly as before #226.
 *   the knock    that page answers a curtain page's bundle with its own and no
 *                `idv`: it has no curtain key, so `sealedSendIdentity` returns
 *                at once. symmetric-probe
 *   the mixed    neither side ever learns the other's identity, so the pair
 *   pair         never starts, and nothing says so: the curtain page's hello is
 *                held on `ctlPending`, no frame goes back, no refusal is spoken,
 *                no identity failure is counted.
 *
 * Two module graphs are imported from one bundle with a distinct query string,
 * because `curtainReady` caches its probe per graph and the two pages need
 * opposite answers. `globalThis.crypto.subtle` is swapped between them: the page
 * that has it derives the curtain, the page that does not falls back, and each
 * keeps the answer it was given.
 *
 *   node client/tools/curtain-fallback-test.mjs
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { check, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const rootDir = path.resolve(clientDir, '..');
const srcDir = path.join(clientDir, 'src');
const wasmPath = path.join(rootDir, 'static/pq.wasm');

// The artifact is generated and gitignored: a tree that never ran ./build.sh
// says so and moves on rather than failing a checkout it never built.
if (!fs.existsSync(wasmPath)) {
  console.log('skip: no static/pq.wasm in this tree; run ./build.sh wasm to enable this test');
  process.exit(0);
}

const realCrypto = globalThis.crypto;
const realGetRandomValues = realCrypto.getRandomValues.bind(realCrypto);

// useCrypto installs a `crypto` with or without `subtle`, keeping the random
// source the wasm runtime and every sid still need.
function useCrypto(withSubtle) {
  const value = withSubtle
    ? realCrypto
    : { getRandomValues: realGetRandomValues, randomUUID: realCrypto.randomUUID };
  Object.defineProperty(globalThis, 'crypto', {
    value,
    configurable: true,
    writable: true,
  });
}

useCrypto(true);

// ------------------------------------------------------------- the client
// One bundle of the real sources, imported twice so each page has its own
// module state and its own cached probe.
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curtain-fallback-'));
const entry = path.join(bundleDir, 'entry.ts');
const bundle = path.join(bundleDir, 'pages.mjs');

const src = (name) => JSON.stringify(path.join(srcDir, name));

fs.writeFileSync(
  entry,
  [
    `export * as handshake from ${src('p2p/handshake.ts')};`,
    `export * as sealed from ${src('state/sealed.ts')};`,
    `export * as clientState from ${src('state/state.ts')};`,
    `export * as curtain from ${src('p2p/curtain.ts')};`,
    `export * as metrics from ${src('state/metrics.ts')};`,
  ].join('\n'),
  'utf8',
);

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

process.on('exit', () => {
  try {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

const bundleUrl = pathToFileURL(bundle).href;

// --------------------------------------------------------------- the wasm
// The module the sealed frames are built on: the same pq.wasm the page loads.
vm.runInThisContext(fs.readFileSync(path.join(rootDir, 'static/wasm_exec.js'), 'utf8'), {
  filename: 'wasm_exec.js',
});

globalThis.WebSocket = { OPEN: 1 };

// One page: a world of the bundle, its own per-call material, its long-term
// identity, and the socket it writes to.
async function page(query, self, sidByte) {
  const world = await import(bundleUrl + '?' + query);
  const { handshake, sealed, clientState, curtain, metrics } = world;
  const state = clientState.state;
  const j = (s) => JSON.parse(s);
  const call = j(globalThis.stanzePQ.gen());
  const id = j(globalThis.stanzePQ.idgen());
  const who = {
    world,
    handshake,
    sealed,
    state,
    metrics,
    self,
    call,
    id,
    sid: Buffer.alloc(16, sidByte).toString('base64'),
    wire: [],
  };
  who.identity = {
    xpub: call.xpub,
    ek: call.ek,
    xsk: sealed.b64d(call.xsk),
    dk: sealed.b64d(call.dk),
  };
  who.idKey = {
    pub: id.pub,
    kind: 'ed25519',
    fp: j(globalThis.stanzePQ.idfp(JSON.stringify({ id: id.pub }))).fp,
    sign: async (msg) => j(globalThis.stanzePQ.idsign(JSON.stringify({ seed: id.seed, msg }))).sig,
  };
  who.curtain = curtain;
  state.self = self;
  state.sid = who.sid;
  state.identity = who.identity;
  state.idKey = who.idKey;
  state.room = 'fallbackproof';
  state.leaving = false;
  state.ws = { readyState: 1, send: (raw) => who.wire.push(JSON.parse(raw)) };
  return who;
}

const unb64 = (s) => JSON.parse(Buffer.from(s, 'base64').toString('utf8'));

function drain(who) {
  const out = who.wire.map((frame) => ({ ...frame, obj: unb64(frame.b) }));
  who.wire.length = 0;
  return out;
}

// The module the sealed frames are built on: the same pq.wasm the page loads.
const go = new globalThis.Go();
const started = await WebAssembly.instantiate(fs.readFileSync(wasmPath), go.importObject);
go.run(started.instance);
while (!globalThis.stanzePQ || !globalThis.stanzePQ.gen) await new Promise((r) => setTimeout(r, 5));

// The curtain page is imported and probed while `subtle` is there; the fallback
// page is imported and probed after it is taken away. The probe is cached per
// module graph, which is the only reason two pages can disagree about the same
// global: warm both answers here, then the runtime's real crypto can return and
// the fallback page still reads its own cached "no".
const CURTAIN = await page('curtain', '111111111111', 1);
check(
  'the curtain page, which has crypto.subtle, can derive the curtain',
  (await CURTAIN.curtain.curtainReady()) === true,
);

useCrypto(false);
const FALLBACK = await page('fallback', '999999999999', 2);
check(
  'a page with no crypto.subtle cannot derive the curtain',
  (await FALLBACK.curtain.curtainReady()) === false,
);
useCrypto(true);

// ------------------------------------------------------- the lying sentence
// probeCurtain is the question itself, and it is the only thing that separates
// the two pages: it really imports an X25519 PKCS8 key rather than checking
// that `subtle` exists, so a browser with every other algorithm and not this one
// is given the honest answer.
check(
  'the probe refuses a subtle that rejects X25519',
  (await CURTAIN.curtain.probeCurtain({
    importKey: () => Promise.reject(new Error('Unsupported algorithm')),
  })) === false,
);
check(
  'and the curtain page, asked again, still says yes',
  (await CURTAIN.curtain.probeCurtain(realCrypto.subtle)) === true,
);

// ------------------------------------------------------------ the bundle
// The fallback page's own bundle, read the way the relay reads it.
{
  FALLBACK.state.peers.clear();
  FALLBACK.wire.length = 0;
  await FALLBACK.handshake.sealedSendPub(null);
  const [frame] = drain(FALLBACK).filter((f) => f.t === 'enc');
  const text = frame ? Buffer.from(frame.b, 'base64').toString('utf8') : '';

  check('the fallback page still sends one bundle', !!frame, frame && frame.t);
  check(
    'and that bundle carries the long-term key',
    !!frame && frame.obj && frame.obj.id === FALLBACK.id.pub,
    frame && frame.obj && Object.keys(frame.obj),
  );
  // The issue's own reading: the relay holds base64, and base64 of UTF-8 JSON
  // spells the key. This is the sentence the comments got wrong.
  check('one base64 decode of the relay blob spells the key', text.includes(FALLBACK.id.pub), {
    decodedBytes: text.length,
    keyChars: FALLBACK.id.pub.length,
  });
  check(
    'nor does the fallback page send an idv frame',
    !drain(FALLBACK).some((f) => f.obj && f.obj.k === 'idv'),
  );
}

// ------------------------------------------------------- the mixed pair
// The curtain page's bundle reaches the fallback page, and the fallback page
// answers with its own bundle and nothing else.
{
  CURTAIN.state.peers.clear();
  CURTAIN.wire.length = 0;
  await CURTAIN.handshake.sealedSendPub(null);
  const [curtainBundle] = drain(CURTAIN);

  FALLBACK.state.peers.clear();
  FALLBACK.wire.length = 0;
  FALLBACK.handshake.sealedHandleOpaque(CURTAIN.self, curtainBundle.b);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const answer = drain(FALLBACK);
  const kinds = answer.map((f) => f.obj && f.obj.k);
  const peerOnFallback = FALLBACK.state.peers.get(CURTAIN.self);

  check('the fallback page answers the bundle with its own', kinds.includes('pub'), kinds);
  check('it sends no identity frame, because it has no curtain', !kinds.includes('idv'), kinds);
  check(
    'so it holds no identity for the curtain page',
    !!peerOnFallback && peerOnFallback.pub && !peerOnFallback.pub.id,
    peerOnFallback && peerOnFallback.pub && peerOnFallback.pub.sid,
  );
  check(
    'and it starts no handshake of its own',
    !kinds.includes('hello') && !kinds.includes('ok'),
    kinds,
  );

  // The curtain page takes the fallback bundle: `id` is in it, so it runs the
  // handshake directly on it, as the old code did. It never sends its own
  // identity, because `sealedOnPub` sees a carried id and stops there.
  CURTAIN.handshake.sealedHandleOpaque(FALLBACK.self, answer.find((f) => f.obj.k === 'pub').b);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const curtainOut = drain(CURTAIN);
  const curtainKinds = curtainOut.map((f) => f.obj && f.obj.k);
  const hello = curtainOut.find((f) => f.obj && f.obj.k === 'hello') || null;
  const idv = curtainOut.find((f) => f.obj && f.obj.k === 'idv') || null;

  check('the curtain page takes the old shape and starts a handshake', !!hello, curtainKinds);
  // This is the half of the deadlock the comments never mentioned: the curtain
  // page is satisfied by the identity in the bundle and hands over none of its
  // own, so the fallback page is left with nothing to check the hello against.
  check('and offers no identity of its own, having found one in the bundle', !idv, curtainKinds);

  // The fallback page receives that hello with no identity for its peer: held.
  FALLBACK.state.notice = '';
  const failuresBefore = FALLBACK.metrics.counters.identityFailures;
  if (idv) FALLBACK.handshake.sealedHandleOpaque(CURTAIN.self, idv.b);
  if (hello) FALLBACK.handshake.sealedHandleOpaque(CURTAIN.self, hello.b);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const fallbackOut = drain(FALLBACK);
  const held = FALLBACK.state.peers.get(CURTAIN.self);

  check('the fallback page sends nothing back to the hello', fallbackOut.length === 0, {
    kinds: fallbackOut.map((f) => f.obj && f.obj.k),
  });
  check('the hello is held, not refused', !!held && held.ctlPending.length > 0, {
    held: held && held.ctlPending.length,
  });
  check('no refusal is spoken, so nobody is told', !FALLBACK.state.notice, FALLBACK.state.notice);
  check(
    'no identity failure is counted either',
    FALLBACK.metrics.counters.identityFailures === failuresBefore,
    FALLBACK.metrics.counters.identityFailures,
  );
  check('and the pair still has no keys', !!held && !held.keys, { keys: !!(held && held.keys) });
}

report();
