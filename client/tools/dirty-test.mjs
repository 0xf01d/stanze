/* The dirty flag of the world canvas: a still room paints nothing.
 *
 * Issue 114: `roomworld.ts`'s `syncPeers` runs on every animation frame (a
 * slide is measured in frames, so a 5 Hz move would read as a hop) and used to
 * end in an unconditional `view.mark()`. `WorldView.tick` only draws when
 * `dirty`, and everything else sets that flag on a real change — a key, a
 * blur, a resize, a touch, an animation cell, the walker, the camera, a
 * conversation. So one unconditional mark turned the whole design off: every
 * room with a map repainted at 60 Hz while everybody stood still, blitting all
 * the tile canvases, rebuilding and sorting the avatar list, and running
 * `measureText` + `fillText` + a grayscale `ctx.filter` composite per avatar.
 *
 * What this test pins is the decision, not the drawing: `syncAvatars` is the
 * whole of `syncPeers`' bookkeeping with no canvas in it, and it answers
 * whether it changed an avatar. Everything it reads off an avatar is a thing
 * `WorldView.draw` reads, so "it answered false" is exactly "no pixel of the
 * map can have changed":
 *
 *   x, y       the drawn (interpolated) place, not the frame that fed it
 *   dir        the facing, the sprite row
 *   moving     the sprite column: the walk cycle or the idle cell
 *   sheet      the character image and its cells
 *   name       the tag over the head
 *   (id)       the key, and the tie break of the foot sort
 *   presence   added or removed, which is a list the sort walks
 *
 * The availability word, the idle mark, volume, mute and the raised hand are
 * tiles and rows of the stage, painted by `paintStatusFor` on a change of its
 * own, so none of them may ask `syncAvatars` for a repaint of the map. The word
 * itself is drawn on the canvas too, as the mark beside a name, but that is
 * `WorldView.paintStatus`, fed and compared on the world tick beside `marks`;
 * the frame path below is checked as "no mark", which is the point.
 *
 * The frames are driven through the real `posOnMessage`, so an avatar is moved
 * by the code that moves it on a page. The remote place is unfiltered and the
 * `near` set is empty throughout, which is what `posAt` draws exactly: a
 * smoothing check would need a clock, and this test has no page clock to trust.
 *
 *   node client/tools/dirty-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// DIRTY_SRC points the bundle at another copy of the sources, which is how this
// file is run against the code before a change and shown to fail on it.
const srcDir = process.env.DIRTY_SRC
  ? path.resolve(process.env.DIRTY_SRC)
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
//
// Only the browser globals a module-level read touches. `roomworld.ts` builds
// no node on import and `positions.ts` reads `window`, `document` and
// `localStorage`; nothing here draws, so nothing here needs a canvas.
const noop = () => {};
const fakeNode = () => ({
  style: { setProperty: noop, removeProperty: noop },
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
  dataset: {},
  children: [],
  hidden: false,
  textContent: '',
  appendChild: noop,
  append: noop,
  setAttribute: noop,
  getAttribute: () => null,
  addEventListener: noop,
  removeEventListener: noop,
  querySelector: () => null,
  querySelectorAll: () => [],
  getContext: () => null,
});

globalThis.window = globalThis;
globalThis.document = {
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
  createElement: fakeNode,
  createDocumentFragment: fakeNode,
  createTextNode: (text) => ({ textContent: String(text) }),
  dispatchEvent: () => true,
  documentElement: fakeNode(),
  body: fakeNode(),
  head: fakeNode(),
  currentScript: { src: 'http://dirtyproof/app.js?v=test' },
  visibilityState: 'visible',
  readyState: 'complete',
};
globalThis.localStorage = {
  getItem: () => null,
  setItem: noop,
  removeItem: noop,
  clear: noop,
  key: () => null,
  length: 0,
};
globalThis.location = {
  href: 'http://dirtyproof/',
  origin: 'http://dirtyproof',
  search: '',
  hash: '',
  pathname: '/',
  host: 'dirtyproof',
};
globalThis.CustomEvent = class CustomEvent {
  constructor(type) {
    this.type = type;
  }
};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));

// The sealed stub: the frame path is real but nothing is enciphered, so what a
// frame becomes is what the receiver's own code made of it.
let answer = null;
globalThis.stanzePQ = {
  open: () =>
    JSON.stringify({
      pt: Buffer.from(JSON.stringify(answer), 'utf8').toString('base64'),
    }),
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
};

// ---------------------------------------------------------------- the bundle

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dirtyproof-'));
const entry = path.join(dir, 'entry.ts');
const bundle = path.join(dir, 'dirty.mjs');

// The one counter this file keeps: how often the page asks the map module for
// the remote table. It is a build plugin and not a patch of the source, so the
// code bundled is the shipped code; `remotePoints` cannot be wrapped from
// outside, so this module is compiled with a counted door in front of it.
const counters = path.join(dir, 'counters.ts');
fs.writeFileSync(
  counters,
  'export const door: { points: number } = { points: 0 };\n' +
    'export function counted<T>(fn: () => T): T {\n  door.points++;\n  return fn();\n}\n',
  'utf8',
);

fs.writeFileSync(
  entry,
  [
    `export * as roomworld from ${JSON.stringify(src('room/roomworld.ts'))};`,
    `export * as positions from ${JSON.stringify(src('state/positions.ts'))};`,
    `export * as state from ${JSON.stringify(src('state/state.ts'))};`,
    `export * as counters from ${JSON.stringify(counters)};`,
  ].join('\n'),
  'utf8',
);

const HEAD = 'export function remotePoints(): ReadonlyMap<string, Point> {';
const countPoints = {
  name: 'count-remote-points',
  setup(build) {
    build.onLoad({ filter: /[/\\]state[/\\]positions\.ts$/ }, (args) => {
      let text = fs.readFileSync(args.path, 'utf8');
      if (!text.includes(HEAD)) throw new Error('remotePoints is not where this test counts it');
      text = text.replace(
        HEAD,
        HEAD +
          '\n  return counted(remotePointsOnce);\n}\nfunction remotePointsOnce(): ReadonlyMap<string, Point> {',
      );
      return {
        contents: `import { counted } from ${JSON.stringify(counters)};\n` + text,
        loader: 'ts',
        resolveDir: path.dirname(args.path),
      };
    });
  },
};

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'esm',
  logLevel: 'error',
  outfile: bundle,
  plugins: [countPoints],
});

const client = await import(bundle);
const { roomworld, positions, state: clientState } = client;
const state = clientState.state;
// pointCalls is the module's own count of how often a frame asked it for the
// remote table.
const pointCalls = () => client.counters.door.points;

process.on('exit', () => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A temp dir that will not go is the operating system's problem: the checks
    // have already run.
  }
});

check('syncAvatars is reachable without a browser', typeof roomworld.syncAvatars === 'function');

// ---------------------------------------------------------------- the fixture
//
// A sheet is any object with the two maps `drawAvatar` reads. Two of them, so a
// peer whose character changed is a different object and not just a different
// number.

const sheet = (tag) => ({
  image: { tag },
  cellW: 32,
  cellH: 32,
  columns: 4,
  idle: { down: 3, left: 3, right: 3, up: 3 },
  walk: { down: [0, 1, 2, 1], left: [0, 1, 2, 1], right: [0, 1, 2, 1], up: [0, 1, 2, 1] },
});
const SHEETS = [sheet('one'), sheet('two')];

const PEER = '222222222222';
const OTHER = '333333333333';
const SELF = '111111111111';

// peer builds the little of a peer object that the avatar list reads: the id,
// the name, and the flags the stage carries but the canvas does not. `keys` is
// what `posOnMessage` demands before it will open a frame; nothing is enciphered
// here, so any object will do.
const peer = (id, name = 'beta') => ({
  id,
  name,
  tile: null,
  camOn: true,
  hand: false,
  vol: 100,
  keys: { recvChat: new Uint8Array(32), sendChat: new Uint8Array(32) },
  pub: { id: 'peerkey-' + id },
});

// seed delivers one legal position frame for a peer and answers the peer object,
// so the frames under test come from the real receiver and not from a hand-set
// sample table.
function seed(id, over = {}) {
  const one = peer(id);
  state.peers.set(id, one);
  const body = { k: 'pos', x: 10, y: 20, d: 0, a: 1, f: 0, n: 0, ...over };
  answer = body;
  const got = positions.posOnMessage(one, { s: 'sealed' });
  if (!got) throw new Error('the fixture frame was refused: ' + JSON.stringify(body));
  return one;
}

// avatars is the drawn list of the fixture page: the same role
// `WorldView.avatars` plays, and the same map the avatar list is walked from.
let avatars = new Map();

// tick is one animation frame of `syncPeers`: the same arguments the page
// passes, and the answer is what the page would have marked on. `near` is the
// Set `syncPeers` hands it: the page's conversation set, not a list.
let clock = 1000;
function tick(near = new Set(), points = positions.remotePoints()) {
  clock += 16;
  return roomworld.syncAvatars(avatars, state.peers, near, SHEETS, clock, points);
}

// reset empties the receiver table and the avatar list, so a block starts from
// a page that has just joined.
function reset() {
  positions.posReset();
  state.peers.clear();
  avatars = new Map();
}

state.self = SELF;
state.room = 'dirtyproof';
state.name = 'alpha';
state.status = 0;

// ---- (a) the same room twice: the second frame marks nothing
//
// This is the whole of the issue. A guest standing still sends its heartbeat
// once a second and the receiver draws it every animation frame; the frames in
// between must not ask for a repaint.
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  check('the first frame of a peer adds an avatar and marks', tick() === true);
  check('the avatar is in the drawn list', avatars.has(PEER) === true);
  check('the second pass over the same state marks nothing', tick() === false);
  let marks = 0;
  for (let i = 0; i < 60; i++) if (tick()) marks++;
  check('a second of a still room is zero marks', marks === 0, { marks });
}

// ---- (b) a peer that moved marks, and only while it is somewhere new
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  tick();
  seed(PEER, { x: 108, y: 120, n: 1 });
  check('a step to a new place marks', tick() === true);
  check('the avatar is drawn at the place the frame named', avatars.get(PEER).x === 108, {
    x: avatars.get(PEER).x,
  });
  check('the frame after the step marks nothing again', tick() === false);
  // A heartbeat at the same place is not a step, and it is the frame the receiver
  // reads as a stop: the sprite goes from the walk cycle to the idle cell, which
  // is one repaint and then nothing while the heartbeats keep landing.
  seed(PEER, { x: 108, y: 120, n: 2 });
  check('a heartbeat after a step marks the stop', tick() === true, {
    moving: avatars.get(PEER).moving,
  });
  check('the stop marks once', tick() === false);
  seed(PEER, { x: 108, y: 120, n: 3 });
  check('a heartbeat at the same place marks nothing', tick() === false);
}

// ---- (c) a name that changed marks, and a name that did not does not
{
  reset();
  const one = seed(PEER, { x: 100, y: 120 });
  tick();
  one.name = 'gamma';
  check('a renamed peer marks', tick() === true);
  check('the avatar carries the new name', avatars.get(PEER).name === 'gamma');
  check('the renamed peer marks once', tick() === false);
  // The tag is `peerName`, so a name cleared back to nothing is the short id and
  // is a new tag, not the old name kept.
  one.name = '';
  check('a name cleared to nothing marks', tick() === true);
  check(
    'a cleared name is drawn as the short id',
    avatars.get(PEER).name === PEER.slice(0, 6),
    avatars.get(PEER).name,
  );
  check('a cleared name marks once', tick() === false);
}

// ---- (d) a peer added or removed marks, once
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  tick();
  // A second guest walks in.
  seed(OTHER, { x: 40, y: 40 });
  check('a new peer marks', tick() === true);
  check('both avatars are drawn', avatars.size === 2, avatars.size);
  check('the second pass over two peers marks nothing', tick() === false);
  // ... and walks out: the pair is gone from the peer map and the frames with it.
  state.peers.delete(OTHER);
  check('a peer that left marks', tick() === true);
  check('the avatar of the peer that left is swept', avatars.has(OTHER) === false);
  check('the sweep marks once', tick() === false);
  // The own avatar is never swept: a room where the walker is the only one in
  // the list is a room that must still draw it.
  avatars.set('self', {
    id: 'self',
    name: 'you',
    x: 1,
    y: 2,
    dir: 0,
    moving: false,
    sheet: SHEETS[0],
    local: true,
  });
  check('the own avatar alone marks nothing', tick() === false);
  check('the own avatar is kept', avatars.has('self') === true);
}

// ---- (e) a status word is a tile, not a pixel of the map
{
  reset();
  const one = seed(PEER, { x: 100, y: 120 });
  tick();
  // A busy frame is the same place with a different status byte. It is painted
  // on the tile and the row by `paintStatusFor`, which remembers the last word
  // per tile; the map does not change, so it may not repaint.
  seed(PEER, { x: 100, y: 120, f: 0x01, n: 1 });
  check('a busy frame from a still guest marks nothing', tick() === false);
  check('the receiver did read the word', positions.remoteStatus(PEER) === 'busy', {
    word: positions.remoteStatus(PEER),
  });
  seed(PEER, { x: 100, y: 120, f: 0x02, n: 2 });
  check('a change of word marks nothing', tick() === false);
  check('the new word is read', positions.remoteStatus(PEER) === 'away');
  seed(PEER, { x: 100, y: 120, f: 0, n: 3 });
  check('a word cleared marks nothing', tick() === false);
  // The same for the flags the stage carries and the canvas does not draw.
  one.hand = true;
  one.vol = 40;
  one.camOn = false;
  one.mic = false;
  check('a hand, a volume and a muted camera mark nothing', tick() === false);
}

// ---- the idle mark is this page's clock, and it is not a pixel of the map
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  tick();
  const idleAt = performance.now() + positions.IDLE_AFTER + 1;
  check(
    'a guest reads idle once the still clock passes',
    positions.remoteIdle(PEER, idleAt) === true,
  );
  check('the idle mark alone asks for no repaint', tick() === false);
}

// ---- the facing, the walk and the character are drawn, so each one marks
{
  reset();
  seed(PEER, { x: 100, y: 120, d: 0, a: 1 });
  tick();
  seed(PEER, { x: 100, y: 120, d: 2, a: 1, n: 1 });
  check('a new facing marks', tick() === true);
  check('the avatar turned', avatars.get(PEER).dir === 2);
  check('the turn marks once', tick() === false);
  // A step is a walk on the sprite: the column comes from the walk cycle.
  seed(PEER, { x: 104, y: 120, d: 2, a: 1, n: 2 });
  check('a walk marks', tick() === true);
  check('the avatar reads as walking', avatars.get(PEER).moving === true);
  seed(PEER, { x: 104, y: 120, d: 2, a: 1, n: 3 });
  check('a stop is not a step but it is a change of the sprite', tick() === true, {
    moving: avatars.get(PEER).moving,
  });
  check('the stop marks once', tick() === false);
  // A sheet the sender chose is a different character on the map.
  seed(PEER, { x: 104, y: 120, d: 2, a: 0, n: 4 });
  check('a new character marks', tick() === true);
  check('the avatar wears the new sheet', avatars.get(PEER).sheet === SHEETS[0]);
}

// ---- a peer with no frame yet is not drawn, and a frame that lands marks
{
  reset();
  state.peers.set(PEER, peer(PEER));
  check('a peer with no frame draws nothing and marks nothing', tick() === false);
  check('no avatar was made for it', avatars.has(PEER) === false);
  seed(PEER, { x: 10, y: 20 });
  check('the first frame of that peer marks', tick() === true);
}

// ---- a figure of the map's script is not a peer and is never swept
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  avatars.set('npc:guide', {
    id: 'npc:guide',
    name: 'the guide',
    x: 60,
    y: 60,
    dir: 0,
    moving: false,
    sheet: SHEETS[0],
  });
  tick();
  check('a figure is kept through the peer sweep', avatars.has('npc:guide') === true);
  check('a figure and a still peer mark nothing', tick() === false);
}

// ---- remotePoints is one map, mutated in place
//
// The paired finding of the same issue: `remotePoints()` ran on every animation
// frame and built a fresh Map plus one object per remote, about 660 objects a
// second at ten peers. It is one map now, and every caller only iterates it
// before calling again.
//
// ... and a frame walks it once. The world tick used to copy the remotes a
// second time for the pair rule; it now slices the table the frame just built
// because the frame runs first in the same animation frame. The page's whole
// per-frame path is `syncPeers` then the tick's copy, and it asks the module for
// the table once.
{
  reset();
  seed(PEER, { x: 10, y: 20 });
  seed(OTHER, { x: 30, y: 40 });
  const first = positions.remotePoints();
  const second = positions.remotePoints();
  check('remotePoints answers the same map every call', first === second);
  const at = second.get(PEER);
  check('the place is the frame that arrived', at.x === 10 && at.y === 20, at);
  check('the second call kept the same point object', positions.remotePoints().get(PEER) === at);
  seed(PEER, { x: 11, y: 20, n: 1 });
  const third = positions.remotePoints();
  check('the same map is refilled after a frame', third === first);
  check('the point is updated in place', third.get(PEER) === at && at.x === 11, at);
  check(
    'a peer that left its frames leaves the map',
    (positions.posForget(OTHER), positions.remotePoints().has(OTHER) === false),
  );
}

// ---- the conversation set is a Set, and a list still reads the same
//
// `syncAvatars` tested membership with `Array.includes` once per peer per frame:
// a scan of the conversation for every guest, every frame, so its cost grew with
// the square of the room. It takes the Set the page holds now. A list is still
// accepted by the same function, so the two shapes must draw one avatar list.
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  const withSet = tick(new Set([PEER]));
  const drawn = avatars.get(PEER);
  reset();
  seed(PEER, { x: 100, y: 120 });
  const withList = tick([PEER]);
  check('a first frame marks either way, Set or list', withSet === true && withList === true);
  check(
    'a Set and a list name the same drawn place',
    drawn.x === avatars.get(PEER).x && drawn.y === avatars.get(PEER).y,
    { set: drawn, list: avatars.get(PEER) },
  );
  check('a still frame marks nothing with a Set', tick(new Set([PEER])) === false);
  // ... and a guest that leaves the conversation in a Set is where its last
  // frame put it, the same as with a list.
  seed(PEER, { x: 108, y: 120, n: 1 });
  tick(new Set([PEER]));
  const near = avatars.get(PEER).x;
  seed(PEER, { x: 116, y: 120, n: 2 });
  check('a walk marks', tick(new Set()) === true);
  check(
    'a guest out of the conversation is drawn where its frame put it',
    avatars.get(PEER).x === 116,
    {
      before: near,
      after: avatars.get(PEER).x,
    },
  );
}

// ---- one frame of the page walks the remote table once
//
// `syncPeers` builds `herePoints` (one `remotePoints`) and slices it into the
// world tick's copy, so the page's frame asks the module for the remotes once,
// where the tick used to walk them again. The count is against the real module,
// counted by the build plugin above, for every frame of this file.
{
  reset();
  seed(PEER, { x: 10, y: 20 });
  seed(OTHER, { x: 30, y: 40 });
  const before = pointCalls();
  tick(new Set([PEER]));
  check(
    'a frame walks the remote table once (was ' + (pointCalls() - before) + ')',
    pointCalls() - before === 1,
    {
      calls: pointCalls() - before,
    },
  );
}

// ---- the map carries what the tick and the hook read, after a sweep
{
  reset();
  seed(PEER, { x: 10, y: 20 });
  const points = positions.remotePoints();
  check(
    'the points map is the interface the tick iterates',
    typeof points.values === 'function' && points.size === 1,
  );
  check('a place is two numbers', points.get(PEER).x === 10 && points.get(PEER).y === 20);
}

// ---- a move between maps of one room keeps every peer's stream
//
// `worldLeave(true)` is a part move: the map under the guest changes and the room
// does not. It used to forget the pair's sequence rows with the places, so the
// next frame every peer sent failed `posFresh`: the guest walked through a door
// and the room went empty until each stream restarted, and a guest that walked
// back was missing for as long.
{
  reset();
  seed(PEER, { x: 100, y: 120 });
  tick(new Set());
  check('the guest is drawn before the move', avatars.has(PEER));
  const before = positions.posSeqCounts();
  check('the pair has a sequence row', before.in >= 1, before);
  // The move itself: the page tears the map down and puts the next one in, and
  // the places of the old map mean nothing on the new one.
  roomworld.worldLeave(true);
  check('the old map places are forgotten', positions.posSeqCounts().places === 0, positions.posSeqCounts());
  check('and the stream is kept', positions.posSeqCounts().in === before.in, positions.posSeqCounts());
  answer = { k: 'pos', x: 100, y: 120, d: 0, a: 1, f: 0, n: 1 };
  check(
    'the next frame after the move opens',
    positions.posOnMessage(state.peers.get(PEER), { s: 'sealed' }) !== null,
  );
  answer = { k: 'pos', x: 100, y: 120, d: 0, a: 1, f: 0, n: 1 };
  check(
    'and the one already seen is still a replay',
    positions.posOnMessage(state.peers.get(PEER), { s: 'sealed' }) === null,
  );
  // Leaving the room for good does give the rows back.
  roomworld.worldLeave(false);
  check('leaving the room gives the rows back', positions.posSeqCounts().in === 0, positions.posSeqCounts());
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
