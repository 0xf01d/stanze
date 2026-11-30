/*
 The post-quantum handshake of a pair.
*/

import { state } from '../state/state.js';
import { counters } from '../state/metrics.js';

// The page state only this module owns: guesses spent, the derivation
// generation, the tries already stored, and one number per key agreement.
export const own = { passTries: 0, wGen: 0, passRecorded: 0, keyGen: 0 };

import { up } from '../state/hooks.js';
import { isAdmin, say } from '../state/util.js';
import { send } from '../ui/menu.js';
import { paintVolume, storedVolume } from '../state/volume.js';
import { disableMic, preparePeer } from '../audio/devices.js';
import { sealedSendState } from '../ui/flags.js';
import { setHand } from '../ui/flags.js';
import { connectPeer, ensurePeer, onCandidate, onDescription } from './peers.js';
import { chatHeard } from '../ui/chat.js';
import { sideOnFrame } from '../ui/whisper.js';
import { playSfx } from '../state/sfx.js';
import { fileDropPeer, fileOnMessage } from '../room/files.js';
import {
  b64d,
  b64e,
  chatAAD,
  decOpaque,
  encOpaque,
  pairLabel,
  pqCall,
  pqModule,
  sealUtf8,
  sealedOnOffer,
  sealedSendOpaque,
  proved,
  shortPeer,
  peerName,
} from '../state/sealed.js';
import {
  budgetStoreDelete,
  budgetStoreGet,
  budgetStorePut,
  fingerprint,
  paintPin,
  pinState,
  updatePinCount,
} from '../state/identity.js';
import { banRead } from './bans.js';
import { roomKeys, tookSuperseded } from './roomkey.js';
import { setTalks } from '../room/presence.js';
import { asrAnnounce, asrOnMessage } from '../audio/asr.js';
import { eventIn } from '../worky/events.js';
import { stAnswer, stAsk, stIn } from '../worky/mapstate.js';
// The gate value's counter is ordered by the same ceiling as every other one:
// bounds.ts COUNT_MAX, which mapstate.ts and gate.ts read too.
import { COUNT_MAX } from '../state/bounds.js';
import { legalPeerId } from '../state/config.js';
import { curtainAAD, curtainKey, curtainReady } from './curtain.js';
import {
  maybeAdmitHeld,
  sealedAnnounceName,
  sealedKick,
  onHandover,
  sealedOnAdmit,
  sealedOnClaim,
  sealedOnHeld,
  sealedOnIn,
  sealedOnKick,
  sealedOnState,
  sealedOnWait,
  sealedSendClaim,
  sealedSetE2E,
  sealedSetName,
} from './gate.js';
import { PAD_KEY } from '../state/sealed.js';
import { sealedSend, toSealed } from '../state/sealed.js';

// ------------------------------------------------------------- handshake
//
// The bundle carries the per-call keys and a session id fresh on every join,
// and no long-term identity (issue #226). The identity cannot go in it: the
// bundle is the pair's first frame, it cannot be sealed, and it is broadcast to
// the whole room, so a page that put its Ed25519 key in there published it to
// every guest and to the relay, which has only to base64-decode the blob it
// forwards. What the bundle does carry - `x`, `m` - is per-call and public by
// design.
//
// The identity crosses instead under the curtain: X25519 between the two
// per-call halves, which is the one secret a pair can have before the handshake
// keys exist. The handshake keys themselves cannot serve, because their KDF is
// salted with a transcript that already names both identities - so both
// identities have to be known before any key exists, and the curtain is the
// only pre-key channel there is. `sealedSendIdentity` puts our key under it,
// `sealedOnIdentity` takes the peer's, and the hello and the ok stop carrying
// an identity at all. Both sides send one, so whoever ends up initiating has
// the id it needs to build the transcript.
//
// A page that cannot derive the curtain (no WebCrypto X25519) keeps the old
// shape and puts `id` in its bundle, in the clear: the relay and every guest in
// the room read its long-term key, exactly as before #226. That page still
// pairs with another such page. It does NOT pair with a page that can derive
// the curtain: the fallback page sends no `idv` (it has no key to seal one
// under), the curtain page finds an identity in the bundle and sends none of its
// own, so the curtain page's hello reaches the fallback page with nothing to
// check it against and is held there for good — no refusal, no notice, no
// identity failure counted. Measured in client/tools/curtain-fallback-test.mjs.
export async function sealedSendPub(peer, clear = false) {
  if (!state.identity) return;
  // The fallback shape is decided before the bundle is built, not after: a page
  // that cannot derive the curtain sends its identity the old way, and a page
  // that can does not. Awaiting the probe here is what keeps the two honest.
  const curtain = await curtainReady();
  const bundle: any = {
    k: 'pub',
    x: state.identity.xpub,
    m: state.identity.ek,
    sid: state.sid,
  };
  // The fallback shape: a browser with no X25519 in WebCrypto cannot seal the
  // identity to the one peer, so it sends it where it always did — in the clear,
  // to the whole room. Only that page is in the clear, and only because it has
  // nowhere else to put it.
  // `nc` is "no curtain": this page cannot derive, so it cannot open a sealed
  // `idv` and its identity has to travel in the bundle. A page that CAN derive
  // answers such a peer in kind; without the mark it cannot tell that bundle
  // from one of its own, and two deriving pages answered each other forever.
  if (!curtain && state.idKey) Object.assign(bundle, { id: state.idKey.pub, nc: 1 });
  if (clear && state.idKey) bundle.id = state.idKey.pub;
  // The page may have joined, or left, while the probe resolved.
  if (!state.identity) return;
  if (peer) {
    // One bundle per peer per rendezvous: a page that answers a bundle with its
    // own must not be answered again, or two pages would trade bundles forever.
    peer.sentBundle = state.sid;
    sealedSendOpaque(peer.id, bundle);
  } else send({ t: 'enc', b: encOpaque(bundle) });
}

// ------------------------------------------------------------- the curtain
//
// The identity crosses under a secret the relay does not hold: X25519 between
// the two per-call halves, which is the one thing a pair can share before its
// handshake keys exist (curtain.ts). `sealedSendIdentity` puts our key under it,
// `sealedOnIdentity` takes the peer's, and the hello and the ok carry none.
async function sealedSendIdentity(peer) {
  if (!state.idKey || !state.identity || !peer.pub) return;
  // One `idv` per peer per rendezvous: the bundle arrives twice and a second
  // sealedInitiate overwrites the first one's keys. Set before the await, both
  // calls being in flight together; cleared if this frame could not be built.
  if (peer.sentId) return;
  peer.sentId = true;
  const key = await curtainKey(peer);
  if (!key || !state.peers.has(peer.id) || !peer.pub || state.leaving) {
    peer.sentId = false;
    return;
  }
  if (!key || !state.peers.has(peer.id) || !peer.pub || state.leaving) return;
  const pt = b64e(sealUtf8.encode(JSON.stringify({ id: state.idKey.pub, sid: state.sid })));
  const out = pqCall((json) => pqModule().seal(json), {
    key,
    aad: b64e(sealUtf8.encode(curtainAAD(peer))),
    pt,
  });
  if (!out || !out.b) {
    peer.sentId = false;
    return;
  }
  sealedSendOpaque(peer.id, { k: 'idv', b: out.b });
}

