/*
 A bad-frame error frame is handled, not dropped in silence.

 The server answers an `enc` payload that is not a JSON string with
 `{"t":"error","code":"bad-frame"}`, and that frame never reaches the room: the
 receiving side's sequence counter never saw it, so every later frame of the
 pair would fail the counter and a silent drop is a dead pair nothing reports.
 `ERROR_LINES` has a line for the code, and a line alone is not a handler.

 What is pinned here, through the real dispatcher (`signaling.handle` with the
 frame the socket would deliver):

   the line is said      the guest reads the ERROR_LINES text on the stage
   the links restart     every pair that has proved the passphrase starts again
                         the way a sequence gap does: its proof result is
                         dropped, its keys go, and a fresh handshake is opened
                         on the live socket, so a pair whose counter went out of
                         step is built again rather than left dead
   the line counts       the notice names how many links were started again
   the probe holds       a bad-frame that arrives again inside the probe window
                         does not restart every pair again, and says so. The one
                         fault a restart can not fix is a sender that keeps
                         sending malformed frames, and restarting every pair on
                         every such frame is the outage
   another code          too-big says its own line and restarts nothing

 The real dispatcher is driven: `signaling.handle` with the frame the socket
 would deliver, never a call to the handler this file is about.

   node client/tools/badframe-test.mjs
*/
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { signaling } = client;

useState();

const OTHER = '222222222222';
const THIRD = '333333333333';

// proved is a pair at the state a restart is legal from: keys installed, the
// passphrase proved, the exchange finished.
function proved(id) {
  const peer = pair(id);
  peer.pass = { done: true, finished: true, peerOk: true, id: 'pass' };
  peer.waiting = false;
  peer.sealed = true;
  return peer;
}

// theSocket is a recorder: nothing here opens a network socket, and a restart
// that reconnects writes into the recorder instead.
globalThis.WebSocket = function () {
  return { readyState: 1, send() {}, close() {} };
};
globalThis.WebSocket.OPEN = 1;

// handle hands the page one server frame through the real handler and lets the
// passphrase restarts it starts run to their first write. The restart path is
// `sealedRestart` -> `sealedPassAgain`, which is periodic by design.
async function handle(frame) {
  signaling.handle(frame);
  await new Promise((resolve) => setTimeout(resolve, 60));
}

const line = () => String(state.notice || '');

// ---------------------------------------------------------------- the line and the restart
{
  state.notice = '';
  const a = proved(OTHER);
  const b = proved(THIRD);
  check(
    'the fixture starts with two proved pairs',
    !!(a.pass && a.pass.done) && !!(b.pass && b.pass.done),
  );
  await handle({ t: 'error', code: 'bad-frame' });
  check(
    'a bad-frame says the ERROR_LINES line on the page',
    line().includes('sealed frame arrived malformed'),
    line(),
  );
  check('and it starts every proved pair again, as a gap does', !a.pass && !b.pass, {
    a: a.pass,
    b: b.pass,
  });
  check('and the line says how many links it started', line().includes('(2 links)'), line());
  check('and neither pair left the room for it', state.peers.has(a.id) && state.peers.has(b.id));
}

// ---------------------------------------------------------------- a pair not yet proved is not restarted
{
  // The probe window is the handler's and it was opened by the frame above,
  // so this case waits the window out: it is the first restart of its own.
  await new Promise((resolve) => setTimeout(resolve, 20100));
  const fresh = pair('444444444444');
  fresh.pass = { done: false, finished: false };
  state.notice = '';
  await handle({ t: 'error', code: 'bad-frame' });
  check(
    'a pair that has not proved the passphrase keeps the result it had',
    fresh.pass && fresh.pass.done === false && !fresh.pass.finished,
    fresh.pass,
  );
  check('and it is not counted as a restarted link', !line().includes('(1 link'), line());
}

// ---------------------------------------------------------------- the probe window holds the second frame
{
  const again = proved(OTHER);
  state.notice = '';
  await handle({ t: 'error', code: 'bad-frame' });
  check(
    'a bad-frame inside the probe window is still said, not swallowed',
    line().includes('sealed frame arrived malformed'),
    line(),
  );
  check(
    'and it says the links were left alone rather than restarting them',
    line().includes('left alone') && !/\(\d+ link/.test(line()),
    line(),
  );
  check(
    'and a pair proved inside the window is not restarted by it',
    !!(again.pass && again.pass.done),
    again.pass,
  );
}

// ---------------------------------------------------------------- another code keeps its line and restarts nothing
{
  const quiet = proved(OTHER);
  state.notice = '';
  await handle({ t: 'error', code: 'too-big' });
  check('too-big reads its own line, not the bad-frame one', line().includes('too large'), line());
  check('and too-big restarts nothing', !!(quiet.pass && quiet.pass.done), quiet.pass);
}

report();
