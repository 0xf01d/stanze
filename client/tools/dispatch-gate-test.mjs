/* The dispatcher acts on no application frame before the pair proof.
 *
 * A peer that finished a handshake is still a stranger: it holds keys, and the
 * keys are not permission. So the dispatcher keeps every sealed application
 * frame of a pair until the room passphrase is proved, then releases the queue
 * in the order the frames arrived, which is the order their counter numbers
 * were spent in. A full queue is a frame that would otherwise be lost, and a
 * lost frame leaves both counters out of step for the rest of the call, so the
 * pair restarts instead of dropping it.
 *
 * All three are driven through the real dispatcher on the client's own modules,
 * because the queue and the passphrase result are state on a peer that no
 * module exports.
 *
 *   node client/tools/dispatch-gate-test.mjs
 */
'use strict';

import {
  check,
  client,
  deliver,
  element,
  lines,
  pair,
  report,
  state,
  useState,
} from './pair-harness.mjs';

// The counters of a call are one object in metrics.ts, not page state.
const counters = client.metrics.counters;

useState();

const OTHER = '222222222222';

// ---- a frame with no proof, or an unfinished one, is held and not acted on
{
  const peer = pair(OTHER);
  // The name of a pair is short id until a sealed name says otherwise; blanking
  // it here makes the log line carry only the text.
  peer.name = '';
  element('chat-log').replaceChildren();
  counters.chatRecv = 0;
  deliver(peer.id, 1, { k: 'chat', n: 'beta', x: 'one', ts: 1 });
  deliver(peer.id, 2, { k: 'chat', n: 'beta', x: 'two', ts: 2 });
  deliver(peer.id, 3, { k: 'chat', n: 'beta', x: 'three', ts: 3 });
  check('an application frame with no proof is held', peer.appHeld.length === 3, {
    held: peer.appHeld.map((obj) => obj.k),
  });
  check('a held frame is not dispatched', counters.chatRecv === 0 && lines().length === 0, {
    chatRecv: counters.chatRecv,
    lines: lines(),
  });

  // The passphrase result that exists but has not finished is not a permission
  // either: the flag is the whole gate, not the object.
  const early = pair('333333333333');
  early.pass = { id: 'open', mine: '', peerOk: false, finished: false, done: false };
  element('chat-log').replaceChildren();
  deliver(early.id, 1, { k: 'chat', n: 'gamma', x: 'early', ts: 3 });
  check(
    'a frame from an unfinished proof is held',
    early.appHeld.length === 1 && counters.chatRecv === 0,
    {
      held: early.appHeld.length,
      chatRecv: counters.chatRecv,
    },
  );

  // ---- the queue drains in arrival order once the proof lands
  element('chat-log').replaceChildren();
  counters.chatRecv = 0;
  peer.pass = { id: 'pass', mine: 'mine', peerOk: false, finished: true, done: false };
  deliver(peer.id, 4, { k: 'spakeok', c: 'tag' });
  const order = lines().map((line) => line.replace(/^.*?: /, ''));
  check('the queue is empty once the proof lands', peer.appHeld.length === 0, peer.appHeld.length);
  check(
    'the held frames are released in arrival order',
    order.length === 3 && order[0] === 'one' && order[1] === 'two' && order[2] === 'three',
    order,
  );
  check('every released chat line was counted', counters.chatRecv === 3, counters.chatRecv);

  // The gate is not a wall: a frame that arrives after the proof is acted on at
  // once, with nothing held.
  element('chat-log').replaceChildren();
  counters.chatRecv = 0;
  deliver(peer.id, 5, { k: 'chat', n: 'beta', x: 'live', ts: 5 });
  check(
    'a frame after the proof is dispatched at once',
    lines().length === 1 && peer.appHeld.length === 0,
    {
      lines: lines(),
      held: peer.appHeld.length,
    },
  );
}

