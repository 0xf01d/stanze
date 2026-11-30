/* A relay credential is asked for by name, once, after a pair proves itself.
 *
 * Issue #223. The page used to ask for the relay with `{t:'ice'}` at the join,
 * before any pair existed, and the server answered every such frame with a
 * portable TURN credential: one socket, one frame, no second peer, no sealed
 * handshake. The server now mints only for a pair the frame names, a live member
 * of the same room, once per connection, and refuses a frame with no target.
 *
 * What this file pins on the client half, driven through the real handshake and
 * the real socket recorder:
 *
 *   not at the join   a `joined` frame sends no `ice` frame at all, because at
 *                     that moment there is no peer id to name
 *   by name           the first pair that proves the room passphrase sends
 *                     exactly one `{t:'ice', to:<that peer>}`
 *   once              a second pair proving itself sends nothing more: the mark
 *                     is the connection's, not the pair's, and a second ask is
 *                     answered relay-exhausted
 *   a new socket      a `joined` frame re-arms the mark, because the server
 *                     counts one credential per connection and a reconnect is
 *                     a new one
 *
 * The handshake module is bundled whole and driven through the frame the socket
 * would deliver, with the sealing module answering plain text: what is under
 * test is which frame the page sends and when, not what it decrypts.
 *
 *   node client/tools/relay-ask-test.mjs
 */
'use strict';

import { check, client, deliver, element, pair, report, state, useState } from './pair-harness.mjs';

// The socket is a recorder: `send` in menu.ts writes to `state.ws` when it is
// open, which is the whole of the wire this file needs.
const frames = [];
const socket = {
  readyState: 1,
  send(raw) {
    frames.push(JSON.parse(raw));
  },
  close() {},
};
globalThis.WebSocket = function () {
  return socket;
};
globalThis.WebSocket.OPEN = 1;

useState();
state.ws = socket;

const MEMBER = '222222222222';
const OTHER = '333333333333';

function iceFrames() {
  return frames.filter((frame) => frame.t === 'ice');
}

// joined hands the page one server frame through the real handler. The page
// re-arms the one-ask mark itself, which is the code under test and not a
// fixture: a joined frame is a new socket.
function joined() {
  client.signaling.handle({ t: 'joined', self: state.self, mode: 'world', admit: null });
}

// proved drives one pair to the state sealedPassDone sees: keys installed, the
// room passphrase proved, and the exchange finished. The frame is a sealed
// `spakeok`, delivered over the real dispatcher.
function proved(id) {
  const peer = pair(id);
  peer.pass = { id: 'pass', mine: 'mine', peerOk: true, finished: true, done: false };
  peer.waiting = false;
  element('chat-log').replaceChildren();
  deliver(id, 1, { k: 'spakeok', c: 'tag' });
  return peer;
}

// ---- the join asks for nothing
{
  frames.length = 0;
  joined();
  check('a join sends no relay ask', iceFrames().length === 0, iceFrames());
}

// ---- the first proved pair asks by name
{
  frames.length = 0;
  const peer = proved(MEMBER);
  const ask = iceFrames();
  check('a proved pair asks for the relay once', ask.length === 1, ask);
  check('the ask names the pair', ask.length === 1 && ask[0].to === peer.id, ask[0] && ask[0].to);
  check(
    'the ask carries no other field',
    ask.length === 1 && Object.keys(ask[0]).sort().join(',') === 't,to',
    ask[0],
  );

  // ---- and a second proved pair asks for nothing more
  frames.length = 0;
  proved(OTHER);
  check('a second proved pair does not ask again', iceFrames().length === 0, iceFrames());
}

// ---- a new socket re-arms the one ask
{
  frames.length = 0;
  state.ws = socket;
  joined();
  const peer = proved('444444444444');
  const ask = iceFrames();
  check('a reconnect may ask again, once', ask.length === 1 && ask[0].to === peer.id, ask);
}

// ---- the mark is a boolean, not a counter
{
  check('the mark is a boolean', typeof state.iceAsked === 'boolean', typeof state.iceAsked);
}

report();
