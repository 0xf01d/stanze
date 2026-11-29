/*
 The provenance of a role claim: the steps between the room's seed and the step
 a page holds, and the walk that checks them.

 A claim used to travel as one step, and a page that arrived after a delegated
 admin issued that step held nothing to check it against: its only anchor was
 the fingerprint the room id names, so a step signed by anybody else was refused
 and the page stayed at n = -1. The provenance is what closes that: the frame
 carries the steps from the seed, and a receiver walks the signatures from the
 anchor the room id names to the step on top of them instead of trusting the
 page that relayed it.

 The walk needs more than signatures, because a cold page holds no key but the
 root's. Each step therefore names, for every admin in it, the fingerprint of
 the identity key that admin signs the next step with. That list is inside the
 signed text (`stanze/claim/3`), so it is an endorsement and not a claim: step
 n+1 is only accepted from a key whose fingerprint step n names for the peer id
 that signed n+1. The seed endorses exactly the root, and the root is already in
 the room id, so the chain of endorsements starts from a fact the receiver can
 check on its own.

   seed   admins [root], fps [root], signed by the root's key
   step k admins [a, b, ...], fps [fp(a), fp(b), ...], signed by an admin of
          step k-1 whose fingerprint step k-1 names for it

 A fingerprint of '' means this page did not know that admin's key when it
 signed the step (that page had left already). Such an entry endorses nobody:
 that admin can not sign the next step, and the chain continues without it. It
 never widens what a step may do, it only narrows it.
*/

import { COUNT_MAX } from './bounds.js';
import { legalPeerId } from './config.js';

// SLICE_BYTES is the plaintext budget of one claim frame. A frame is sealed and
// then padded to the bucket below it, so this is the number that decides the
// encoded size; claim-provenance-test.mjs measures the real frame against the
// relay's bound (`ENC_MAX`, 96 KiB of base64) and asserts it fits.
//
// 12 KiB is chosen from the relay's own arithmetic rather than guessed: a 12 KiB
// plaintext pads to 16 KiB, AES-GCM adds 28 bytes, and base64 of that is about
// 21.9 KiB -- a fifth of ENC_MAX, which leaves the rest of the frame (the step
// repeated on top, the counters) and a whole slice of slack.
//
// What one slice carries is measured, not estimated. The widest legal link -- a
// 64-id roster, 64 real 24-character fingerprints, an 88-character signature and
// a 44-character key, which is what a real signer makes -- encodes to 2885
// bytes, so a slice holds four of them (12288 / 2885 = 4.26) and not five, with
// 748 bytes to spare. At a two-admin step a link is 323 bytes, so CHAIN_SLICE is
// the cap that bites there rather than the bytes.
export const SLICE_BYTES = 12 * 1024;

// CHAIN_SLICE is the most links one slice carries, whatever their size, so the
// per-slice work stays small even when every link names a short roster.
export const CHAIN_SLICE = 32;

// CHAIN_STEPS is the most steps a page assembles, holds or accepts as one
// chain. It bounds both what this page can be made to remember by a relay and
// the walk's cost; a chain longer than this is refused, not truncated, because
// a gap is unverifiable.
export const CHAIN_STEPS = 128;

// CHAIN_SLICES is the most slices one claim may be spread over, which is what
// bounds the assembly buffer a single peer can open here. It is derived from the
// two caps above rather than picked, and the arithmetic is the measured one: 128
// steps at four widest links a slice is exactly 32 slices (128 / 4 = 32), and at
// a two-admin step the 32-link cap is what bites, so 128 steps are four slices
// there. The widest honest chain therefore lands on the cap with no room to
// spare, which is a fact about the shape of a 128-link run and not slack: the
// cap is exactly the number of slices the longest chain the room allows needs.
//
// It is not a silent truncation. `claimSlices` cuts a list it can not fit into
// CHAIN_SLICES slices and answers nothing at all, the same empty answer
// `claimFor` gives, so `claimFrames` falls back to the step alone instead of
// announcing a short run with a top the receiver can never reach. A chain is
// only ever cut by this if it is longer than CHAIN_STEPS, which `claimNext` and
// `linksOf` refuse before it gets here.
export const CHAIN_SLICES = 32;

