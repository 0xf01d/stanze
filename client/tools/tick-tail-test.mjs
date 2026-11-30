/* The 5 Hz tick tail: a still room lays nothing out, and a change still shows.
 *
 * Issue #173, part 3. `roomworld.ts` `route` runs five times a second for the
 * whole of a session, from the world tick. It ended, unconditionally, with
 *
 *   paintPresence();     // the one line, seven writes
 *   stageLayoutSoon();   // and a whole `layoutStage()` on the next frame
 *
 * which on a room where nobody walks and no media changes is 210 DOM writes a
 * tick, every one of them the value that was already there: 1 050 a second, at
 * 5 Hz, forever. `stageLayoutSoon` coalesces within a tick and nothing coalesced
 * across ticks, so the design of the rest of the page — the dirty flag, the
 * compared writes of the status marks — was being defeated one layer out.
 *
 * What this file pins, with a DOM that records every write and whether it
 * changed the value:
 *
 *   still       a tick where no pairing changed writes NOTHING at all: no
 *               presence line, no stage layout, zero writes. The count is taken
 *               after the queued frame has run, so a layout that was queued
 *               behind a `requestAnimationFrame` cannot hide behind it;
 *   enters      a peer entering earshot routes a pair, and that repaints: the
 *               stage is laid out and the line names the guest;
 *   rename      a rename moves the tag on the line and is a new label for the
 *               map's width cache, so it still repaints;
 *   walk        a walk that re-sorts the conversation repaints;
 *   podium      a pair that changes direction without changing membership is
 *               still a change;
 *   idle        the presence line is still walked on every tick, so a guest
 *               going idle on this page's own clock still turns up.
 *
 * The numbers on a still tick are MEASURED — `route` is the real one, the DOM is
 * a recorder, and "writes" is what the code did, not what it was expected to do.
 * The 210-per-tick figures quoted in the issue are the audit's, and are
 * reproduced here against the base commit rather than asserted: run this file
 * with `TICK_SRC=<a checkout of the base>`.
 *
 *   node client/tools/tick-tail-test.mjs
 */

'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// TICK_SRC points the bundle at another copy of the sources, which is how this
// file is run against the code before the change and shown to fail on it.
const srcDir = process.env.TICK_SRC
  ? path.resolve(process.env.TICK_SRC)
  : path.join(clientDir, 'src');
const src = (name) => path.join(srcDir, name);

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the DOM
// A node that records each write and says whether it changed the value. The
// distinction is the whole point of the issue: a write of the value that is
// already there is a write a browser has to compare and drop, and 1 050 of them
// a second is work nobody asked for.
let writes = 0;
let noops = 0;
const noop = () => {};