// sealedOnIdentity takes the peer's identity off a curtain frame. Its session id
// must be the one its bundle named, which is what keeps a frame of the last
// handshake out of this one.
async function sealedOnIdentity(peer, msg) {
  if (!peer.pub) return sealedHoldCtl(peer, msg);
  const key = await curtainKey(peer);
  if (!key || !state.peers.has(peer.id) || !peer.pub) return;
  const out = pqCall((json) => pqModule().open(json), {
    key,
    aad: b64e(sealUtf8.encode(curtainAAD(peer))),
    b: msg.b,
  });
  if (!out || out.error || !out.pt) {
    // A frame that will not open belongs to a page that cannot derive the
    // curtain, or to another pair. Neither is an attack worth closing the link
    // over: the handshake simply does not start.
    return;
  }
  let said;
  try {
    said = JSON.parse(new TextDecoder().decode(b64d(out.pt)));
  } catch {
    return;
  }
  if (!said || said.sid !== peer.pub.sid || typeof said.id !== 'string' || !said.id) return;
  peer.pub.id = said.id;
  sealedMaybeInitiate(peer);
  sealedDrainCtl(peer);
}

// sealedMaybeInitiate starts the handshake of a pair whose two identities are
// now known: only the lower peer id initiates, and the other answers the hello.
function sealedMaybeInitiate(peer) {
  if (!peer.pub || !peer.pub.id || !peer.pub.sid) return;
  // `initiating` is a handshake already on the wire for this pair: a second one
  // overwrites the first one's keys and signature on the same `peer` object.
  if (peer.keys || peer.keyPromise || peer.initiating) return;
  if (String(state.self) >= String(peer.id)) return;
  peer.initiating = peer.sentPub = true;
  sealedInitiate(peer).catch(() => sealedRefuse(peer, 'handshake failed'));
}

// sealedRefuse closes a pair for good: a relay that strips the identity fields
// would otherwise leave a working pair with no authentication.
function sealedRefuse(peer, why) {
  if (!state.peers.has(peer.id)) return;
  counters.identityFailures++;
  if (peer.pc) {
    peer.pc.close();
    peer.pc = null;
  }
  wipeKeys(peer);
  sealedSetE2E(peer, 'failed');
  say(shortPeer(peer.id) + ' ' + why + '; the link stays closed');
  updatePinCount();
}

// sealedGapReset is M3 on the receiving side: a sequence gap means one frame of
// this pair was lost on the way, and the socket is ordered, so every later frame
// would fail the counter for the rest of the call. The pair starts again
// instead: new keys in the worker, and one side opens a fresh handshake over the
// live socket. Media is stopped first so nothing keeps flowing on the keys the
// new handshake replaces.
const GAP_RESETS_MAX = 3;

function sealedGapReset(peer) {
  peer.gapResets = (peer.gapResets || 0) + 1;
  if (peer.gapResets > GAP_RESETS_MAX) {
    // A pair that keeps losing frames is not repaired by starting again.
    sealedRefuse(peer, 'keeps losing sealed frames');
    return;
  }
  if (peer.pc) {
    peer.pc.close();
    peer.pc = null;
  }
  sealedRestart(peer, true);
  say(shortPeer(peer.id) + ': one sealed frame went missing, so the link starts again');
}

// sealedRefusePass closes a pair that failed the room proof, so a wrong
// passphrase costs one handshake. Only a member kicks, and only an admin kicks
// at all; a page that waits outside stays. A spakeok from a pair that proved no
// passphrase is never a reason to leave the room.
function sealedRefusePass(peer) {
  // A failed proof is not an identity failure: it must not read as an attack on
  // the identity pins, so it closes the pair without touching the pin count.
  if (!state.peers.has(peer.id)) return;
  peer.passFailed = true;
  if (peer.pc) {
    peer.pc.close();
    peer.pc = null;
  }
  wipeKeys(peer);
  sealedSetE2E(peer, 'failed');
  say(shortPeer(peer.id) + ' does not know the room passphrase; the link stays closed');
  // Every pair refused the same proof, so this page holds the wrong
  // passphrase: it goes back to the lobby. One refusal is a guest's problem.
  if (state.waiting) {
    if ([...state.peers.values()].every((one) => one.passFailed))
      setTimeout(() => up.room.leave('the room refused the passphrase'), 0);
    return;
  }
  // The admin removes the identity, not the socket, so the same guest can not
  // come back on a fresh pair in this call.
  if (!isAdmin(state.self) || isAdmin(peer.id)) return;
  sealedKick(peer.id);
}

// sealedRestart drops a pair's state so a new handshake can run: a deliberate
// "this device was reset", or a peer that comes back with a fresh session id.
export function sealedRestart(peer, resend) {
  // A restart is a new generation: every key import still in flight belongs to
  // the old one and must not resolve the gate of this one.
  peer.gen = ++own.keyGen;
  const waiting = state.keyWait.get(pairLabel(peer.id));
  if (waiting) {
    state.keyWait.delete(pairLabel(peer.id));
    waiting.resolve(false);
  }
  wipeKeys(peer);
  peer.pub = null;
  peer.transcript = null;
  peer.sas = '';
  peer.confirmed = false;
  peer.myConfirm = '';
  peer.mySig = '';
  peer.sentConfirm = false;
  peer.fp = '';
  peer.proven = false;
  peer.ready = '';
  peer.keyPromise = null;
  // A restart is a new rendezvous: left set, these marks make a restarted pair
  // refuse the handshake it needs (measured on the gate change).
  peer.initiating = peer.sentPub = peer.sentId = false;
  peer.answerId = '';
  peer.seqOut = 0;
  peer.seqIn = 0;
  peer.announcedName = '';
  // Frames held for the old pair can never belong to the new one.
  peer.appPending = [];
  peer.appHeld = [];
  peer.pass = null;
  peer.passEarly = [];
  // A pair that restarted has not asked for its proof yet; a mark left by the
  // run the old pair was waiting on must not offer on the new one.
  peer.passWant = false;
  // The budget does not restart with the pair: it is spent by the page, and a
  // page that restarted its own pair must not get its tries back.
  if (peer.passTimer) clearTimeout(peer.passTimer);
  peer.passTimer = null;
  for (const t of peer.passHold || []) clearTimeout(t);
  peer.passHold = [];
  peer.ctlPending = [];
  fileDropPeer(peer);
  if (peer.pc) peer.pc.close();
  peer.pc = null;
  // The transceivers and their state go with the connection they described:
  // `preparePeer` returns early on a truthy `tx`, so a restart that kept it
  // would make the next prepare a no-op and leave the new connection with no
  // media on it.
  Object.assign(peer, { tx: null, sealed: false, prepareHeld: false, askedKey: false });
  if (peer.tile) peer.tile.dataset.sas = '';
  sealedSetE2E(peer, 'new');
  if (resend) sealedSendPub(peer).catch(() => {});
  // A pair that restarted still owes the room its proof, and the restart has
  // just emptied it: the passphrase exchange can not start with no keys, so a
  // lower id asks to be looked at again and the bundle it gets back starts the
  // exchange on the emptied pair. Without this the pair sits keyed and silent.
  if (resend && peer.keys && String(state.self) < String(peer.id)) sealedHoldPass(peer);
}

// sealedHoldPass keeps a proof this page may not start yet: this pair's window
// is spent. It is retried a few times, because a pair with its keys in and no
// proof is a pair that will never carry a frame.
const PASS_HOLDS_MAX = 6;