// CHAIN_BYTES is the most link text one assembly may hold: what the sender's own
// cut can legitimately put on the wire, which is CHAIN_SLICES slices of
// SLICE_BYTES. The two ends have to count the same bytes or the receiver is
// bounded in a different quantity from the one the sender was bounded in, and
// that gap is the whole of #219: a count bound on the receiver against a size
// bound on the sender let 32 slices of 128 widest links park 11.8 MB of parsed
// link text for 3 MB of relayed base64. 384 KiB is also what an honest chain at
// its widest really costs (128 links at the longest legal roster measured
// 369 426 bytes of link text in 32 slices), so this is the shape of the cut and
// not a tightening of it.
export const CHAIN_BYTES = SLICE_BYTES * CHAIN_SLICES;

// FW_FP is the shape of an identity fingerprint: 100 bits of the identity hash
// in base32, five groups of four, which is what the room id carries too. It is
// checked one character at a time rather than with a nested quantifier, which
// the security lint reads (rightly) as a possible backtracking hole.
const FP_CHAR = 'abcdefghijklmnopqrstuvwxyz234567';

function fpShapeOne(value: unknown): boolean {
  if (typeof value !== 'string' || value.length !== 24) return false;
  for (let i = 0; i < 24; i++) {
    const ch = value[i];
    if ((i + 1) % 5 === 0 ? ch !== '-' : !FP_CHAR.includes(ch)) return false;
  }
  return true;
}

// B64 is the shape of one base64 field: a public key is 32 bytes, a signature
// 64, and neither is ever a free string. It bounds what is remembered, not what
// is believed: the signature check is the gate, and a field that is not a key
// simply fails it. The cap is what keeps a relay from making this page hold a
// megabyte it will only throw away.
const B64 = /^[A-Za-z0-9+/=_-]{1,512}$/;

// One link of the chain: a step, the key that signed it, and the fingerprints
// that step endorses for the steps after it.
export type Link = {
  n: number;
  admins: string[];
  fps: string[];
  by: string;
  sig: string;
  pub: string;
};

// The facts a walk needs to check one chain, all of them already known: the
// room the ids are bound to, the anchor its id names, and the two functions of
// the identity module. Nothing here comes off the wire.
export type Walk = {
  room: string;
  root: string;
  verify: (pub: string, msg: string, sig: string) => boolean;
  fpOf: (pub: string) => string;
};

// What a claim frame announces about the step on top of its chain.
export type Top = { n: number; admins: string[]; by: string; sig: string };

// What a walked chain is worth to a page: the step to adopt and the links that
// prove it, cut at the step the page already holds.
export type Proof = { claim: Top; chain: Link[] };

// roleOf is the part of a step a chain link and an announced top share: the
// counter in bounds, a role list of peer ids the signer is one of, and a
// signature in the base64 shape. Null for anything that does not hold. One
// reader, so a link and the step announced beside it are held to one rule.
function roleOf(obj: any): Top | null {
  if (!obj || typeof obj !== 'object') return null;
  const n = Number(obj.n);
  if (!Number.isSafeInteger(n) || n < 0 || n > COUNT_MAX) return null;
  const admins = obj.admins;
  if (!Array.isArray(admins) || !admins.length || admins.length > 64) return null;
  if (admins.some((id) => !legalPeerId(id))) return null;
  if (typeof obj.sig !== 'string' || !B64.test(obj.sig)) return null;
  if (!legalPeerId(obj.by) || !admins.includes(obj.by)) return null;
  return { n, admins, by: obj.by, sig: obj.sig };
}

// linkOf is the shape of one link, checked before anything is remembered or
// verified: the step itself, a fingerprint list the same length as its role
// list, and the signer's key as base64. Null for anything that does not hold.
export function linkOf(obj: any): Link | null {
  const role = roleOf(obj);
  if (!role) return null;
  const { n, admins, by, sig } = role;
  const fps = obj.fps;
  if (!Array.isArray(fps) || fps.length !== admins.length) return null;
  // A fingerprint, or the empty string an admin the signer did not know gets.
  if (fps.some((fp) => fp !== '' && !fpShapeOne(fp))) return null;
  if (typeof obj.pub !== 'string' || !B64.test(obj.pub)) return null;
  return { n, admins: admins.slice(), fps: fps.slice(), by, sig, pub: obj.pub };
}

// linksOf checks a list of raw links. Null if any one of them does not hold: a
// chain with a missing or malformed link is not a shorter chain, it is a
// different and unverifiable object.
export function linksOf(raw: unknown): Link[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > CHAIN_STEPS) return null;
  const out: Link[] = [];
  for (const one of raw) {
    const link = linkOf(one);
    if (!link) return null;
    out.push(link);
  }
  return out;
}