// A write of a node's text or title, counted honestly: the setter compares the
// value the node already holds, which is what a browser does with
// `textContent`, and says whether the write was a no-op. The stored value is
// kept beside the node and not rebuilt from its children, so a read is not a
// write and a write does not drift.
// The selector forms the stage code asks for: a tile is built from classes and a
// data attribute or two, and `layoutStage` reaches every one of its branches
// through `querySelector` on those.
function fakeNode(tag = 'div', cls = '') {
  const children = [];
  const text = { value: '' };
  const title = { value: '' };
  const hidden = { value: false };
  // `dataset` and the attributes are the other two places `layoutStage` writes,
  // and both are counted on the same rule: a write of the value already there is
  // a write the browser drops, and it is the one this file is about.
  const data = new Proxy(
    {},
    {
      set(target, key, value) {
        writes++;
        const whole = String(value);
        if (target[key] === whole) noops++;
        target[key] = whole;
        return true;
      },
    },
  );
  const attrs = new Map();
  const node = {
    tagName: String(tag).toUpperCase(),
    className: cls,
    style: { setProperty: noop, removeProperty: noop },
    dataset: data,
    children,
    hidden: false,
    value: '',
    scrollTop: 0,
    scrollHeight: 0,
    srcObject: null,
    parentElement: null,
    isConnected: true,
    tabIndex: 0,
    id: '',
    classList: {
      add: noop,
      remove: noop,
      // A toggle with a force writes only when the class really changes, which
      // is what the DOM does and what the issue's table counts.
      toggle(one, force) {
        const have = String(node.className || '')
          .split(/\s+/)
          .filter(Boolean);
        const on = have.includes(one);
        const want = force === undefined ? !on : !!force;
        if (want === on) return on;
        writes++;
        node.className = want ? [...have, one].join(' ') : have.filter((c) => c !== one).join(' ');
        return want;
      },
      contains: (one) =>
        String(node.className || '')
          .split(/\s+/)
          .includes(one),
    },
    setAttribute(name, value) {
      writes++;
      const whole = String(value);
      if (attrs.get(name) === whole) noops++;
      attrs.set(name, whole);
      if (name === 'class') node.className = whole;
      else if (name === 'id') node.id = whole;
      else if (name === 'hidden') hidden.value = true;
    },
    getAttribute(name) {
      if (name === 'id') return node.id || null;
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute: noop,
    appendChild(child) {
      child.parentElement = node;
      children.push(child);
      return child;
    },
    append(...kids) {
      for (const kid of kids) {
        if (kid && typeof kid === 'object') kid.parentElement = node;
        children.push(kid);
      }
    },
    prepend(...kids) {
      children.unshift(...kids);
    },
    removeChild(child) {
      const at = children.indexOf(child);
      if (at >= 0) children.splice(at, 1);
    },
    replaceChildren(...kids) {
      children.length = 0;
      children.push(...kids);
    },
    remove: noop,
    addEventListener: noop,
    removeEventListener: noop,
    dispatchEvent: () => true,
    focus: noop,
    play: () => Promise.resolve(),
    pause: noop,
    canPlayType: () => '',
    getContext: () => null,
    getBoundingClientRect: () => ({ width: 0, height: 0, top: 0, left: 0 }),
    querySelector(selector) {
      return findIn(node, String(selector).split(',')[0].trim());
    },
    querySelectorAll(selector) {
      return collectIn(node, selector);
    },
    closest: () => null,
  };
  Object.defineProperty(node, 'hidden', {
    get() {
      return hidden.value;
    },
    set(next) {
      writes++;
      const want = !!next;
      if (want === hidden.value) noops++;
      hidden.value = want;
    },
    enumerable: true,
  });
  Object.defineProperty(node, 'textContent', {
    get() {
      return text.value;
    },
    set(next) {
      writes++;
      const whole = String(next);
      if (whole === text.value) noops++;
      text.value = whole;
      children.length = 0;
      if (whole) children.push({ textContent: whole, children: [] });
    },
    enumerable: true,
  });
  Object.defineProperty(node, 'title', {
    get() {
      return title.value;
    },
    set(next) {
      writes++;
      const whole = String(next);
      if (whole === title.value) noops++;
      title.value = whole;
    },
    enumerable: true,
  });
  return node;
}

function matches(node, selector) {
  const part = String(selector).trim();
  if (!part) return false;
  if (part.startsWith('.')) {
    const one = part.slice(1).split('.');
    const have = String(node.className || '').split(/\s+/);
    return one.every((c) => have.includes(c));
  }
  if (part.startsWith('[')) {
    const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part);
    if (!m) return false;
    const have = node.dataset ? node.dataset[m[1]] : undefined;
    return m[2] === undefined ? have !== undefined : have === m[2];
  }
  return node.tagName === part.toUpperCase();
}

function walkFrom(node, visit) {
  for (const child of node.children || []) {
    if (visit(child)) return true;
    if (walkFrom(child, visit)) return true;
  }
  return false;
}

function findIn(root, selector) {
  let found = null;
  walkFrom(root, (node) => {
    if (!matches(node, selector)) return false;
    found = node;
    return true;
  });
  return found;
}

function collectIn(root, selector) {
  const out = [];
  for (const one of String(selector).split(',')) {
    walkFrom(root, (node) => {
      if (matches(node, one)) out.push(node);
      return false;
    });
  }
  return out;
}

const byId = new Map();
function element(id) {
  if (!byId.has(id)) {
    const node = fakeNode('div');
    node.id = id;
    byId.set(id, node);
  }
  return byId.get(id);
}

const documentEl = fakeNode('div');
const bodyEl = fakeNode('div');

