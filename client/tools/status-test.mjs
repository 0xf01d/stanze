/* Availability and idle: two marks on an avatar, and where each one comes from.
 *
 * Issue 31 asks for a manual busy/away a guest picks, issue 22 for an idle mark
 * that appears when a guest has not moved for a while. Neither is a new wire
 * field: the position frame has carried a status byte since the contract was
 * written (`docs/WORLD_CONTRACT.md` section 1, bits 0x01 dnd and 0x02
 * back-soon), and only the local microphone had ever set a bit of it.
 *
 * The split this test pins:
 *
 *   busy / away   the guest's own choice, in the byte of its frame. Every page
 *                 reads the same number about the same guest and none of them
 *                 guesses. A page cannot make it mean anything but a word
 *                 beside a name: it is read for drawing and nothing else.
 *   idle          NOT on the wire. The receiver measures it from its own clock
 *                 and the last frame in which that guest changed place. The
 *                 byte is full and its bits are frozen, so spending one on a
 *                 fact the receiver can already see would be a lie by
 *                 committee: two pages could disagree about the same still
 *                 body.
 *
 * The frame path is driven through the real `posOnMessage`, sealed stub and
 * all, so a field that never left the sender is a failed check here.
 *
 *   node client/tools/status-test.mjs
 */
'use strict';

import {
  answerWith,
  check,
  client,
  element,
  pair,
  report,
  state,
  useState,
} from './pair-harness.mjs';

const { positions, presence, tiles } = client;

// Every block starts from an empty receiver table: the position counters are
// per pair and outlive a `pair()` of the same id, so a block that reused one
// would be refused as a replay rather than read.
const fresh = () => positions.posReset();

const OTHER = '222222222222';
const MINE = '111111111111';

useState();

// A legal frame, as the sender's own word: the numbers only vary per check.
function frame(over) {
  return { k: 'pos', x: 10, y: 20, d: 0, a: 1, f: 0, n: 0, ...over };
}

// ---- the byte is on the frame, and it is bounded on the way out
{
  const plain = positions.posFrame(10, 20, 0, 1, 0x03);
  check('the frame carries the status byte the sender chose', plain.f === 0x03, { f: plain.f });
  const over = positions.posFrame(10, 20, 0, 1, 0x1ff);
  check('a byte wider than one byte is clamped to 0xff', over.f === 0xff, { f: over.f });
  const junk = positions.posFrame(10, 20, 0, 1, -5);
  check('a negative status reads as zero and not as all bits', junk.f === 0, { f: junk.f });
}

// ---- the words the byte says, and which one wins
{
  check('bit 0x01 reads busy', positions.statusWord(0x01) === 'busy');
  check('bit 0x02 reads away', positions.statusWord(0x02) === 'away');
  check('both bits read busy: the stronger word wins', positions.statusWord(0x03) === 'busy');
  check(
    'a bit this tree does not draw reads as nothing',
    positions.statusWord(0x04) === '' && positions.statusWord(0) === '',
  );
  check(
    'the two bits are the contract numbers',
    positions.FLAG_DND === 1 && positions.FLAG_BACK_SOON === 2,
  );
}