// stepText is the exact byte string a claim/3 step signs. It is claim/2 plus
// the fingerprint list, because the endorsement means nothing unless the signer
// is bound to it.
export function stepText(room: string, root: string, link: Link): string {
  return (
    'stanze/claim/3|' +
    room +
    '|' +
    link.n +
    '|' +
    root +
    '|' +
    link.by +
    '|' +
    link.admins.join(',') +
    '|' +
    link.fps.join(',') +
    '|'
  );
}

// legacyText is claim/2: the same step without the fingerprint list. This build
// still signs and checks that text on a live pair, which is what keeps a room
// with an older page in it behaving the way it did before the change.
//
// It is the only spelling of claim/2 in the tree: gate.ts signs a legacy step
// with it and checks one with it, so the two sides can not disagree on a
// separator, a space or the '-' an unrooted room writes.
//
// The room id binds the claim to this room (salt is the whole id), the counter
// orders two admins that act at once, and the root binds a step to the identity
// that made the room, so a claim signed for a rooted room can never be replayed
// into another one. The signer is inside the text as well as in the signature,
// so a step names who signed it even after that page is gone. The text is UTF-8
// and the signature is over base64 of exactly these bytes, on both sides.
export function legacyText(
  room: string,
  root: string,
  n: number,
  admins: string[],
  by: string,
): string {
  return 'stanze/claim/2|' + room + '|' + n + '|' + root + '|' + by + '|' + admins.join(',') + '|';
}

// seedOk is the one link a cold page checks against something it already knows:
// the seed names its signer and nobody else, that signer is the fingerprint the
// room id carries, and the step endorses that same fingerprint.
function seedOk(link: Link, walk: Walk): boolean {
  if (link.n !== 0 || link.admins.length !== 1 || link.admins[0] !== link.by) return false;
  if (link.fps[0] !== walk.root) return false;
  if (walk.fpOf(link.pub) !== walk.root) return false;
  return walk.verify(link.pub, stepText(walk.room, walk.root, link), link.sig);
}

// nextOk is one link on top of the one before it: the counter advances by one,
// the signer is an admin of the step below and signs with the key that step
// endorses for it, and the step changes the roster. The roster has to change
// because a step that changes nothing has no reason to be a step, and two pages
// could otherwise fill the counter with identical ones.
function nextOk(prev: Link, next: Link, walk: Walk): boolean {
  if (next.n !== prev.n + 1) return false;
  const at = prev.admins.indexOf(next.by);
  if (at < 0 || !prev.fps[at]) return false;
  if (prev.fps[at] !== walk.fpOf(next.pub)) return false;
  if (next.admins.join(',') === prev.admins.join(',')) return false;
  return walk.verify(next.pub, stepText(walk.room, walk.root, next), next.sig);
}

// chainWalk answers whether the links are a chain from the room's seed to the
// last one, in order and without a gap. A page that holds the whole run and a
// page that holds nothing both call this, and neither believes a step because
// of where it arrived from.
export function chainWalk(raw: unknown, walk: Walk): boolean {
  if (!walk.root) return false;
  const links = linksOf(raw);
  if (!links) return false;
  if (!seedOk(links[0], walk)) return false;
  for (let i = 1; i < links.length; i++) if (!nextOk(links[i - 1], links[i], walk)) return false;
  return true;
}

// topOf reads the step a frame announces on top of its chain, in the shape the
// rest of the gate reads a claim in. Null when the announced fields are not
// themselves a legal claim.
export function topOf(obj: any): Top | null {
  const role = roleOf(obj);
  return role ? { ...role, admins: role.admins.slice() } : null;
}

// topMatches answers whether the top link of a chain is the step the frame says
// it is. The frame repeats the step for a reader that can not walk; the repeat is
// only a courtesy, and this is where it is made to agree with the chain or be
// refused.
export function topMatches(links: Link[], top: Top): boolean {
  const last = links[links.length - 1];
  if (!last) return false;
  return (
    last.n === top.n &&
    last.by === top.by &&
    last.sig === top.sig &&
    last.admins.join(',') === top.admins.join(',')
  );
}

// heldAt is the index of the link that is the step a page already holds, or -1.
// A page that holds a step and is offered a chain must find its own step inside
// it, or the chain describes a different history and nothing in it applies here.
export function heldAt(links: Link[], held: Top): number {
  return links.findIndex(
    (link) =>
      link.n === held.n && link.sig === held.sig && link.admins.join(',') === held.admins.join(','),
  );
}

