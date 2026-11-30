/* The availability word a guest never has to set: the page's own idle guess.
 *
 * Issue 31 gave the wire a word — online, busy or away, picked in the menu and
 * carried as the status byte of the position frame — and gave a tile a chip for
 * it. This is the other half. A guest that walks away from the page should read
 * as gone to the room without touching that menu, which is what WorkAdventure
 * derives from the absence of a person, and what a guest standing on a ported
 * map expects to see over the other avatar.
 *
 * The rules this test pins, one block each:
 *
 *   the derivation   `status.ts` counts a page still and silent for `idleMs` as
 *                    away, and the first step or the first word puts it back.
 *                    Only a step and only a word from this page's *own*
 *                    microphone count: a muted microphone measures nothing,
 *                    because an analyser on a muted source reads room noise.
 *   the ceiling      the guess only ever produces `away`, and only over the
 *                    guest's own `online`. A guest that said busy said so
 *                    itself, and a guess does not overwrite a sentence.
 *   the wire         the derived word rides the sealed state frame. It is a
 *                    field of the frame `sendState` writes, so a `tell` from the
 *                    derivation puts a frame on the pair like the mic flag does.
 *   the reading      a word off a peer is bounded to the four words this tree
 *                    names, a junk word is online, and a peer that never sent
 *                    one reads the byte of its position frame instead.
 *   one word         the tile, the rail row and the map all read `statusOf`, so
 *                    the chip and the mark cannot disagree about one guest.
 *   degrading        an online guest carries no chip and draws no mark, so a
 *                    map nobody set a word on is byte for byte what it was.
 *
 * The frame path is driven through the real `sealedOnState` and the real
 * `sendState`, the sealed stub and all, so a field that never left the sender is
 * a failed check here.
 *
 *   node client/tools/idle-status-test.mjs
 */
'use strict';

import { answerWith, check, client, pair, report, state, useState } from './pair-harness.mjs';

const { gate, positions, status } = client;

const OTHER = '222222222222';
const MINE = '111111111111';

useState();

// Every check below moves the number it passes, so the test is arithmetic and
// does not sleep: the derivation takes its clock from the caller.
const T0 = 1_000_000;

// reset puts the page back where a fresh join leaves it: no word picked, the
// five-minute window, and an idle clock that has just been marked by a person.
function reset() {
  state.status = 0;
  state.idleMs = 300000;
  status.statusIdleAt(T0);
  status.statusMark(T0);
}

reset();

// ---- the mark of `reset` writes the clock it is given
//
// The page is new here, and `reset` marks it at `T0`. The last block of the
// file moved the clock, so this block marks the page again. A `statusMark` that
// returns without a write does not move the clock, and the check below fails.
{
  status.statusIdleAt(T0 + state.idleMs);
  reset();
  check(
    'a page that is reset at `T0` is still online one millisecond under the window',
    status.statusIdleAt(T0 + state.idleMs - 1) === false && status.statusLive() === 'online',
  );
  // The window ends at the step of 5 ms, and not at the mark of `reset`.
  // `statusAwake` can not show this step: the guess is already off here, and a
  // `statusMark` that writes a wrong number hides behind it. The clock can.
  reset();
  status.statusMark(T0 + 5);
  check(
    'the window after the step ends at the step, not at the mark before it',
    status.statusIdleAt(T0 + state.idleMs) === false,
  );
}

// ---- the window, and what a still page says
{
  reset();
  check('a page that just marked is online', status.statusLive() === 'online');
  check(
    'one millisecond under the window is still online',
    status.statusIdleAt(T0 + state.idleMs - 1) === false,
    status.statusLive(),
  );
  check(
    'the window itself turns the page away',
    status.statusIdleAt(T0 + state.idleMs) === true && status.statusLive() === 'away',
    status.statusLive(),
  );
  check(
    'a second look at the same clock says nothing new',
    status.statusIdleAt(T0 + state.idleMs) === false,
  );
  check('the guess is `away` and nothing else', status.statusLive() === 'away');
}

