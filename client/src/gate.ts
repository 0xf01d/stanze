/*
 The room gate: the passphrase and who is in.
*/

import { $ } from './dom.js';
import { state } from './state.js';
import { clamp, isAdmin, say, setAdmins } from './util.js';
import { send } from './menu.js';
import { ownTile, paintName, paintRowDeaf, paintStatusFor, rowOf } from './tiles.js';
import { applyFlags } from './volume.js';
import { admitPeer, hostMenu, markAdmins, paintWaiting } from './host.js';
import { dropPeerCamera, dropPeerScreen, paintPeerScreen, paintPeerVideo } from './devices.js';
import { paintHandQueue } from './audio.js';
import { dropPeer } from './peers.js';
import { leave } from './room.js';
import { chatSay } from './chat.js';
import { playSfx } from './sfx.js';
import {
  aadOf,
  announceable,
  b64e,
  chatHead,
  cleanSealedName,
  eligible,
  forEachReachable,
  pairLabel,
  pqCall,
  pqModule,
  proved,
  reachable,
  sealBatchShared,
  sealUtf8,
  sealedSendOpaque,
  sendKeyB64,
  verifyEmojis,
} from './sealed.js';
import {
  paintPin,
  pinLabelOf,
  pinPeer,
  pinState,
  renamePin,
  resetDevice,
  updatePinCount,
} from './identity.js';
import { canary } from './audit.js';
// The counter ceiling is one number on every order this page computes: a claim,
// the waiting switch and the state counter in mapstate.ts. It is the scripting
// channel's bound too, so it is declared once in bounds.ts.
import { COUNT_MAX } from './bounds.js';
import { store } from './prefs.js';
import { setChrome } from './phone.js';
import { setGuestFlags } from './presence.js';
import { statusOfText } from './status.js';
import { legalPeerId } from './config.js';
import {
  CHAIN_SLICES,
  claimFor,
  claimNext,
  claimProof,
  claimSet,
  claimSlices,
  legacyText,
  linkOf,
  linksOf,
  partsFor,
  partsPut,
  sliceFits,
  stepText,
  topOf,
} from './claimchain.js';

// ------------------------------------------------------ sealed room control
//
// Role, waiting switch, kick and mute are sealed commits, one per pair: the
// server relays a blob and learns nothing. Admission is not one of them any
// more: the "let in" button asks the server, and the server's record decides
// (the admission section below). The switch carries a counter, and the highest
// wins with the lower peer id breaking a tie; a role list has no counter race at
// all, because a step is only ever the next one, signed by an admin of the step
// below.
//
// The claim wire format is `claim/3`:
//
//   stanze/claim/3|<room>|<n>|<root>|<by>|<admins,>|<fps,>|
//
// (claimchain.ts stepText, which this module's stepTextOf writes). `claim/2` is
// the legacy step, the same text without the `fps` list: this build signs it
// only for an identity with no public half to name in a chain, and accepts it
// only as a frame with no chain over a proved pair (claimOf). The step-0 rule
// rests on the `root` field (and the signer `by` beside it), which is what
// claim/2 added over claim/1: a role list no longer starts from whoever signs
// first. Steps 0 and 1 are both signed by the identity of the page that holds
// the room, and that page is the one whose fingerprint is in the room id:
//
//   <20 base32 chars in five groups of four, the room creator's identity
//   fingerprint>-<room name>
//
// A room named without that prefix (a typed name, a link from an older build)
// has no root in its id. A room this page made from the empty field gets one
// recorded locally by boot.ts adoptThisRoot and read back at the join, so only
// that browser seeds step 0; a typed name records nothing, and nobody in such a
// room holds a role. Either way no other browser has an anchor in it: it joins
// no chain and stays at n = -1 until the room is handed a root from a record on
// the server (the limit joinsChain states). The 1 was the UNROOTED format: a
// claim/1 signed by any proven member was adopted as step 0, which let a member
// of an open room take the role. A claim/1 line is no longer signed and no
// longer adopted.

// ROOTED is the room id shape this build mints: a fingerprint, a dash, a name.
// The five groups are captured one at a time: pq.Fingerprint hashes 100 bits
// into 20 base32 chars and joins them as five groups of four, so the id carries
// those 24 characters with the dashes, and the groups are the whole of it.
export const ROOTED =
  /^([a-z2-7]{4})-([a-z2-7]{4})-([a-z2-7]{4})-([a-z2-7]{4})-([a-z2-7]{4})-([a-z0-9._-]{1,40})$/;

// rootFingerprint is the identity fingerprint that roots this room, or '' for a
// room that has none yet. A room id this build mints carries it; a room named
// any other way gets one from the page that created it, recorded locally
// (identity.ts adoptRoot) and read into state.root at the join and when a claim
// asks for it. Rejoined, the groups are the whole fingerprint and compare equal
// to state.idKey.fp and to peer.fp; a value one character short compares to
// neither, so the room's own page seeds no step 0 and the room has no admin.
export function rootFingerprint(room) {
  const m = ROOTED.exec(String(room || ''));
  if (m) return m.slice(1, 6).join('-');
  return state.root || '';
}

// setRoot installs the root this page read from a room record, unless the page
// already holds one.
export function setRoot(fp) {
  if (fp && !state.root) state.root = fp;
}

// claimText is the exact byte string a role claim signs. The room id binds the
// claim to this room (salt is the whole id), the counter orders two admins that
// act at once, and ROOT binds a step to the identity that made the room, so a
// claim signed for a rooted room can never be replayed into another one. The
// signer is inside the text as well as in the signature, so a step names who
// signed it even after that page is gone.
// The text is UTF-8; sign() always takes base64 of these bytes (see botSign),
// and the module decodes it once before it checks the signature, so the two
// sides agree on exactly these bytes and on nothing else.
export function claimText(n, admins, by = '') {
  const who = by ? String(by) : '';
  const root = rootFingerprint(state.room) || '-';
  return `stanze/claim/2|${state.room}|${n}|${root}|${who}|${admins.join(',')}|`;
}

// stepTextOf is the byte string a claim/3 step signs: claim/2 plus the
// fingerprint list the step endorses for the admins that may sign the next one.
// It is the shape claimchain.ts walks, written here because the room id and the
// root it binds to are this module's.
export function stepTextOf(n, admins, fps, by) {
  return stepText(state.room, rootFingerprint(state.room) || '-', {
    n,
    admins,
    fps,
    by,
    sig: '',
    pub: '',
  });
}

// keyFp is the fingerprint of one base64 identity key, or '' when the module
// can not answer for it. The fingerprint of a *public* key is a function, so a
// page learns every admin's from the key each link carries; that is what makes
// a chain checkable by a page that holds no key but the root's.
export function keyFp(pub) {
  if (!pub) return '';
  const out = pqCall((json) => pqModule().idfp(json), { id: pub });
  return out && typeof out.fp === 'string' ? out.fp : '';
}

// keyVerify checks one step over its exact text against the key the link
// carries, and then that the key hashes to the fingerprint that link claims.
// The second half is what stops a relay from swapping in a key of its own: the
// fingerprint is already pinned by the step below.
export function keyVerify(pub, msg, sig) {
  if (!pub || !sig) return false;
  const res = pqCall((json) => pqModule().idverify(json), {
    id: pub,
    msg: b64e(sealUtf8.encode(String(msg || ''))),
    sig,
  });
  return !!(res && res.ok);
}

// botSign signs one message for the long-term identity and hands back base64.
// The only encoding is here, once: a WebCrypto identity signs the decoded
// bytes, a seed identity signs through the module, and both answer base64 of
// that signature over exactly those bytes. A caller never holds the text it
// signed, so a verify can not check a different encoding than the sign used.
export async function botSign(msg) {
  const bytes = b64e(sealUtf8.encode(String(msg || '')));
  let sig;
  try {
    sig = await state.idKey.sign(bytes);
  } catch {
    return '';
  }
  return typeof sig === 'string' ? sig : '';
}

