/* Issue #275: two fallback pages, which is what CI actually runs.
 *
 * `mixed engines` has been red on main since 39266d4 and every e2e step that
 * runs three pages in a room fails the same way: three pages join, every peer
 * sits at `none/`, no pair ever reaches connected. The cause is not the mixing.
 *
 * The curtain needs WebCrypto X25519, which shipped in Chrome 133 / Firefox 132
 * / Safari 17.4. CI's runners have Chrome 129 and Firefox 130, so EVERY page in
 * every CI run answers `curtainReady() === false` and takes the fallback shape -
 * the one that puts the long-term key back in the clear bundle. A same-engine
 * trio in CI is three fallback pages, not three curtain pages, and that case had
 * no test at all: curtain-fallback-test.mjs pins one curtain page against one
 * fallback page, which is the mixed deadlock, and nothing pinned two fallback
 * pages against each other.
 *
 * This file is that missing case. Two pages, both with `crypto` that has no
 * `subtle`, driven through the shipped modules and the real pq.wasm:
 *
 *   knock   each sends a bundle carrying its long-term key in the clear
 *   answer  each answers the other's bundle with its own, once
 *   start   a hello crosses one way and an ok comes back
 *   keys    both sides hold keys, and the pair is proven
 *
 * If the pair stops short, the check that fails names the frame that did not
 * cross, which is the thing the e2e log could not say.
 *
 *   node client/tools/curtain-two-fallback-test.mjs
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { check, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const rootDir = path.resolve(clientDir, '..');
const srcDir = path.join(clientDir, 'src');
const wasmPath = path.join(rootDir, 'static/pq.wasm');

// The artifact is generated and gitignored: a tree that never ran ./build.sh
// says so rather than failing a checkout it never built.
if (!fs.existsSync(wasmPath)) {
  console.log('skip: no static/pq.wasm in this tree; run ./build.sh wasm to enable this test');
  process.exit(0);
}

const realCrypto = globalThis.crypto;
const realGetRandomValues = realCrypto.getRandomValues.bind(realCrypto);

// useCrypto installs a `crypto` with or without `subtle`, keeping the random
// source the wasm runtime and every sid still need. A page built with no
// `subtle` is CI's browser: WebCrypto present, X25519 absent.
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

// ------------------------------------------------------------- the client
// One bundle of the real sources, imported twice so each page has its own module
// state and its own cached probe.
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curtain-two-fallback-'));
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
const vm = await import('node:vm');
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
    curtain,
    metrics,
    state,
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
  state.self = self;
  state.sid = who.sid;
  state.identity = who.identity;
  state.idKey = who.idKey;
  state.room = 'twofallback';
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

// Both pages are imported with no `subtle`: this is CI's browser. The probe is
// cached per module graph, and both graphs get the same honest "no".
useCrypto(false);
const A = await page('a', 'aaaaaaaaaaaa', 3);
const B = await page('b', 'bbbbbbbbbbbb', 4);

check(
  'a page with no WebCrypto X25519 cannot derive the curtain (CI Chrome 129)',
  (await A.curtain.curtainReady()) === false,
);
check(
  'and the second page is in the same shape (CI Firefox 130)',
  (await B.curtain.curtainReady()) === false,
);

// ------------------------------------------------------------- the knock
// Both pages broadcast a bundle. Neither has a curtain, so each carries its
// long-term key in the clear.
A.wire.length = 0;
B.wire.length = 0;
await A.handshake.sealedSendPub(null);
await B.handshake.sealedSendPub(null);
const knockA = drain(A);
const knockB = drain(B);

check('the first fallback page knocks with one bundle', knockA.length === 1, knockA.length);
check('the second does too', knockB.length === 1, knockB.length);
check(
  'and each bundle carries the long-term key, because neither can seal it',
  knockA[0].obj.id === A.id.pub && knockB[0].obj.id === B.id.pub,
  { a: !!knockA[0].obj.id, b: !!knockB[0].obj.id },
);

// ------------------------------------------------------------- the answer
// Each takes the other's bundle. `carried` is set on both, so each starts a
// handshake directly on the identity it was given, and neither has a curtain to
// send an `idv` under.
A.handshake.sealedHandleOpaque(B.self, knockB[0].b);
B.handshake.sealedHandleOpaque(A.self, knockA[0].b);
await new Promise((r) => setTimeout(r, 600));

const answerA = drain(A);
const answerB = drain(B);
const kindsA = answerA.map((f) => f.obj && f.obj.k);
const kindsB = answerB.map((f) => f.obj && f.obj.k);

check(
  'the first page holds the second identity from the bundle',
  !!A.state.peers.get(B.self)?.pub?.id,
  A.state.peers.get(B.self)?.pub?.id ? 'held' : 'missing',
);
check(
  'and the second holds the first',
  !!B.state.peers.get(A.self)?.pub?.id,
  B.state.peers.get(A.self)?.pub?.id ? 'held' : 'missing',
);
check(
  'neither sends an identity frame, having no curtain',
  !kindsA.includes('idv') && !kindsB.includes('idv'),
  {
    a: kindsA,
    b: kindsB,
  },
);
check('one side starts the handshake', kindsA.includes('hello') || kindsB.includes('hello'), {
  a: kindsA,
  b: kindsB,
});

// ------------------------------------------------------------- the ok
// Whoever got the hello answers it. The identity each side checks against is the
// one the bundle carried, which is the whole point of the fallback shape.
const helloFromA = answerA.find((f) => f.obj.k === 'hello');
const helloFromB = answerB.find((f) => f.obj.k === 'hello');
if (helloFromA) B.handshake.sealedHandleOpaque(A.self, helloFromA.b);
if (helloFromB) A.handshake.sealedHandleOpaque(B.self, helloFromB.b);
await new Promise((r) => setTimeout(r, 600));

const okA = drain(A).filter((f) => f.obj.k === 'ok');
const okB = drain(B).filter((f) => f.obj.k === 'ok');
const ok = helloFromA ? okB : okA;

check('the hello is answered with an ok', ok.length === 1, {
  fromA: okA.length,
  fromB: okB.length,
});

const responder = helloFromA ? B : A;
const initiator = helloFromA ? A : B;
if (ok[0]) initiator.handshake.sealedHandleOpaque(responder.self, ok[0].b);
await new Promise((r) => setTimeout(r, 600));

const pairOnInitiator = initiator.state.peers.get(responder.self);
const pairOnResponder = responder.state.peers.get(initiator.self);

check('the initiator holds keys after the ok', !!pairOnInitiator?.keys, {
  keys: !!pairOnInitiator?.keys,
});
// The responder builds its keys when it answers, so `keys` is already set there:
// there is no separate promise to wait on for it.
check('and so does the responder', !!pairOnResponder?.keys, {
  keys: !!pairOnResponder?.keys,
});
check('the initiator is told whose key it proved', !!pairOnInitiator?.proven, {
  proven: !!pairOnInitiator?.proven,
  pending: pairOnInitiator?.ctlPending?.length ?? 0,
});
check(
  'and nothing was left held for want of an identity',
  (pairOnInitiator?.ctlPending?.length ?? 0) === 0,
  { pending: pairOnInitiator?.ctlPending?.length ?? 0 },
);
check(
  'no identity failure was counted on either side',
  A.metrics.counters.identityFailures === 0 && B.metrics.counters.identityFailures === 0,
  { a: A.metrics.counters.identityFailures, b: B.metrics.counters.identityFailures },
);

report();
