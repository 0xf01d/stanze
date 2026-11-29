/* A whisper is a private conversation, and its membership is its owner's word.
 *
 * The whisper already exists and is settled in `docs/WORLD_CONTRACT.md` as the
 * `side` frame: text only, sealed on the pair channel, bounded by `SIDE_MAX`.
 * What this test pins is the half of it a stranger could bend. `open` is the one
 * frame that changes who is in a conversation, the contract says it is sent "by
 * the owner in one `open` frame per member", and the old receiver applied any
 * `open` that named it — whatever peer the frame came from. So a guest that was
 * never invited could write itself into a conversation between two others, and
 * from then on every member that applied the forged list sent its own lines to
 * the intruder.
 *
 * Everything is driven through the real modules on the client's own state, with
 * no browser: the frames below are the objects the sealer would have sealed, so
 * what is checked is the decision the page makes on a frame, not the cipher
 * around it.
 *
 *   node client/tools/whisper-test.mjs
 */
'use strict';

import { check, client, element, report, state, useState } from './pair-harness.mjs';

// The counters of a call are one object in metrics.ts, not page state.
const counters = client.metrics.counters;

// The whisper moved out of chat.ts into whisper.ts, and every frame it can send
// still goes through the same `side` frames: the test reads the module it lives
// in now and asserts exactly what it asserted before the move.
const { whisper: chat } = client;

// The panel announces itself to the page when a conversation is on. Nothing in
// this test listens, but the call has to exist: the harness stubs the DOM the
// modules read, and this is one of the two events the whisper fires.
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
globalThis.document.dispatchEvent = () => true;

useState();

const ALPHA = '111111111111';
const BETA = '222222222222';
const GAMMA = '333333333333';

// sent is every whisper frame this page handed to the sealer, in order. A
// whisper has no other way onto the wire, so this is the whole traffic of one.
let sent = [];
chat.sideSetSealer((peer, obj) => sent.push({ to: peer.id, obj }));

// members is the list this page holds, read through the module the panel reads,
// in one order so two pages can be compared.
const members = () => chat.sideMembers().slice().sort().join(',');

// page switches the test to one guest of the room. The whisper state is the
// page's, so a test that reads a frame the way beta reads it says so here.
function page(self) {
  chat.sideClose('reset');
  state.self = self;
  state.name = self === ALPHA ? 'alpha' : self === BETA ? 'beta' : 'gamma';
  sent = [];
  element('side-log').replaceChildren();
  element('chat-log').replaceChildren();
}

// All three guests are in the room on every page, which is the shape a whisper
// needs: a pair to each of them. The state the whisper keeps is the page's, so
// which of them "this page" is is switched by the test, never rebuilt.
const { peers } = client;
for (const id of [ALPHA, BETA, GAMMA]) peers.ensurePeer(id);

// ---- a whisper opens on the guests that were named and on nobody else
{
  page(ALPHA);
  const opened = chat.sideOpen([BETA]);
  check('a whisper opens on a named guest', opened === true);
  check(
    'the owner holds itself and the guest it named',
    members() === [ALPHA, BETA].sort().join(','),
    members(),
  );
  check('the opener owns the conversation', chat.sideOwner() === ALPHA, chat.sideOwner());
  check(
    'one open frame goes to the named guest',
    sent.length === 1 && sent[0].to === BETA && sent[0].obj.o === 'open' && sent[0].obj.w === ALPHA,
    sent.map((one) => one.obj),
  );
  check(
    'the frame carries the membership this page holds',
    sent.length === 1 && sent[0].obj.m.slice().sort().join(',') === members(),
    sent[0] && sent[0].obj.m,
  );
}

// ---- a line reaches the members, and a guest outside it is not one
{
  page(BETA);
  chat.sideOnFrame(state.peers.get(ALPHA), { k: 'side', o: 'open', w: ALPHA, m: [ALPHA, BETA] });
  check(
    'an invited guest joins on the open frame',
    members() === [ALPHA, BETA].sort().join(','),
    members(),
  );

  const before = element('side-log').children.length;
  chat.sideOnFrame(state.peers.get(GAMMA), { k: 'side', o: 'say', w: ALPHA, x: 'not for you' });
  check(
    'a line from a guest outside the whisper is dropped',
    element('side-log').children.length === before,
    element('side-log').children.map((li) => li.textContent),
  );

  chat.sideOnFrame(state.peers.get(ALPHA), { k: 'side', o: 'say', w: ALPHA, x: 'by the stairs' });
  check(
    'a line from a member is drawn in the whisper log',
    element('side-log').children.some((li) => li.textContent.includes('by the stairs')),
    element('side-log').children.map((li) => li.textContent),
  );
  check(
    'and it is never a room line',
    !element('chat-log').children.some((li) => li.textContent.includes('by the stairs')),
    element('chat-log').children.map((li) => li.textContent),
  );
}

