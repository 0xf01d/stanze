/* One eligibility rule for a sealed broadcast, and the strict one beside it.
 *
 * Two rules live one word apart, and the difference is not style:
 *
 *   reachable  keys && !waiting              the pair is routed and inside, so it
 *                                            may receive room news.
 *   proved     keys && passproof             the pair passed the room passphrase.
 *   eligible   proved && !waiting            the pair may be handed a room-control
 *                                            frame it acts on directly (a role
 *                                            list, a hand-over request).
 *
 * `peer.keys && !peer.waiting` used to be written eleven times across the client
 * and `!peer.keys` five more times in gate.ts, one word apart and indistinguishable
 * at a glance. A broadcast copied from the wrong one sends a sealed frame of room
 * content to a guest the pair rule has never cleared. This file pins the rules
 * themselves and the site that used to spell one of them by hand, so the copy
 * that looks right is the one that is checked.
 *
 * Every case below is answered by the real predicates. The last block drives the
 * real `toSealed` with the socket captured, so what is counted is what left the
 * page: a held guest is handed nothing, and no counter of its pair moves. That
 * block fails on a build whose broadcast compares only `!waiting`.
 *
 *   node client/tools/gate-eligibility-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { pairRules, gate, seal } = client;

// A build that predates this change has no `proved` and no `eligible`. Asking a
// missing function would throw and end the run on its first check, which hides
// every case after it; answering `false` instead makes each case below a plain
// FAIL on that build and a real PASS on the one that has the rules.
const rule = (name) => (typeof pairRules[name] === 'function' ? pairRules[name] : () => false);
const reachable = rule('reachable');
const proved = rule('proved');
const eligible = rule('eligible');

useState();

const CLEARED = '222222222222';
const HELD = '333333333333';

const KEYS = {
  sendMedia: new Uint8Array(32),
  recvMedia: new Uint8Array(32),
  sendChat: new Uint8Array(32),
  recvChat: new Uint8Array(32),
};

const PASS = { id: 'pass', mine: 'm', peerOk: true, finished: true, done: true };

// capture installs a socket that keeps the pair each frame was addressed to, so a
// broadcast can be counted the way the relay would have seen it.
function capture() {
  const frames = [];
  globalThis.WebSocket = globalThis.WebSocket || { OPEN: 1 };
  state.ws = {
    readyState: globalThis.WebSocket.OPEN,
    send(raw) {
      const msg = JSON.parse(raw);
      frames.push({ to: msg.to, b: msg.b });
    },
  };
  return frames;
}

function stopCapture() {
  state.ws = null;
}

// ---- the four peers the issue names, each answered by every rule
{
  const unkeyed = { id: '1', keys: null, pass: null, waiting: false };
  const keyed = { id: '2', keys: KEYS, pass: null, waiting: false };
  const held = { id: '3', keys: KEYS, pass: PASS, waiting: true };
  const cleared = { id: '4', keys: KEYS, pass: PASS, waiting: false };

  check('a peer with no keys is not reachable', !reachable(unkeyed));
  check('a peer with no keys is not provable', !proved(unkeyed));
  check('a peer with no keys is not eligible', !eligible(unkeyed));

  check('a peer with keys and no proof is reachable', reachable(keyed));
  check('a peer with keys and no proof has not proved the room', !proved(keyed));
  check('a peer with keys and no proof is not eligible', !eligible(keyed));

  check('a held guest that proved the room is not reachable', !reachable(held));
  check('a held guest has still proved the room', proved(held));
  check('a held guest is not eligible', !eligible(held));

  check('a cleared guest is reachable', reachable(cleared));
  check('a cleared guest is proved', proved(cleared));
  check('a cleared guest is eligible', eligible(cleared));
}

// ---- the degenerate inputs answer false and never throw
{
  check('no peer is not reachable', !reachable(null));
  check('no peer is not proved', !proved(null));
  check('no peer is not eligible', !eligible(null));
  check('an empty object is not eligible', !eligible({}));
  // A pair whose proof is under way but not finished is not proved: the tag is
  // checked before `done` is set, so a half-exchange must never read as a proof.
  const half = {
    id: '5',
    keys: KEYS,
    pass: { id: 'p', finished: true, peerOk: true, done: false },
  };
  check('a half-finished proof is not proved', !proved(half));
  check('a half-finished proof is not eligible', !eligible(half));
  // A pair with a proof object but no keys can not be sealed to at all.
  check('a proof without keys is not proved', !proved({ keys: null, pass: PASS }));
}

// ---- the broadcast: a held guest is handed nothing, a cleared guest one copy
{
  const cleared = pair(CLEARED);
  const held = pair(HELD);
  held.pass = PASS;
  held.waiting = true;
  const before = { cleared: cleared.seqOut, held: held.seqOut };

  const frames = capture();
  seal.toSealed({ k: 'chat', n: 'alpha', x: 'hello', ts: 1 });
  stopCapture();

  const toCleared = frames.filter((f) => f.to === CLEARED).length;
  const toHeld = frames.filter((f) => f.to === HELD).length;
  check('a broadcast reaches the cleared guest exactly once', toCleared === 1, { toCleared });
  check('a broadcast attaches nothing to a held guest', toHeld === 0, { toHeld });
  check(
    'a held guest pays no sequence number for a broadcast it never got',
    held.seqOut === before.held,
    { before: before.held, after: held.seqOut },
  );
  check('the cleared guest spent one sequence number', cleared.seqOut === before.cleared + 1, {
    before: before.cleared,
    after: cleared.seqOut,
  });

  held.waiting = false;
  cleared.waiting = false;
}

// ---- and a keyed pair that proved nothing gets the copy, because the far side
// ---- buffers it until its own proof; the sender dropping it would lose it
{
  const keyed = pair(CLEARED);
  keyed.pass = null;
  const frames = capture();
  seal.toSealed({ k: 'chat', n: 'alpha', x: 'hello', ts: 1 });
  stopCapture();
  check(
    'a keyed pair with no proof still receives the broadcast, for its buffer to hold',
    frames.filter((f) => f.to === CLEARED).length === 1,
  );
}

// ---- the strict rule at the site that used to spell it by hand
{
  // This page holds no role, so askRoot walks the pairs and hands each eligible
  // one a hand-over request. A pair without a proof must not be asked: it has
  // nothing to hand over, and the frame is not buffered the way an app frame is.
  state.root = 'aaaa-bbbb-cccc-dddd-eeee';
  state.auth = { n: -1, admins: [], by: '', sig: '' };

  const cleared = pair(CLEARED);
  cleared.pass = PASS;
  const frames = capture();
  gate.askRoot('the waiting room');
  stopCapture();
  check('askRoot asks a proved pair to hand the room over', cleared.handAsks === 1, {
    asks: cleared.handAsks,
  });

  const keyed = pair(HELD);
  keyed.pass = null;
  const quiet = capture();
  gate.askRoot('the waiting room');
  stopCapture();
  check('askRoot never asks a pair that proved nothing', !keyed.handAsks, { asks: keyed.handAsks });
  const toKeyed = quiet.filter((f) => f.to === HELD).length;
  check('askRoot sends a pair that proved nothing no frame at all', toKeyed === 0, { toKeyed });
  void frames;
  state.root = '';
}

// ---- no module spells the proof rule by hand again
//
// The named rules only pay off if a new site can not reintroduce a spelling. A
// caller that asks whether a pair proved the room must say `proved` or
// `eligible`; a raw `peer.pass && peer.pass.done` in a caller is exactly the copy
// that #115 was about.
//
// The proof exchange itself is the exception, and only it: the functions that
// start the exchange, step it, and set `done` are the writers of that flag, so
// they read the sub-step they are moving (`finished`, `peerOk`, `done`) by name.
// Guessing at those through a two-way predicate would be the bug, not the fix.
// Every other function in the two modules is scanned, sealed.ts included, since
// it is the one file that must keep the rule.
{
  // Same sources the bundle was built from, so a run against an older tree scans
  // that tree and not this one.
  const dir = process.env.PAIR_SRC
    ? path.resolve(process.env.PAIR_SRC)
    : path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const owns = new Set([
    'sealedOfferPass',
    'sealedStartPass',
    'sealedDrainPass',
    'sealedOnPassFrame',
    'sealedPassMaybe',
    'sealedPassDone',
    'startPassNow',
    'sealedHoldPass',
  ]);
  const spelled = /(?:^|[^\w.])!?\s*[\w.$]*pass\s*&&\s*[\w.$]*pass\.done/;
  const offenders = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.ts')) continue;
    let fn = '';
    fs.readFileSync(path.join(dir, name), 'utf8')
      .split('\n')
      .forEach((line, at) => {
        const decl = /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/.exec(line);
        if (decl) fn = decl[1];
        if (owns.has(fn)) return;
        // pair.ts is where the rule lives; its one spelling is the definition.
        if (name === 'pair.ts' && fn === 'proved') return;
        const code = line.replace(/\/\/.*$/, '');
        if (spelled.test(code)) offenders.push(name + ':' + (at + 1) + ' ' + code.trim());
      });
  }
  check(
    'no module spells the room proof by hand outside the exchange',
    offenders.length === 0,
    offenders,
  );
}

report();