// chainProof is the whole decision a page makes about a delivered chain, given
// red the step it already holds (n = -1 when it holds none): the chain walks, the
// top is the announced step, and it goes one step past what is held — from the
// seed for a page that holds nothing, and from its own step otherwise.
// Null for everything else, which is every tampered, dropped, wrong-anchor and
// non-advancing chain there is.
export function claimProof(raw: unknown, walk: Walk, top: Top, red: Top): Proof | null {
  if (!chainWalk(raw, walk)) return null;
  const links = linksOf(raw) as Link[];
  if (!topMatches(links, top)) return null;
  if (red.n < 0) return { claim: top, chain: links };
  if (top.n !== red.n + 1) return null;
  const at = heldAt(links, red);
  if (at < 0) return null;
  return { claim: top, chain: links.slice(at) };
}

// --------------------------------------------------------------- the page's own
//
// held is the chain this page can vouch for: the steps from the seed to the
// claim in state.auth. It is set by exactly the two paths that install a claim
// (a step this page signed, and a chain it walked), so it is never a guess and
// never outlives what it describes. A page that holds no step (n = -1) sends no
// frame at all, and the first claim it adopts rewrites this.
let held: Link[] = [];

export function claimHeld(): Link[] {
  return held;
}

export function claimSet(links: Link[] | null) {
  held = Array.isArray(links) ? links.slice() : [];
}

// claimNext is the chain one step further on: what this page holds, when that
// ends at the step below the new one, plus the new link. A page that adopted a
// step whose provenance it never saw starts over from the new link alone, which
// is honest: it can not show what it never had.
export function claimNext(link: Link): Link[] {
  const tail = held.length && held[held.length - 1].n === link.n - 1 ? held : [];
  if (tail.length + 1 > CHAIN_STEPS) return [];
  return [...tail, link];
}

// claimFor is the chain to send for one claim, or nothing when what this page
// holds is not that claim. Sending a chain that ends at another step would
// describe somebody else's claim as this page's.
//
// It must also start at the seed. A run cut short at the held step is not a
// shorter provenance, it is an unverifiable one: `chainWalk` anchors on link 0
// and nothing else, so a frame carrying links from step k is refused by every
// receiver there is, cold or not. That is not cosmetic -- a receiver reads the
// presence of `c` as "this is a chain" and stops applying the old one-step rule,
// so a page that announced a seedless run could not be followed even by the
// pages that hold the step below it, and the room stopped advancing. A page that
// holds a step but no run (it adopted the step the old way, through a claim/2
// frame) answers nothing here and announces the step alone, which is exactly
// what it can vouch for.
export function claimFor(top: Top): Link[] {
  const last = held[held.length - 1];
  if (!last || !top || last.n !== top.n || last.sig !== top.sig) return [];
  if (last.admins.join(',') !== top.admins.join(',')) return [];
  if (held[0].n !== 0) return [];
  return held;
}

// claimSlices cuts a chain into frames, contiguously and oldest first, each at
// most SLICE_BYTES of plaintext and CHAIN_SLICE links. The cut is by measured
// bytes on the encoded link, so a slice of long rosters is shorter than one of
// two-admin steps and both fit the same frame budget.
//
// It refuses rather than truncates. A list that does not fit in CHAIN_SLICES
// slices answers nothing at all -- the same empty answer claimFor gives -- so a
// caller can not send a prefix of a run and announce a top the receiver will
// never reach: `chainWalk` anchors on link 0 and needs the run whole, so a cut
// run is not a shorter chain, it is a frame every receiver throws away while the
// room sits still. `claimFrames` turns the empty answer into the step-alone
// frame, which is what the page can actually vouch for.
//
// No honest chain reaches that refusal: CHAIN_STEPS links at the widest legal
// link are exactly CHAIN_SLICES slices, and `claimNext`/`linksOf` refuse a run
// over CHAIN_STEPS before it is ever cut. The refusal exists so that the cap can
// not become a silent drop if either of those numbers moves.
export function claimSlices(links: Link[]): Link[][] {
  const out: Link[][] = [];
  if (!Array.isArray(links) || !links.length) return out;
  let at = 0;
  while (at < links.length && out.length < CHAIN_SLICES) {
    const slice: Link[] = [];
    let bytes = 0;
    while (at < links.length && slice.length < CHAIN_SLICE) {
      const size = JSON.stringify(links[at]).length + 1;
      if (slice.length && bytes + size > SLICE_BYTES) break;
      slice.push(links[at]);
      bytes += size;
      at++;
    }
    out.push(slice);
  }
  // Every link in the list has to be in some slice. A single link larger than
  // SLICE_BYTES is put in a slice of its own by the loop above (the byte check
  // only breaks a slice that already holds one), so a short answer here can only
  // mean the list ran out of slices, and that is the cut this refuses.
  return at === links.length ? out : [];
}