// ---- a full queue restarts the pair instead of dropping a frame
{
  const peer = pair(OTHER);
  const gapsBefore = counters.seqGaps;
  counters.chatRecv = 0;
  for (let i = 1; i <= 256; i += 1)
    deliver(peer.id, i, { k: 'chat', n: 'beta', x: 'held-' + i, ts: i });
  check('the queue takes 256 frames', peer.appHeld.length === 256, peer.appHeld.length);
  check('none of the held frames was dispatched', counters.chatRecv === 0, counters.chatRecv);
  deliver(peer.id, 257, { k: 'chat', n: 'beta', x: 'overflow', ts: 257 });
  check('a full queue restarts the pair', peer.gapResets === 1, { gapResets: peer.gapResets });
  check(
    'the restart is announced, not silent',
    /starts again/.test(String(state.notice || '')),
    state.notice,
  );
  check(
    'the restart drops the keys and the proof of the old pair',
    peer.keys === null && peer.pass === null,
    {
      keys: !!peer.keys,
      pass: peer.pass,
    },
  );
  check(
    'the restart empties the queue instead of keeping a partial one',
    peer.appHeld.length === 0,
    peer.appHeld.length,
  );
  check('no frame after the overflow was read', peer.seqIn === 0, peer.seqIn);
  check('the overflow is not counted as a plain sequence gap', counters.seqGaps === gapsBefore, {
    before: gapsBefore,
    after: counters.seqGaps,
  });
}

// ---- a proof frame is not held behind the proof
//
// The passphrase exchange is itself an application frame, and a page a member
// removed has to go even when its own proof never finishes. Those kinds reach
// the dispatcher directly.
{
  const peer = pair(OTHER);
  peer.pass = { id: 'open', mine: '', peerOk: false, finished: true, done: false };
  deliver(peer.id, 1, { k: 'spake', m: 'point' });
  check('a proof frame is not held behind the proof', peer.appHeld.length === 0, {
    held: peer.appHeld.map((obj) => obj.k),
  });
}

// ---- the waiting room is read by both map channels, not by the dispatcher
//
// An event and a variable write are the two channels a map script has between
// guests, and they are held to the same room rule: a guest the room is keeping
// outside reaches neither. The dispatcher's own guard covers chat and file, so
// this is driven through it unchanged — the event frame and the `st` frame both
// arrive here and the peer decides, inside events.ts and mapstate.ts, where the
// two channels can not drift apart.
{
  const { events, mapstate } = client;
  const heard = [];
  events.eventBind({
    event: (n, d) => {
      heard.push(n + '=' + d);
      return true;
    },
  });
  mapstate.stBind({ state: () => true, playerState: () => true });

  const held = pair(OTHER);
  held.pass = { id: 'pass', mine: 'mine', peerOk: false, finished: true, done: true };
  held.waiting = true;
  deliver(held.id, 1, { k: 'evt', n: 'probe', d: 'held' });
  check('an event from a held guest is dropped', heard.length === 0, { heard });
  deliver(held.id, 2, { k: 'st', n: 'door', v: 'held', c: 1 });
  check('a variable write from a held guest is still dropped', mapstate.stKeys() === 0, {
    keys: mapstate.stKeys(),
  });

  // The same guest, let in: both channels land, which is what proves the drop
  // above was the waiting room and not a broken frame.
  held.waiting = false;
  deliver(held.id, 3, { k: 'evt', n: 'probe', d: 'inside' });
  check('an event from an admitted guest lands', heard.join(',') === 'probe=inside', { heard });
  deliver(held.id, 4, { k: 'st', n: 'door', v: 'open', c: 1 });
  check('a variable write from an admitted guest lands', mapstate.stRead('door') === 'open', {
    value: mapstate.stRead('door'),
  });

  // The one-caller question: nothing but the dispatcher calls eventIn, so the
  // peer is threaded at the one place both channels meet and nowhere else
  // needs a copy of the rule.
  check('eventIn takes the peer, as stIn does', events.eventIn.length === 2, {
    arity: events.eventIn.length,
  });

  events.eventBind(null);
  mapstate.stBind(null);
  mapstate.stReset();
}

