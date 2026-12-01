/*
 The curtain: the one secret a pair has before its handshake keys exist.
*/

import { state } from '../state/state.js';
import { b64d, b64e, pairLabel } from '../state/sealed.js';

// ------------------------------------------------------------- the curtain
//
// Issue #226. The identity bundle a page broadcasts is base64, not sealed, so
// every guest in the room and the relay read every other guest's long-term
// Ed25519 key before anybody had proved anything. The identity cannot simply
// move into the `hello` and the `ok`, because those are base64 too, and it
// cannot move into the pair keys, because their KDF is salted with a transcript
// that already names both identities - so both keys must be known before any
// pair key can exist.
//
// What is left is the X25519 half of the per-call material, which the bundle
// must carry in the clear for the handshake to run at all. Both sides hold a
// scalar, so
//
//   K = X25519(self.xsk, peer.xpub)
//
// is a secret the relay cannot compute: it holds both public halves and neither
// scalar. A third page in the room derives something else from the same bytes.
// The identity crosses under that, one small frame each way, before the hello.
//
// There is no fallback, and that is the point.
//
// An earlier build kept a page whose WebCrypto had no X25519 in the room by
// putting the long-term identity back in the clear bundle. It was a room split
// in two: the fallback paired with another fallback and never with a page that
// could derive, so a pair across the change deadlocked — no refusal, no notice,
// nothing counted. The whole point of the curtain is that the relay does not read
// an identity, so a path that publishes one is not a weaker curtain but the
// absence of it, kept alive for browsers that no longer exist.
//
// What replaced it is a refusal at the join: `signaling.ts` asks
// `curtainReady()` and tells a browser without X25519 to update, rather than
// handing it a call that leaks its identity. WebCrypto X25519 shipped in Chrome
// 133, Firefox 132 and Safari 17.4.
//
// So this file has one shape: derive the key, seal the identity, done.
//
// The scalar is a raw 32 byte X25519 private key. WebCrypto wants a PKCS8 DER,
// and the wrapper is fixed, so it is written out once here.
const X25519_PKCS8 = '302e020100300506032b656e04220420';
// The public half is a raw 32 byte key too, and Firefox will not take one
// through importKey('raw', ...) for X25519: that call resolves, and the
// deriveBits against it then fails with OperationError. The SPKI wrapper it
// does accept is the same fixed shape, with the key in the BIT STRING.
const X25519_SPKI = '302a300506032b656e032100';

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

// pkcs8FromScalar wraps one raw X25519 scalar for crypto.subtle.importKey.
function pkcs8FromScalar(scalar: Uint8Array): Uint8Array {
  const der = new Uint8Array(16 + 32);
  der.set(hexBytes(X25519_PKCS8));
  der.set(scalar, 16);
  return der;
}

// spkiFromRaw wraps a raw X25519 public key for importKey. See X25519_SPKI.
function spkiFromRaw(raw: Uint8Array): Uint8Array {
  const der = new Uint8Array(12 + 32);
  der.set(hexBytes(X25519_SPKI));
  der.set(raw.subarray(0, 32), 12);
  return der;
}

// curtainReady answers whether this page can derive the curtain at all: the
// doubt is WebCrypto's X25519, which shipped later than the rest of this file
// (Chrome 133, Firefox 132, Safari 17.4). The probe is the operation the curtain
// actually needs — import a scalar as a PKCS8 X25519 private key — because
// `subtle` existing says nothing about that: a browser can have every other
// algorithm and reject this one. The answer is asked once and kept.
//
// It is a promise, and `sealedSendPub` awaits it, for a reason that matters: a
// page that guessed "yes" and was wrong would emit a bundle with no identity and
// then fail to derive the key that carries it, and the pair would never start.
// A page that says "no" keeps its own call against another such page, at the
// price named at the top of this file — the identity back in the clear bundle,
// and no pair across the change at all. Neither answer loses a call between two
// pages of the same build, and that is the whole of what the trade buys.
let curtainProbe: Promise<boolean> | null = null;

