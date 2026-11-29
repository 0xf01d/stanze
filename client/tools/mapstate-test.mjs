/* A map's WA.state variables, bounded at both ends and ordered by one rule.
 *
 * A shared variable is the first thing in this tree that is state between
 * guests rather than a broadcast: WA.event stores nothing, so a guest that joins
 * later has missed it, while a variable has a value now and must be readable on
 * join. With no server, that value lives in every page and a joiner is seeded
 * over the sealed pair channel. This test drives the real module: what a peer's
 * `st` frame can put in this page's table, what the tie rule does with it, and
 * what a script's own write may send.
 *
 *   node client/tools/mapstate-test.mjs
 */
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { mapstate } = client;

useState();

const OTHER = '222222222222';

// capture installs a socket that keeps every frame the page would put on the
// relay. The sealed plaintext is the worker's (stubbed by the harness), so what
// a test reads here is the envelope: which pair, which sequence, how many. The
// frame's own fields are asserted on the module's API instead.
function capture() {
  const frames = [];
  globalThis.WebSocket = globalThis.WebSocket || { OPEN: 1 };
  state.ws = {
    readyState: globalThis.WebSocket.OPEN,
    send(raw) {
      const msg = JSON.parse(raw);
      frames.push({ to: msg.to, seq: msg.b && msg.b.length ? 1 : 0, k: msg.t });
    },
  };
  return frames;
}

// stopCapture puts the page back in the state it was in.
function stopCapture() {
  state.ws = null;
}

// sentTo counts the frames one pair was handed, which is what a test asks when
// other pairs from earlier blocks are still in the state.
function sentTo(frames, id) {
  return frames.filter((one) => one.to === id).length;
}

// A frame as a peer sends it. stIn takes the peer and the parsed frame, which is
// what the dispatcher hands it.
function from(id, frame) {
  mapstate.stIn(state.peers.get(id), frame);
}

// ---- a page with no map script holds nothing and answers nothing
{
  mapstate.stReset();
  check('a fresh page holds no keys', mapstate.stKeys() === 0 && mapstate.pvKeys() === 0);
  check(
    'an unbound page drops a peer frame',
    (from(OTHER, { n: 'a', v: 1, c: 1 }), mapstate.stKeys() === 0),
  );
  check('an unset key reads undefined', mapstate.stRead('a') === undefined);
}

// ---- the key alphabet and length are matched, never repaired
{
  mapstate.stReset();
  const peer = pair(OTHER);
  mapstate.stBind({ state: () => true, playerState: () => true });
  for (const bad of ['', 'a'.repeat(33), 'has space', 'a/b', 'a\n', 'ключ', '../x', 'a:b']) {
    from(peer.id, { n: bad, v: 1, c: 1 });
  }
  check('a key outside the alphabet is refused', mapstate.stKeys() === 0, {
    keys: mapstate.stKeys(),
  });
  for (const good of ['a', 'a.b_c-1', 'A'.repeat(32)]) {
    from(peer.id, { n: good, v: 1, c: 1 });
  }
  check('the whole alphabet is accepted', mapstate.stKeys() === 3, { keys: mapstate.stKeys() });
  check(
    'a key is not trimmed or folded',
    mapstate.stRead(' a') === undefined && mapstate.stRead('A') === undefined,
  );
}

// ---- a value is one scalar: no object graph, no NaN, no over-long string
{
  mapstate.stReset();
  const peer = pair(OTHER);
  let delivered = 0;
  mapstate.stBind({
    state: () => {
      delivered++;
      return true;
    },
    playerState: () => true,
  });
  const bad = [
    { v: { a: 1 }, c: 2 },
    { v: [1, 2], c: 2 },
    { v: null, c: 2 },
    { v: undefined, c: 2 },
    { v: NaN, c: 2 },
    { v: Infinity, c: 2 },
    { v: 1e12, c: 2 },
    { v: 'x'.repeat(257), c: 2 },
  ];
  for (const value of bad) from(peer.id, { n: 'k', ...value });
  check(
    'no non-scalar value reaches the table',
    mapstate.stRead('k') === undefined && delivered === 0,
    {
      delivered,
    },
  );
  from(peer.id, { n: 'k', v: 'x'.repeat(256), c: 2 });
  check('a 256 character string is the largest value', mapstate.stRead('k') === 'x'.repeat(256));
  from(peer.id, { n: 'n', v: -1e9, c: 1 });
  check('a number at the edge is taken', mapstate.stRead('n') === -1e9);
  from(peer.id, { n: 'b', v: false, c: 1 });
  check('a false is a value and not a missing one', mapstate.stRead('b') === false);
  // A counter that is not a bounded integer is a refused frame, not a clamped
  // one: a page that adopted -1 or 1e12 would have its key pinned by anybody.
  for (const c of [-1, 1.5, 2e9, NaN, '3', null]) from(peer.id, { n: 'ctr', v: 1, c });
  check('a counter outside the range is refused', mapstate.stRead('ctr') === undefined);
}

