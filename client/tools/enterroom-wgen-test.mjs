/* enterRoom bumps the room-word generation, so a stale derivation can not land.
 *
 * `adoptGate` numbers each room word it derives (`own.wGen` in `handshake.ts`)
 * and installs a scalar only while that number is still current. `enterRoom`
 * derives its own scalar and writes it straight to `state.w`, and before this
 * change it did not bump the number. The counter is insurance, not a repair:
 * `race-triage.md` §2 disproofs the interleaving race1.md reports, because
 * `roomkey.ts` answers the older run as superseded before its guard can matter.
 * What is left is the guard's own gap: nothing in the join says the page moved
 * on, so the one line that reads `own.wGen !== gen` can not see a join at all.
 * This file pins the invariant that closes the gap.
 *
 * The check:
 *
 *   the join     a gate change is in flight, then `enterRoom` runs. The number
 *                moves, so the room word the join installs is newer than the
 *                word that gate change was deriving.
 *   the leave    a leave does not move the number: its own guard reads
 *                `state.leaving`, and a door joins right after it.
 *
 * The join runs whole: pair-harness.mjs stubs the globals the room modules
 * touch and bundles the client's modules with the client's own esbuild. Its
 * worker answers one scalar a few ms later, so the gate change is still in
 * flight when the join runs.
 *
 *   node client/tools/enterroom-wgen-test.mjs
 *   PAIR_SRC=/path/to/an/older/client/src node client/tools/enterroom-wgen-test.mjs
 */
'use strict';

import { client, state, useState } from './pair-harness.mjs';

let fails = 0;
function check(name, ok, detail) {
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  if (ok) console.log('PASS ' + name + extra);
  else {
    fails += 1;
    console.log('FAIL ' + name + extra);
  }
}

// The harness stubs the sealing module. A join also asks for the room scalar
// and one identity. Both answers are deterministic here, so a scalar can be
// compared without the wasm artifact.
const pq = globalThis.stanzePQ;
globalThis.stanzePQ = {
  ...pq,
  spakew: (json) => JSON.stringify({ w: 'scalar:' + JSON.parse(json).pass }),
  gen: () => JSON.stringify({ xpub: 'x', ek: 'e', xsk: 'eA==', dk: 'eA==' }),
};

useState();
// The page builds the local tile from one empty stream. This file has no
// browser media stack.
globalThis.MediaStream = function () {
  return { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] };
};
// A join writes the room to the address, and its teardown clears it.
globalThis.history = { replaceState: () => {}, pushState: () => {} };
// The page writes the reason of a refused join to its lobby box. This file
// reads that box back, because a refused join must not read as a passing check.
const notice = globalThis.document.getElementById('lobby-error');
client.roomworld.setWorldLeave(() => {});
const { enterRoom, leave } = client.room;
const { own } = client.handshake;
const { roomW } = client.gate;

// The page state a join starts from.
function page() {
  state.leaving = false;
  state.room = '';
  state.ws = null;
  state.w = '';
  state.mic = false;
  state.cam = false;
  state.gate = { v: null, n: 0 };
  // The sealing module is the harness's stub: the wasm self test has nothing to
  // run here, and the join is the subject.
  state.wasmOk = true;
  // A failed join tears the audio graph down, and the page awaits that close.
  state.playCtx = { close: () => Promise.resolve(), state: 'closed' };
  own.wGen = 0;
  client.roommode.roomModeReset();
  if (state.peers) state.peers.clear();
}

const room = 'enterroom-wgen';
const wanted = roomW('ottone', room);

// --------------------------------------------------------------- the join
//
// A gate change starts its derivation in a worker, and the join runs while that
// worker is still busy. The join must move the number past the change.
page();
client.handshake.adoptGate('vecchio', 1);
const before = own.wGen;
await enterRoom(room, 'ottone');
// A refused join says so in the lobby box; the sound-cue note may also land
// there.
const refused = /cannot open a sealed room/.test(String(notice.textContent));
if (refused) console.log('the join reported: ' + notice.textContent);
check(
  'the join installed its own scalar, not a stub or a refusal',
  state.w === wanted && !refused,
  { w: String(state.w).slice(0, 8), want: wanted.slice(0, 8), gate: state.gate.v },
);
check('the join bumped the room-word generation', own.wGen > before, {
  before,
  now: own.wGen,
});

// ---------------------------------------------------------------- leave
// A leave does not bump the number: the guard reads `state.leaving` for that.
page();
await enterRoom(room, 'ottone');
const afterJoin = own.wGen;
leave('');
check('a leave leaves the generation alone', own.wGen === afterJoin, own.wGen);

if (fails) {
  console.log('\nenterroom-wgen: ' + fails + ' FAIL');
  process.exit(1);
}
console.log('\nall checks passed (enterroom-wgen)');