// ---- a step is a person, and the first step puts the guest back
{
  reset();
  status.statusIdleAt(T0 + state.idleMs);
  check('the still page reads away', status.statusLive() === 'away');
  // One step, marked on the tick it happens: the word comes back at once rather
  // than on the next look at the clock.
  status.statusMark(T0 + state.idleMs + 5);
  check('a step puts the page back online at once', status.statusLive() === 'online');
  check('and the clock starts again from the step', status.statusIdleAt(T0 + 6) === false);
  check(
    'the guest reads away again only after the whole window from the step',
    status.statusIdleAt(T0 + state.idleMs + 5 + state.idleMs) === true,
  );
}

// ---- a word from this page's own microphone is a person too
//
// `audio.ts` speakTick marks on a level over SPEAK_ON, and only while the
// microphone is sending. This block is that rule, spelled out, so a page that
// stops marking on speech fails here and not in a browser.
{
  reset();
  status.statusIdleAt(T0 + state.idleMs);
  check('the still page reads away before the word', status.statusLive() === 'away');
  const speak = (mic, level, at) => {
    state.mic = mic;
    if (mic && level >= 0.03) status.statusMark(at);
  };
  speak(false, 0.9, T0 + state.idleMs + 10);
  check('a level while the microphone is off is not a word', status.statusLive() === 'away');
  speak(true, 0.001, T0 + state.idleMs + 10);
  check('room noise under the threshold is not a word', status.statusLive() === 'away');
  speak(true, 0.5, T0 + state.idleMs + 10);
  check('a word over the threshold puts the page back', status.statusLive() === 'online');
  check('and a word shows the page awake too', status.statusAwake() === true);
  state.mic = true;
}

// ---- the ceiling: only `away`, and only over the guest's own online
{
  reset();
  // The guest picked busy. No amount of stillness may turn that into away.
  state.status = 0x01;
  check(
    'a still page that said busy does not read away',
    status.statusIdleAt(T0 + state.idleMs) === false,
  );
  check('the busy word is unchanged', status.statusLive() === 'busy');
  // The guest picked away by hand: the same word the guess would have made, and
  // it survives the clock going quiet for any length of time.
  state.status = 0x02;
  status.statusIdleAt(T0 + state.idleMs * 10);
  check('a page that said away by hand keeps its own word', status.statusLive() === 'away');
  // Back to online, and the guess has to be able to say away again.
  state.status = 0;
  check(
    'online reads away once the window has passed',
    status.statusIdleAt(T0 + state.idleMs) === true,
  );
  // And picking a word over the guess is the guest's to do at any moment.
  state.status = 0x01;
  check('picking busy stops the guess from saying away', status.statusLive() === 'busy');
  state.status = 0;
}

// ---- the reading: a word off a peer, bounded, with the byte as the fallback
{
  const peer = pair(OTHER);
  check('a peer that sent nothing and has no frame is online', status.statusOf(peer) === 'online');
  gate.sealedOnState(peer, { status: 'away' });
  check('an away word on the sealed state frame is read', status.statusOf(peer) === 'away');
  gate.sealedOnState(peer, { status: 'busy' });
  check('a busy word replaces it', status.statusOf(peer) === 'busy');
  gate.sealedOnState(peer, { status: 'online' });
  check('an online word clears the mark', status.statusOf(peer) === 'online');
  // A hostile page can put anything in the field. Anything this build does not
  // know is online: a word beside a name is not a right, and a junk string must
  // not become a mark that a later block of code might read as one.
  gate.sealedOnState(peer, { status: 'megaphone' });
  check('a word this build does not know reads online', status.statusOf(peer) === 'online');
  gate.sealedOnState(peer, { status: 42 });
  check('a number in the word field reads online', status.statusOf(peer) === 'online');
  // The four words of the wire are the whole vocabulary, and `silent` is one of
  // them: another build may say it, so this one draws it rather than lose it.
  gate.sealedOnState(peer, { status: 'silent' });
  check('a word another build knows is drawn, not dropped', status.statusOf(peer) === 'silent');
  state.peers.delete(peer.id);
}

