/* Two eligibility rules for a pair, one word apart, and never one spelling each.
 *
 * `reachable``  keys && !waiting  — the pair may receive room news.
 * `announceable` keys            — the pair can be sealed to at all.
 *
 * The second rule is not a weaker form of the first that somebody forgot to
 * finish: `admit`, `held` and the sealed negotiation must reach a guest the
 * room is still holding out, or that guest could never be let in and would
 * never have a media path once it was. That distinction used to live in eleven
 * copies of `peer.keys && !peer.waiting` and five near-copies of `!peer.keys`,
 * and a broadcast copied from the wrong one sends room content to a guest the
 * pair rule has not cleared. This test pins both rules and every broadcast that
 * reads one of them, so the copy that looks right is the one that is checked.
 *
 * The frames are driven through the real `toSealed`, `eventSend` and `stSet`
 * with the socket captured, so what is counted is what left the page.
 *
 *   node client/tools/reach-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { gate, seal, events, mapstate, pairRules } = client;

useState();

const INSIDE = '222222222222';
const HELD = '333333333333';

// capture installs a socket that keeps the pair each frame was addressed to.
function capture() {
  const frames = [];
  globalThis.WebSocket = globalThis.WebSocket || { OPEN: 1 };
  state.ws = {
    readyState: globalThis.WebSocket.OPEN,
    send(raw) {
      const msg = JSON.parse(raw);
      frames.push(msg.to);
    },
  };
  return frames;
}

function stopCapture() {
  state.ws = null;
}

// ---- the two rules themselves
{
  check(
    'no peer is neither reachable nor announceable',
    !pairRules.reachable(null) && !pairRules.announceable(null),
  );
  check(
    'a pair with no keys is neither',
    !pairRules.reachable({ keys: null }) && !pairRules.announceable({ keys: null }),
  );
  const keys = { sendChat: new Uint8Array(32) };
  check(
    'keys and admitted is reachable, keys and held is not',
    pairRules.reachable({ keys }) && !pairRules.reachable({ keys, waiting: true }),
  );
  check(
    'a waiting pair is still announceable',
    pairRules.announceable({ keys, waiting: true }) &&
      !pairRules.reachable({ keys, waiting: true }),
  );
  check(
    'a held pair with no keys is announceable neither',
    !pairRules.announceable({ keys: null, waiting: true }),
  );
}

// ---- forEachReachable visits the admitted pairs only, and counts them
{
  const seen = [];
  const peers = new Map([
    ['a', { keys: { sendChat: 1 } }],
    ['b', { keys: { sendChat: 1 }, waiting: true }],
    ['c', { keys: null }],
    ['d', { keys: { sendChat: 1 }, waiting: false }],
  ]);
  const n = pairRules.forEachReachable(peers, (peer) => seen.push(peer));
  check('forEachReachable visits the two admitted pairs', n === 2 && seen.length === 2);
  check(
    'forEachReachable never visits a held or unkeyed pair',
    seen[0] === peers.get('a') && seen[1] === peers.get('d'),
  );
  const empty = new Map();
  check(
    'forEachReachable counts zero on an empty room',
    pairRules.forEachReachable(empty, () => {}) === 0,
  );
}

// ---- a broadcast never reaches a held guest
{
  const inside = pair(INSIDE);
  const held = pair(HELD);
  held.waiting = true;
  const frames = capture();
  seal.toSealed({ k: 'chat', n: 'alpha', x: 'hello', ts: 1 });
  check('toSealed reaches the admitted guest', frames.includes(INSIDE));
  check('toSealed skips the held guest', !frames.includes(HELD));
  stopCapture();
  held.waiting = false;
  inside.waiting = false;
}

// ---- the sink stays keys-only, or admit and held could never arrive
{
  const held = pair(HELD);
  held.waiting = true;
  const frames = capture();
  seal.sealedSend(held, { k: 'admit' });
  check('sealedSend still seals to a held guest', frames.includes(HELD));
  frames.length = 0;
  seal.sealedSend({ id: INSIDE, keys: null }, { k: 'admit' });
  check('sealedSend drops a keyless pair', frames.length === 0);
  stopCapture();
  held.waiting = false;
}

// ---- an event and a variable follow the broadcast rule
{
  const inside = pair(INSIDE);
  const held = pair(HELD);
  held.waiting = true;
  const frames = capture();
  const sent = events.eventSend('probe', 'x');
  check('eventSend answers true with one admitted guest', sent === true);
  check('eventSend reaches the admitted guest', frames.includes(INSIDE));
  check('eventSend skips the held guest', !frames.includes(HELD));
  frames.length = 0;
  mapstate.stBind({ state: () => true });
  const written = mapstate.stSet('probe', 1);
  check('stSet writes with one admitted guest', written === true && mapstate.stRead('probe') === 1);
  check('stSet reaches the admitted guest', frames.includes(INSIDE));
  check('stSet skips the held guest', !frames.includes(HELD));
  mapstate.stBind(null);
  mapstate.stReset();
  stopCapture();
  held.waiting = false;
  inside.waiting = false;
}

// ---- a single-pair send applies the same rule as the broadcast
{
  const held = pair(HELD);
  held.waiting = true;
  // A rooted room: handOver asks the page that holds the root, and this page's
  // own fingerprint is not it.
  state.root = 'abcde-abcdefgh';
  const frames = capture();
  gate.handOver(held, 'the waiting room');
  check('handOver skips a held pair', !frames.includes(HELD) && !held.handAsks);
  held.waiting = false;
  gate.handOver(held, 'the waiting room');
  check('handOver reaches an admitted pair', frames.includes(HELD) && held.handAsks === 1);
  state.root = '';
  stopCapture();
}

// ---- the keys-only call sites still serve a held guest
{
  const held = pair(HELD);
  held.waiting = true;
  const frames = capture();
  gate.sealedAnnounceName(held);
  check('a name reaches a held pair', frames.includes(HELD));
  frames.length = 0;
  seal.sealedSendSdp(held, 'offer', 'v=0');
  check('a sealed offer reaches a held pair', frames.includes(HELD));
  frames.length = 0;
  seal.sealedSendCand(held, 'candidate:1');
  check('a sealed candidate reaches a held pair', frames.includes(HELD));
  stopCapture();
  held.waiting = false;
}

// ---- no module writes the rule itself again
//
// The predicates only pay off if a new broadcast can not reintroduce a
// spelling. Every module but pair.ts, which owns them, must ask one of the two
// names; a raw `keys && !waiting` or `!keys || waiting` in a caller is the copy
// that this issue was about. The exemption follows the rule: it lived in
// sealed.ts until the pair vocabulary moved out of the sealing channel.
{
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const raw = /(!\s*[\w.]*keys\s*\|\|\s*[\w.]*waiting)|([\w.]*keys\s*&&\s*!\s*[\w.]*waiting)/;
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.ts') || name === 'pair.ts') continue;
    const text = fs.readFileSync(path.join(dir, name), 'utf8');
    text.split('\n').forEach((line, at) => {
      const code = line.replace(/\/\/.*$/, '');
      if (raw.test(code)) offenders.push(name + ':' + (at + 1));
    });
  }
  check('no module spells the reachability rule by hand', offenders.length === 0, offenders);
}

report();