// ---- the counter and the lower peer id decide a tie, and nothing else does
{
  mapstate.stReset();
  const low = pair('222222222222');
  const high = pair('333333333333');
  const heard = [];
  mapstate.stBind({
    state: (n, v) => {
      heard.push(n + '=' + String(v));
      return true;
    },
    playerState: () => true,
  });
  from(high.id, { n: 'door', v: 'closed', c: 5 });
  check('a first frame installs a value', mapstate.stRead('door') === 'closed');
  // The counter is what orders two writes, not the clock: the sender's own
  // timestamp would be spoofable, so nothing here reads one.
  from(low.id, { n: 'door', v: 'stale', c: 4 });
  check('a lower counter loses to a higher one', mapstate.stRead('door') === 'closed');
  from(low.id, { n: 'door', v: 'newer', c: 6 });
  check('a higher counter wins whatever the sender', mapstate.stRead('door') === 'newer');
  // A tie goes to the lower peer id, computed the same way at both ends, which
  // is the rule sealedOnWait and sealedOnGate already use. The same author at
  // the same counter is the frame this page already holds and is ignored, so the
  // pair of frames here must come from two different authors.
  from(high.id, { n: 'door', v: 'high', c: 6 });
  check('a tie goes to the lower peer id', mapstate.stRead('door') === 'newer', {
    value: mapstate.stRead('door'),
  });
  from(high.id, { n: 'flag', v: 'from-high', c: 3 });
  from(low.id, { n: 'flag', v: 'from-low', c: 3 });
  check('the lower id takes a tie it has not had yet', mapstate.stRead('flag') === 'from-low', {
    value: mapstate.stRead('flag'),
  });
  from(low.id, { n: 'door', v: 'low again', c: 6 });
  check(
    'the same author at the same counter is a repeat and changes nothing',
    mapstate.stRead('door') === 'newer' && heard.length === 4,
    { value: mapstate.stRead('door'), heard: heard.length },
  );
  check(
    'an adopted value reaches the frame once each',
    heard.join(',') === 'door=closed,door=newer,flag=from-high,flag=from-low',
    { heard },
  );
}

// ---- a page holds at most 64 keys, whatever a peer sends
{
  mapstate.stReset();
  const peer = pair(OTHER);
  mapstate.stBind({ state: () => true, playerState: () => true });
  // 64 frames in a second is well inside the read rate, so this measures the key
  // cap and not the limiter.
  for (let i = 0; i < 64; i++) from(peer.id, { n: 'k' + i, v: i, c: 1 });
  check('a page holds the 64 keys it is given', mapstate.stKeys() === 64, {
    keys: mapstate.stKeys(),
  });
  from(peer.id, { n: 'k65', v: 65, c: 1 });
  check('a 65th key is refused', mapstate.stKeys() === 64 && mapstate.stRead('k65') === undefined);
  // An existing key still takes writes when the table is full: the map degrades
  // into a full table and never into a stopped one.
  from(peer.id, { n: 'k0', v: 'later', c: 9 });
  check('a full table still takes writes on a key it holds', mapstate.stRead('k0') === 'later', {
    value: mapstate.stRead('k0'),
  });
}

// ---- the read rate is bounded, so one peer cannot flood a page
{
  mapstate.stReset();
  const peer = pair(OTHER);
  mapstate.stBind({ state: () => true, playerState: () => true });
  let accepted = 0;
  for (let i = 0; i < 400; i++) {
    const before = mapstate.stKeys();
    from(peer.id, { n: 'r' + (i % 64), v: i, c: i + 1 });
    if (mapstate.stRead('r' + (i % 64)) === i) accepted++;
    void before;
  }
  check(
    'the read rate stops a flood well short of the frames sent',
    accepted < 400 && accepted > 0,
    {
      accepted,
    },
  );
}