// botVerify checks one base64 signature over one text against a base64
// identity. It is the verifier of every signed statement the page accepts.
export function botVerify(id, msg, sig) {
  if (!id || typeof sig !== 'string' || !sig) return false;
  const res = pqCall((json) => pqModule().idverify(json), {
    id,
    msg: b64e(sealUtf8.encode(String(msg || ''))),
    sig,
  });
  return !!(res && res.ok);
}

// isRootOwner answers whether this page holds the identity the room id names.
// A page with no root (an unrooted room, an identity not yet loaded) is not the
// owner, so it may not seed step 0 anywhere.
export function isRootOwner(root) {
  return !!root && !!state.idKey && state.idKey.fp === root;
}

// makeClaim signs one role list with the identity this page announced in the
// handshake, so every page that holds that key can check it. The step also
// names, for every admin in it, the fingerprint of the key that admin signs the
// next step with, when this page knows it: that list is what lets a page which
// never saw the step being signed walk it anyway (claimchain.ts).
function adminFps(admins) {
  return admins.map((id) => {
    if (id === state.self) return (state.idKey && state.idKey.fp) || '';
    const peer = state.peers.get(id);
    return (peer && peer.proven && peer.fp) || '';
  });
}

async function makeClaim(n, admins) {
  if (!state.idKey) return null;
  const pub = state.idKey.pub || '';
  // An identity with no public half can not be named in a chain, and a step
  // signed this way is not one a cold page could ever walk: keep the old text so
  // the room still works, and send it without provenance.
  const fps = pub ? adminFps(admins) : admins.map(() => '');
  const text = pub ? stepTextOf(n, admins, fps, state.self) : claimText(n, admins, state.self);
  const sig = await botSign(text);
  if (!sig) return null;
  return { n, admins: admins.slice(), fps, by: state.self, sig, pub };
}

// adoptClaim installs a checked claim: the role list, its counter and the page
// that signed it. A page that learns a claim says so on every pair at once: the
// page that asked may have asked before the answer existed, and nothing asks
// again, so arrival is the only moment the news can travel.
//
// `chain` is the provenance the claim came with, and only a caller that walked
// it passes one. That is what makes this page able to hand a cold joiner the
// proof it was handed: without it a page keeps the step and says so, which is
// the old frame and the old dead end.
function adoptClaim(claim, chain) {
  state.auth = { n: claim.n, admins: claim.admins.slice(), by: claim.by, sig: claim.sig };
  claimSet(Array.isArray(chain) && chain.length ? chain : []);
  setAdmins(claim.admins);
  markAdmins();
  paintWaiting();
  announceClaimAll();
}

// claimFrames is the claim this page holds in its wire form. A page with no
// claim of its own holds nothing to say.
//
// The frame carries the chain, not only the step, because a cold joiner holds no
// key but the root's: a step a delegated admin signed is unverifiable on its own
// and such a page stays at n = -1. `c` is that provenance; `cn` is the counter of
// the step on top of it, `ci` numbers the slice and `ct` says how many there are,
// so a receiver knows when it has the whole run. A chain is never cut short: a
// room that has changed admins often enough sends more slices, and a receiver
// that can not get them all adopts nothing.
//
// A page that holds the step but no run still gets a frame: `claimFor` answers
// nothing for it, so this returns `base` and the step travels alone. That is the
// old frame, and it is deliberate rather than a fallback -- a run that does not
// start at the seed can not be walked by anybody, and sending one would cost the
// page the old `joinsChain`/`followsStep` reading a receiver applies to a step.
function claimFrames() {
  if (state.auth.n < 0) return [];
  const top = {
    n: state.auth.n,
    admins: state.auth.admins,
    by: state.auth.by,
    sig: state.auth.sig,
  };
  const base = Object.assign({ k: 'claim' }, top);
  const slices = claimSlices(claimFor(top));
  if (!slices.length) return [base];
  return slices.map((slice, ci) =>
    Object.assign({}, base, { cn: top.n, ci, ct: slices.length, c: slice }),
  );
}

// announceClaim sends the claim this page holds on one pair. The pair must have
// proved the passphrase: a role list never reaches a page that has not, and the
// same flag is what makes the frame safe to send early. A frame sealed before
// the proof is held by the far side and replayed at the proof, so a claim that
// overtakes its pair is delivered late rather than dropped.
export function announceClaim(peer) {
  if (!proved(peer)) return;
  for (const frame of claimFrames()) sealedSend(peer, frame);
}

// announceClaimAll repeats that on every pair that proved the room, which is
// what turns a claim into room news instead of an answer to one question.
function announceClaimAll() {
  for (const peer of state.peers.values()) announceClaim(peer);
}

// issueClaim makes a claim current here and sends it to every pair.
export async function issueClaim(n, admins) {
  const unique = [...new Set(admins)].filter(legalPeerId);
  if (!unique.length) return false;
  // Only a step beyond the claim this page holds is issued, and only by an
  // admin of that step. A room that has lost every admin can not mint one:
  // that is a known limit of the role list, not of one version of its text.
  // Step 0 is the seed, and only the identity the room id names may seed it.
  if (n === 0) {
    if (state.auth.n >= 0) return false;
    if (!isRootOwner(rootFingerprint(state.room))) return false;
  } else if (n === 1) {
    // The handover: the root turns its own step 0 into a room with members.
    // Only the root, and only from its own step 0.
    if (state.auth.n !== 0 || !isRootOwner(rootFingerprint(state.room))) return false;
  } else {
    if (state.auth.n < 0 || n !== state.auth.n + 1) return false;
    if (!state.admins.has(state.self)) return false;
  }
  const claim = await makeClaim(n, unique);
  if (!claim || state.leaving) return false;
  // The step this page just signed goes on top of the chain it holds, when that
  // chain ends at the step below. A link of a broken chain is no provenance at
  // all, so chainNext answers nothing for it and the step travels alone.
  const link =
    claim.pub && claim.fps.length
      ? linkOf({
          n: claim.n,
          admins: claim.admins,
          fps: claim.fps,
          by: claim.by,
          sig: claim.sig,
          pub: claim.pub,
        })
      : null;
  const chain = link ? claimNext(link) : [];
  if (!chain.length) return false;
  adoptClaim(claim, chain);
  return true;
}

// sealedSendClaim answers a page that just proved the room and asked who holds
// the role. It is the same announcement as any other: a page that holds a claim
// sends it, and a page that holds none stays silent until it has one to send.
export function sealedSendClaim(peer) {
  announceClaim(peer);
}

// stepOneAdmins is the list step 1 carries when the root hands over to the
// members: the root itself, the member it was asked to give the role to, and
// every other member present, up to five in all. The root stays in the list,
// because only an admin of a step can sign the next one.
export function stepOneAdmins(want) {
  const list = [state.self];
  if (want && want !== state.self) list.push(want);
  for (const peer of state.peers.values()) {
    if (list.length >= 5) break;
    if (peer.proven && !peer.waiting && !list.includes(peer.id)) list.push(peer.id);
  }
  return list;
}

// handOver asks the root, if this page is not it, to make this page an admin of
// step 1. Both frames travel sealed over a pair that proved the passphrase, so
// it works in an open room and behind any passphrase the member holds. A page
// asks twice at most: no answer is an answer too.
export function handOver(peer, why) {
  if (!reachable(peer)) return;
  const root = rootFingerprint(state.room);
  if (!root || root === (state.idKey && state.idKey.fp)) return;
  peer.handAsks = (peer.handAsks || 0) + 1;
  if (peer.handAsks > 2) {
    say('nobody here holds the key this room was made with, so nobody can change ' + why);
    return;
  }
  sealedSend(peer, { k: 'handover', why: String(why || '').slice(0, 32) });
}