function sealedHoldPass(peer) {
  if (peer.pass || peer.passSpent || (peer.passHold || []).length >= PASS_HOLDS_MAX) return;
  const timer = setTimeout(() => {
    peer.passHold = (peer.passHold || []).filter((t) => t !== timer);
    if (!state.peers.has(peer.id) || state.leaving || peer.pass || !peer.keys) return;
    if (startPassNow(peer)) sealedOfferPass(peer);
    else sealedHoldPass(peer);
  }, PASS_SPEND_MS + 100);
  (peer.passHold = peer.passHold || []).push(timer);
}

// sealedOnPub takes the peer's bundle. With no identity in it (issue #226),
// what the bundle gives this page is the peer's per-call halves and its session
// id: enough to derive the curtain and ask for the identity sealed, and nothing
// to start a handshake with yet. The identity frame does that, in
// `sealedOnIdentity`.
//
// A bundle that DOES carry an identity is a page with no WebCrypto X25519. The
// handshake runs on it, and our identity goes back in a bundle too.
function sealedOnPub(peer, msg) {
  if (peer.pub && peer.pub.sid && msg.sid && peer.pub.sid !== msg.sid) sealedRestart(peer, false);
  // A bundle with no session id cannot be placed: this page could not tell a
  // fresh call from the one it is already in. The frame is dropped rather than
  // half-pairing on it.
  if (!msg.sid) return;
  const carried = typeof msg.id === 'string' && msg.id ? msg.id : '';
  // A proved pair that re-sends its bundle keeps the identity that proof
  // established; the per-call halves are refreshed either way.
  const kept = peer.pub && peer.pub.id && peer.proven ? peer.pub.id : '';
  peer.pub = { x: msg.x, m: msg.m, id: carried || kept, sid: msg.sid, nc: msg.nc === 1 };
  // The bundle is a two-way knock: a page that has not yet sent one for this
  // session answers with its own, so neither side has to be told who joined
  // first. The session id makes it once per rendezvous, not once per frame.
  if (peer.sentBundle !== state.sid) sealedSendPub(peer).catch(() => {});
  if (carried) {
    // It reads a bundle and nothing else, so answer there — but only from a page
    // that can derive, or two fallback pages would answer each other forever.
    // A peer that CAN derive sent `id` only because the bundle serves both
    // shapes: it reads a sealed `idv` fine, and answering it in kind made two
    // such pages trade bundles forever (measured: the quartet held no links).
    // So answer only a peer that says it has no curtain, which this build can
    // tell from a bundle whose `id` it would not otherwise need to send.
    if (peer.pub.nc && peer.answerId !== state.sid) {
      peer.answerId = state.sid;
      curtainReady().then((has) => has && sealedSendPub(peer, true).catch(() => {}));
    }
    sealedMaybeInitiate(peer);
  } else if (!kept) {
    // The new shape: hand ours over sealed under the curtain, and the peer's
    // arrives the same way. Both sides send one, so whoever initiates has it.
    sealedSendIdentity(peer).catch(() => {});
  }
  sealedDrainCtl(peer);
}

// startPassNow answers whether this page may begin the passphrase exchange of
// this pair now: keys installed, no exchange yet, nothing spent, and this pair's
// own last start older than one window. The pacing lives here, at the bundle,
// because a peer that re-sends its bundle would otherwise drive an exchange per
// frame.
function startPassNow(peer) {
  if (!peer.keys || peer.keyPromise || peer.pass || peer.passSpent) return false;
  if (own.passTries >= PASS_PAGE_TRIES) return false;
  return passMayStart(peer, Date.now());
}

// sealedProved records that the peer's signature over this transcript checked
// out. It is the only moment a fingerprint of that peer means anything.
function sealedProved(peer) {
  peer.proven = true;
  peer.fp = fingerprint(peer.pub.id);
  paintPin(peer);
  // The key is proven now, so the kept volume of this guest can load, and a
  // later move of this guest under the same key finds it again.
  peer.vol = storedVolume(peer);
  paintVolume(peer);
  rememberInside(peer);
  asrAnnounce(peer);
}

// askRelay asks the server for the one relay credential this connection may
// have, named for the pair that just proved itself, and asks only once. The
// server cannot see a proof (the handshake is sealed), so the frame carries the
// one fact it can check: this peer's id in this room. A page that asked at the
// join instead would be asking with nobody to name, and the server refuses that
// frame now (issue #223).
function askRelay(peer) {
  if (state.iceAsked || !legalPeerId(peer.id)) return;
  state.iceAsked = true;
  send({ t: 'ice', to: peer.id });
}

// rememberInside keeps the waiting room from locking out a member whose link
// dropped: a proven key that was inside is let in again without a member. Only
// a key proof counts, never a name; a kicked key is refused, and the list ends
// with the call.
function rememberInside(peer) {
  if (peer.fp && !peer.waiting) state.insideFps.add(peer.fp);
}

// wipeKeys zeroes one pair's secrets. They are the only copies outside the
// worker and the module, and they last as long as the pair does.
export function wipeKeys(peer) {
  if (!peer || !peer.keys) return;
  for (const value of Object.values(peer.keys)) {
    if (value instanceof Uint8Array) value.fill(0);
  }
  peer.keys = null;
  peer.keysInstalled = false;
}

// wipeIdentity zeroes the per-call X25519 and ML-KEM secret halves.
export function wipeIdentity() {
  if (!state.identity) return;
  for (const name of ['xsk', 'dk']) {
    const value = state.identity[name];
    if (value instanceof Uint8Array) value.fill(0);
  }
  state.identity = null;
}

// sealedHoldKeys keeps the agreed pair keys in this page until the peer has
// proved itself; they reach the worker only after that, so no frame of this pair
// opens before the identity is checked.
function sealedHoldKeys(peer, out) {
  wipeKeys(peer);
  peer.keys = {
    sendMedia: b64d(out.keys.sendMedia),
    recvMedia: b64d(out.keys.recvMedia),
    sendChat: b64d(out.keys.sendChat),
    recvChat: b64d(out.keys.recvChat),
  };
  peer.transcript = out.transcript;
  peer.seqOut = 0;
  peer.seqIn = 0;
  peer.sas = out.keys.sas;
  peer.myConfirm = out.confirm;
  peer.ready = 'handshake';
  if (peer.tile) peer.tile.dataset.sas = peer.sas;
  sealedSetE2E(peer, 'handshake');
}

// sealedInstallKeys hands the pair keys to the worker and returns a promise that
// the import resolves. The connection is built on that promise, so the first
// frame always meets a key.
function sealedInstallKeys(peer) {
  peer.keysInstalled = true;
  // The generation rises across the whole page, not per peer: a pair id that
  // comes back in a new peer object still gets a newer number than the worker
  // has seen, so its keys are never mistaken for a stale import.
  const gen = (peer.gen = ++own.keyGen);
  const pair = pairLabel(peer.id);
  return new Promise((resolve) => {
    if (!state.worker) {
      state.workerErrors.push('sealed worker missing');
      resolve(false);
      return;
    }
    state.keyWait.set(pair, { gen, resolve });
    state.worker.postMessage({
      type: 'keys',
      pair,
      peer: peer.id,
      gen,
      enc: b64e(peer.keys.sendMedia),
      dec: b64e(peer.keys.recvMedia),
    });
  });
}