globalThis.window = globalThis;
globalThis.document = {
  getElementById: element,
  querySelector: (selector) => findIn(documentEl, selector),
  querySelectorAll: (selector) => collectIn(documentEl, selector),
  addEventListener: noop,
  removeEventListener: noop,
  createElement: (tag) => fakeNode(tag),
  createDocumentFragment: () => fakeNode('div'),
  createTextNode: (text) => ({ textContent: String(text) }),
  dispatchEvent: () => true,
  documentElement: fakeNode('div'),
  body: bodyEl,
  head: fakeNode('div'),
  currentScript: { src: 'https://stanze.test/app.js?v=test' },
  visibilityState: 'visible',
  readyState: 'complete',
};
globalThis.localStorage = {
  _v: new Map(),
  getItem(k) {
    return this._v.has(k) ? this._v.get(k) : null;
  },
  setItem(k, v) {
    this._v.set(k, String(v));
  },
  removeItem(k) {
    this._v.delete(k);
  },
  clear() {
    this._v.clear();
  },
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'https://stanze.test/#r=office',
  origin: 'https://stanze.test',
  host: 'stanze.test',
  search: '',
  hash: '#r=office',
  pathname: '/',
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
// The queued frame is kept, not run inline, so a tick can say which of its
// writes were the `route()` call and which were the layout it queued. A layout
// asked for behind `requestAnimationFrame` is a layout that happened; this file
// runs the queue itself rather than letting it hide.
const pending = [];
let frames = 0;
globalThis.requestAnimationFrame = (fn) => {
  frames++;
  pending.push(fn);
  return pending.length;
};
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));
globalThis.performance = globalThis.performance || { now: () => Date.now() };

// The stage the code under test walks. `layoutStage` returns at once without
// `stage-main` and `stage-rail`, so both exist here and the tiles the real
// `makeTile` builds are hung under them.
const stageMain = element('stage-main');
const stageRail = element('stage-rail');
const worldView = element('world-view');
worldView.hidden = true;
documentEl.appendChild(stageMain);
documentEl.appendChild(stageRail);

// ---------------------------------------------------------------- the bundle

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ticktail-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'tick.mjs');

fs.writeFileSync(
  entry,
  [
    `export * as roomworld from ${JSON.stringify(src('room/roomworld.ts'))};`,
    `export * as tiles from ${JSON.stringify(src('video/tiles.ts'))};`,
    `export * as state from ${JSON.stringify(src('state/state.ts'))};`,
    `export * as positions from ${JSON.stringify(src('state/positions.ts'))};`,
    `export * as presence2 from ${JSON.stringify(src('room/presence.ts'))};`,
  ].join('\n'),
  'utf8',
);

execFileSync(
  path.join(clientDir, 'node_modules/.bin/esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

const client = await import(bundle);
const { roomworld, tiles } = { roomworld: client.roomworld, tiles: client.tiles };
const { state } = client.state;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem.
  }
});

// ---------------------------------------------------------------- the room
//
// Forty guests, each with its own tile and row, made by the real `makeTile` so
// `layoutStage` sees exactly the nodes a page sees. Their names are set on the
// peer, which is where `paintPresence` reads them.

const SELF = '111111111111';
const PEERS = [];
for (let i = 0; i < 40; i++) PEERS.push(String(200000000000 + i));

state.self = SELF;
state.room = 'office';
state.name = 'alpha';
state.spotlight = '';
state.selfPip = false;
state.voiceTiles = true;
state.screenTile = null;

for (const id of PEERS) {
  const peer = {
    id,
    name: 'guest ' + id.slice(-2),
    camOn: false,
    micOn: true,
    waiting: false,
    tile: null,
    screenTile: null,
    tx: null,
    gain: null,
  };
  state.peers.set(id, peer);
  peer.tile = tiles.makeTile(id, peer.name, false, false);
}

// `paintPresence` asks `statusOfId`, which reads the same peer table, and
// `channelOf`, which reads its flags; nothing else is needed for the line.

// oneTick is one world tick of the tick tail: `route` with the conversation the
// tick judged, then the queued frame. It answers the writes it caused.
//
// `near` is the set `route` is given and it is also the order the line prints,
// because `paintPresence` walks `routed` in id order and not the list it was
// handed. A walk that changes the membership is the one that moves a line; a
// walk inside the set does not, and the judge's own `changed` flag is about the
// membership too (`next.length !== near.length || next.some(...)`).
function oneTick(nearIds, reason = () => '', peers = PEERS.map((id) => state.peers.get(id))) {
  const before = writes;
  const beforeNoops = noops;
  const changed = roomworld.route(peers, nearIds, reason);
  // The line, painted by `route` itself.
  const line = writes - before;
  // ... and the frame it queued, run here so it cannot hide behind the clock.
  const queued = pending.length;
  while (pending.length) pending.shift()(0);
  return {
    writes: writes - before,
    line,
    layout: writes - before - line,
    noops: noops - beforeNoops,
    changed,
    frames,
    queued,
  };
}