// ---- the owner may widen the membership; nobody else may
{
  page(BETA);
  chat.sideOnFrame(state.peers.get(ALPHA), { k: 'side', o: 'open', w: ALPHA, m: [ALPHA, BETA] });
  // Gamma, never invited, claims to be speaking for the conversation Alpha
  // owns and writes itself into the list.
  chat.sideOnFrame(state.peers.get(GAMMA), {
    k: 'side',
    o: 'open',
    w: ALPHA,
    m: [ALPHA, BETA, GAMMA],
  });
  check(
    'a forged open from a stranger does not widen the membership',
    members() === [ALPHA, BETA].sort().join(','),
    members(),
  );
  const before = element('side-log').children.length;
  chat.sideOnFrame(state.peers.get(GAMMA), { k: 'side', o: 'say', w: ALPHA, x: 'i was listening' });
  check(
    'and a line from that guest still does not reach the whisper',
    element('side-log').children.length === before,
    element('side-log').children.map((li) => li.textContent),
  );
  // The point of the forgery: a member's own reply must not go to the guest
  // that wrote itself into the list.
  sent = [];
  element('side-text').value = 'anything?';
  chat.sideSend();
  check(
    'a member never sends a line to the guest that forged the list',
    !sent.some((one) => one.to === GAMMA),
    sent.map((one) => one.to),
  );
}

// ---- a stranger cannot end a whisper by opening its own over it
{
  page(BETA);
  chat.sideOnFrame(state.peers.get(ALPHA), { k: 'side', o: 'open', w: ALPHA, m: [ALPHA, BETA] });
  chat.sideOnFrame(state.peers.get(GAMMA), { k: 'side', o: 'open', w: GAMMA, m: [GAMMA, BETA] });
  check(
    'a second conversation does not seize a page already in one',
    chat.sideOwner() === ALPHA && members() === [ALPHA, BETA].sort().join(','),
    { owner: chat.sideOwner(), members: members() },
  );
}

// ---- the owner's own open still moves the membership, which is the feature
{
  page(BETA);
  chat.sideOnFrame(state.peers.get(ALPHA), { k: 'side', o: 'open', w: ALPHA, m: [ALPHA, BETA] });
  chat.sideOnFrame(state.peers.get(ALPHA), {
    k: 'side',
    o: 'open',
    w: ALPHA,
    m: [ALPHA, BETA, GAMMA],
  });
  check(
    'an open from the owner widens the conversation',
    members() === [ALPHA, BETA, GAMMA].sort().join(','),
    members(),
  );
  sent = [];
  element('side-text').value = 'all three of us';
  chat.sideSend();
  check(
    'and the new member is sent the next line, as is the old one',
    sent
      .map((one) => one.to)
      .sort()
      .join(',') === [ALPHA, GAMMA].sort().join(','),
    sent.map((one) => one.to),
  );
}

// ---- the owner closing ends it, and a member leaving shrinks the list
{
  page(BETA);
  chat.sideOnFrame(state.peers.get(ALPHA), {
    k: 'side',
    o: 'open',
    w: ALPHA,
    m: [ALPHA, BETA, GAMMA],
  });
  chat.sideOnFrame(state.peers.get(GAMMA), { k: 'side', o: 'leave', f: GAMMA, w: ALPHA });
  check(
    'a member that leaves is taken off the list',
    members() === [ALPHA, BETA].sort().join(','),
    members(),
  );
  check('the conversation is still on with one member left', chat.sideOn() === true);
  chat.sideOnFrame(state.peers.get(BETA), { k: 'side', o: 'leave', f: BETA, w: ALPHA });
  check('the last member leaving ends it', chat.sideOn() === false && members() === '', members());
}

// ---- a line never leaves for a guest that is not a member
{
  page(ALPHA);
  chat.sideOpen([BETA]);
  sent = [];
  element('side-text').value = 'just us';
  chat.sideSend();
  check(
    'a whisper line goes to the member and to no one else',
    sent.length === 1 &&
      sent[0].to === BETA &&
      sent[0].obj.o === 'say' &&
      sent[0].obj.x === 'just us',
    sent.map((one) => one.obj),
  );
  check(
    'no whisper line is ever a room line',
    !element('chat-log').children.some((li) => li.textContent.includes('just us')),
    element('chat-log').children.map((li) => li.textContent),
  );
  check('the member counted the line it sent', counters.sideSent > 0, counters.sideSent);
}

// ---- a whisper is not a conversation rule: a guest out of earshot still has a
// pair, and a direct message is meant to reach it. What must not follow is the
// audio, which `judge` alone decides.
{
  page(ALPHA);
  // Gamma is in the room and far away: no routed media either way.
  client.presence.setRouted(GAMMA, false);
  const opened = chat.sideOpen([GAMMA]);
  check('a guest out of earshot can be whispered', opened === true, opened);
  check(
    'the frame reaches it on the pair the room already holds',
    sent.length === 1 && sent[0].to === GAMMA && sent[0].obj.o === 'open',
    sent.map((one) => one.obj),
  );
  check(
    'and the whisper changes no media route',
    client.presence.isRouted(GAMMA) === false,
    client.presence.isRouted(GAMMA),
  );
}

// ---- a conversation whose members all dropped off does not wedge the page
{
  page(BETA);
  chat.sideOnFrame(state.peers.get(ALPHA), { k: 'side', o: 'open', w: ALPHA, m: [ALPHA, BETA] });
  check('the conversation is on', chat.sideOn() === true);
  // Alpha drops off the socket: no leave frame, the peer is just gone.
  client.peers.dropPeer(ALPHA);
  check('a conversation with nobody else in it is not on', chat.sideOn() === false);
  // A new conversation can still reach this page, which is the whole point: the
  // stale one must not hold the box forever.
  const opened = chat.sideOpen([GAMMA]);
  check('a new whisper can be opened after the old one emptied', opened === true, opened);
  client.peers.ensurePeer(ALPHA);
}

page(ALPHA);
report();