// sealedProve runs the one gate the module offers: the peer's identity
// signature over this transcript and its confirmation tag, both or neither. The
// identity is the one the curtain delivered (issue #226), not a field of the
// frame: the `ok` carries no identity of its own any more.
function sealedProve(peer, msg) {
  return pqCall((json) => pqModule().proved(json), {
    key: b64e(peer.keys.recvMedia),
    transcript: peer.transcript,
    tag: msg.c || '',
    id: peer.pub.id || '',
    sig: msg.sig || '',
  });
}

// sealedPair is the bundle fields both calls name: ours first, then the peer's.
function sealedPair(peer) {
  return {
    self: state.self,
    peer: peer.id,
    selfX: state.identity.xpub,
    selfK: state.identity.ek,
    selfID: state.idKey.pub,
    selfSID: state.sid,
    peerX: peer.pub.x,
    peerK: peer.pub.m,
    peerID: peer.pub.id,
    peerSID: peer.pub.sid,
  };
}

// sealedSigned signs the transcript and holds the keys the gate proved. An empty
// answer means the pair is gone or the key cannot sign, and the peer has already
// heard why while it is still there.
async function sealedSigned(peer, out) {
  const sig = await state.idKey.sign(out.transcript);
  if (!state.peers.has(peer.id) || state.leaving) return '';
  if (!sig) {
    sealedRefuse(peer, 'could not sign the handshake');
    return '';
  }
  sealedHoldKeys(peer, out);
  peer.mySig = sig;
  return sig;
}

// sealedSendOk sends the confirmation that names us, so the other side can check
// us as soon as it has its keys. The same transcript covers both sides.
//
// No identity here: it reached the peer under the curtain (issue #226), and the
// signature below proves it rather than repeating it. The session id stays
// because it is public, it is what separates a late frame of the last handshake
// from an attack, and the transcript binds it.
function sealedSendOk(peer, out) {
  peer.sentConfirm = true;
  sealedSendOpaque(peer.id, {
    k: 'ok',
    c: out.confirm,
    sid: state.sid,
    sig: peer.mySig,
  });
}

async function sealedInitiate(peer) {
  if (!state.identity || !state.idKey || !peer.pub) return;
  const out = pqCall((json) => pqModule().initiate(json), sealedPair(peer));
  if (!out || out.error) {
    sealedRefuse(peer, 'refused the key bundle');
    return;
  }
  const sig = await sealedSigned(peer, out);
  if (!sig) return;
  sealedSendOpaque(peer.id, {
    k: 'hello',
    epk: out.epk,
    ct: out.ct,
    sid: state.sid,
    sig,
  });
  sealedSendOk(peer, out);
}

async function sealedRespond(peer, msg) {
  if (!state.identity || !state.idKey || !peer.pub) return;
  // The hello must describe the bundle the peer broadcast. The signature over
  // the transcript would fail anyway; this refusal just names the reason. The
  // identity is not in the hello (issue #226): it came under the curtain, and
  // the signature is checked against it by the module.
  if (!peer.pub.id || msg.sid !== peer.pub.sid) {
    sealedRefuse(peer, 'sent a hello for another identity');
    return;
  }
  const out = pqCall((json) => pqModule().respond(json), {
    ...sealedPair(peer),
    selfSK: b64e(state.identity.xsk),
    selfDK: b64e(state.identity.dk),
    epk: msg.epk,
    ct: msg.ct,
    sig: msg.sig || '',
  });
  if (!out || out.error) {
    sealedRefuse(peer, 'refused the hello');
    return;
  }
  if (!(await sealedSigned(peer, out))) return;
  sealedSendOk(peer, out);
  // The pair is not ready yet: the initiator's own ok has to prove it. That ok
  // may have arrived while this hello was answered, so the hold is drained here.
  sealedDrainCtl(peer);
}

// sealedOnProof is an `ok` from the peer, on either side. Nothing is announced
// as established before it passes: the signature names the peer, the tag shows
// that both ends hold the same keys, and the pin state judges the name.
async function sealedOnProof(peer, msg) {
  if (!peer.keys || !peer.pub || !peer.transcript) return;
  if (peer.confirmed) return;
  // The proof names no identity (issue #226): the peer's key arrived under the
  // curtain and the gate checks the signature over *this* transcript against
  // it, so a proof for another session is the only thing left to refuse here.
  if (msg.sid !== peer.pub.sid) {
    // A proof for another session is the old handshake arriving late, not an
    // attack: the gate checks the signature over *this* transcript anyway, so a
    // drop here would tear down a fresh pair that crossed its own tail.
    return;
  }
  const res = sealedProve(peer, msg);
  if (!res || !res.ok) {
    const why = res && res.error ? res.error : 'the proof did not check out';
    if (/confirmation tag/.test(why)) {
      counters.confirmFailures++;
      sealedSetE2E(peer, 'failed');
      say('key confirmation failed for ' + shortPeer(peer.id) + ': keys do not match');
      return;
    }
    sealedRefuse(peer, 'did not prove its identity');
    return;
  }
  peer.confirmed = true;
  sealedProved(peer);
  // The pin answers "who" and is checked before anything is established: a
  // revoked key that comes back and a label that holds another key both close
  // the pair, and the guest can say the device was reset.
  const pin = pinState(peer);
  if (pin === 'rollback' || pin === 'changed') {
    sealedRefuse(
      peer,
      pin === 'rollback'
        ? 'came back with an identity this browser revoked'
        : 'proved an identity another label here holds',
    );
    return;
  }
  // A member removed this identity from the room earlier in the call. The
  // notice went to every page, so no page answers this key again.
  if (state.kickedFps.has(peer.fp)) {
    sealedRefuse(peer, 'was removed from this room');
    return;
  }
  // The same answer, for a page that was not here when the removal happened: the
  // ban this browser wrote is read at the join and consulted at the same proof
  // time as the notice of this call, so a banned pair never gets a channel, on
  // this knock or on any later one of the same room.
  if (banRead(peer.fp)) {
    sealedRefuse(peer, 'is banned from this room');
    return;
  }
  // The keys go to the worker now: the passphrase proof travels sealed, and a
  // frame that can not be opened would stall it. The keys are not permission:
  // every application frame of this pair waits for the proof.
  const keys = sealedInstallKeys(peer);
  peer.keyPromise = keys;
  sealedSetE2E(peer, 'ready');
  Promise.resolve(keys).then((ok) => {
    // The promise is the one proof this side has keys in the worker now. It is
    // cleared with the answer so nothing that asks whether the install is still
    // running reads a settled promise as a pending one.
    if (peer.keyPromise === keys) peer.keyPromise = null;
    if (!ok || !state.peers.has(peer.id) || state.leaving) return;
    sealedFlushApp(peer);
    // The bundle decides who begins; this call arrives after both sides have
    // installed their keys, so it is the one place an answer starts an exchange.
    if (startPassNow(peer)) sealedOfferPass(peer);
    else sealedHoldPass(peer);
  });
}

// sealedFlushApp replays the sealed frames that arrived before this side had
// its keys in the worker. They are in socket order, so the pair counters stay
// in step.
function sealedFlushApp(peer) {
  const held = peer.appPending || [];
  peer.appPending = [];
  for (const msg of held) sealedHandleOpaque(peer.id, encOpaque(msg));
}