// ------------------------------------------------------------- an assembly
//
// A receiver of a sliced chain collects the slices of one claim before it walks
// anything, because a prefix of a chain is not a smaller chain. One buffer per
// peer, keyed on the claim it belongs to, so a second claim arriving in the
// middle replaces the first instead of interleaving with it.
//
// The buffer is bounded in BOTH quantities its sender was bounded in: the link
// count (CHAIN_STEPS, and CHAIN_SLICE per slice) and the link text (SLICE_BYTES
// per slice, CHAIN_BYTES over the run). `bytes` is the running total of what the
// buffer holds, charged as each slice is filed, so a flood is refused at the
// slice that would break the bound rather than at the last slot with the whole
// buffer thrown away afterwards -- the difference between holding a megabyte it
// will never use and not allocating it (#219).
export type Parts = {
  top: Top;
  ct: number;
  parts: (Link[] | null)[];
  bytes: number;
  links: number;
};

export function partsFor(top: Top, ct: number): Parts {
  return { top, ct, parts: new Array(ct).fill(null), bytes: 0, links: 0 };
}

// sliceText is the link text of one slice, counted the way claimSlices counts
// it while it cuts: the encoded link plus the separator after it. The receiver
// and the sender have to measure the same string, or they are bounding
// different quantities.
export function sliceText(links: Link[]): number {
  let bytes = 0;
  for (const link of links) bytes += JSON.stringify(link).length + 1;
  return bytes;
}

// sliceFits answers whether claimSlices could have emitted this slice: at most
// CHAIN_SLICE links and SLICE_BYTES of link text, the two numbers the sender's
// own cut already applies. Everything claimSlices emits passes; a slice built to
// be as large as linkOf allows (128 links of the widest shape is ~470 KiB) does
// not, and is refused before it is remembered.
export function sliceFits(links: Link[]): boolean {
  return links.length <= CHAIN_SLICE && sliceText(links) <= SLICE_BYTES;
}

// partsDrop empties one assembly in place. The caller is expected to forget the
// buffer as well (it does), but a refusal that left the buffer holding the run it
// has just refused would be the same hole at a smaller size, so the drop lives
// with the bound instead of in every caller.
export function partsDrop(buf: Parts) {
  buf.parts = buf.parts.map(() => null);
  buf.links = 0;
  buf.bytes = 0;
}

// partsPut files one slice and answers the whole chain once the last slice is
// in, or null while the run is still incomplete. A slice that repeats one
// already held is ignored; a slice with any bad link poisons the whole buffer,
// which is what stops a chain with a dropped link from being walked as if the
// drop were the end of it.
//
// A slice that claimSlices could not have produced is refused before it is
// filed: over CHAIN_SLICE links, over SLICE_BYTES of link text, or one that
// would take the run over CHAIN_STEPS links or CHAIN_BYTES of text. The answer
// is the same empty chain as a poisoned assembly, and the buffer is emptied
// first, so the page is not left holding what it has just refused: an over-long
// run costs one slice's worth of parsing and then nothing, instead of being
// accumulated and discarded at the last slot (#219).
//
// A legal widest chain is unaffected: claimSlices already cuts at exactly these
// numbers, so every slice it emits passes.
export function partsPut(buf: Parts, ci: number, raw: unknown): { chain: Link[] } | null {
  // `ci` indexes the buffer, so it has to be an index and nothing else: a value
  // that is not a safe integer passes both comparisons below (NaN compares false
  // to each) and files its slice at a property no array slot ever reads, while
  // its links and bytes are charged to the run, so the assembly can never
  // complete and a peer can spend its whole budget on slices that fill no slot.
  // The `Number(obj.ci)` at the call site is a conversion, not a check.
  if (!buf || !Number.isSafeInteger(ci) || ci < 0 || ci >= buf.ct) return null;
  if (buf.parts[ci]) return null;
  const links = linksOf(raw);
  const bytes = links ? sliceText(links) : 0;
  if (
    !links ||
    !sliceFits(links) ||
    buf.links + links.length > CHAIN_STEPS ||
    buf.bytes + bytes > CHAIN_BYTES
  ) {
    partsDrop(buf);
    return { chain: [] };
  }
  buf.parts[ci] = links;
  buf.links += links.length;
  buf.bytes += bytes;
  if (buf.parts.some((one) => !one)) return null;
  const chain: Link[] = [];
  for (const one of buf.parts as Link[][]) chain.push(...one);
  return { chain };
}