// onHandover is the root's answer to handOver: it moves its own step 0 to
// step 1, naming the asking member. It is asked for by sealedOnCtl, on a pair
// that proved the room, and answers nothing to a page that holds no role yet.
export function onHandover(peer) {
  if (state.auth.n !== 0 || !isRootOwner(rootFingerprint(state.room))) return;
  if (peer.waiting || isAdmin(peer.id)) return;
  void issueClaim(1, stepOneAdmins(peer.id));
}

// claimOf is the shape of one claim, checked the same way wherever it lands: the
// counter and the list are in bounds, every entry is a peer id, the signature is
// base64, and a legacy (claim/2) step must come from the pair that signed it.
// Null for anything that does not.
function claimOf(peer, obj) {
  const top = topOf(obj);
  if (!top) return null;
  if (obj.c !== undefined) {
    // A frame that carries a chain is checked by walking it, not here: the
    // sender of a chain need not be its signer, which is the whole point of
    // the change. Nothing about the top is trusted until chainProof walks it.
    return { top, chained: true, raw: obj.c };
  }
  // A step with no chain behind it is the old frame. It is still taken, but
  // only from the page that signed it over a proved pair — a claim that
  // arrives with a chain is one a relay could have carried, and this one is not.
  if (obj.by !== peer.id || !top.admins.includes(peer.id)) return null;
  if (typeof obj.sig !== 'string' || !obj.sig) return null;
  // The signed text names the signer too, so a signature made over another
  // step cannot be lifted into this one.
  if (
    !botVerify(peer.pub.id, legacyText(state.room, claimRoot(), top.n, top.admins, top.by), obj.sig)
  )
    return null;
  return { top, chained: false, raw: null };
}

// claimRoot is the root the claim text binds to: the fingerprint the room id
// names, or the '-' an unrooted room writes. It is what rootFingerprint answers,
// spelled once for the text builders.
function claimRoot() {
  return rootFingerprint(state.room) || '-';
}

// claimWalk is the facts a chain is checked against, all of them this page's
// own: the room, the anchor its id names, and the identity module's verify and
// fingerprint. Nothing here comes off the wire.
function claimWalk() {
  return {
    room: state.room,
    root: rootFingerprint(state.room),
    verify: (pub, msg, sig) => keyVerify(pub, msg, sig),
    fpOf: (pub) => keyFp(pub),
  };
}

// joinsChain answers whether a page that holds no step yet may take this one,
// which is where a guest joins the chain. Such a page has no list to follow and
// no step to take next, so the one anchor it has is the fingerprint the room id
// carries: the sender's own identity must be that fingerprint, and the step must
// be signed by it. peer.fp means nothing before the pair proved the room, which
// is why the caller checks peer.proven first.
//
// That is the whole of what a single step can prove, and it is why a delegated
// admin's step is not reachable this way: nothing in it names the room.
// sealedOnClaim takes that case through the chain in the frame instead.
//
// The limit, stated rather than papered over: a room named without a root in its
// id (a typed name, a link from an older build) keeps its root in the local
// record of the browser that made it, and no other browser holds that record. A
// guest of such a room has no anchor at all, joins no chain and stays at n = -1:
// the anchor is a fact of the room id, and part 2 of the issue needs a record on
// the server to give such a room one.
function joinsChain(peer, top, root) {
  if (!root || peer.fp !== root) return false;
  if (top.n !== 0) return true;
  return top.admins.length === 1 && top.admins[0] === top.by;
}

// followsStep is the rule for a page that already holds a claim: the next step
// and no other, signed by an admin of the step it holds, naming a list that is
// not the one that step names. A page never takes a foreign claim in place of
// the one it holds, so a second step at the same counter cannot overwrite it.
function followsStep(peer, top) {
  if (top.n !== state.auth.n + 1) return false;
  if (!state.admins.has(peer.id)) return false;
  return top.admins.join(',') !== state.auth.admins.join(',');
}

// sealedOnClaim checks one claim and, if it holds up, adopts it. Two shapes
// arrive here, and they are checked by different facts:
//
//   a frame with a chain (`c`) is walked from the anchor the room id names to the
//     step on top of it (claimchain.ts). That is the only thing a cold joiner can
//     do: it holds no key but the root's, so a step a delegated admin signed has
//     nothing in it to check on its own, and refusing those is what left such a
//     page at n = -1 for the whole call. The walk needs no trust in the sender:
//     the sender of a chain need not be its signer.
//   a frame with no chain is the old shape, one step signed by the page that
//     sent it. It is taken only from that page, over a proved pair, and only
//     when it lands where followsStep/joinsChain say it may.
//
// The role list is the room's own on every page in it, which is what makes an
// admin-gated frame mean the same thing on a guest page as on the root's:
// isAdmin reads this list, and the waiting switch, the lowered hand, the mute and
// the passphrase change all read it in turn.
export function sealedOnClaim(peer, obj) {
  if (!peer.proven || !peer.pub || !peer.pub.id) return;
  const got = claimOf(peer, obj);
  if (!got) return;
  if (got.chained) return chainedClaim(peer, obj, got.top);
  if (state.auth.n < 0) {
    if (!joinsChain(peer, got.top, rootFingerprint(state.room))) return;
  } else if (!followsStep(peer, got.top)) {
    return;
  }
  adoptClaim(got.top, null);
}

// chainedClaim is the receive path of a frame that carries provenance. A chain
// that fits one slice is walked and adopted at once; one spread over several is
// assembled first, because a prefix of a chain is not a shorter chain and half a
// repair is worse than none. Nothing is adopted until the whole run is in and the
// walk holds, and the buffer is per peer and per claim, so two claims arriving
// interleaved never mix.
function chainedClaim(peer, obj, top) {
  const ct = Number(obj.ct);
  if (!Number.isSafeInteger(ct) || ct < 1 || ct > CHAIN_SLICES) return;
  const cn = Number(obj.cn);
  if (!Number.isSafeInteger(cn) || cn !== top.n) return;
  if (ct === 1) {
    const ci = Number(obj.ci);
    if (ci !== 0) return;
    // One slice is still a slice, and it is held to the same cut the sender
    // applies before this reaches the walk: a frame that is not the output of
    // claimSlices is not a chain one slice could have carried. Without this a
    // single `ct: 1` frame of 128 widest links walks 4096 verifications' worth of
    // text at one slice's price (#219).
    const one = linksOf(obj.c);
    if (!one || !sliceFits(one)) return;
    adoptedChain(peer, top, one);
    return;
  }
  const buf = chainBuffer(peer, top, ct);
  if (!buf) return;
  const whole = partsPut(buf, Number(obj.ci), obj.c);
  if (!whole) return;
  // A poisoned assembly answers an empty chain: the run had a link that does not
  // hold, which is a dropped or malformed link and not a chain to walk.
  if (!whole.chain.length) {
    peer.claimParts = null;
    return;
  }
  peer.claimParts = null;
  adoptedChain(peer, top, whole.chain);
}

// chainBuffer hands back the assembly this frame belongs to, making it when it
// opens one and discarding it when the frame is about a different claim: a
// second claim arriving mid-assembly replaces the first rather than interleaving
// with it, which is the only way two chains can be confused for one.
function chainBuffer(peer, top, ct) {
  const buf = peer.claimParts;
  if (buf && buf.ct === ct && buf.top.n === top.n && buf.top.sig === top.sig) return buf;
  const fresh = partsFor(top, ct);
  peer.claimParts = fresh;
  return fresh;
}