// The passphrase exchange of one pair costs the module a P-256 run, and every
// frame a peer sends decides a pass or a fail for this page. Both sides are
// capped, so a page that answers with fresh points forever gets a few frames
// here and no more: PASS_TRIES per pair, PASS_PAGE_TRIES for the whole room per
// browser (a peer id is cheap to mint, a browser is not), and PASS_SPEND_MS
// between the exchanges a page starts, so a driver of joins can not run them
// back to back.
//
// The page budget is kept across loads. It is written to the one local database
// beside the pins under the room id, read back at the join, and cleared only by
// a proof this room accepted. A reload is then a resumed budget and not a fresh
// one: F5 is the cheapest way to get another 24 guesses, so counting the
// budget per page load would make the cap a suggestion.
const PASS_TRIES = 3;

const PASS_PAGE_TRIES = 24;

const PASS_SPEND_MS = 3000;

// passBudgetRecord bounds what is read back, so a torn or foreign record can not
// raise the budget it describes. A record is one room's spent tries and when it
// was last written.
function passBudgetRecord(rec) {
  const tries = Number(rec && rec.tries);
  const at = Number(rec && rec.at);
  if (!Number.isSafeInteger(tries) || tries < 0 || tries > PASS_PAGE_TRIES) return null;
  if (!Number.isFinite(at) || at < 0) return null;
  return { tries, at };
}

// passBudgetLoad reads this room's spent tries into the page. A database that
// will not open leaves the counter at zero, which is the behaviour before this
// store existed, and a record that does not parse is dropped rather than read.
export async function passBudgetLoad(room) {
  own.passTries = 0;
  own.passRecorded = 0;
  if (!room) return 0;
  let rec;
  try {
    rec = await budgetStoreGet(room);
  } catch {
    return 0;
  }
  if (!rec) return 0;
  const held = passBudgetRecord(rec);
  if (!held) {
    budgetStoreDelete(room).catch(() => {});
    return 0;
  }
  own.passTries = held.tries;
  own.passRecorded = held.tries;
  return held.tries;
}

// passBudgetSave stores the counter this page has reached. It runs after every
// spent try, so a page that is closed mid-exchange does not get that try back,
// and it skips the write when nothing rose since the last one. The stored number
// is the cap itself once the cap is reached: the try that went over is the one
// that closed the pair, and a record above the cap would be refused by the read
// and hand the page a fresh budget.
function passBudgetSave() {
  const room = state.room;
  if (!room || own.passTries <= own.passRecorded) return;
  const tries = Math.min(own.passTries, PASS_PAGE_TRIES);
  own.passRecorded = tries;
  // A failed write is not a spent-free try: the counter in the page is what the
  // exchange is paced on. The next spend writes again, and a browser that keeps
  // no database keeps no budget, the same as it keeps no identity.
  budgetStorePut(room, { tries, at: Date.now() }).catch(() => {});
}

// passBudgetClear drops the record once this room accepted a proof. A proof is
// the one thing that says the passphrase this page holds is right, so it is the
// only reset: a load, a leave or a new call keeps what the room already cost.
function passBudgetClear() {
  own.passTries = 0;
  own.passRecorded = 0;
  // A record that is already gone is not a failure this page can act on.
  if (state.room) budgetStoreDelete(state.room).catch(() => {});
}

// sealedPassBudget spends one try of one pair; false means neither this pair
// nor this page has any left, and the pair is closed.
function sealedPassBudget(peer) {
  peer.passTries = (peer.passTries || 0) + 1;
  own.passTries += 1;
  // A peer that never sends its bundle pays for the exchange it is answered
  // with; a peer we never saw pays for nothing we did not talk to.
  if (!peer.pub && !peer.pass) {
    passBudgetSave();
    return true;
  }
  if (peer.passTries <= PASS_TRIES && own.passTries <= PASS_PAGE_TRIES) {
    passBudgetSave();
    return true;
  }
  state.passRefusals += 1;
  passBudgetSave();
  sealedRefuse(peer, 'made too many passphrase attempts');
  return false;
}

// passMayStart is the clock of one pair's exchange: a fresh run of this pair
// may begin only a window after its own last. The clock is the pair's, so three
// guests joining one room start their exchanges side by side instead of queueing
// a window apart (#255); what a page may spend is bounded by PASS_PAGE_TRIES,
// which is the page's and is unchanged. A page that spent its budget begins
// nothing at all.
function passMayStart(peer, now) {
  if (own.passTries >= PASS_PAGE_TRIES) return false;
  return now - (peer.passLast || 0) >= PASS_SPEND_MS;
}

// sealedOfferPass begins the exchange of one pair and records the clock of that
// pair. The decision is startPassNow's; this is only the call that spends it.
//
// A page whose room word is still being derived has nothing to prove with yet.
// That is a wait and not a refusal: the pair is marked, the offer is made when
// the scalar lands (sealedDrainPassW), and a three-second derivation does not
// cost a guest its seat.
function sealedOfferPass(peer) {
  if (!state.w) {
    if (roomKeys.busy() && !state.leaving) {
      peer.passWant = true;
      return;
    }
    sealedRefuse(peer, 'this page holds no room key');
    return;
  }
  if (!passMayStart(peer, Date.now())) return;
  peer.passLast = Date.now();
  sealedStartPass(peer);
}

// sealedStartPass sends the first proof frame of this pair. A handshake binds
// two ends, but anyone can run one; the proof is what makes the room a room.
function sealedStartPass(peer) {
  const first = String(state.self) < String(peer.id);
  const a = b64e(sealUtf8.encode(first ? state.self : peer.id));
  const b = b64e(sealUtf8.encode(first ? peer.id : state.self));
  const out = pqCall((json) => pqModule().spakestart(json), {
    w: state.w,
    role: first ? 'A' : 'B',
    a,
    b,
  });
  if (!out || !out.id) {
    sealedRefuse(peer, 'the room key could not be used');
    return;
  }
  peer.pass = { id: out.id, mine: '', peerOk: false, finished: false, done: false };
  sealedSend(peer, { k: 'spake', m: out.msg });
  sealedDrainPass(peer);
}

// sealedDrainPass replays a proof frame that arrived before the exchange it
// belongs to existed.
function sealedDrainPass(peer) {
  const held = peer.passEarly || [];
  peer.passEarly = [];
  for (const msg of held) {
    if (!peer.pass || peer.pass.done) break;
    sealedOnPassFrame(peer, msg);
  }
}

// sealedOnPassFrame takes one frame of the room proof. The exchange of one pair
// is paid for up to PASS_TRIES times; after that the pair is closed and this
// page starts no further exchange with it in this call. Every attempt is one
// guess at the room passphrase, and this budget is what keeps a member from
// turning a peer into a guess probe that runs as long as the call does.
function sealedOnPassFrame(peer, msg) {
  if (!peer.pass) {
    (peer.passEarly = peer.passEarly || []).push(msg);
    return;
  }
  if (peer.pass.done) {
    // A pair that proved the passphrase acts on no further proof frame: both
    // sides already hold the same secret, and a fresh exchange could only be
    // an attempt to take the pair back.
    return;
  }
  if (msg.k === 'spake') {
    if (peer.pass.finished) return;
    if (!sealedPassBudget(peer)) return;
    const out = pqCall((json) => pqModule().spakefinish(json), { id: peer.pass.id, msg: msg.m });
    if (!out || !out.conf) {
      sealedRefuse(peer, 'the passphrase exchange failed');
      return;
    }
    peer.pass.finished = true;
    peer.pass.mine = out.conf;
    sealedSend(peer, { k: 'spakeok', c: out.conf });
    sealedDrainPass(peer);
    sealedPassMaybe(peer);
    return;
  }
  // spakeok: the peer's confirmation of the key our side derived.
  if (!sealedPassBudget(peer)) return;
  const out = pqCall((json) => pqModule().spakeverify(json), { id: peer.pass.id, tag: msg.c });
  if (!out || !out.ok) {
    sealedRefusePass(peer);
    return;
  }
  peer.pass.peerOk = true;
  sealedPassMaybe(peer);
}

