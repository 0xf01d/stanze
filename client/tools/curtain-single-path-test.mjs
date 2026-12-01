/* There is one path, not two.

 * The pre-#226 design kept a page without WebCrypto X25519 in the room by
 * putting the long-term identity back into the clear bundle. That was a room
 * split in two: a fallback page paired with another fallback and never with a
 * page that could derive, so a pair across the change deadlocked with no
 * refusal, no notice and nothing counted. It also published to the relay the
 * exact key the curtain exists to hide from it.

 * It is gone, and the shape that replaced it is a REFUSAL at the join: a page
 * that cannot derive the curtain is told to update rather than handed a call
 * that leaks its identity.

 * This holds that line in the source, because nothing else can: a fallback is
 * not a function anyone calls by name, it is a branch that quietly comes back
 * the next time somebody "supports older browsers".

 *   node client/tools/curtain-single-path-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p) => readFileSync(join(here, '..', 'src', p), 'utf8');

test('a bundle the page sends never carries an identity', () => {
  const handshake = src('p2p/handshake.ts');
  const at = handshake.indexOf('export async function sealedSendPub');
  assert.ok(at > 0, 'sealedSendPub is gone; this test needs rewriting');
  const body = handshake.slice(at, handshake.indexOf('\n}', at));
  // The bundle may carry x, m and sid. An `id:` in it is the old shape.
  assert.ok(!/\bid\s*:/.test(body), 'sealedSendPub puts an identity in the bundle again');
  assert.ok(/x:\s*state\.identity\.xpub/.test(body), 'the bundle stopped carrying x');
  assert.ok(/m:\s*state\.identity\.ek/.test(body), 'the bundle stopped carrying m');
});

test('a join without X25519 is refused, not downgraded', () => {
  const signalling = src('p2p/signaling.ts');
  // The one decision: ask the probe, and on false tell the guest to update.
  assert.ok(
    /curtainReady\(\)\.then\(\(can\)/.test(signalling),
    'the join no longer asks curtainReady()',
  );
  assert.ok(
    /cannot seal a call/.test(signalling),
    'the join no longer explains itself to a browser without X25519',
  );
  // A downgrade would send the bundle anyway, or put `id` in it.
  const at = signalling.indexOf('curtainReady().then');
  const branch = signalling.slice(at, at + 700);
  assert.ok(
    !/sealedSendPub\(null\)[\s\S]{0,80}\bid\b/.test(branch),
    'the refusal branch sends a bundle with an identity',
  );
});

test('the identity is only ever sealed under the curtain', () => {
  const handshake = src('p2p/handshake.ts');
  const at = handshake.indexOf('async function sealedSendIdentity');
  assert.ok(at > 0, 'sealedSendIdentity is gone');
  const body = handshake.slice(at, handshake.indexOf('\n}', at));
  assert.ok(/curtainKey\(/.test(body), 'the identity is sent without deriving the curtain key');
  assert.ok(/sealUtf8/.test(body), 'the identity is sent in the clear');
});

test('the curtain is X25519 over per-call halves, and per-call is the point', () => {
  const room = src('room/room.ts');
  // The scalar the curtain uses comes from the per-call identity, minted at the
  // join. Nothing may persist it: a long-lived X25519 key would be the one thing
  // the age v1.4.0 advisory is about (harvest now, decrypt later).
  assert.ok(
    /state\.identity = \{ xpub: made\.xpub/.test(room),
    'the per-call identity is no longer minted at the join',
  );
  const handshake = src('p2p/handshake.ts');
  assert.ok(
    /wipeIdentity/.test(handshake),
    'wipeIdentity is gone; the per-call secret could outlive the call',
  );
  const state = src('state/state.ts');
  assert.ok(
    /identity: null/.test(state),
    'the identity is no longer cleared with the call',
  );
});
