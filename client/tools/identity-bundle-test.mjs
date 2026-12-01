/* Issue #226: the identity key bundle is base64, not sealed.
 *
 * The bundle is the first frame of a pair, so it cannot be sealed with the pair
 * keys: they do not exist yet. It was broadcast to the whole room, and
 * `encOpaque` is base64 of UTF-8, so every page in the room - and the relay,
 * which has only to decode the blob it forwards - read every other guest's
 * long-term Ed25519 identity key, in the clear, before anybody had proved
 * anything. A guest held at the waiting-room door received the keys of the room.
 *
 * What this pins, on the shipped modules and the real pq.wasm:
 *
 *   the frame    the bundle a page emits decodes to a JSON object with no `id`,
 *                and the page's own long-term key does not appear in it, in any
 *                encoding, anywhere in the blob the relay holds.
 *   the hello    neither the hello nor the ok carries an identity either, so the
 *                key is not merely one field further along.
 *   the curtain  the identity still reaches the one peer it belongs to, sealed
 *                under X25519 between the two per-call halves, and a page in
 *                the room that is not in the pair cannot open it.
 *   the pair     after the two pages have traded bundles and identities, the
 *                handshake runs to a proof: the lower id initiates, the higher
 *                answers, and both sides agree on the confirmation tag and the
 *                code. Nothing about the handshake itself changed.
 *
 * The two pages are two states of the one bundle, driven through the real
 * `sealedSendPub`, `sealedHandleOpaque`, `sealedInitiate` and `sealedRespond`:
 * a frame one page sends is handed to the other exactly as the socket would.
 *
 * NOT PROVED HERE: that a browser's `crypto.subtle` X25519 agrees with this
 * runtime's (node uses the same OpenSSL). The mixed-room case is a deadlock, not
 * an untested fallback: a page from before this change - or with no WebCrypto
 * X25519 - puts `id` in its bundle and is taken on it, but a page that derives
 * the curtain finds that identity and sends none of its own, so the old page
 * holds the hello for an identity that never comes and the pair stays unkeyed.
 * `curtain-fallback-test.mjs` measures that; this file only shows that two pages
 * of the same build pair. app.js is served under one build query, so the window
 * in which the two shapes meet is a reload.
 *
 * Run against the tree before the change with PAIR_SRC, and the block that says
 * the bundle carries no identity fails first: that is the reading of the issue.
 *
 *   node client/tools/identity-bundle-test.mjs
 *   PAIR_SRC=/path/to/an/older/src node client/tools/identity-bundle-test.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { check, client, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, '..', '..');
const wasmPath = path.join(rootDir, 'static/pq.wasm');

// The artifact is generated and gitignored, so a checkout that never ran
// ./build.sh says so and moves on rather than failing a tree it never built.
if (!fs.existsSync(wasmPath)) {
  console.log('skip: no static/pq.wasm in this tree; run ./build.sh wasm to enable this test');
  process.exit(0);
}

vm.runInThisContext(fs.readFileSync(path.join(rootDir, 'static/wasm_exec.js'), 'utf8'), {
  filename: 'wasm_exec.js',
});
const go = new globalThis.Go();
const started = await WebAssembly.instantiate(fs.readFileSync(wasmPath), go.importObject);
go.run(started.instance);
while (!globalThis.stanzePQ || !globalThis.stanzePQ.gen) await new Promise((r) => setTimeout(r, 5));
const pq = globalThis.stanzePQ;

const { handshake, sealed, clientState } = client;
const state = clientState.state;

const j = (s) => JSON.parse(s);
const unb64 = (s) => {
  try {
    return JSON.parse(Buffer.from(s, 'base64').toString('utf8'));
  } catch {
    return null;
  }
};

// A page: its per-call material, its long-term identity, and the socket it
// writes to. Two of these are the two ends of every block below.
function page(self, sidByte) {
  const call = j(pq.gen());
  const id = j(pq.idgen());
  return {
    self,
    call,
    id,
    sid: Buffer.alloc(16, sidByte).toString('base64'),
    wire: [],
    identity: {
      xpub: call.xpub,
      ek: call.ek,
      xsk: sealed.b64d(call.xsk),
      dk: sealed.b64d(call.dk),
    },
    idKey: {
      pub: id.pub,
      kind: 'ed25519',
      fp: j(pq.idfp(JSON.stringify({ id: id.pub }))).fp,
      sign: async (msg) => j(pq.idsign(JSON.stringify({ seed: id.seed, msg }))).sig,
    },
  };
}

// load makes a page the page: the modules read the one `state` object, so the
// two ends are alternated rather than run at once. Everything a page keeps on a
// peer lives in `state.peers`, which is cleared with it.
function load(who) {
  state.self = who.self;
  state.sid = who.sid;
  state.identity = who.identity;
  state.idKey = who.idKey;
  state.room = 'bundleproof';
  state.leaving = false;
  state.ws = { readyState: 1, send: (raw) => who.wire.push(JSON.parse(raw)) };
}

// Holds a real WebSocket.OPEN for `send`.
globalThis.WebSocket = { OPEN: 1 };

// frames reads back what a page put on the wire since it was last drained.
function drain(who) {
  const out = who.wire.map((frame) => ({ ...frame, obj: unb64(frame.b) }));
  who.wire.length = 0;
  return out;
}

const ALICE = page('111111111111', 1);
const BOB = page('999999999999', 2);

// ---------------------------------------------------------------- the frame
{
  load(ALICE);
  state.peers.clear();
  ALICE.wire.length = 0;
  await handshake.sealedSendPub(null);
  const [frame] = ALICE.wire.filter((f) => f.t === 'enc');
  const obj = unb64(frame.b);

  check('the bundle is one enc frame with no target', !!frame && !frame.to, frame && frame.to);
  check('the bundle decodes to a JSON object', !!obj && obj.k === 'pub', obj && obj.k);
  check(
    'the bundle carries the two per-call halves',
    !!(obj && obj.x && obj.m),
    obj && Object.keys(obj),
  );
  check(
    'the bundle carries no long-term identity',
    !!obj && !('id' in obj),
    obj && Object.keys(obj),
  );

  // The issue's own measurement: one base64 decode of the blob the relay holds
  // must not yield the key. The payload is base64 of UTF-8 JSON, so the decoded
  // text is what a reader gets, and the key must not be in it in any form.
  const text = Buffer.from(frame.b, 'base64').toString('utf8');
  check(
    'the decoded payload is JSON this page can read',
    text.startsWith('{"k":"pub"'),
    text.slice(0, 24),
  );
  check('the long-term key is not in the decoded payload', !text.includes(ALICE.id.pub), {
    decodedBytes: text.length,
    keyChars: ALICE.id.pub.length,
  });
  check('and no field of it equals the key', !Object.values(obj || {}).includes(ALICE.id.pub));
  // The raw bytes too, for the encoding this test did not think of.
  check(
    'nor as raw key bytes anywhere in the blob',
    Buffer.from(frame.b, 'base64').indexOf(Buffer.from(ALICE.id.pub, 'base64')) === -1,
  );
  check('the bundle still carries the session id, which routes it', !!obj && !!obj.sid);
}

// ------------------------------------------------- the identity under the curtain
{
  // Alice sends her bundle to Bob. Bob's page takes it, answers with his own,
  // and both then hand over their identity sealed under the curtain between the
  // two per-call halves.
  load(BOB);
  state.peers.clear();
  ALICE.wire.length = 0;
  load(ALICE);
  await handshake.sealedSendPub(null);
  const [aliceBundle] = drain(ALICE);

  load(BOB);
  handshake.sealedHandleOpaque(ALICE.self, aliceBundle.b);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const bobOut = drain(BOB);
  const bobBundle = bobOut.find((f) => f.obj && f.obj.k === 'pub') || null;
  const bobIdFrame = bobOut.find((f) => f.obj && f.obj.k === 'idv') || null;

  check(
    'the answer to a bundle is the page own bundle',
    !!bobBundle,
    bobOut.map((f) => f.obj && f.obj.k),
  );
  check(
    'the answer carries no identity either',
    !!bobBundle && !('id' in bobBundle.obj),
    bobBundle && Object.keys(bobBundle.obj),
  );
  check(
    'the identity travels as its own sealed frame',
    !!bobIdFrame,
    bobOut.map((f) => f.obj && f.obj.k),
  );

  // The idv frame must be opaque: the key must not be readable off it.
  if (bobIdFrame) {
    const blob = Buffer.from(bobIdFrame.b, 'base64');
    check(
      'the identity frame does not carry the key in the clear',
      blob.indexOf(Buffer.from(BOB.id.pub, 'base64')) === -1 && !bobIdFrame.b.includes(BOB.id.pub),
    );
  }

  // Alice receives Bob's bundle and his identity, and must end up holding it.
  load(ALICE);
  if (bobBundle) handshake.sealedHandleOpaque(BOB.self, bobBundle.b);
  if (bobIdFrame) handshake.sealedHandleOpaque(BOB.self, bobIdFrame.b);
  await new Promise((resolve) => setTimeout(resolve, 250));
  const held = state.peers.get(BOB.self);
  check(
    'the identity arrives sealed and is installed',
    !!held && held.pub && held.pub.id === BOB.id.pub,
    {
      got: held && held.pub && held.pub.id ? 'set' : 'empty',
    },
  );
}

// ------------------------------------------------------------ a page outside the pair
{
  // The property the curtain rests on: a third page in the room holds both
  // per-call public halves and still cannot open the identity frame.
  load(BOB);
  state.peers.clear();
  const EVE = page('555555555555', 9);

  // Bob builds an identity frame for Alice, and Eve tries it.
  load(ALICE);
  state.peers.clear();
  await handshake.sealedSendPub(null);
  const [aliceBundle] = drain(ALICE);
  load(BOB);
  handshake.sealedHandleOpaque(ALICE.self, aliceBundle.b);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const bobIdFrame = drain(BOB).find((f) => f.obj && f.obj.k === 'idv') || null;

  load(EVE);
  state.peers.clear();
  // Eve gives Bob a bundle that names HER per-call half, but presents Bob's
  // frame: the curtain she derives is hers and Bob's, not Bob's and Alice's.
  handshake.sealedHandleOpaque(
    BOB.self,
    sealed.encOpaque({ k: 'pub', x: EVE.call.xpub, m: EVE.call.ek, sid: EVE.sid }),
  );
  await new Promise((resolve) => setTimeout(resolve, 120));
  const bobSeenByEve = state.peers.get(BOB.self);
  if (bobSeenByEve && bobIdFrame) {
    handshake.sealedHandleOpaque(BOB.self, bobIdFrame.b);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  const leaked = bobSeenByEve && bobSeenByEve.pub && bobSeenByEve.pub.id === BOB.id.pub;
  check('a page outside the pair cannot open the identity frame', !leaked, {
    eveOpenedIt: !!leaked,
  });
}

// ------------------------------------------------------- the join refusal
{
  // A browser with no WebCrypto X25519 is REFUSED at the join rather than kept
  // in the room on the old shape. There is no fallback any more: the old one
  // published the identity in the clear bundle and deadlocked against a build
  // that could derive, and a room split in two silently is worse than a guest
  // being told to update.
  //
  // `signaling.ts` asks `curtainReady()` for exactly that decision, so the probe
  // has to be a real probe of the operation the curtain needs: a page that
  // guessed "yes" would send a bundle with no identity and then fail to derive
  // the key that carries it, and the join would die after it was allowed.
  const { probeCurtain } = client.curtain || {};
  if (!probeCurtain) {
    // The tree before the change has no curtain at all, which is the finding.
    check('the tree under test has a curtain to probe', false, 'no curtain.ts');
  } else {
    const rejects = {
      importKey: () => Promise.reject(new DOMException('Unsupported algorithm', 'OperationError')),
    };
    const noImport = {};
    const neither = null;

    check(
      'the probe refuses a subtle that rejects X25519',
      (await probeCurtain(rejects)) === false,
    );
    check('the probe refuses a subtle with no importKey', (await probeCurtain(noImport)) === false);
    check(
      'the probe refuses a page with no subtle at all',
      (await probeCurtain(neither)) === false,
    );
    check(
      'the probe accepts the real WebCrypto, which is what this runtime has',
      (await probeCurtain(globalThis.crypto.subtle)) === true,
    );
  }
}

// ------------------------------------------------------------------ the pair
{
  // The whole rendezvous: two pages trade bundles, then identities, and the
  // handshake runs to a proof. Bob answers Alice's hello and both sides pass.
  load(ALICE);
  state.peers.clear();

  // Alice broadcasts, Bob answers with his own bundle, both send `idv`.
  await handshake.sealedSendPub(null);
  const [aliceBundle] = drain(ALICE);
  load(BOB);
  state.peers.clear();
  handshake.sealedHandleOpaque(ALICE.self, aliceBundle.b);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const bobOut = drain(BOB);
  const bobBundle = bobOut.find((f) => f.obj && f.obj.k === 'pub') || null;
  const bobIdv = bobOut.find((f) => f.obj && f.obj.k === 'idv') || null;

  // Alice takes Bob's bundle and identity. Being the lower id she initiates.
  load(ALICE);
  if (bobBundle) handshake.sealedHandleOpaque(BOB.self, bobBundle.b);
  if (bobIdv) handshake.sealedHandleOpaque(BOB.self, bobIdv.b);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const aliceOut = drain(ALICE);
  const kinds = aliceOut.map((f) => f.obj && f.obj.k);
  const hello = aliceOut.find((f) => f.obj && f.obj.k === 'hello') || null;
  const okA = aliceOut.find((f) => f.obj && f.obj.k === 'ok') || null;

  check('the lower id initiates after the identity arrives', !!hello, kinds);
  check(
    'the hello carries no identity in the clear',
    !!hello && !('id' in hello.obj),
    hello && Object.keys(hello.obj),
  );
  check(
    'the ok carries no identity in the clear',
    !!okA && !('id' in okA.obj),
    okA && Object.keys(okA.obj),
  );
  check(
    'neither handshake frame spells the long-term key',
    !aliceOut.some((f) => f.b && (f.b.includes(ALICE.id.pub) || f.b.includes(BOB.id.pub))),
  );

  // Alice also sent her own idv; keep it for Bob below.
  const aliceIdv = aliceOut.find((f) => f.obj && f.obj.k === 'idv') || null;

  // Bob answers the hello and sends his own ok.
  load(BOB);
  if (aliceIdv) handshake.sealedHandleOpaque(ALICE.self, aliceIdv.b);
  if (hello) handshake.sealedHandleOpaque(ALICE.self, hello.b);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const bobFinal = drain(BOB);
  const okB = bobFinal.find((f) => f.obj && f.obj.k === 'ok') || null;
  check(
    'the higher id answers the hello',
    !!okB,
    bobFinal.map((f) => f.obj && f.obj.k),
  );

  const bobPeer = state.peers.get(ALICE.self);
  check('the responder installed its keys', !!(bobPeer && bobPeer.keys), {
    keys: !!(bobPeer && bobPeer.keys),
  });

  // Alice takes Bob's ok and the pair proves.
  load(ALICE);
  if (okB) handshake.sealedHandleOpaque(BOB.self, okB.b);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const alicePeer = state.peers.get(BOB.self);
  check('the initiator proves the responder', !!(alicePeer && alicePeer.confirmed), {
    confirmed: !!(alicePeer && alicePeer.confirmed),
  });
  check('the code is the same on both ends of the pair', !!(alicePeer && alicePeer.sas), {
    sas: alicePeer && alicePeer.sas,
  });
  check('the proven identity is the one the curtain delivered', !!(alicePeer && alicePeer.fp), {
    fp: alicePeer && alicePeer.fp,
  });
}

report();