const ALL = PEERS.slice();

// ---- (a) the base line: the first tick of a new conversation does change
{
  const first = oneTick(ALL);
  check('the tick that routes a fresh conversation is a change', first.changed === true, first);
}

// ---- (b) a still room: no writes at all, tick after tick
{
  oneTick(ALL); // the room settles: everybody is in the conversation
  const counts = [];
  const said = [];
  for (let i = 0; i < 5; i++) {
    const tick = oneTick(ALL);
    counts.push(tick.writes);
    said.push(tick.changed);
  }
  check(
    'an unchanged tick writes nothing at all',
    counts.every((n) => n === 0),
    { writesPerTick: counts, before: 210 },
  );
  check(
    'and it says nothing changed',
    said.every((one) => one === false),
    said,
  );
  const noopTicks = [];
  for (let i = 0; i < 3; i++) noopTicks.push(oneTick(ALL).noops);
  check(
    'no write of a value already there is left to hand the browser',
    noopTicks.every((n) => n === 0),
    noopTicks,
  );
}

// ---- (c) a peer entering earshot still repaints
{
  const half = ALL.slice(0, 20);
  oneTick(half);
  const tick = oneTick(ALL);
  check('a peer entering earshot is a change', tick.changed === true, tick);
  check('and it repaints', tick.writes > 0, tick);
  const line = element('presence-near').textContent;
  check(
    'and the line names the guest that walked in',
    line.includes('guest ' + PEERS[39].slice(-2)),
    line.slice(0, 160),
  );
  oneTick(ALL);
}

// ---- (d) a rename moves the tag
{
  const peer = state.peers.get(PEERS[0]);
  peer.name = 'renamed guest';
  const tick = oneTick(ALL);
  check('a rename is a change to the line', tick.writes > 0, tick);
  const line = element('presence-near').textContent;
  check('and the new name is on it', line.includes('renamed guest'), line.slice(0, 120));
}

// ---- (e) a walk that drops a guest out of the conversation repaints
{
  oneTick(ALL);
  const before = element('presence-near').textContent;
  const walked = ALL.filter((id) => id !== PEERS[9]);
  const tick = oneTick(walked);
  check('a walk that leaves the conversation repaints', tick.writes > 0, tick);
  check('and the line really changed', element('presence-near').textContent !== before, {
    before: before.slice(0, 80),
    after: element('presence-near').textContent.slice(0, 80),
  });
  const back = oneTick(ALL);
  check('and walking back in repaints again', back.writes > 0, back);
}

// ---- (f) a direction change with the same membership is still a change
{
  const hearOne = (id) => (id === PEERS[3] ? 'speaker' : '');
  const tick = oneTick(ALL, hearOne);
  check('a pair becoming a listening pair is a change', tick.changed === true, tick);
  const line = element('presence-near').textContent;
  check('and the line says so', line.includes('podium'), line.slice(0, 160));
  // and it settles again
  const still = oneTick(ALL, hearOne);
  check('the tick after it is still', still.writes === 0, still);
  // put it back so the rest of the file runs on a two-way room
  oneTick(ALL);
}

