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

import { check, client, deliver, element, lines, pair, report, state, useState } from './pair-harness.mjs';

useState();

const OTHER = '222222222222';

// ---- a frame with no proof, or an unfinished one, is held and not acted on
{
  const peer = pair(OTHER);
  // The name of a pair is short id until a sealed name says otherwise; blanking
  // it here makes the log line carry only the text.
  peer.name = '';
  element('chat-log').replaceChildren();
  state.chatRecv = 0;
  deliver(peer.id, 1, { k: 'chat', n: 'beta', x: 'one', ts: 1 });
  deliver(peer.id, 2, { k: 'chat', n: 'beta', x: 'two', ts: 2 });
  deliver(peer.id, 3, { k: 'chat', n: 'beta', x: 'three', ts: 3 });
  check('an application frame with no proof is held', peer.appHeld.length === 3, {
    held: peer.appHeld.map((obj) => obj.k),
  });
  check('a held frame is not dispatched', state.chatRecv === 0 && lines().length === 0, {
    chatRecv: state.chatRecv,
    lines: lines(),
  });

  // The passphrase result that exists but has not finished is not a permission
  // either: the flag is the whole gate, not the object.
  const early = pair('333333333333');
  early.pass = { id: 'open', mine: '', peerOk: false, finished: false, done: false };
  element('chat-log').replaceChildren();
  deliver(early.id, 1, { k: 'chat', n: 'gamma', x: 'early', ts: 3 });
  check('a frame from an unfinished proof is held', early.appHeld.length === 1 && state.chatRecv === 0, {
    held: early.appHeld.length,
    chatRecv: state.chatRecv,
  });

  // ---- the queue drains in arrival order once the proof lands
  element('chat-log').replaceChildren();
  state.chatRecv = 0;
  peer.pass = { id: 'pass', mine: 'mine', peerOk: false, finished: true, done: false };
  deliver(peer.id, 4, { k: 'spakeok', c: 'tag' });
  const order = lines().map((line) => line.replace(/^.*?: /, ''));
  check('the queue is empty once the proof lands', peer.appHeld.length === 0, peer.appHeld.length);
  check(
    'the held frames are released in arrival order',
    order.length === 3 && order[0] === 'one' && order[1] === 'two' && order[2] === 'three',
    order,
  );
  check('every released chat line was counted', state.chatRecv === 3, state.chatRecv);

  // The gate is not a wall: a frame that arrives after the proof is acted on at
  // once, with nothing held.
  element('chat-log').replaceChildren();
  state.chatRecv = 0;
  deliver(peer.id, 5, { k: 'chat', n: 'beta', x: 'live', ts: 5 });
  check('a frame after the proof is dispatched at once', lines().length === 1 && peer.appHeld.length === 0, {
    lines: lines(),
    held: peer.appHeld.length,
  });
}

// ---- a full queue restarts the pair instead of dropping a frame
{
  const peer = pair(OTHER);
  const gapsBefore = state.seqGaps;
  state.chatRecv = 0;
  for (let i = 1; i <= 256; i += 1) deliver(peer.id, i, { k: 'chat', n: 'beta', x: 'held-' + i, ts: i });
  check('the queue takes 256 frames', peer.appHeld.length === 256, peer.appHeld.length);
  check('none of the held frames was dispatched', state.chatRecv === 0, state.chatRecv);
  deliver(peer.id, 257, { k: 'chat', n: 'beta', x: 'overflow', ts: 257 });
  check('a full queue restarts the pair', peer.gapResets === 1, { gapResets: peer.gapResets });
  check('the restart is announced, not silent', /starts again/.test(String(state.notice || '')), state.notice);
  check('the restart drops the keys and the proof of the old pair', peer.keys === null && peer.pass === null, {
    keys: !!peer.keys,
    pass: peer.pass,
  });
  check('the restart empties the queue instead of keeping a partial one', peer.appHeld.length === 0, peer.appHeld.length);
  check('no frame after the overflow was read', peer.seqIn === 0, peer.seqIn);
  check('the overflow is not counted as a plain sequence gap', state.seqGaps === gapsBefore, {
    before: gapsBefore,
    after: state.seqGaps,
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

report();