// adoptedChain is the one place a walked chain becomes this page's claim. It
// checks the chain, then who may adopt the step on top of it, then takes it. A
// page that already holds a step must find its own step inside the chain: a
// chain from a different history proves nothing about this one.
//
// A page that holds nothing needs no other credential, and that is the whole
// point of the change: the walk starts at the fingerprint the room id names, so
// whoever relays the frame, the room itself is what vouched for the step. Being
// the root was never the rule for adopting; it was the only thing a single step
// could be checked against, and a chain replaces it.
function adoptedChain(peer, top, raw) {
  const held = state.auth.n < 0 ? null : state.auth;
  const red = held || { n: -1, admins: [], by: '', sig: '' };
  const proof = claimProof(raw, claimWalk(), top, red);
  if (!proof) return;
  // A page that already holds a step only moves forward on the word of a page
  // this room made an admin. A cold page is judged by its chain alone, because it
  // has no list yet to say who is one.
  if (state.auth.n >= 0 && !isAdmin(peer.id) && peer.id !== top.by) {
    // Not the old "the sender must be its signer" rule: a page may relay a step
    // another admin signed. It is still only a page the room made an admin that
    // moves the list forward, so an ordinary guest can not hand it a chain.
    return;
  }
  // The walk above started at the seed, on this page, for this room. What the
  // page holds afterwards is the WHOLE run it just checked and not the tail
  // claimProof cut at its own step: a page that keeps the tail loses the only
  // anchor a cold joiner has, and once every page that held the seed has gone
  // nobody can onboard anybody. Keeping the head is not new trust -- the links
  // below the held step were verified here a moment ago, and a frame re-announced
  // from this page is walked from the seed by whoever receives it, so a tampered
  // one is refused there.
  //
  // Bounded as before, and now in bytes as well as links: partsPut refuses a
  // slice claimSlices could not have emitted and a run over CHAIN_BYTES of link
  // text or CHAIN_STEPS links, and linksOf refuses anything over CHAIN_STEPS, so
  // nothing longer reaches the walk. The run a page holds grows with the counter
  // it follows and never outruns those caps.
  adoptClaim(proof.claim, linksOf(raw) ?? proof.chain);
}

// startAuthSeed gives a rooted room a first admin before anyone else joins: the
// page that made the room. Admission is not part of it any more — that is the
// server's record, and a page is in when its own join frame says so — so this is
// purely the role.
export function startAuthSeed() {
  if (state.authTimer) clearTimeout(state.authTimer);
  state.authTimer = setTimeout(() => {
    state.authTimer = null;
    if (state.leaving || !state.self) return;
    if (state.auth.n >= 0) return;
    if (!isRootOwner(rootFingerprint(state.room))) return;
    void issueClaim(0, [state.self]);
  }, 1200);
}

// resealOnLeave drops a member that left from the role list. The first admin
// left in the list signs the new claim, so one page does it. A room with no
// admin left keeps the last step: a claim never falls back below 2, because a
// step 1 signed by the root would otherwise be reachable again.
export function resealOnLeave(id) {
  if (!state.auth.admins.includes(id)) return;
  const rest = state.auth.admins.filter((other) => other !== id);
  if (!rest.length) return;
  if (rest[0] !== state.self) return;
  void issueClaim(state.auth.n + 1, rest);
}

// sealedOnWait takes the room switch's value and counter from an admin's pair.
// The counter orders two changes, and the peer id breaks a tie, the same rule as
// the gate value.
//
// It does not write `state.waitingRoom`. That field has one writer, `applySeat`,
// which derives it from the seats the server sent; a sealed frame that also
// wrote it gave the field two owners and the record no way to win, because
// `sealedPassDone` re-sends this frame on every proof (issue #184). What this
// frame is for now is the ordering alone: the value a page re-sends to its pairs
// so a later joiner inherits the highest counter it can see, and never a stale
// one. So the room the record describes is the room the door obeys.
export function sealedOnWait(peer, obj) {
  if (!isAdmin(peer.id)) return;
  const n = Number(obj.n);
  if (!Number.isSafeInteger(n) || n < 0 || n > COUNT_MAX) return;
  const on = !!obj.on;
  if (n < state.wait.n) return;
  if (n === state.wait.n && (on === state.wait.on || String(peer.id) >= String(state.self))) return;
  state.wait = { on, n };
  // The switch itself is the server's: a sealed frame says what an admin asked
  // for, and the record is what the room obeys. Nothing is admitted here.
}

// setWaitingRoom is the admin switch. The decision is the server's — it keeps
// the record and it decides who may move the door — so this page asks, and the
// servers answer is the frame that changes anything. A page that does not hold
// the door says so rather than pretending it moved a switch.
export function setWaitingRoom(on) {
  if (state.waiting) return;
  if (!askHold(on)) {
    askRoot('the waiting room');
    say(
      "the server does not give this page the door; only the room's first guest can open or close it",
    );
  }
}

// askRoot sends the hand-over request over every pair that proved the room: only
// the page with the room's identity answers it, and it answers with a role claim.
// The rule is `eligible`: a pair that has not proved the passphrase has nothing
// to hand over, and a held guest is not in the room the role is about.
export function askRoot(why) {
  for (const peer of state.peers.values()) {
    if (eligible(peer)) handOver(peer, why);
  }
}

// ---------------------------------------------------------------- admission
//
// Being in the room is a permission the server grants, not a hint a member
// sends. The waiting room used to be a race between whichever members pressed
// the button: any member could seal an admit, two members could admit two
// different guests, and the set of pages inside depended on which of those
// frames arrived. The record is the server's now (hub.go: the room's first
// joiner holds the door, `admit` from any other page is dropped), and this page
// reads that record and nothing else:
//
//   seats    id -> whether that page may speak in the room. Written only by
//            applySeat, from the server's frame, so no sealed message can put a
//            page inside it.
//   doorId   the id of the page that may admit. This page asks only when it
//            holds it, and it never acts on an admit from anybody else.
//   waiting  this page's own seat: true until the server says it is in.
//
// The sealed frames the guests exchange still carry news of the room — chat,
// flags, the role claim — but admission is not one of them. `in` over a sealed
// pair is a guest saying "I am inside, ask the server", never a permission: a
// page that reads it as one has handed the door back to whoever holds a pair.

// seats is the record as this page last read it: one entry per peer it was told
// about, and nothing for a peer it was not. It is filled from the server's frame
// alone, so a page can be inside here only because the relay said so.
export const seats = new Map<string, boolean>();

// doorId is the page the server says may admit. Empty until the first frame.
let doorId = '';

// resetAdmission empties the record on a new join: every join is a new socket
// and a new peer id, so a seat from the last one says nothing about this one.
export function resetAdmission() {
  seats.clear();
  doorId = '';
}

