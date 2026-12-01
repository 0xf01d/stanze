/*
 A frame from a guest that left does not bring it back.

 `dropPeer` takes the guest out of `state.peers`. A frame that still names that
 guest arrives after it: the leaver put it on the wire, and the server sends it
 from the sender's read goroutine while it sends `peer-left` from the closing
 goroutine, so the two orders can swap. `sealedHandleOpaque` builds any id it
 does not know ("a member is known only by the frame it sent"), and nothing
 names that guest again -- so the old code left a ghost pair for the rest of
 the call.

 The rule pinned here is the one this page already keeps for its own socket:
 from the moment a socket is open until a `peer-joined` names the guest, the
 server sends no frame from that guest. That is true because of the lobby and
 `hub.relay` (`relay` takes no socket that is not in the room, and `leave`
 takes it out of the room before it broadcasts `peer-left`). So an id that
 this page does not hold is a guest that is not in the room, and a first
 bundle from a guest in the room always follows its `peer-joined`. The frame
 is refused.

 What is pinned here, through the real dispatcher (`signaling.handle` with the
 frame the socket would deliver):

   the ghost     a late `enc` after `peer-left` builds no pair, for a control
                 frame and for an application frame alike
   the count     the room count stays the same
   the socket    a guest id that a previous socket left is not blocked: a new
                 socket and a `peer-joined` let the same id in again
   the live one  a guest that is in the room still pairs from its first
                 bundle

 The real dispatcher is driven: `signaling.handle` with the frame the socket
 would deliver, never a call to the handler this file is about.

   node client/tools/peer-left-enc-test.mjs
*/
'use strict';

import { check, client, pair, report, state, useState } from './pair-harness.mjs';

const { signaling, sealed } = client;

const SEEN = [];

globalThis.WebSocket = function (url) {
  SEEN.push(url);
  return { readyState: 1, send() {}, close() {} };
};
globalThis.WebSocket.OPEN = 1;
globalThis.WebSocket.CLOSED = 3;

const GONE = '555555555555';
const LIVE = '666666666666';

// enc hands the page one server `enc` frame, built the way the server builds
// it, with a sealed bundle or an application frame inside.
function enc(from, obj) {
  return { t: 'enc', from, b: sealed.encOpaque(obj) };
}

// first runs the whole thing on a fresh socket, the way a page does after a
// connection is lost: the old socket goes, the peers go with it, a new socket
// arrives and the join goes out.
async function first() {
  useState();
  state.leaving = false;
  state.fatal = '';
  if (state.ws) state.ws = null;
  signaling.connectWS();
  const ws = state.ws;
  if (ws && ws.onopen) ws.onopen();
  await new Promise((resolve) => setTimeout(resolve, 20));
  return ws;
}

// ---------------------------------------------------------------- the ghost
{
  const ws = await first();
  const other = pair(GONE);
  check('the fixture starts with the guest in the room', state.peers.has(other.id));

  // The guest leaves. This is the server's frame, in this order.
  signaling.handle({ t: 'peer-left', from: GONE });
  check('peer-left drops the pair', !state.peers.has(GONE));
  const before = state.peers.size;

  // Its last frames follow. One is the control kind a first bundle carries,
  // one is an application frame, and one is the same bundle again.
  signaling.handle(enc(GONE, { k: 'pub', x: 'x', m: 'm', sid: 'left-sid' }));
  check('a late bundle from the guest that left builds no pair', !state.peers.has(GONE), [
    ...state.peers.keys(),
  ]);
  signaling.handle(enc(GONE, { k: 'app', q: 1, b: 'c2VhbGVk' }));
  check('a late application frame builds no pair', !state.peers.has(GONE), [...state.peers.keys()]);
  signaling.handle(enc(GONE, { k: 'pub', x: 'x', m: 'm', sid: 'left-sid' }));
  check('and a second late bundle builds none', !state.peers.has(GONE), [...state.peers.keys()]);
  check('the room count did not grow', state.peers.size === before, {
    before,
    after: state.peers.size,
  });
  check('the socket this page holds is still the one it opened', state.ws === ws);
}

// ---------------------------------------------------------------- the live guest still pairs
{
  const ws = await first();
  signaling.handle({ t: 'peer-joined', peer: { id: LIVE } });
  check('peer-joined makes the pair', state.peers.has(LIVE));
  signaling.handle(enc(LIVE, { k: 'pub', x: 'x', m: 'm', sid: 'live-sid' }));
  const live = state.peers.get(LIVE);
  check(
    'a live guest pairs from its first bundle, as before',
    !!(live && live.pub && live.pub.sid === 'live-sid'),
    live && live.pub,
  );
  check('and the socket this page holds is still the one it opened', state.ws === ws);
}

// ---------------------------------------------------------------- a new socket lets the id in again
{
  // An id is minted per socket, so the id a previous socket left may be
  // minted again. Nothing here may keep it out of the room for ever.
  await first();
  signaling.handle({ t: 'peer-left', from: GONE });
  signaling.handle(enc(GONE, { k: 'pub', x: 'x', m: 'm', sid: 'stale' }));
  check('the id is refused on that socket', !state.peers.has(GONE));
  await first();
  signaling.handle({ t: 'peer-joined', peer: { id: GONE } });
  check('a new socket lets the same id join again', state.peers.has(GONE), [...state.peers.keys()]);
  signaling.handle(enc(GONE, { k: 'pub', x: 'x', m: 'm', sid: 'fresh' }));
  const back = state.peers.get(GONE);
  check('and it pairs there', !!(back && back.pub && back.pub.sid === 'fresh'), back && back.pub);
}

// ---------------------------------------------------------------- the second joiner
{
  // THE CASE THAT SHIPPED BROKEN. This page joins a room that already holds a
  // guest. The server sends `peer-joined` only for guests that arrive AFTER
  // this page, so nothing ever names the guest that was already there — its
  // first bundle on this socket is an `enc` from an id this page has never been
  // introduced to. That is the ordinary second-joiner path, not an edge case,
  // and a rule that accepts only ids the server named rejects every frame of
  // it. Both halves of the pair then fail to form in one direction, which is
  // what "two tabs cannot see each other" looked like from the outside.
  const ws = await first();
  const wasThere = '777777777777';
  pair(wasThere); // already in the room before this page arrived: no peer-joined
  const before = state.peers.size;

  signaling.handle(enc(wasThere, { k: 'pub', x: 'x', m: 'm', sid: 'already-here' }));
  const there = state.peers.get(wasThere);
  check(
    'a guest who was already in the room pairs from its first bundle',
    !!(there && there.pub && there.pub.sid === 'already-here'),
    there && there.pub,
  );
  check('and the room count did not grow for it', state.peers.size === before, {
    before,
    after: state.peers.size,
  });
  check('and the socket this page holds is still the one it opened', state.ws === ws);
}

report();