function sealedPassMaybe(peer) {
  if (!peer.pass || peer.pass.done || !peer.pass.finished || !peer.pass.peerOk) return;
  peer.pass.done = true;
  sealedPassDone(peer);
}

// sealedPassDone is the point where a pair becomes usable: both ends proved
// the passphrase, so the frames held behind the proof are released and the
// connection may start.
function sealedPassDone(peer) {
  // A proof this room accepted is the one reset of the attempt budget: the
  // passphrase this browser holds is right, so the tries it cost are not held
  // against the next join.
  passBudgetClear();
  sealedAnnounceName(peer);
  sealedSendState(peer);
  // Both ends proved the gate, so either may ask which value is current: a
  // page that reconnected or joined late may hold an older one. The role and
  // the waiting switch travel the same way.
  if (!peer.waiting) sealedSend(peer, { k: 'gateq' });
  sealedSend(peer, { k: 'wait', on: state.wait.on, n: state.wait.n });
  sealedSend(peer, { k: 'claimq' });
  // A pair that just proved the room is one this page can be seeded from. A
  // late joiner holds nothing, and a page that was here first may hold a value
  // this one has not seen; asking every pair, rather than only the first that
  // answers, is what makes the table converge on the highest counter per key.
  stAsk(peer);
  // And the one relay ask of this connection, named for this pair. It is the
  // first moment there is an id worth naming: the server mints for a pair of
  // this room and refuses a frame that names nobody (#223).
  askRelay(peer);
  // A held guest says so on the pair: the room can not read the switch from the
  // server, so this is how a member learns to let it in. A guest already inside
  // says that instead, in case a member still holds it.
  if (state.waiting) sealedSend(peer, { k: 'held' });
  else sealedSend(peer, { k: 'in' });
  // A held guest stays held until a member lets it in. With the switch off, or
  // a proven key this page already saw inside, that happens at once.
  if (peer.waiting) maybeAdmitHeld(peer);
  // Held application frames go out only now, and only behind the proof: this
  // is the one place they are released, and the pass flag above is set before
  // it runs. A frame that arrived without any pass is never dispatched, because
  // nothing else calls this.
  const held = peer.appHeld || [];
  peer.appHeld = [];
  for (const obj of held) if (proved(peer)) sealedDispatchApp(peer, obj);
  if (!peer.pc && String(state.self) < String(peer.id)) connectPeer(peer.id, true);
  // A prepare that arrived before the proof was held, not applied; this is
  // where the transceivers and the tracks are built.
  if (peer.prepareHeld && peer.pc && !peer.tx) preparePeer(peer);
}

// sealedHoldCtl keeps a handshake frame that arrived before the state it needs.
// It is replayed in arrival order once the pub or the keys are in place.
function sealedHoldCtl(peer, msg) {
  if (peer.ctlPending.length < 8) peer.ctlPending.push(msg);
}

function sealedDrainCtl(peer) {
  if (!peer.ctlPending.length) return;
  const held = peer.ctlPending;
  peer.ctlPending = [];
  for (const msg of held) sealedHandleOpaque(peer.id, encOpaque(msg));
}

export function sealedHandleOpaque(from, b) {
  let peer = state.peers.get(from);
  if (!peer) {
    // With no roster a member is known only by the frame it sent. The id is
    // minted by the server, and the payload stays opaque until the handshake
    // has proved who is behind it. Our own id and an illegal one name no pair.
    if (from === state.self || !legalPeerId(from)) return;
    peer = ensurePeer(from);
  }
  let msg;
  try {
    msg = decOpaque(b);
  } catch {
    return;
  }
  // A frame names exactly one kind: the kinds a pair says before it is proved,
  // and then the application frame that follows. Each kind is answered by its
  // own step, so this is a choice and not a precedence.
  if (msg.k === 'app') sealedOnAppFrame(peer, msg);
  else sealedOnControlFrame(peer, msg, from);
}

// sealedOnControlFrame answers the handshake kinds: the bundle, the identity, the
// hello and the proof, and the one ask a proved pair may make. Every other kind
// falls through the switch and is left alone.
function sealedOnControlFrame(peer, msg, from) {
  switch (msg.k) {
    case 'pub':
      sealedOnPub(peer, msg);
      break;
    case 'idv':
      // The peer's long-term identity, sealed under the curtain. It arrives
      // before the hello and is what the handshake is built on (issue #226).
      sealedOnIdentity(peer, msg).catch(() => {});
      break;
    case 'hello':
      // The identity and the hello are two frames, and the identity one opens
      // asynchronously (curtainKey is a WebCrypto promise), so a hello can land
      // while the id it is checked against is still unwrapping. That is a hold,
      // not a refusal: sealedOnIdentity drains this queue.
      if (!peer.pub || !peer.pub.id) sealedHoldCtl(peer, msg);
      else if (String(state.self) >= String(from) && !peer.keys && !peer.keyPromise)
        sealedRespond(peer, msg).catch(() => sealedRefuse(peer, 'handshake failed'));
      break;
    case 'ok':
      // The initiator sends its hello and its own proof back to back. Both
      // proofs need the keys of our side, and those are agreed only when the
      // hello is answered, so an early one is held, never dropped.
      if (!peer.keys || !peer.pub || !peer.transcript) sealedHoldCtl(peer, msg);
      else sealedOnProof(peer, msg).catch(() => sealedRefuse(peer, 'handshake failed'));
      break;
    case 'key':
      // One request, one answer: ask this page's worker for a key frame on the
      // video sender of the pair. Only a proven pair is answered; whether the
      // room has let it in is irrelevant to a key frame, so this is `proved`
      // and not `eligible`.
      if (proved(peer) && state.worker)
        state.worker.postMessage({ type: 'keyframe', pair: pairLabel(peer.id) });
      break;
  }
}

// sealedOnAppFrame takes one application frame: hold it until the keys are in,
// drop a replay, restart the pair on a gap, and hand the rest to sealedOnApp.
function sealedOnAppFrame(peer, msg) {
  if (!msg.b) return;
  // A frame can arrive while our own keys are still being installed. It is the
  // only copy, and a drop would desync both counters for the whole pair, so hold
  // it and fire it once the keys are in.
  if (!peer.keys || !peer.keysInstalled) return sealedHoldAppFrame(peer, msg);
  // Both directions have their own counter. The socket is ordered, so the next
  // number is the only one that can be current. A number the pair has already
  // read is a replay or a reorder and is dropped before decryption.
  const seq = Number(msg.q);
  if (!Number.isSafeInteger(seq) || seq <= peer.seqIn) {
    counters.replayDrops++;
    return;
  }
  // A gap is not a replay: one frame went missing on the way, and every later
  // frame of the pair would fail this counter for the rest of the call, so the
  // pair itself would be silently dead. The pair restarts instead (new keys in
  // the worker, a fresh handshake over the live socket), and this frame is
  // dropped with the generation it belongs to.
  if (seq !== peer.seqIn + 1) {
    counters.seqGaps++;
    sealedGapReset(peer);
    return;
  }
  sealedOnApp(peer, msg.b, seq);
}