// applySeat installs one seat off the server's record. It is the only writer of
// seats and doorId, so no path can move the door except the server's frame
// doing it.
//
// It is also the one place the record reaches the flag beside it. `peer.waiting`
// is seeded at the knock (peers.ts, `heldOutside`) and used to mean "held" for
// the whole call, because the only clearing path was admitPeer(state.self):
// a guest the server had let in kept the flag, so on every other page it stayed
// mute and invisible — no track (devices.ts, attach), "not in this room" in the
// presence line, not reachable for sealed news, dropped by a whisper. The two
// answers must not disagree, and where they do the record decides, so the flag
// is derived from the seat here: peer.waiting = !inside on the peer the frame
// names. The flag is not the whole seat, either: a pair prepared while held has
// no track on any of its senders, so the seat that lets a remote guest in hands
// the media over through `admitPeer` in the same frame, and the fingerprint is
// remembered for the re-admit after a link drop. The two `of === state.self`
// branches below are left as they are: this page's own admission is more than
// the flag, and admitPeer already clears it.
export function applySeat(of, right, inside) {
  if (typeof right === 'string') doorId = right;
  if (!of) return;
  seats.set(of, !!inside);
  // The flag follows the record, in that one direction: a page the server let in
  // is not waiting, and a page it holds is. Nothing here writes seats from the
  // flag, so a stale flag can never re-seat anybody, and no frame can arrive
  // with the flag as its evidence.
  const seated = state.peers.get(of);
  if (seated) {
    const wasHeld = !!seated.waiting;
    seated.waiting = !inside;
    // The other half of a seat: a pair the room held is handed the media the
    // room was holding back, in the same frame that clears the flag. `attach`
    // reads the flag and refused every track when the pair was prepared, so
    // without this a guest let in after its handshake stays silent and dark for
    // the whole call — the seat says inside and no track ever follows.
    if (wasHeld && !seated.waiting && of !== state.self) admitPeer(of);
  }
  // The switch reads off the record: a room that is holding somebody is a room
  // whose door is shut, and nothing else says so. So the box follows the server
  // and not the click that asked for it.
  let holding = false;
  for (const [id, inRoom] of seats) if (id !== state.self && !inRoom) holding = true;
  if (holding !== state.waitingRoom) {
    state.waitingRoom = holding;
    state.wait = { on: holding, n: state.wait.n + 1 };
  }
  if (of === state.self && !state.waiting && !inside) {
    // This page was inside and the switch held it again: it keeps its pairs and
    // stops being sent room news, which is what held means.
    state.waiting = true;
    paintWaiting();
    paintHandQueue();
    return;
  }
  if (of === state.self && state.waiting && inside) {
    // The server let this page in. admitPeer hands over the media and the flags
    // that were held back, and says so on every pair — which is news, not a
    // permission: no page reads `in` as one.
    admitPeer(state.self);
    toSealed({ k: 'in' });
    return;
  }
  paintWaiting();
}

// holdsDoor answers whether this page may admit anybody. It is the server's
// answer off the record and never a local guess: a page whose frame named no
// door holds none, whatever its role claim says.
export function holdsDoor() {
  return !!state.self && doorId === state.self;
}

// doorHolder is the page the server says may admit, for painting.
export function doorHolder() {
  return doorId;
}

// insideOf reads one peer's seat. A peer this page was told nothing about is not
// inside: silence is not a yes.
export function insideOf(id) {
  return seats.get(id) === true;
}

// heldOutside is what a pair starts as, and the only answer the knock has. The
// record wins wherever it has already spoken: a seat can arrive before the knock
// that makes the pair (the server fans the decision out to the room, and this
// page's pair for that guest may still be a handshake away), and a pair born off
// the switch alone would then read held while `insideOf` reads inside — the two
// answers to one question, disagreeing for the whole call. With no seat the
// switch is the best guess a knock has: a room whose door is shut holds the
// guest that knocks on it, and the frame that follows corrects it.
export function heldOutside(id) {
  const seat = seats.get(id);
  if (seat !== undefined) return !seat;
  return !!state.waitingRoom && !state.waiting;
}

// askAdmit asks the server to let one guest in. It is the whole of the admit
// path from this page: a page that does not hold the door sends nothing, because
// the server would drop the frame and the room would learn nothing from it.
export function askAdmit(id) {
  if (!id || !holdsDoor()) return false;
  if (seats.get(id) === true) return false;
  send({ t: 'admit', to: id });
  return true;
}

// askHold asks the server to move the waiting room switch. Only the page that
// holds the door may move it, and the server enforces exactly that. The box is
// painted from state.waitingRoom, which the server's record sets, so this does
// not flip it here: a switch that did nothing must not read as moved.
export function askHold(on) {
  if (!holdsDoor()) return false;
  send({ t: 'hold', action: 'hold', on: !!on });
  return true;
}

// sealedAdmit is the "let in" button. It asks the server, which is the only
// thing that admits: the name is kept because the panel's button has always
// called it that, and the sealed frame it used to send is exactly what the
// finding was about.
export function sealedAdmit(peer) {
  if (!peer || state.waiting) return;
  askAdmit(peer.id);
}

// admitAllHeld asks for every guest still outside at once. A guest that is held
// asks only a few times and then goes quiet, so the room must not rely on another
// ask; the server answers each one, and a second ask for an admitted guest is
// harmless because it changes nothing.
export function admitAllHeld() {
  if (state.waiting) return;
  for (const peer of state.peers.values()) {
    if (insideOf(peer.id)) continue;
    askAdmit(peer.id);
  }
}

// maybeAdmitHeld runs when a held guest says so. The server decides, so what
// this page does depends on whether it holds the door: the holder asks the server
// to let the guest in, and every other page asks nothing and waits for the
// record. That is the whole of the fix: a guest can no longer be let in by
// whichever member happened to answer first, because only one page may answer.
export function maybeAdmitHeld(peer) {
  if (!peer || !peer.waiting) return;
  // The guest is already in by the record: nothing to ask for.
  if (insideOf(peer.id)) return;
  if (askAdmit(peer.id)) return;
  // Not this page's door. The one page that holds it is told, over the sealed
  // pair, that a guest is still outside — that is a nudge to ask the server, and
  // the server decides. A page with no door sends nothing.
  if (holdsDoor()) return;
  askDoorHolder(peer);
}

// askDoorHolder passes a held guest's note to the page that holds the door. It
// is news and not an order: the far side asks the server, and the server is what
// admits. It is capped so a silent room stays quiet.
function askDoorHolder(peer) {
  if (!peer || !state.waiting) return;
  if ((peer.heldAsks || 0) >= 3) return;
  peer.heldAsks = (peer.heldAsks || 0) + 1;
  const timer = setTimeout(() => {
    peer.heldTimers = (peer.heldTimers || []).filter((t) => t !== timer);
    if (state.leaving || !state.peers.has(peer.id) || !state.waiting) return;
    // Told to the page that holds the door if this one has a pair with it,
    // because the nudge is worth one frame and not a broadcast.
    const house = state.peers.get(doorHolder());
    if (house && house !== peer) sealedSend(house, { k: 'held' });
    else sealedSend(peer, { k: 'held' });
  }, 2000);
  (peer.heldTimers = peer.heldTimers || []).push(timer);
}

// sealedOnHeld is a guest telling its pair that the room still holds it out.
// The seat itself comes from the record, so this only nudges the page that holds
// the door to ask for it.
export function sealedOnHeld(peer) {
  if (!peer) return;
  maybeAdmitHeld(peer);
}

// sealedOnAdmit is a member saying it let this page in. It is news, not a
// permission: the seat it acts on is the server's frame, and a page that took
// this as the door would be back where the finding started. What it does say is
// worth hearing — a pair that believes this page is inside — so the page paints
// and waits for the record.
export function sealedOnAdmit(peer) {
  if (!peer) return;
  if (!insideOf(state.self) && !state.waiting) {
    // The record holds this page out while a member says it is in: the two
    // disagree, and the record wins. Nothing is admitted here.
    paintWaiting();
  }
}

// sealedOnIn is a guest saying it is inside. It is a hint and not a permission,
// and this page has no use for the hint: the seat it acts on comes from the
// server's frame alone. Nothing here admits anybody on another page's word.
export function sealedOnIn(peer) {
  if (!peer) return;
  // The news is still worth hearing for the one thing it does say: a pair that
  // claims to be inside while this page's record holds it out is a page whose
  // own record disagrees. It changes no seat — the server's frame is the only
  // writer of those — so nothing is admitted here.
  if (insideOf(peer.id) !== !peer.waiting) paintWaiting();
}