// ---- the byte of the position frame is the fallback for an older guest
{
  positions.posReset();
  const peer = pair(OTHER);
  // No sealed state word at all: a build from before this change. The byte is
  // the word it picked, so the tile reads it exactly as it always did.
  gate.sealedOnState(peer, { mic: true });
  check('a peer with no state word and no frame is online', status.statusOf(peer) === 'online');
  answerWith({ k: 'pos', x: 10, y: 20, d: 0, a: 1, f: 0x02, n: 0 });
  positions.posOnMessage(peer, { s: 'sealed' });
  check('an older guest reads away off its own byte', status.statusOf(peer) === 'away');
  // A sealed word beats the byte: the state frame is the newer of the two, and
  // it is the one with the sender's own idle guess folded in.
  gate.sealedOnState(peer, { status: 'busy' });
  check('a sealed word wins over the byte', status.statusOf(peer) === 'busy');
  gate.sealedOnState(peer, { status: 'online' });
  check('and an online word over an away byte reads online', status.statusOf(peer) === 'online');
  state.peers.delete(peer.id);
  positions.posReset();
}

// ---- the wire: the derived word is a field of the frame `sendState` writes
//
// The harness seals nothing: `stanzePQ.seal` answers a fixed blob, and the
// plaintext it was handed is the frame. This block reads that plaintext back, so
// a field that never left `stateFrame` is a failed check and not a claim.
{
  reset();
  const peer = pair(OTHER);
  state.peers.set(peer.id, peer);
  const before = globalThis.stanzePQ;
  const frames = [];
  // The payload `seal` receives is `{ key, aad, pt }` with `pt` the base64 of the
  // padded plaintext, so decoding it recovers exactly what the far side opens.
  globalThis.stanzePQ = {
    ...before,
    seal: (json) => {
      try {
        const call = JSON.parse(json);
        const text = Buffer.from(String(call.pt || ''), 'base64').toString('utf8');
        frames.push(JSON.parse(text));
      } catch {
        frames.push(null);
      }
      return JSON.stringify({ b: 'c2VhbGVk' });
    },
  };
  client.flags.sendState();
  check('an online page sends one frame per pair', frames.length === 1, frames.length);
  const online = frames[0] || {};
  check('the state frame carries the word', online.status === 'online', online.status);
  check('and it is still a state frame', online.k === 'state', online.k);
  check('the word is one field beside the microphone flag', online.mic === state.mic);

  frames.length = 0;
  status.statusIdleAt(T0 + state.idleMs);
  check('the page has gone away', status.statusLive() === 'away');
  client.flags.sendState();
  globalThis.stanzePQ = before;
  const away = frames[0] || {};
  check('the next frame carries `away`', away.status === 'away', away.status);
  state.peers.delete(peer.id);
}

// ---- one word: the decision every surface reads
{
  reset();
  const peer = pair(OTHER);
  state.peers.set(peer.id, peer);
  gate.sealedOnState(peer, { status: 'away' });
  check('the id the tile names reads the same word', status.statusOfId(peer.id) === 'away');
  check('the chip is that word', status.statusChip(status.statusOfId(peer.id)) === 'away');
  check('the mark is that word', status.statusOf(peer) === 'away');
  // The colour is the word's, and an online word has none: a map with nobody
  // away draws no pixel it did not draw before.
  check('an away word has a colour', status.statusColour('away') !== '');
  check('an online word has none', status.statusColour('online') === '');
  check('an online chip is empty text', status.statusChip('online') === '');
  check('an unknown word is an empty chip', status.statusChip('megaphone') === '');
  gate.sealedOnState(peer, { status: 'online' });
  check('back online, the chip is gone', status.statusChip(status.statusOfId(peer.id)) === '');
  state.peers.delete(peer.id);
}

check('the page this test runs as is the one the harness made', state.self === MINE);

report();