// ---- the waiting room is the dispatcher's rule, and the door is its exception
//
// #170 taught the two map channels to read `peer.waiting` themselves and left
// the dispatcher's guard covering only chat and file, so three kinds fell
// through to handlers that answer the sender: `state` (a held pair's flags were
// painted), `gateq` (the room passphrase was sealed back) and `claimq` (the
// role list was). The passphrase is the one secret a held guest is meant to
// have had to prove before it is told anything, and the role list is room state
// it has no business with before the room decides it may know anything.
//
// The fix is one guard, named as a rule: WAITING_OK in handshake.ts holds the
// kinds the door itself needs, and everything else stops at the dispatcher. The
// seat frames are checked here too, so the release path is not left untested.
{
  const OUT = '444444444444';
  const sent = [];
  const sealer = globalThis.stanzePQ.seal;
  // The sealer is the one seam that sees the plaintext of an outgoing frame.
  globalThis.stanzePQ = {
    ...globalThis.stanzePQ,
    seal(json) {
      const input = JSON.parse(json);
      try {
        const obj = JSON.parse(new TextDecoder().decode(client.sealed.b64d(input.pt)));
        sent.push(obj);
      } catch {
        sent.push(null);
      }
      return JSON.stringify({ b: 'c2VhbGVk' });
    },
  };
  state.ws = { readyState: 1, send: () => {} };

  const kinds = (frameKinds) => sent.filter((obj) => obj && frameKinds.includes(obj.k)).length;

  // A held pair that has proved the room: the state the dispatcher sees for a
  // guest the room has not let in yet.
  const held = pair(OUT);
  held.pass = { id: 'pass', mine: 'mine', peerOk: true, finished: true, done: true };
  held.waiting = true;
  held.cam = true;
  state.gate = { v: 'the-word', n: 1 };
  state.auth = { n: 0, admins: [state.self], by: state.self, sig: 'c2ln' };

  deliver(held.id, 1, { k: 'state', cam: false, mic: false });
  check(
    "a held pair's state frame leaves its flags untouched",
    held.cam === true && held.mic === true,
    {
      cam: held.cam,
      mic: held.mic,
    },
  );
  deliver(held.id, 2, { k: 'gateq' });
  check('a held pair is handed no gate frame', kinds(['gate']) === 0, {
    frames: sent.map((obj) => (obj && obj.k) || '?'),
  });
  deliver(held.id, 3, { k: 'claimq' });
  check('a held pair is handed no claim frame', kinds(['claim']) === 0, {
    frames: sent.map((obj) => (obj && obj.k) || '?'),
  });
  check('a held pair spends no frame on any of the three', sent.length === 0, {
    frames: sent.map((obj) => (obj && obj.k) || '?'),
  });

  // The same three frames from the same pair once the room has let it in: each
  // lands, which is what proves the drop above was the waiting room and not a
  // frame that could never have worked.
  held.waiting = false;
  sent.length = 0;
  deliver(held.id, 4, { k: 'state', cam: false, mic: false });
  check(
    "an admitted pair's state frame paints its flags",
    held.cam === false && held.mic === false,
    {
      cam: held.cam,
      mic: held.mic,
    },
  );
  deliver(held.id, 5, { k: 'gateq' });
  check('an admitted pair is answered with the gate value', kinds(['gate']) === 1, {
    frames: sent.map((obj) => (obj && obj.k) || '?'),
  });
  deliver(held.id, 6, { k: 'claimq' });
  check('an admitted pair is answered with the claim', kinds(['claim']) === 1, {
    frames: sent.map((obj) => (obj && obj.k) || '?'),
  });
  const answered = sent.find((obj) => obj && obj.k === 'gate');
  check(
    'the gate answer is the value the room holds',
    !!answered && answered.v === 'the-word',
    answered,
  );

  state.ws = null;
  globalThis.stanzePQ.seal = sealer;
}