// sealedKick removes one peer from every page, so a page that ignores the notice
// talks to nobody. Its identity goes on the refused list, so the key can not
// come back.
export function sealedKick(id) {
  if (!id || id === state.self) return;
  if (!isAdmin(state.self)) {
    askRoot('removing a guest');
    return;
  }
  const gone = state.peers.get(id);
  if (gone && gone.fp) state.kickedFps.add(gone.fp);
  toSealed({ k: 'kick', of: id });
  dropPeer(id);
  state.admins.delete(id);
  resealOnLeave(id);
  markAdmins();
  paintWaiting();
}

// sealedMute asks one page to turn its own microphone down. Only a page can
// reach its own track, so this is a request over its proven pair and not a
// command the relay could carry.
export function sealedMute(id) {
  if (!id || id === state.self) return;
  if (!isAdmin(state.self)) {
    askRoot('muting a guest');
    return;
  }
  toSealed({ k: 'mute', of: id });
}

// sealedOnKick honours an admin's notice. Only a proven pair of an admin
// counts, and the page named in it is dropped here too.
export function sealedOnKick(peer, obj) {
  if (!isAdmin(peer.id) || typeof obj.of !== 'string') return;
  if (obj.of === state.self) {
    leave('the host removed you from the room');
    return;
  }
  const gone = state.peers.get(obj.of);
  if (!gone) return;
  if (gone.fp) state.kickedFps.add(gone.fp);
  dropPeer(obj.of);
  state.admins.delete(obj.of);
  resealOnLeave(obj.of);
  markAdmins();
  paintWaiting();
}

// padsOn tells the frame worker that this pair may round its frame sizes up.
// The worker pads a sender only when the peer has said it reads padding.
function padsOn(peer) {
  if (!state.worker || !peer || peer.padsOn) return;
  peer.padsOn = true;
  for (const kind of ['audio', 'video']) {
    state.worker.postMessage({ type: 'pad', pair: pairLabel(peer.id), kind, on: true });
  }
}

// filterName narrows a reported noise model to the names this page uses, so a
// value off the wire reaches the stats panel as one of three words or nothing.
function filterName(value) {
  return value === 'gtcrn' || value === 'fastenhancer' || value === 'off' ? value : '';
}

// sealedOnState paints the flags one guest sent over its sealed pair. The
// queue order is the sender's own time, so no server numbers it; a time from
// the future is clamped to now instead of trusted.
export function sealedOnState(peer, obj) {
  if (obj.pad) padsOn(peer);
  if (obj.mic !== undefined) peer.mic = !!obj.mic;
  if (obj.cam !== undefined) {
    peer.cam = !!obj.cam;
    // A camera that goes off leaves its last frame in the element when the
    // sender only stops the track, and the sealed flag is the news that says
    // so. The receiver track stays, so the picture comes back with the camera.
    if (peer.cam) paintPeerVideo(peer);
    else dropPeerCamera(peer);
  }
  // The camera and microphone lamps of the presence line are the guest's own
  // word, and they are what a name tag shows.
  setGuestFlags(peer.id, {
    cam: obj.cam !== undefined ? !!obj.cam : undefined,
    mic: obj.mic !== undefined ? !!obj.mic : undefined,
  });
  if (obj.deaf !== undefined) peer.deaf = !!obj.deaf;
  // The two noise models the guest reports: its microphone filter and the one
  // it runs on the stream this pair sends to it. An older guest sends neither.
  if (obj.outFilter !== undefined) peer.outFilter = filterName(obj.outFilter);
  if (obj.inFilter !== undefined) peer.inFilter = filterName(obj.inFilter);
  // The availability word this guest says about itself, with the sender's own
  // idle guess already applied. It is bounded to the four words of the wire, so
  // a page that sends anything else carries online and no mark: the word is read
  // for drawing and nothing else, and no route follows from it.
  if (obj.status !== undefined) {
    peer.status = statusOfText(obj.status);
    // The tile and the rail row are painted on the message, not on the next world
    // tick: a room with no map has no tick at all, and a guest that goes away
    // should read away in the rail there too. The word is the same one decision
    // the map's mark reads, so the chip and the mark cannot disagree.
    paintStatusFor(peer.tile, peer.id);
  }
  if (obj.screen !== undefined) {
    peer.screenShared = !!obj.screen;
    // A share that stops must leave the stage, not stand there frozen on its
    // last frame: the sender's track stays live and unmuted when it only
    // replaces it with nothing, so the flag is the only news.
    if (peer.screenShared) paintPeerScreen(peer);
    else dropPeerScreen(peer);
    // This bit is a word the peer wrote, and it is news for the stage and
    // nothing else. It is not the count of shares: this page's own encoder
    // ceiling is tied to the screen tracks its media path actually delivered
    // (screen.ts screenLive), so a peer that says `screen:true` with no picture
    // behind it cannot move this page's senders. A track that arrives, mutes or
    // ends asks capScreenSoon itself, and that coalesced ask is the only thing
    // that recomputes the ceiling.
  }
  if (obj.hand !== undefined) {
    const was = peer.hand;
    peer.hand = !!obj.hand;
    peer.handTs = peer.hand ? clamp(Number(obj.ts) || 0, 0, Date.now()) : 0;
    if (peer.hand !== was) {
      playSfx(peer.hand ? 'raisehand' : 'left');
      // A hand that goes up on a phone brings the frame back, or nobody would
      // see the queue on a screen that shows only the picture.
      if (peer.hand) setChrome(true);
    }
  }
  applyFlags(peer.tile, peer.mic, peer.cam, isAdmin(peer.id));
  if (peer.screenTile) applyFlags(peer.screenTile, peer.mic, true, isAdmin(peer.id));
  paintRowDeaf(rowOf.get(peer.tile), peer.deaf);
  paintHandQueue();
}

// renameSelf changes the name of this page after the join. The new name is kept
// in the browser, the own tile and its row show it at once, and every pair that
// already proved its keys is told again, so the others read the new name now.
export function renameSelf(raw) {
  const name = cleanSealedName(raw);
  if (!name || name === state.name) return false;
  state.name = name;
  store('name', name);
  const self = ownTile();
  if (self) paintName(self, name, true);
  for (const peer of state.peers.values()) {
    // A name may go to a pair the room still holds out: the name is exchanged
    // at the proof, before admission, so this is the keys-only rule.
    if (!announceable(peer)) continue;
    peer.announcedName = '';
    sealedAnnounceName(peer);
  }
  return true;
}

export function sealedAnnounceName(peer) {
  if (!announceable(peer) || !state.name || peer.announcedName === state.name) return;
  peer.announcedName = state.name;
  sealedSend(peer, { k: 'name', n: state.name });
}

// A sealed payload is padded to a fixed bucket before sealing, so the ciphertext
// length stops saying what was sent. The true length rides inside as the filler
// field and the receiver drops it; the biggest bucket repeats for larger payloads.
// The filler key is `p` and no frame may use it for content: an older build padded
// under `z`, which the file offer also used for the size, and the receiver dropped
// the size with the filler, so no offer ever showed.
export const PAD_KEY = 'p';