// ---- (g) the idle word is still measured every tick
// The line carries a word this page measures on its own clock; a fix that only
// repainted on a routing change would leave a guest reading as online forever.
// Two real position frames are delivered through the module that opens them, a
// minute of the receiver's clock apart, with no pairing touched: the second one
// carries no movement, so the still clock is what makes the guest idle, and the
// tick that follows has to write the word.
{
  const id = PEERS[5];
  const peer = state.peers.get(id);
  peer.keys = {};
  // The sealed body is the identity here: `positions.ts` is asked to open it and
  // this stub answers what the test put in.
  let body = null;
  globalThis.stanzePQ = {
    open: () =>
      JSON.stringify({ pt: Buffer.from(JSON.stringify(body), 'utf8').toString('base64') }),
    seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
  };
  const frameAt = (n) => {
    body = { k: 'pos', n, x: 400, y: 400, d: 0, a: 1, f: 0 };
    return client.positions.posOnMessage(peer, { s: 'sealed' });
  };
  const first = frameAt(1);
  check('a position frame opens', !!first, first);
  oneTick(ALL);
  const quiet = oneTick(ALL);
  check('a guest that has just arrived is not idle yet', quiet.writes === 0, quiet);
  // The still clock is `performance.now()` at the arrival, and `remoteIdle` reads
  // the caller's clock, so moving the page clock past `IDLE_AFTER` is the minute
  // of standing still. No frame arrives in that minute, which is what a guest
  // that stopped sending looks like.
  const later = performance.now() + client.positions.IDLE_AFTER + 1000;
  const real = performance.now;
  performance.now = () => later;
  let tick;
  try {
    tick = oneTick(ALL);
  } finally {
    performance.now = real;
  }
  const line = element('presence-near').textContent;
  check('a guest going idle on this page\u2019s clock reaches the line', line.includes('idle'), {
    writes: tick.writes,
    line: line.slice(0, 160),
  });
  oneTick(ALL);
}

// ---- (h) a still room does not queue layouts
// `stageLayoutSoon` coalesces within a tick, so counting the frames tells the
// same story from the other side: a still room asks for none.
{
  const quiet = oneTick(ALL);
  const again = oneTick(ALL);
  check('a still tick queues no frame', quiet.frames === again.frames, {
    before: quiet.frames,
    after: again.frames,
  });
}

// ---- (i) a still tick walks the line again, and writes nothing
//
// `route` paints the line on every tick, five times a second, and the line is
// built from scratch every time: it is what makes a guest going idle on this
// page's own clock turn up on the tick it happened, with no event to tell the
// page about it. What the tick does not do is write: the sentences it builds
// are the ones the nodes hold, so a still tick is a walk and no DOM.
//
// This block pins that shape, and it is what a "skip the build when nothing
// changed" cache has to beat: it counts the guests the line walked per tick
// (`presence.lineReads`, switched on below) and says it is the whole conversation
// on a tick that changed nothing. A cache that walks instead of building the
// line would fail here, and one that skipped a real change would fail (c).
{
  globalThis.e2eLineReads = true;
  const nearNode = element('presence-near');
  oneTick(ALL);
  const line = nearNode.textContent;
  check('the line names the conversation', line.startsWith('hearing:'), line.slice(0, 60));
  const before = client.presence2.lineReads();
  const still = oneTick(ALL);
  const walked = client.presence2.lineReads() - before;
  check('a still tick writes nothing at all', still.writes === 0, still);
  check('and the line is the one it was', nearNode.textContent === line);
  check(
    'and it walked the whole conversation to know that',
    walked === ALL.length,
    { walked, guests: ALL.length },
  );
  const renamed = state.peers.get(PEERS[0]);
  const name = renamed.name;
  renamed.name = 'patched name';
  const rebuilt = oneTick(ALL);
  renamed.name = name;
  check('a tick whose line changed writes it again', rebuilt.writes > 0, [rebuilt.writes, line]);
  oneTick(ALL);
  check('and the name put back is the old line again', nearNode.textContent === line);
  const moved = ALL.filter((id) => id !== PEERS[7]);
  const tick = oneTick(moved);
  check('a tick that drops a guest repaints', tick.writes > 0, tick);
  check(
    'and the line says the guest is no longer heard',
    !nearNode.textContent.includes('guest ' + PEERS[7].slice(-2)),
    nearNode.textContent.slice(0, 80),
  );
  oneTick(ALL);
  check(
    'the line is back to the whole room',
    nearNode.textContent.includes('guest ' + PEERS[7].slice(-2)),
    nearNode.textContent.slice(0, 80),
  );
  globalThis.e2eLineReads = false;
}

// The measured still tick, for the record.
{
  const tick = oneTick(ALL);
  console.log(
    'MEASURED  still tick: ' +
      tick.writes +
      ' DOM writes (' +
      tick.line +
      ' on the presence line, ' +
      tick.layout +
      ' from the layout), ' +
      tick.noops +
      ' of them the value already there, ' +
      tick.changed +
      ' pairing change',
  );
  // The same file on the base commit prints its own line: run it with
  // `TICK_SRC=<a checkout of the base>/client/src` and the two numbers are the
  // before and the after of the same room.
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