// ---- and the door still works while the room holds a peer out
//
// The guard is only worth having if the exception beside it is real: a held
// guest still negotiates, still gets a label, still learns the switch it sits
// behind, still hears the passphrase change and the role list that lets it read
// the admin-gated frames at all, and a removal still reaches every page. One
// observable per kind, every one through the dispatcher.
{
  const OUT = '555555555555';
  const GONE = '666666666666';
  const sent = [];
  const sealer = globalThis.stanzePQ.seal;
  const verify = globalThis.stanzePQ.idverify;
  globalThis.stanzePQ = {
    ...globalThis.stanzePQ,
    idverify: () => JSON.stringify({ ok: true }),
    seal(json) {
      const input = JSON.parse(json);
      try {
        sent.push(JSON.parse(new TextDecoder().decode(client.sealed.b64d(input.pt))));
      } catch {
        sent.push(null);
      }
      return JSON.stringify({ b: 'c2VhbGVk' });
    },
  };
  state.ws = { readyState: 1, send: () => {} };

  // This page is itself in the waiting room, which is the one state in which a
  // held peer's note has anybody to go to.
  state.waiting = true;
  const held = pair(OUT);
  held.pass = { id: 'pass', mine: 'mine', peerOk: true, finished: true, done: true };
  held.proven = true;
  held.waiting = true;
  held.pc = null;
  held.name = '';
  const gone = pair(GONE);

  deliver(held.id, 1, { k: 'cand', c: 'candidate:1 1 udp 1 10.0.0.1 5000 typ host' });
  check('a held pair still queues its ice candidate', (held.candEarly || []).length === 1, {
    candEarly: (held.candEarly || []).length,
  });
  deliver(held.id, 2, { k: 'name', n: 'beta' });
  check('a held pair is still labelled', held.name === 'beta', { name: held.name });

  // The rest are admin news, so this pair is made an admin first: the state a
  // held guest is in while the room is mid-move.
  state.admins = new Set([state.self, held.id]);
  state.auth = { n: 1, admins: [state.self, held.id], by: state.self, sig: 'c2ln' };
  state.wait = { on: false, n: 0 };
  state.waitingRoom = false;
  deliver(held.id, 3, { k: 'wait', on: true, n: 1 });
  check(
    'a held pair is still told the waiting switch',
    state.wait.on === true && state.wait.n === 1,
    {
      wait: state.wait,
    },
  );
  state.gate = { v: 'old', n: 0 };
  deliver(held.id, 4, { k: 'gate', v: 'new', n: 1 });
  check(
    'a held pair still hears a passphrase change',
    state.gate.v === 'new' && state.gate.n === 1,
    {
      gate: state.gate,
    },
  );
  // One step beyond the list this page holds, signed by an admin of it: the only
  // shape a step with no chain behind it may arrive in.
  deliver(held.id, 5, {
    k: 'claim',
    n: 2,
    admins: [state.self, held.id, '777777777777'],
    by: held.id,
    sig: 'c2ln',
  });
  check('a held pair still hears the role list', state.auth.n === 2, { auth: state.auth });
  deliver(held.id, 6, { k: 'held' });
  check('a held note still reaches its handler', (held.heldAsks || 0) >= 1, {
    heldAsks: held.heldAsks,
  });
  deliver(held.id, 7, { k: 'kick', of: GONE });
  check('a removal still lands while the sender waits', !state.peers.has(GONE), {
    gone: gone.id,
    left: [...state.peers.keys()],
  });

  for (const timer of held.heldTimers || []) clearTimeout(timer);
  state.waiting = false;
  state.ws = null;
  globalThis.stanzePQ.seal = sealer;
  globalThis.stanzePQ.idverify = verify;
}

report();