// The ladder is the set of sizes the relay is allowed to observe, and it is
// short on purpose: a small list is what makes a hand raise and a chat line the
// same frame. The smallest rung is 128 and not 512 because 512 made almost every
// frame this tree sends indistinguishable by being *identical* — 24 of 26 frame
// kinds left the page at 1038 bytes — and that uniformity cost three times the
// bytes on every one of them. 128 is what a 40-character chat line needs to
// leave in 354 bytes of socket frame rather than 1038, and the commonest frame
// this page sends is short.
//
// It is not free, and the price is written here rather than argued away. On the
// 512 floor the relay saw one size for every application frame. On 128 it sees
// two classes, and `pad-record-test.mjs` measures both against this paragraph,
// so the record cannot drift from the ladder. Over the 27 frame kinds it binds:
//
//   20 leave on the 128 rung — a hand raise, a name, a file offer, accept or
//      cancel, a mute or a kick, a gate or a gate answer, a `st` or an `evt`, an
//      `asr s:on`, a host-shaped candidate, a four-id talks frame, and a chat
//      line of up to 71 characters of text;
//    7 leave above it — a server-reflexive candidate, a state frame, a
//      sixteen-id talks frame, an `asr` line at 400 characters, a chat line from
//      72 characters, and a 500-character chat at 2048.
//
// So a relay can tell, frame by frame, whether a guest raised a hand or sent a
// paragraph, and the boundary sits inside ordinary conversation at 71/72
// characters. That is a real loss and it is accepted deliberately: it buys back
// two thirds of the bytes on the traffic a room actually sends. What is *not*
// true — and what an earlier version of this comment said — is that the
// position channel already gave the relay a coarser leak of the same shape.
// Position frames are sealed per pair and written onto that pair's WebRTC data
// channel (`positions.ts` posSend), which is peer to peer: no relay path carries
// one, so the relay learns nothing from them, and they are no evidence about
// what the relay can see. The relay is the only size observer on this page whose
// view the 128 floor widens, and it is widened on purpose.
//
// What survives is the property the ladder exists for: no single frame kind can
// be *named* from its size, because every rung holds several.
const PAD_BUCKETS = [128, 512, 2048, 8192];

const PAD_LAST = PAD_BUCKETS[PAD_BUCKETS.length - 1];

// A frame may not use the filler key for content: the filler is written over it
// and the receiver drops it, so the field would vanish. The file offer used it
// for the size and no offer ever showed. This check holds for every frame, now
// and later, because it sits on the one path every sealed frame takes.
function padPayload(obj) {
  if (Object.prototype.hasOwnProperty.call(obj, PAD_KEY))
    throw new Error('the padding key is reserved');
  const withPad = Object.assign({}, obj, { [PAD_KEY]: '' }) as any;
  const bytes = sealUtf8.encode(JSON.stringify(withPad)).length;
  let target = PAD_BUCKETS.find((n) => n >= bytes);
  if (!target) target = Math.ceil(bytes / PAD_LAST) * PAD_LAST;
  const need = target - bytes;
  if (need > 0) withPad[PAD_KEY] = 'A'.repeat(need);
  return JSON.stringify(withPad);
}

// padRoundTripOk proves the padding is a round trip and that every outgoing size
// lands on a bucket or a whole multiple of the biggest one. It runs in the
// post-quantum self test, before a call starts.
//
// The cases name one frame of each rung, so a change to the ladder that drops a
// rung or reorders it fails here rather than on the wire: a short frame at the
// smallest rung, a chat that has crossed it, a `state` frame at 512, a file offer,
// and a frame past the biggest rung. What is asserted is not the number but the
// property the ladder exists for — the two frames of one rung are the same size
// on the wire, whatever they said in the clear.
export function padRoundTripOk() {
  const cases = [
    { k: 'name', n: 'abc' },
    { k: 'hand', v: 0 },
    { k: 'chat', n: 'a', x: 'hello', ts: 1 },
    { k: 'chat', n: 'b', x: '\u00e9'.repeat(400) },
    { k: 'file', a: 'offer', x: '0123456789abcdef', n: 'probe.bin', z: 4096, m: '' },
    { k: 'asr', n: 'c', x: 'z'.repeat(9000) },
  ];
  for (const c of cases) {
    const raw = JSON.stringify(c);
    const out = padPayload(c);
    const bytes = sealUtf8.encode(out).length;
    const onBucket = PAD_BUCKETS.includes(bytes) || bytes % PAD_LAST === 0;
    const back = JSON.parse(out);
    delete back[PAD_KEY];
    if (!onBucket || JSON.stringify(back) !== raw) return false;
  }
  // The two clear payloads of one rung land on one size: a hand raise and a
  // one-word chat differ in the clear by tens of bytes and by nothing on the wire.
  if (
    sealUtf8.encode(padPayload({ k: 'hand', v: 0 })).length !==
    sealUtf8.encode(padPayload({ k: 'chat', n: 'a', x: 'hello', ts: 1 })).length
  )
    return false;
  return true;
}

// roomW turns the room passphrase into the SPAKE2 scalar. The count is high on
// purpose: it prices one guess after a dump, and it is paid here, where the
// passphrase never leaves the page.
export function roomW(pass, room) {
  // An open room has no passphrase, and an empty password would make SPAKE2
  // prove the same public constant to everyone. The empty case gets a fixed
  // label, so an open room and a passphrase room look alike on the wire.
  const secret = pass === '' ? '\u0000open room' : pass;
  const out = pqCall((json) => pqModule().spakew(json), { pass: secret, salt: room });
  if (!out || typeof out.w !== 'string' || !out.w)
    throw new Error('the room key could not be derived');
  return out.w;
}

// Sealed negotiation: an offer, an answer and a candidate travel inside the pair
// channel, so the server relays a blob and never sees a codec, a fingerprint or
// an address. Both sides reach this point only after the handshake.
//
// These two ask the keys-only rule on purpose: the pair must be negotiated
// before the room admits it, or the admitted guest would have no media path.
export function sealedSendSdp(peer, kind, sdp) {
  if (!announceable(peer) || !sdp) return;
  sealedSend(peer, { k: 'sdp', d: kind, s: sdp });
}

export function sealedSendCand(peer, cand) {
  if (!announceable(peer) || !cand) return;
  sealedSend(peer, { k: 'cand', c: cand });
}

// ENC_MAX is the relay's own bound on one sealed blob, in the base64 the wire
// carries it as. It is `encMax` in signaling.go: 96 KiB plus the two quotes the
// JSON body puts around it. The page applies the same number before a frame
// leaves, so a payload the relay is bound to refuse is refused here instead,
// where it costs no sequence number and no pair restart.
export const ENC_MAX = 96 * 1024 + 2;

// sealedPlain is the half of a seal that depends on the object alone: the
// padding, the JSON text the padding leaves, and the base64 of its bytes. A
// broadcast pays for it once and hands the same string to every pair, because
// the plaintext of one broadcast is the same bytes for every guest.
function sealedPlain(obj: any) {
  return b64e(sealUtf8.encode(padPayload(obj)));
}

// sealedWrite seals one encoded plaintext for one pair and writes it. A frame
// the relay would refuse is stopped here: spending a sequence number on it would
// desync both counters for the rest of the call, and the restart that follows
// would report a link that keeps failing rather than a payload that is too
// large. `padPayload` rounds a large payload up, so the check runs on the sealed
// result and not on the object it was made from.
//
// The key, the AAD and the sequence number are built here, per pair: they are
// the only part of a frame that differs between one guest and the next.
function sealedWrite(peer: any, pt: string) {
  const seq = peer.seqOut + 1;
  const out = pqCall((json) => pqModule().seal(json), {
    key: sendKeyB64(peer),
    aad: b64e(aadOf(chatHead(peer), seq)),
    pt,
  });
  if (!out || !out.b) return;
  if (!sealedFits(out.b)) return;
  peer.seqOut = seq;
  sealedSendOpaque(peer.id, { k: 'app', q: seq, b: out.b });
}

// sealedFits applies the relay's bound to one sealed blob and reports whether
// the pair may spend the sequence number on it. A frame over the bound is
// counted and said out loud once; the counters stay where they were, so the
// next frame of this pair is still `seq` and nothing went on the socket.
function sealedFits(blob: string): boolean {
  if (blob.length <= ENC_MAX) return true;
  state.oversizeFrames++;
  say('a sealed frame was too large to send; the link was not restarted');
  return false;
}