// ---- this page's own write is bounded before it goes out, and per-player
//      writes never go out at all
{
  mapstate.stReset();
  const peer = pair(OTHER);
  const posted = capture();
  mapstate.stBind({ state: () => true, playerState: () => true });

  const before = sentTo(posted, peer.id);
  check('a shared write is stored', mapstate.stSet('score', 1) === true);
  check('a shared write reaches the pair', sentTo(posted, peer.id) - before === 1, {
    frames: sentTo(posted, peer.id) - before,
  });
  check('a shared write stores the value and a counter', mapstate.stRead('score') === 1);
  check('a bad key refuses the write', mapstate.stSet('bad key', 1) === false);
  check('an object refuses the write', mapstate.stSet('score', { a: 1 }) === false);
  check('a refused write does not move the value', mapstate.stRead('score') === 1);
  check(
    'an over-long string refuses the write',
    mapstate.stSet('score', 'x'.repeat(257)) === false,
  );

  const beforePlayer = sentTo(posted, peer.id);
  check('a per-player write is kept', mapstate.pvSet('picked', 'red') === true);
  check('a per-player value reads back', mapstate.pvRead('picked') === 'red');
  check('a per-player write sends nothing at all', sentTo(posted, peer.id) === beforePlayer, {
    frames: sentTo(posted, peer.id) - beforePlayer,
  });
  check('a per-player value is not a shared one', mapstate.stRead('picked') === undefined);

  // The per-player table holds 64 keys and its own bad values are refused.
  for (let i = 0; i < 100; i++) mapstate.pvSet('p' + i, i);
  check('a per-player table holds at most 64 keys', mapstate.pvKeys() === 64, {
    keys: mapstate.pvKeys(),
  });
  check('a per-player object is refused', mapstate.pvSet('picked2', [1]) === false);
  stopCapture();
}

// ---- a write that is a loop is cut by the write rate, and the cut is silent
{
  mapstate.stReset();
  const peer = pair(OTHER);
  const posted = capture();
  mapstate.stBind({ state: () => true, playerState: () => true });
  let written = 0;
  for (let i = 0; i < 50; i++) {
    if (mapstate.stSet('tick', i)) written++;
  }
  check('the write rate cuts a loop of writes', written === 10, { written });
  check('the cut writes cost no frame', sentTo(posted, peer.id) === 10, {
    frames: sentTo(posted, peer.id),
  });
  stopCapture();
}

// ---- the seed hands a fresh frame the table it missed, and asks the pairs
{
  mapstate.stReset();
  const peer = pair(OTHER);
  const posted = capture();
  const seen = [];
  const player = [];
  mapstate.stBind({
    state: (n, v) => {
      seen.push(n + '=' + String(v));
      return true;
    },
    playerState: (entries) => {
      player.push(...entries.map((one) => one.n + '=' + String(one.v)));
      return true;
    },
  });
  from(peer.id, { n: 'door', v: 'open', c: 3 });
  mapstate.pvSet('picked', 'blue');
  const beforeSeed = sentTo(posted, peer.id);
  seen.length = 0;
  player.length = 0;
  mapstate.stSeed();
  check('the seed hands the frame what the page holds', seen.join(',') === 'door=open', { seen });
  check('the seed hands the frame the per-player table', player.join(',') === 'picked=blue', {
    player,
  });
  check('the seed asks each pair for its table', sentTo(posted, peer.id) - beforeSeed >= 1, {
    frames: sentTo(posted, peer.id) - beforeSeed,
  });
  // An answer is one frame per key, to the asking pair alone.
  const beforeAnswer = sentTo(posted, peer.id);
  mapstate.stAnswer(state.peers.get(peer.id));
  check(
    'an answer is one frame per key',
    sentTo(posted, peer.id) - beforeAnswer === mapstate.stKeys(),
    {
      frames: sentTo(posted, peer.id) - beforeAnswer,
      keys: mapstate.stKeys(),
    },
  );
  stopCapture();
}

// ---- a map with no script binds nothing: no table, no seed, no answer
{
  mapstate.stReset();
  const peer = pair(OTHER);
  const posted = capture();
  mapstate.stSeed();
  check('an unbound page seeds nothing', sentTo(posted, peer.id) === 0);
  mapstate.stAnswer(state.peers.get(peer.id));
  check('an unbound page answers no table', sentTo(posted, peer.id) === 0, {
    frames: sentTo(posted, peer.id),
  });
  // An unbound page still holds nothing a peer could have written.
  from(peer.id, { n: 'door', v: 'x', c: 1 });
  check('an unbound page holds no shared value', mapstate.stKeys() === 0);
  stopCapture();
}

// ---- a held guest's frames are dropped, and the table dies with the room
{
  mapstate.stReset();
  const held = pair(OTHER);
  held.waiting = true;
  mapstate.stBind({ state: () => true, playerState: () => true });
  from(held.id, { n: 'door', v: 'x', c: 1 });
  check('a held guest writes nothing', mapstate.stKeys() === 0);
  held.waiting = false;
  from(held.id, { n: 'door', v: 'x', c: 1 });
  check('the same guest writes once it is in', mapstate.stKeys() === 1);
  mapstate.stReset();
  check('leaving the room drops both tables', mapstate.stKeys() === 0 && mapstate.pvKeys() === 0);
  check('a value after the reset reads undefined', mapstate.stRead('door') === undefined);
}

report();