// sealedHoldAppFrame queues a frame that arrived before this side's keys. A full
// queue is a gap the pair can not recover from: the frame is lost and every later
// counter of the pair is out of step, so the pair restarts here rather than meet
// that gap later.
function sealedHoldAppFrame(peer, msg) {
  if (!peer.appPending) peer.appPending = [];
  if (peer.appPending.length < 64) peer.appPending.push(msg);
  else sealedGapReset(peer);
}

function sealedOnApp(peer, b, seq) {
  const out = pqCall((json) => pqModule().open(json), {
    key: b64e(peer.keys.recvChat),
    aad: b64e(chatAAD(peer.id, seq, state.idKey && state.idKey.pub, peer.pub && peer.pub.id)),
    b,
  });
  if (!out || out.error) return;
  let obj;
  try {
    obj = decOpaque(out.pt);
  } catch {
    return;
  }
  peer.seqIn = seq;
  if (obj[PAD_KEY] !== undefined) delete obj[PAD_KEY]; // the padding bucket, never content
  // The proof may pass before the room is open, and a kick as well: a page a
  // member removed must go even if its proof never finished. Anything else
  // waits here, because a peer that ran a handshake can still be a stranger.
  if (obj.k !== 'spake' && obj.k !== 'spakeok' && obj.k !== 'kick' && !proved(peer)) {
    if (!peer.appHeld) peer.appHeld = [];
    // The same rule as the queue above: a frame that does not fit is a lost
    // frame, so the pair restarts now instead of meeting the gap later.
    if (peer.appHeld.length < 256) peer.appHeld.push(obj);
    else sealedGapReset(peer);
    return;
  }
  sealedDispatchApp(peer, obj);
}

// WAITING_OK is the set of kinds a guest the room is still holding out may
// still be handed. The dispatcher's waiting-room guard is the rule and this
// list is the exception it names, so a kind a later change adds is refused to a
// held peer by default instead of falling through to a handler that answers it.
//
// Every entry is here because the door itself needs it, and none of them is
// room content:
//
//   the handshake  spake, spakeok, sdp, cand, name — the pair proves, negotiates
//                  and labels itself before anybody is admitted, so the media
//                  path exists the moment the seat does;
//   the seat       held, admit, in, wait — the held page says it is outside, is
//                  told the switch and told when the record changes, which is
//                  the news it paints and nothing more;
//   the door       gate, claim, kick — the passphrase the room is behind, the
//                  role list, and the removal. `claim` has to arrive or a held
//                  page can not tell an admin's `gate` or `kick` from any other
//                  peer's: both are gated on isAdmin, which reads that list.
//
// Everything else is room content and stops here: chat, file, state, asr,
// talks, lower, mute, handover, side, evt, st and the two questions. The map
// channels keep their own `peer.waiting` check as well (mapstate.ts,
// events.ts): one comparison each, and one channel handing a peer to another is
// how #170 came about.
//
// gateq and claimq are deliberately NOT here. Both are questions whose answers
// are room state — the room passphrase and the role list — and a pair that has
// not been let in has no business asking: it learns the passphrase once, at its
// own proof (sealedPassDone, and only when it is not waiting), and it is told
// the role when it is admitted, because the claim is announced on every proved
// pair when one arrives (adoptClaim → announceClaimAll).
const WAITING_OK = new Set([
  'spake',
  'spakeok',
  'held',
  'admit',
  'in',
  'wait',
  'gate',
  'claim',
  'kick',
  'sdp',
  'cand',
  'name',
]);

function sealedDispatchApp(peer, obj) {
  // The waiting room, in one place: a guest the room holds out hears no room
  // content, and WAITING_OK is the named exception the door needs. Every arm
  // below may therefore assume the peer is inside unless its kind is listed.
  if (peer.waiting && !WAITING_OK.has(obj.k)) return;
  // Five groups, in the order their arms used to sit in one chain: no kind is
  // in two of them, so a frame reaches exactly one arm.
  sealedAppPair(peer, obj);
  sealedAppSeat(peer, obj);
  sealedAppDoor(peer, obj);
  sealedAppHost(peer, obj);
  sealedAppRoom(peer, obj);
}

// sealedAppPair is the pair's own path: the description, the candidate, the
// passphrase exchange and the label. All of it is settled before the seat, so
// the door lets a held peer hear these kinds — the handshake line of
// WAITING_OK — and none of it is room content.
function sealedAppPair(peer, obj) {
  // A sealed description is the only kind this client sends. It arrives after
  // the keys, so no clear offer is ever made or accepted from here.
  if (obj.k === 'sdp') {
    if (obj.d === 'offer')
      sealedOnOffer(peer, obj.s).catch(() => sealedRefuse(peer, 'the offer could not be applied'));
    else if (obj.d === 'answer' && peer.pc) onDescription(peer, 'answer', obj.s);
  }
  // The socket and the pair counter are ordered, so a candidate always follows
  // its description; the queue in onCandidate covers the gap while the
  // description is still being applied.
  if (obj.k === 'cand') {
    if (peer.pc) onCandidate(peer, obj.c);
    else (peer.candEarly = peer.candEarly || []).push(obj.c);
  }
  if (obj.k === 'spake' || obj.k === 'spakeok') sealedOnPassFrame(peer, obj);
  if (obj.k === 'name') sealedSetName(peer, obj.n);
}

// sealedAppSeat is the seat: the switch, the record, and the two words a pair
// says about where it stands. None of it is room content, so a held guest
// hears all four.
function sealedAppSeat(peer, obj) {
  if (obj.k === 'wait') sealedOnWait(peer, obj);
  if (obj.k === 'admit') sealedOnAdmit(peer);
  if (obj.k === 'held') sealedOnHeld(peer);
  if (obj.k === 'in') sealedOnIn(peer);
}

// sealedAppDoor is the door: the passphrase, the role list and its provenance,
// the ask for a role, the ask for the current one, and the removal. `claim` has
// to reach a held page or it can not tell an admin's gate or kick from any other
// peer's, which is why these kinds are in WAITING_OK too.
function sealedAppDoor(peer, obj) {
  // A peer that just proved the gate asks which value the room uses now. Only a
  // value is sent, and only over a pair that already passed the proof, so a
  // stranger never sees it.
  if (obj.k === 'gateq') {
    if (state.gate.v !== null) sealedSend(peer, { k: 'gate', v: state.gate.v, n: state.gate.n });
  }
  if (obj.k === 'gate') sealedOnGate(peer, obj);
  // The role list, and the provenance it is walked from. Two shapes arrive on
  // this arm and `sealedOnClaim` is the only thing that tells them apart: a
  // frame with `c` is a claim/3 chain, checked by walking it from the anchor the
  // room id names and never by who relayed it (a relay can carry a chain, which
  // is the whole point); a frame with no `c` is a claim/2 step and is taken only
  // from the page that signed it over a proved pair. Nothing is bounded here:
  // the slice count and the link text are checked on the path that assembles
  // them (chainedClaim, partsPut), because a bound applied to the frame as a
  // whole would be a different quantity from the one the sender was bounded in
  // (#219). A frame this page can not walk is refused there and the page keeps
  // the claim it holds.
  if (obj.k === 'claim') sealedOnClaim(peer, obj);
  // A member asks the page that made the room for a role. Only that page
  // answers, and only with the next claim.
  if (obj.k === 'handover') onHandover(peer);
  // A page that just proved the room asks who holds the role. The answer is the
  // current claim, signed, and nothing else.
  if (obj.k === 'claimq') sealedSendClaim(peer);
  if (obj.k === 'kick') sealedOnKick(peer, obj);
}