// sealedSink writes one sealed blob of a burst, or reports that the relay would
// refuse it. It is the write half of `sealedWrite` without the sealing, because
// a broadcast seals its forty pairs in one crossing and then writes them one by
// one.
function sealedSink(peer: any, seq: number, blob: any) {
  if (typeof blob !== 'string' || !blob || !sealedFits(blob)) return;
  peer.seqOut = seq;
  sealedSendOpaque(peer.id, { k: 'app', q: seq, b: blob });
}

// sealedSend seals one object for one pair and writes it, for a caller that has
// one recipient: a name, an SDP, a candidate, a file notice. A broadcast goes
// through `toSealed`, which pays for the padding once and crosses the boundary
// once for the whole room.
export function sealedSend(peer, obj) {
  // The sink asks whether the blob can be sealed at all, not whether the room
  // wants it sent: `admit` and `held` travel to a pair the room holds out, so
  // this must stay the keys-only rule. The decision about room content belongs
  // to the caller, which asks `reachable`.
  if (!announceable(peer)) return;
  sealedWrite(peer, sealedPlain(obj));
}

// toSealed sends one sealed message to every guest the room has let in. A guest
// the room still holds out keeps its keys from the handshake, so this is the
// second rule and not a missing key: news of the room is for the room.
//
// Only the pair half of a frame differs between guests. Padding and encoding
// the payload inside the loop paid for the same 16 KiB of plaintext once per
// recipient, so it is worked out on the first reachable pair and handed to the
// rest; and the seal itself is one crossing for the whole room, because the
// floor of a seal is the boundary and a broadcast of forty pairs would pay it
// forty times for one chat line.
//
// It stays lazy on purpose: a payload the padding refuses throws where it threw
// before, on the first pair that would have been sent to, and never on a
// broadcast that reaches nobody.
export function toSealed(obj) {
  let pt: string | null = null;
  const batch: { peer: any; seq: number; aad: Uint8Array }[] = [];
  forEachReachable(state.peers, (peer) => {
    if (pt === null) pt = sealedPlain(obj);
    const seq = peer.seqOut + 1;
    batch.push({ peer, seq, aad: aadOf(chatHead(peer), seq) });
  });
  if (pt === null) return;
  const blobs = sealBatchShared(batch, pt);
  batch.forEach((entry, i) => sealedSink(entry.peer, entry.seq, blobs[i]));
}

export function sendSealedChat() {
  const input = $('chat-text');
  const text = (input.value || '').trim();
  if (!text || !state.self || state.waiting) return;
  input.value = '';
  canary(text);
  chatSay(state.name, text, Date.now());
  state.chatSent++;
  toSealed({ k: 'chat', n: state.name, x: text, ts: Date.now() });
}

// sealedSetName paints the decrypted name. The volume is kept under the peer
// key, so a name that arrives late never moves it.
export function sealedSetName(peer, raw) {
  const name = cleanSealedName(raw);
  if (!name || peer.name === name) return;
  peer.name = name;
  if (peer.tile) paintName(peer.tile, name, false);
  if (peer.screenTile) paintName(peer.screenTile, `${name}, screen`, false);
}

// sealedSetE2E paints the key state and the short code on one tile.
export function sealedSetE2E(peer, status) {
  peer.ready = status;
  updatePinCount();
  if (!peer.tile) return;
  peer.tile.dataset.e2e = status;
  paintState(peer);
  paintPin(peer);
}

// refreshCodeCard redraws the sealed card of one host, a tile or a row, while
// its menu is open: the code of a pair can arrive after it opened.
export function refreshCodeCard(host, peer) {
  const menu = hostMenu(host);
  if (!menu || menu.hidden) return;
  if (menu.classList.contains('row-menu') && menu.dataset.peer !== (host.dataset.peer || ''))
    return;
  let card = menu.querySelector('.sas');
  if (!peer.sas) {
    if (card) card.remove();
    return;
  }
  if (!card) {
    card = document.createElement('div');
    card.className = 'sas';
    menu.appendChild(card);
  }
  card.replaceChildren(...sealedCodePanel(peer));
}

// paintState is the one place a tile says how far the link is. A ready link
// reads unverified, in red, until its fingerprint is pinned; then the words go
// away and the tile carries the guest's label and a green chip.
export function paintState(peer) {
  if (!peer.tile) return;
  const badge = peer.tile.querySelector('.state');
  if (!badge) return;
  const known = peer.ready === 'ready' && pinState(peer) === 'known';
  badge.hidden = known;
  badge.dataset.e2e = known
    ? 'known'
    : peer.ready === 'ready'
      ? 'unverified'
      : peer.ready === 'failed'
        ? 'failed'
        : '';
  badge.textContent = known
    ? ''
    : peer.ready === 'ready'
      ? 'e2e unverified'
      : peer.ready === 'failed'
        ? 'e2e FAILED'
        : peer.ready || '';
}

// sealedCodePanel builds the code card of one guest: a heading, the six OpenMoji
// drawings, the code in groups of four and the identity line. The code proves
// this pair shares one secret now; the fingerprint names who the peer is.
export function sealedCodePanel(peer) {
  const code = peer.sas;
  const head = document.createElement('span');
  head.className = 'sas-head';
  head.textContent = 'sealed code';
  const row = document.createElement('span');
  row.className = 'sas-row';
  for (const [emoji, name, hex] of verifyEmojis(code)) {
    // Each drawing carries its name drawn in the card: the six are easy to mix
    // up, and the card lets the pointer through, so no native title bubble.
    const cell = document.createElement('span');
    cell.className = 'sas-cell';
    const img = document.createElement('img');
    img.className = 'sas-emoji';
    img.src = `/openmoji/${hex}.svg`;
    img.alt = emoji;
    img.title = name;
    const tip = document.createElement('span');
    tip.className = 'sas-tip';
    tip.textContent = name;
    cell.append(img, tip);
    row.appendChild(cell);
  }
  const text = document.createElement('span');
  text.className = 'sas-code';
  text.textContent = String(code || '').replace(/(.{4})(?=.)/g, '$1 ');
  return [head, row, text, sealedIdentityRow(peer)];
}

// sealedIdentityRow is the who of one pair: the pin label and the fingerprint.
function sealedIdentityRow(peer) {
  const row = document.createElement('span');
  row.className = 'id-row';
  const what = pinState(peer);
  const state = document.createElement('span');
  state.className = 'id-state';
  state.dataset['pin'] = what;
  state.textContent =
    what === 'changed' ? 'changed' : what === 'rollback' ? 'old key back' : 'unverified';
  const which = document.createElement('span');
  which.className = 'id-fp';
  which.textContent = peer.fp || 'no fingerprint yet';
  // a pinned pair shows its label as the button: one click renames it
  if (what === 'known') {
    row.append(
      pinButton(pinLabelOf(peer) || 'pinned', () =>
        renamePin(peer, prompt('new name for this device', pinLabelOf(peer)) || ''),
      ),
    );
  } else row.append(state);
  row.append(which);
  if (what === 'new' && peer.fp) {
    row.append(
      pinButton('pin this device', () =>
        pinPeer(peer, prompt('label for this device', peer.name) || ''),
      ),
    );
  } else if (what === 'changed' || what === 'rollback') {
    row.append(pinButton('this device was reset', () => resetDevice(peer, peer.pinLabel)));
  }
  return row;
}

function pinButton(text, onclick) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'pin-btn';
  button.textContent = text;
  button.addEventListener('click', onclick);
  return button;
}