// probeCurtain is the question itself, as a function of a `subtle`: true when
// that implementation runs a whole X25519 agreement the way this file asks for
// it. Split out so the answer is testable without a second page, and so the
// cached promise below is only a memory and not the logic.
//
// It is the agreement and not the import, because an import that resolves
// proves nothing: Firefox 130 accepts both wrappers and then fails the
// deriveBits with OperationError, so a probe that stopped at importKey said
// "yes" on a browser that cannot curtain at all — the page sent a bundle with
// no identity, failed to derive the key, and never sent `idv`. The pair then
// held forever with no error anywhere (the mixed-engine CI failure).
// A page that says "no" here is the pre-#226 shape, which pairs with itself.
export async function probeCurtain(subtle: any): Promise<boolean> {
  try {
    if (!subtle || typeof subtle.importKey !== 'function') return false;
    const scalar = new Uint8Array(32).fill(7);
    const mine = await subtle.importKey(
      'pkcs8',
      pkcs8FromScalar(scalar),
      { name: 'X25519' },
      false,
      ['deriveBits'],
    );
    // The peer half is a fixed point on the same curve: the probe is about the
    // shape of the call, not about the value it comes out with.
    const theirs = await subtle.importKey(
      'spki',
      spkiFromRaw(hexBytes('09' + '00'.repeat(31))),
      { name: 'X25519' },
      false,
      [],
    );
    const secret = new Uint8Array(
      await subtle.deriveBits({ name: 'X25519', public: theirs }, mine, 256),
    );
    if (!secret.some((b) => b !== 0)) return false;
    return true;
  } catch {
    return false;
  }
}

export function curtainReady(): Promise<boolean> {
  if (curtainProbe) return curtainProbe;
  let subtle: any = null;
  try {
    subtle = (globalThis.crypto as any)?.subtle;
  } catch {
    // A page with no `crypto` at all cannot derive anything.
  }
  curtainProbe = probeCurtain(subtle);
  return curtainProbe;
}

// curtainAAD names the pair and both session ids, so a frame recorded in one
// call cannot be opened in another, and one peer's frame cannot be re-pointed
// at another peer. The pair half is pairLabel, the one both this string and the
// sealed channel's AAD are built from, so the two cannot drift apart. The two
// session ids are ordered, because each side builds this string from its own
// point of view: written in arrival order the two sides would never agree.
export function curtainAAD(peer: any): string {
  const sids = [String(state.sid || ''), String((peer.pub && peer.pub.sid) || '')].sort().join(' ');
  return 'stanze curtain v1 id ' + pairLabel(peer.id) + ' ' + sids;
}

// curtainKey derives the pair's curtain key, or '' when this page or the peer
// cannot. It is held on the peer against the two values it came from, so a
// resent bundle costs no second derivation and a restart cannot reuse a stale
// one: a new per-call half is a new key.
export function curtainKey(peer: any): Promise<string> {
  const selfXSK = state.identity && state.identity.xsk;
  const hit = peer.curtain;
  if (hit && hit.xsk === selfXSK && hit.x === peer.pub.x) return hit.key;
  const key = (async () => {
    if (!(await curtainReady()) || !selfXSK || !peer.pub || !peer.pub.x) return '';
    try {
      const subtle = (globalThis.crypto as any).subtle;
      const mine = await subtle.importKey(
        'pkcs8',
        pkcs8FromScalar(selfXSK),
        { name: 'X25519' },
        false,
        ['deriveBits'],
      );
      const theirs = await subtle.importKey(
        'spki',
        spkiFromRaw(b64d(peer.pub.x)),
        { name: 'X25519' },
        false,
        [],
      );
      const secret = new Uint8Array(
        await subtle.deriveBits({ name: 'X25519', public: theirs }, mine, 256),
      );
      // Both halves are public, but a degenerate key would derive all zeros and
      // the curtain would seal to nobody. It is refused rather than used.
      if (!secret.some((b) => b !== 0)) return '';
      return b64e(secret);
    } catch {
      return '';
    }
  })();
  peer.curtain = { xsk: selfXSK, x: peer.pub.x, key };
  return key;
}
