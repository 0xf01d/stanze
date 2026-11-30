/*
 A manual connect does not reset the reconnect backoff.

 The signaling socket retries with a capped backoff, and the wait doubles on
 every failed try. A failed try ends in `scheduleReconnect`, which calls
 `connectWS` on its timer. The room's join path also called `cancelReconnect`,
 and `cancelReconnect` put the wait back to 500 ms. A join follows every leave,
 and a guest's click reaches the join path, so the ladder started again at its
 first step each time.

 What is pinned here, through the real module:

   the ladder grows      each retry waits longer than the one before,
                         500, 1000, 2000, ..., up to the 10 s cap
   a manual connect      `connectWS` from the page keeps the wait the ladder
                         reached, and does not put it back to 500 ms
   a leave resets        `cancelReconnect` still sets it to 500 ms, so the
                         next room starts at the first step

 The socket is a recorder. The timers are a recorder too: nothing here waits a
 real second. Each delay is recorded, its callback is captured, and the test
 runs each callback in order itself.

   node client/tools/reconnect-backoff-test.mjs
*/
'use strict';

import fs from 'node:fs';
import path from 'node:path';

import { check, client, report, SRC_DIR, state } from './pair-harness.mjs';

const { signaling } = client;

// theSockets records every socket the page opens.
const sockets = [];
globalThis.WebSocket = function () {
  const ws = {
    readyState: 1,
    send() {},
    close() {},
    onopen: null,
    onclose: null,
    onerror: null,
  };
  sockets.push(ws);
  return ws;
};
globalThis.WebSocket.OPEN = 1;

// The timer recorder. A delay is kept with its callback. Fixed timers of the
// test itself use the real clock, so the test is not held by its own record.
const pending = [];
const realSetTimeout = globalThis.setTimeout;
let recording = false;
globalThis.setTimeout = (fn, ms) => {
  if (!recording) return realSetTimeout(fn, ms);
  pending.push({ fn, ms });
  return { recorded: true };
};

// retryAll closes the newest socket as the network does, then runs each timer
// the page set, in order, and stops when the page sets no more. It returns the
// delays the page asked for.
function retryAll(rounds) {
  const delays = [];
  for (let i = 0; i < rounds; i++) {
    const ws = sockets[sockets.length - 1];
    if (ws && ws.onclose) ws.onclose();
    const next = pending.shift();
    if (!next) break;
    delays.push(next.ms);
    next.fn();
  }
  return delays;
}

// ---------------------------------------------------------------- the ladder
{
  state.leaving = false;
  state.fatal = '';
  state.reconnectDelay = 500;
  state.ws = null;
  recording = true;
  signaling.connectWS();
  const delays = retryAll(9);
  recording = false;

  check('the first failed try waits 500 ms', delays[0] === 500, delays);
  check(
    'each failed try waits longer than the one before, up to the cap',
    delays.every((ms, i) => i === 0 || ms === Math.min(delays[i - 1] * 2, 10000)),
    delays,
  );
  check('the ladder reaches the 10 s cap', delays.includes(10000), delays);
  check('and it stays at the cap', delays[delays.length - 1] === 10000, delays);
  check('the wait after the ladder is at the cap', state.reconnectDelay === 10000, state.reconnectDelay);
}

// ------------------------------------------------- a manual connect keeps the step
{
  const reached = state.reconnectDelay;
  signaling.connectWS();
  check(
    'a manual connect does not put the backoff back to 500 ms',
    state.reconnectDelay === reached,
    state.reconnectDelay,
  );
}

// ------------------------------- a join after a leave grows from the first step
{
  // A join follows every leave, and `leave` puts the wait back to 500 ms. The
  // join path must not put it back a second time, or its ladder never leaves
  // the first step. The old join did that: it called `cancelReconnect` and then
  // `connectWS`, and the case below drives that same pair of calls.
  signaling.cancelReconnect();
  recording = true;
  signaling.connectWS();
  const delays = retryAll(6);
  recording = false;
  check(
    'the ladder after a join grows past the first step',
    delays.length >= 4 && delays[0] === 500 && delays[1] > delays[0] && delays[2] > delays[1],
    delays,
  );
  check('and it reaches the 10 s cap in the same run', delays.includes(10000), delays);
}

// ------------------------------- the join path of the page does not reset the wait
{
  // The join is driven at its source, because the whole join waits on the
  // sealing module this harness does not have. The wait is at the cap, and a
  // join must keep it. The check reads the tree that runs: the old join resets
  // the wait before its socket opens, and the new one does not.
  const join = fs.readFileSync(path.join(SRC_DIR, 'room/room.ts'), 'utf8');
  const fn = join.slice(join.indexOf('export async function enterRoom'));
  const head = fn.slice(0, fn.indexOf('connectWS()'));
  check(
    'the join path does not reset the backoff before it opens the socket',
    head.length > 0 && !head.includes('cancelReconnect'),
    head.length,
  );
}

// ------------------------------------------------------------ a leave resets the step
{
  signaling.cancelReconnect();
  check(
    'a leave puts the backoff back to 500 ms, so the next room starts there',
    state.reconnectDelay === 500,
    state.reconnectDelay,
  );
}

report();