// ---- a frame from a peer lands the word, and only the two bits are read
{
  fresh();
  const peer = pair(OTHER);
  answerWith(frame({ f: 0x02, n: 0 }));
  const got = positions.posOnMessage(peer, { s: 'sealed' });
  check('an away frame is accepted', !!got && got.f === 0x02, got && { f: got.f });
  check('the receiver reads the sender’s away', positions.remoteStatus(peer.id) === 'away');
  answerWith(frame({ f: 0x01, n: 1 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check('a later busy frame replaces it', positions.remoteStatus(peer.id) === 'busy');
  answerWith(frame({ f: 0x04, n: 2 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check('a silent-mic bit is not an availability word', positions.remoteStatus(peer.id) === '', {
    word: positions.remoteStatus(peer.id),
  });
  // A hostile page can put anything in the field. 999 is not a byte and is not
  // a right: it is dropped to zero and the guest simply has no word.
  answerWith(frame({ f: 999, n: 3 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'an out of range status is dropped and not trusted',
    positions.remoteStatus(peer.id) === '',
  );
  // ... and nothing about routing followed from any of it.
  check('a declared status routes nothing', presence.isRouted(peer.id) === false);
  positions.posForget(peer.id);
}

// ---- idle is measured here, on this page's clock, from the frames that arrive
{
  fresh();
  const peer = pair(OTHER);
  answerWith(frame({ x: 10, y: 20, f: 0, n: 0 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'a guest that has just spoken is not idle',
    positions.remoteIdle(peer.id, performance.now()) === false,
  );
  check(
    'the same guest reads idle once the still clock passes the threshold',
    positions.remoteIdle(peer.id, performance.now() + positions.IDLE_AFTER) === true,
  );
  check(
    'one millisecond under the threshold is not idle',
    positions.remoteIdle(peer.id, performance.now() + positions.IDLE_AFTER - 1) === false,
  );
  // A heartbeat that says the same place is not a step, so the clock it was
  // measured from must survive it. Without that a standing guest could never
  // read as idle at all, because it sends once a second.
  answerWith(frame({ x: 10, y: 20, f: 0, n: 1 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'a still heartbeat does not restart the idle clock',
    positions.remoteIdle(peer.id, performance.now() + positions.IDLE_AFTER) === true,
  );
  // A step is a step: the clock starts again, so the guest is not idle now and
  // becomes idle only once the new still time passes the threshold.
  answerWith(frame({ x: 40, y: 20, f: 0, n: 2 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'a step clears the idle mark at once',
    positions.remoteIdle(peer.id, performance.now()) === false,
  );
  check(
    'a stepped guest reads idle again only after the threshold from the step',
    positions.remoteIdle(peer.id, performance.now() + positions.IDLE_AFTER) === true,
  );
  positions.posForget(peer.id);
}

// ---- the guest's own word: masked, stored, and only three values
{
  state.status = 0;
  check(
    'the choice sets the busy bit',
    presence.setStatus('busy') === 'busy' && state.status === 0x01,
    {
      status: state.status,
    },
  );
  check(
    'the choice sets the away bit',
    presence.setStatus('away') === 'away' && state.status === 0x02,
  );
  check('online clears the byte', presence.setStatus('online') === 'online' && state.status === 0);
  check(
    'a word this tree does not know is online and not a free byte',
    presence.setStatus('megaphone') === 'online' && state.status === 0,
    { status: state.status },
  );
  presence.setStatus('busy');
  // A stored number never travels raw: the byte the frame carries is masked to
  // the two bits this tree sets, so a bit another build owns is not stolen.
  state.status = 0xff;
  check('only the two availability bits are ever set', positions.statusFlags() === 0x03, {
    flags: positions.statusFlags(),
  });
  state.status = 0;
  // paintStatus on no tile is the shape of a room with no stage yet: it must
  // not throw, because the pick is wired before a call exists.
  tiles.paintStatus(null, 'busy', false);
  check('painting a mark with no tile is a no-op', true);
}

// ---- the presence line adds the same word it draws
{
  fresh();
  const peer = pair(OTHER);
  answerWith(frame({ x: 10, y: 20, f: 0x01, n: 0 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'a busy guest reads busy on the line',
    presence.statusLine(peer.id, performance.now()) === 'busy',
  );
  answerWith(frame({ x: 10, y: 20, f: 0, n: 1 }));
  positions.posOnMessage(peer, { s: 'sealed' });
  check(
    'a guest with no word and no movement reads idle on the line',
    presence.statusLine(peer.id, performance.now() + positions.IDLE_AFTER) === 'idle',
  );
  check(
    'a guest with no word and a fresh step reads nothing on the line',
    presence.statusLine(peer.id, performance.now()) === '',
  );
  positions.posForget(peer.id);
}

// ---- the host menu: closing walks the list this page opened, never the document
//
// `closeMenus` walks the menus this page opened. It used to run a document-wide
// selector on every press, and a held walk key repeats until it is let go, so the
// search ran at the key-repeat rate; a press on another guest's dots ran the same
// selector on every open. A fake document counts the searches, so returning to
// one is a failed check and not a slow page.
{
  const { host } = client;
  const searches = { n: 0 };
  const realAll = globalThis.document.querySelectorAll;
  globalThis.document.querySelectorAll = (...args) => {
    searches.n++;
    return realAll(...args);
  };
  // oneTile wires one member's dots and answers the click handler and its menu.
  const oneTile = (id) => {
    const tile = element('host-tile-' + id);
    tile.className = 'tile';
    tile.setAttribute('data-peer', id);
    const menu = element('host-menu-' + id);
    menu.className = 'menu';
    menu.hidden = true;
    tile.querySelector = (selector) => {
      if (selector === '.dots') {
        const dots = element('host-dots-' + id);
        dots.addEventListener = (type, fn) => {
          if (type === 'click') dots.click = fn;
        };
        dots.getBoundingClientRect = () => ({ left: 0, top: 0, bottom: 0, width: 0 });
        return dots;
      }
      return selector === '.menu' ? menu : null;
    };
    host.wireDots(tile);
    return { dots: element('host-dots-' + id), menu };
  };
  const press = (dots) => dots.click({ stopPropagation: () => {} });
  const count = () => searches.n;
  try {
    host.closeMenus();
    check('a page with no menu open searches nothing', count() === 0, count());
    const a = oneTile(OTHER);
    const b = oneTile('444444444444');
    press(a.dots);
    check('a press on the dots opens the menu', a.menu.hidden === false);
    let before = count();
    host.closeMenus();
    check('Escape closes the menu that was opened', a.menu.hidden === true);
    check('and closes it without searching the document', count() === before, count() - before);
    host.closeMenus();
    check('a second Escape has nothing to close and searches nothing', count() === before);

    // The open: a second guest's dots closes the first menu from the list, and
    // the document is not searched for it either.
    press(a.dots);
    before = count();
    press(b.dots);
    check('a press on another guest\u2019s dots searches no document', count() === before, {
      searches: count() - before,
    });
    check('and closes the menu that was open', a.menu.hidden === true);
    check('while the pressed one opens', b.menu.hidden === false);
    // A pressed menu that is already open is closed by the same press, and it
    // leaves the list: the next Escape has nothing of it left to walk.
    before = count();
    press(b.dots);
    check(
      'a second press on the same dots closes it without a search',
      count() === before && b.menu.hidden,
      {
        searches: count() - before,
      },
    );
    check(
      'and both menus were closed by those presses, with no Escape needed',
      a.menu.hidden === true && b.menu.hidden === true,
    );
    // The menu opens again and closes again: a list kept across presses still
    // holds it once and closes it once.
    press(a.dots);
    check('the menu opens again', a.menu.hidden === false);
    host.closeMenus();
    check('and closes again', a.menu.hidden === true);
  } finally {
    globalThis.document.querySelectorAll = realAll;
  }
}

// ---- the empty stage: the one face `setPodium` has, pinned
//
// `setPodium` is called on every world tick with the guests the judge found on
// the speaker zone. The empty stage is the ordinary state of every room, and the
// early answer is already there: an empty list that follows an empty list
// changes nothing, paints nothing and never shows the raised-hands panel. That
// is what makes "early-return in `setPodium` for the empty case" already
// satisfied, and this is the assertion behind the claim.
{
  const { presence: line } = client;
  // Without its list the panel has no line to write, so the one node the stage
  // keeps is the row list `podiumLineEl` inserts into: a recorder, so the writes
  // are the module's and not the fake DOM's.
  const writes = { n: 0 };
  const list = {
    children: [],
    insertBefore(child) {
      this.children.unshift(child);
      return child;
    },
    querySelector: () => null,
  };
  element('hand-queue-list').children = [list];
  element('hand-queue-list').insertBefore = () => null;
  const panel = element('hand-queue');
  panel.hidden = true;
  let hidden = panel.hidden;
  Object.defineProperty(panel, 'hidden', {
    get: () => hidden,
    set: (next) => {
      writes.n++;
      hidden = !!next;
    },
    configurable: true,
  });
  writes.n = 0;
  line.setPodium([]);
  check('an empty stage leaves the panel hidden', hidden === true);
  check('and writes nothing at all', writes.n === 0, writes.n);
  writes.n = 0;
  line.setPodium([]);
  line.setPodium([]);
  check('and an empty stage after an empty stage changes nothing', line.podiumIds().length === 0);
  check('and writes nothing at all on either tick', writes.n === 0, writes.n);
  line.setPodium([OTHER]);
  check('a guest on the stage shows the panel', panel.hidden === false);
  check(
    'and is the one id the stage holds',
    JSON.stringify(line.podiumIds()) === JSON.stringify([OTHER]),
  );
  line.setPodium([]);
  check('the stage emptied hides the mark', line.isPodium(OTHER) === false);
  line.setPodium([]);
}

check('the page this test runs as is the one the harness made', state.self === MINE);

report();