// sealedAppHost is the two commands a host sends that ask this page to act on
// itself, its hand or its microphone. Neither is room content and neither moves
// anything on the wire: the role list decides who may ask.
function sealedAppHost(peer, obj) {
  // Only an admin may ask, and only the guest that owns the hand lowers it.
  if (obj.k === 'lower' && isAdmin(peer.id) && state.hand) setHand(false);
  // The host asked for a mute. It is a request to this page; no page can reach
  // another page's track, so this one turns its own gain down.
  if (obj.k === 'mute') {
    if (isAdmin(peer.id)) {
      disableMic(false);
      say('the host muted your microphone');
    }
  }
}

// sealedAppRoom is room content: a line heard, a recognizer, a state, the
// presence word, a file, a whisper, and the three map channels. A guest the
// room holds out never reaches it at all.
function sealedAppRoom(peer, obj) {
  if (obj.k === 'chat') {
    counters.chatRecv++;
    // The one cue the room had no sound for: a line from another guest.
    playSfx('msg');
    // A line from another guest: drawn in the room log and handed to the map's
    // script. This is the only place a heard line is written, so a script hears
    // other guests and never itself.
    chatHeard(peerName(peer), String(obj.x || ''), Date.now());
  }
  if (obj.k === 'asr') {
    // The waiting room is the guard at the top of this function now: a held
    // guest's recognizer output never reaches here at all.
    asrOnMessage(peer, obj);
  }
  if (obj.k === 'state') sealedOnState(peer, obj);
  // The guest's own word about whom it talks to, for the presence line. It
  // never routes anything: the rule of this page decides that.
  if (obj.k === 'talks') setTalks(peer.id, obj.ids);
  if (obj.k === 'file') fileOnMessage(peer, obj);
  // A whisper line is one sealed frame on this pair and nothing more: it is
  // never rebroadcast, so a member of a side conversation is the only page that
  // reads it. The bounds and the membership are checked in chat.ts.
  if (obj.k === 'side') sideOnFrame(peer, obj);
  // A map script of another guest broadcast an event. The sender proved this
  // room, but its script wrote the payload, so both fields are bounded again in
  // events.ts before they reach the frame of this page's map, and the waiting
  // room is read there from the pair, as the variable channel reads it. An
  // event never carries a place and never reaches the position state.
  if (obj.k === 'evt') eventIn(peer, obj);
  // A shared variable another guest wrote. The sender proved this room, but the
  // key, the value and the counter are whatever its script wrote, so all three
  // are bounded again in mapstate.ts, and the value orders against what this
  // page holds by the same counter-plus-lower-id rule as the gate.
  if (obj.k === 'st') stIn(peer, obj);
  // A guest that just joined asks what this page holds. The answer is one st
  // frame per key, to that pair alone: a variable is room state, but there is no
  // reason to push a table at a guest that did not ask.
  if (obj.k === 'stq') stAnswer(peer);
}
// sealedOnGate takes a gate value from a pair that already proved the room. The
// counter orders the changes and a tie goes to the lower peer id.
function sealedOnGate(peer, obj) {
  // The role is checked here as well as in the menu: the role is a sealed claim
  // now, and a sealed value must follow the same list.
  if (!isAdmin(peer.id)) return;
  const n = Number(obj.n);
  if (!Number.isSafeInteger(n) || n < 0 || n > COUNT_MAX) return;
  if (typeof obj.v !== 'string' || obj.v.length > 256) return;
  if (n < state.gate.n) return;
  if (n === state.gate.n && (state.gate.v === obj.v || String(peer.id) >= String(state.self)))
    return;
  adoptGate(obj.v, n);
}

// adoptGate installs a value and derives its scalar again, so the next pair
// proves the new word. A pair that is already open keeps its keys: the value
// gates the door, it is not a key schedule.
// The derivation is Argon2id inside the module and costs the tab a visible
// stall, so it runs in a worker of its own (roomkey.ts): the passphrase enters
// the page, goes straight to the worker with a generation, and only the scalar
// comes back. The counter below is what makes a burst of changes safe: the
// newest request wins, a superseded derivation is discarded with its worker, and
// a slow answer can not undo a newer gate.
export function adoptGate(v, n) {
  state.gate = { v, n };
  // Work inside the promise chains stays untyped at the edge of the module: the
  // scalar is whatever the derive answered, checked where it is used.
  const gen = ++own.wGen;
  state.w = '';
  paintGate();
  deriveRoomW(v, state.room)
    .then((w) => {
      // A page that left, or a word the room has already replaced, installs
      // nothing: its scalar is for a passphrase nobody holds any more.
      if (state.leaving || own.wGen !== gen) return;
      state.w = typeof w === 'string' ? w : '';
      // The word is in force now, so a pair that asked for its own proof while
      // it derived is answered: it was told to wait, not to give up.
      sealedDrainPassW();
    })
    .catch((err) => {
      if (state.leaving || own.wGen !== gen) return;
      // A run that a newer change ended is not a failure of this page: the newer
      // generation owns the scalar and blanks it itself.
      if (tookSuperseded(err)) return;
      state.w = '';
      sealedDrainPassW();
    });
}

// sealedDrainPassW is the one place a waiting proof resumes: pairs that asked
// while the room word was still being derived. The order is the page's own map,
// so the exchange that starts first is the one that waited longest.
function sealedDrainPassW() {
  if (!state.w || state.leaving) return;
  for (const peer of state.peers.values()) {
    if (!peer.passWant) continue;
    peer.passWant = false;
    if (peer.pass || peer.passSpent || !peer.keys) continue;
    if (startPassNow(peer)) sealedOfferPass(peer);
    else sealedHoldPass(peer);
  }
}

// deriveRoomW turns a passphrase into the SPAKE2 scalar, off this thread. It is
// the one call site of roomkey.ts, so what the page derives and what a test
// stubs are the same function.
export function deriveRoomW(pass, room) {
  return roomKeys.derive(pass, room);
}

// paintGate says whether the room has a passphrase now, and never the value.
export function paintGate() {
  const note = document.getElementById('gate-note');
  if (note) note.textContent = state.gate.v ? 'set, ' + state.gate.n : 'open room';
}

// setGate is the admin command: the value goes sealed to every pair and the
// counter moves up by one. A pair that is open keeps working; a guest that
// joins later must know the new value or fail the proof.
export function setGate(v) {
  if (!isAdmin(state.self) || state.waiting) return;
  const n = state.gate.n + 1;
  adoptGate(v, n);
  toSealed({ k: 'gate', v, n });
}
