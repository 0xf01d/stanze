/* A door between parts of one room, and the character a door must not re-roll:
 * issues 159 and 161, checked without a browser.
 *
 * The acceptance list of both issues is mostly decisions, so the decisions are
 * pure functions in `client/src/worky/part.ts` and this file drives them directly. It
 * also runs the real code each decision feeds, because a decision that is right
 * and not called is not a fix:
 *
 *   1. `doorTarget` reads a door's exitUrl: `part:<map>#<start>` and the
 *      WorkAdventure spelling of a map (`conference.tmj#from-office`) both name a
 *      part of this room, a page or a world link names no door this page walks,
 *      and anything else is a note and no move. It is the shipping function the
 *      page's own door runs;
 *   2. `partStep` refuses the part the guest already stands on, and `partName`
 *      refuses every name that could leave `/world/maps/`;
 *   3. `samePlace` / `acrossWord` are the whole of "what does a guest on part A
 *      draw for a guest on part B": nothing, never a stale place, and the row
 *      says which part. The receiver side is driven through the shipping
 *      `posOnMessage`, so the part is what the real parser made of the real field;
 *   4. `shouldRollAvatar` is the one rule about the character, and it is checked
 *      against the shipping `rollAvatar`/`avatarIndex`/`prefs.has` triple with a
 *      real storage, so the rule is pinned on the code that writes the sheet;
 *   5. the shipped maps are read off disk: `office.tmj` and `conference.tmj` are
 *      two maps of one building and each already carries a door to the other,
 *      which is the case the issue names.
 *
 *   node client/tools/part-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const repoDir = path.resolve(clientDir, '..');
// PART_SRC points the bundle at another copy of the sources, which is how this
// file is run against the tree before the change and shown to fail on it. The
// shipped maps are always this tree's: they did not change.
const srcDir = process.env.PART_SRC ? path.resolve(process.env.PART_SRC) : path.join(clientDir, 'src');
const srcFile = (name) => path.join(srcDir, name);
// Print the source path, so a transcript shows which tree ran.
console.log('TREE ' + srcDir + ' (' + (process.env.PART_SRC ? 'PART_SRC' : 'default') + ')');
const ESBUILD = path.join(clientDir, 'node_modules/.bin/esbuild');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails++;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// ---------------------------------------------------------------- the page
// Only the globals a module-level read touches. `roomworld.ts` builds no node on
// import; `positions.ts` reads `window`, `document` and `localStorage`; nothing
// here draws, so nothing here needs a canvas.
const noop = () => {};
const fakeNode = () => ({
  style: {},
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
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = noop;
globalThis.matchMedia = () => ({ matches: false, addEventListener: noop, addListener: noop });
globalThis.fetch = () => Promise.reject(new Error('no network in this test'));

const bundleOf = (entry, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'partproof-'));
  const out = path.join(dir, name);
  execFileSync(
    ESBUILD,
    [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + out],
    {
      stdio: 'inherit',
    },
  );
  return { dir, out };
};

// One bundle for every module this test drives. It has to be one: `mapstate.ts`
// holds the `WA.state` tables in module state, and two bundles of it would be two
// tables, so a test of "the table survives a move" would be a test of nothing.
const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partproof-'));
const sharedEntry = path.join(sharedDir, 'entry.ts');
const sharedOut = path.join(sharedDir, 'shared.mjs');
fs.writeFileSync(
  sharedEntry,
  [
    `export * as part from ${JSON.stringify(srcFile('worky/part.ts'))};`,
    `export * as roomworld from ${JSON.stringify(srcFile('room/roomworld.ts'))};`,
    `export * as positions from ${JSON.stringify(srcFile('state/positions.ts'))};`,
    `export * as mapstate from ${JSON.stringify(srcFile('worky/mapstate.ts'))};`,
    `export * as prefs from ${JSON.stringify(srcFile('state/prefs.ts'))};`,
    `export * as world from ${JSON.stringify(srcFile('room/world.ts'))};`,
    `export * as state from ${JSON.stringify(srcFile('state/state.ts'))};`,
  ].join('\n'),
  'utf8',
);
execFileSync(
  ESBUILD,
  [sharedEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + sharedOut],
  { stdio: 'inherit' },
);
const shared = { dir: sharedDir, out: sharedOut };
const sharedMod = await import('file://' + shared.out);
const part = sharedMod.part;
const { roomworld, positions, mapstate, prefs, world } = sharedMod;
// The state object the page shares, not the module namespace that names it.
const state = sharedMod.state.state;
const mapStateStats = mapstate.mapStateStats;

// ---------------------------------------------------------------- 1. a door
const partDoor = part.doorTarget('part:conference');
check(
  'a part door is classified as a part',
  partDoor.kind === 'part' && partDoor.part === 'conference',
  partDoor,
);
check('a part door keeps the guest in the room', partDoor.kind !== 'room');
check(
  'a part door with a start zone carries it',
  part.doorTarget('part:conference#from-office').start === 'from-office',
);
check('a part door with no start zone lands on the map spawn', partDoor.start === '');

// The WorkAdventure spelling of a map beside this one names a **part of this
// room**, not a room: same socket, same pairs, same call, and only the map under
// the guest changes. The fragment is the start area the guest lands on.
//
// It used to name a ROOM (the file's stem), so a door onto
// `conference.tmj#from-office` — the form every ported map carries — joined the
// room "conference" and carried the guest into a different call. A room is a
// conversation; a map is a place inside it.
for (const [exit, mapName] of [
  ['conference.tmj#from-office', 'conference'],
  ['office.tmj#from-conference', 'office'],
  ['/world/maps/conference.tmj#from-office', 'conference'],
  ['https://stanze.test/world/maps/conference.tmj', 'conference'],
]) {
  const got = part.doorTarget(exit);
  check(
    'the map spelling ' + exit + ' is a part named ' + mapName,
    got.kind === 'part' && got.part === mapName,
    got,
  );
}

// A page link is the one spelling that names a room.
for (const [exit, room] of [
  ['https://stanze.test/#r=conference', 'conference'],
  ['/#r=lounge', 'lounge'],
]) {
  const got = part.doorTarget(exit);
  check('the page link ' + exit + ' names the room ' + room, got.kind === 'room' && got.room === room, got);
}
check(
  'and a map door carries its start area, so the guest lands in the doorway',
  part.doorTarget('conference.tmj#from-office').start === 'from-office',
);
check(
  'a map door with no fragment lands on the room map own spawn',
  part.doorTarget('/world/maps/conference.tmj').start === '',
);
for (const exit of ['/_/global/x.wam', '/rooms', 'https://other.test/world/', '#/x']) {
  const got = part.doorTarget(exit);
  check('the link ' + exit + ' is no door this page walks', got.kind === 'none', got);
}

// A door naming a part that is not a part is a note and no move, and every one of
// these is a name that would leave `/world/maps/` or a link in a field that is not
// one.
for (const exit of [
  'part:',
  'part:../etc/passwd',
  'part:Office',
  'part:office/../secret',
  'part:office.tmj',
  'part:office#Not A Zone',
  'part:office#from-office/../',
  'part:https://evil.test/office',
  'part:office?x=1',
  'part:a/b',
  'part:.',
  'part:_office',
  'javascript:alert(1)',
  'conference.tmj#Not A Zone',
  'conference.tmj#from-office/../',
  'data:text/html,x',
]) {
  const got = part.doorTarget(exit);
  check('the door ' + exit + ' names no part and no room', got.kind === 'none' && !!got.why, got);
}

check('a door naming nothing is a note', part.doorTarget('').kind === 'none');
check('a door whose value is not a string is a note', part.doorTarget(null).kind === 'none');

// ------------------------------------------------------- 2. the part itself
check(
  'a part name is its own map file',
  part.partMapPath('conference') === '/world/maps/conference.tmj',
);
check('a part that is not a part names no file', part.partMapPath('../../x') === '');
check('a part name never climbs', part.partName('a/b') === '' && part.partName('a\\b') === '');
check('a map file answers to its stem', part.mapStem('/world/maps/office.tmj') === 'office');
check('a bare stem answers to itself', part.mapStem('office') === 'office');
check(
  'the room map and the part are one name',
  part.mapStem('office.tmj') === part.mapStem('/world/maps/office.tmj'),
);

// A door naming the part the guest already stands on moves nobody: it is one map.
const same = part.partStep('office', 'office');
check('a door onto the part already stood on does not move', same.move === false, same);
check('and it says why', /already/.test(same.why), same.why);
check('a door onto another part moves', part.partStep('conference', 'office').move === true);
check(
  'a door onto a name that is not a part does not move',
  part.partStep('../x', 'office').move === false,
);
check(
  'the same map by its file name is the same part',
  part.partStep('office', '/world/maps/office.tmj').move === false,
);
// The way back out of the door the guest just came through is shut, and only while
// it still stands in it: a landing area inside another door is the ping-pong the
// cool window alone can not stop.
const back = part.partStep('office', 'conference', 'office');
check('a door back into the part just came from does not move', back.move === false, back);
check('and it says why', /just came from/.test(back.why), back.why);
check(
  'with no landing part remembered the way back is open',
  part.partStep('office', 'conference').move === true,
);
check(
  'and a third part is never the way back',
  part.partStep('hall', 'conference', 'office').move === true,
);

// ------------------------------------------------------- 3. another part's guest
// What a guest on part A draws for a guest now on part B: nothing, and the row
// says the part. `samePlace` is decided here and drawn from in `roomworld.ts`, so
// there is one place this rule can be wrong.
const BASE = 'office'; // the map this call joined on
check('a peer on this map is drawn', part.samePlace('office', 'office', BASE) === true);
check(
  'a peer on another part is not drawn',
  part.samePlace('office', 'conference', BASE) === false,
);
check('a peer that sent no part is on the base map', part.samePlace('office', '', BASE) === true);
check(
  'a peer that sent no part is not on another part',
  part.samePlace('conference', '', BASE) === false,
);
check(
  'a peer whose frame named junk matches nothing',
  part.samePlace('office', null, BASE) === false,
);
check(
  'a guest on the base map of its room draws its peers',
  part.samePlace('office', '', 'office') === true,
);
check(
  'two pages that arrived by different words agree',
  part.samePlace('office.tmj', 'office', BASE) === true,
);

check('a frame with no part field is a base-map frame', part.posPartOf(undefined) === '');
check('a frame with an empty part is a base-map frame', part.posPartOf('') === '');
check('a frame naming a part is understood', part.posPartOf('conference') === 'conference');
check('a frame naming junk is refused', part.posPartOf('../../x') === null);
check('a frame naming a non-string part is refused', part.posPartOf(7) === null);

// The map a guest is on is named in every place the page says where somebody
// is: the user list's `in <map>` group and the rail row are the two. The word is
// the map's stem, and it works for a guest on another part of this room, for a
// guest that named no part from a page that is on a part, and for a guest whose
// frame named a map this page can not read. The `place` is the map this call
// joined on, which is what a frame with no part field stands on.
const PLACE = { here: BASE };
check(
  'the user list names the map of a guest on another map',
  part.acrossWord('office', 'conference', PLACE) === 'in conference',
);
check(
  'the list says nothing about a guest on this map',
  part.acrossWord('office', 'office', PLACE) === '',
);
check(
  'a guest with no frame on this map is not named',
  part.acrossWord('conference', '', PLACE) === 'in office' &&
    part.samePlace('office', part.posPartOf(''), BASE) === true,
);
check(
  'a guest on the room own map is named from a page on a part',
  part.acrossWord('conference', '', PLACE) === 'in office',
);
// A null is a peer with no frame this page can read: one that has not sent its
// first yet, or one whose frame named a map this tree does not know. The list says
// nothing about it, because a guest that has just joined is not a guest on another
// map: the row would otherwise read `in office` for every naive joiner and for
// every guest held at the door. That is the answer this rule had before the list
// existed, and it is the one the map drawing already gives (see `samePlace`).
check(
  'a guest whose frame this page can not read is not named at all',
  part.acrossWord('office', null, PLACE) === '',
  part.acrossWord('office', null, PLACE),
);
check(
  'and a page with no map of its own names nobody it can not read',
  part.acrossWord('', null, PLACE) === '',
  part.acrossWord('', null, PLACE),
);
check(
  'a peer on another part gets the same word on the row and in the list',
  part.acrossWord('office', 'conference', PLACE) ===
    part.acrossWord('office', 'conference', { here: 'office' }),
);

// The stale place: a peer that was at (900, 700) on the office and is now on the
// conference has no place on this page at all. `samePlace` false is what makes the
// avatar be removed, so the assertion is that nothing draws it.
check(
  'a moved peer is drawn nowhere, not at a stale place',
  part.samePlace('office', part.posPartOf('conference'), BASE) === false,
);

// ------------------------------------------------------- 4. the character
// The rule as a function.
check('a first join with no stored choice rolls', part.shouldRollAvatar(false, true) === true);
check('a join with a stored choice does not roll', part.shouldRollAvatar(true, true) === false);
check('a door (not a join) never rolls', part.shouldRollAvatar(false, false) === false);
check('a door never rolls over a stored choice', part.shouldRollAvatar(true, false) === false);

// The rule against the shipping triple: `prefs.has` is the presence read,
// `rollAvatar` the one write, `avatarIndex` the one read every frame uses.
const { avatarIndex, rollAvatar } = world;

localStorage.clear();
check('a browser that never picked has no stored sheet', prefs.has('avatar') === false);
check('and reads as the first sheet', avatarIndex() === 0);
check('so its first join rolls', part.shouldRollAvatar(prefs.has('avatar'), true) === true);

const rolled = rollAvatar();
check(
  'the roll stores the sheet it picked',
  prefs.has('avatar') === true && avatarIndex() === rolled,
  {
    rolled,
    read: avatarIndex(),
  },
);
check(
  'a stored choice is never rolled over again',
  part.shouldRollAvatar(prefs.has('avatar'), true) === false,
);
check(
  'a door over a stored choice does not roll',
  part.shouldRollAvatar(prefs.has('avatar'), false) === false,
);

// A guest who picked sheet 0 by hand is a guest who picked, and the stored 0 is the
// proof: the read is a presence test, which is the whole point of `has`.
prefs.store('avatar', '0');
check('a stored sheet 0 counts as a choice', prefs.has('avatar') === true);
check(
  'so the join is not rolled over it',
  part.shouldRollAvatar(prefs.has('avatar'), true) === false,
);
check('and the sheet is still 0', avatarIndex() === 0);

// ------------------------------------------------------- 5. the receiver side
// The part is parsed by the shipping `posOnMessage`, so the field is bounded where
// every other field of that frame is bounded, and `remotePart` is what the drawing
// reads. The sealed layer is not what is under test, so it is stubbed to the
// plaintext the real code would have decrypted.
let answer = null;
globalThis.stanzePQ = {
  open: () =>
    JSON.stringify({ pt: Buffer.from(JSON.stringify(answer), 'utf8').toString('base64') }),
  seal: () => JSON.stringify({ b: 'c2VhbGVk' }),
};
const peer = (id) => ({
  id,
  name: 'beta',
  keys: { recvChat: new Uint8Array(32), sendChat: new Uint8Array(32) },
  pub: { id: 'peerkey-' + id },
});
const A = '222222222222';
const B = '333333333333';
positions.posReset();
{
  const one = peer(A);
  answer = { k: 'pos', x: 900, y: 700, d: 0, a: 1, f: 0, n: 0, p: 'conference' };
  check('a frame that names a part is accepted', !!positions.posOnMessage(one, { s: 'sealed' }));
  check('the receiver keeps the part it named', positions.remotePart(A) === 'conference');

  answer = { k: 'pos', x: 10, y: 20, d: 0, a: 1, f: 0, n: 1 };
  check('a frame with no part is accepted', !!positions.posOnMessage(peer(B), { s: 'sealed' }));
  check('and reads as the base map', positions.remotePart(B) === '');

  answer = { k: 'pos', x: 10, y: 20, d: 0, a: 1, f: 0, n: 2, p: '../../x' };
  check(
    'a frame naming junk is still a legal frame',
    !!positions.posOnMessage(peer(A), { s: 'sealed' }),
  );
  check('but the part it named is refused', positions.remotePart(A) === null);
  check(
    'and a null part is drawn nowhere',
    part.samePlace('office', positions.remotePart(A), BASE) === false,
  );

  // The frame a page of this tree sends when it stands on its room's own map is
  // the frame it always sent: no field, no byte.
  const plain = positions.posFrame(10, 20, 0, 1, 0, '');
  check('a base-map frame carries no part field at all', !('p' in plain), plain);
  const moved = positions.posFrame(10, 20, 0, 1, 0, 'conference');
  check('a part frame carries the part', moved.p === 'conference', moved);
  check(
    'a part longer than the bound is cut',
    positions.posFrame(1, 2, 0, 0, 0, 'a'.repeat(200)).p.length === part.PART_MAX,
  );
}

// ------------------------------------------------------- 6. the shipped maps
// The example the issue names: the office and the conference room are one building
// and two maps, and each already carries a door to the other. Read off disk, so the
// day one of them loses its door this test says so.
const readMap = (name) =>
  JSON.parse(fs.readFileSync(path.join(repoDir, 'static/world/maps', name + '.tmj'), 'utf8'));
const doorsOf = (doc) => {
  const out = [];
  const walk = (layers) => {
    for (const layer of layers || []) {
      if (Array.isArray(layer.layers)) walk(layer.layers);
      for (const one of layer.objects || []) {
        const props = (one.properties || []).reduce(
          (all, p) => ({ ...all, [p.name]: p.value }),
          {},
        );
        if (typeof props.exitUrl === 'string') out.push({ id: one.name, exit: props.exitUrl });
      }
    }
  };
  walk(doc.layers);
  return out;
};

const office = readMap('office');
const conference = readMap('conference');
const officeDoors = doorsOf(office);
const conferenceDoors = doorsOf(conference);
check('the office carries a door', officeDoors.length > 0, officeDoors);
check('the conference room carries a door', conferenceDoors.length > 0, conferenceDoors);
check(
  'the office door stays in this room: it names a map, not a room',
  officeDoors.every((one) => part.doorTarget(one.exit).kind === 'part'),
  officeDoors,
);
check(
  'and the conference door does too',
  conferenceDoors.every((one) => part.doorTarget(one.exit).kind === 'part'),
  conferenceDoors,
);
{
  const officeTo = part.doorTarget(officeDoors[0].exit);
  const back = part.doorTarget(conferenceDoors[0].exit);
  check(
    'the office door swaps the map to conference and says where to land',
    officeTo.kind === 'part' && officeTo.part === 'conference' && officeTo.start === 'from-office',
    officeTo,
  );
  check(
    'and the conference door swaps it back to office at from-conference',
    back.kind === 'part' && back.part === 'office' && back.start === 'from-conference',
    back,
  );
}
// The two maps are different sizes, which is the whole reason a place from one is
// nothing on the other: a guest at the office's far corner is outside the
// conference room entirely.
check(
  'the two parts are different maps and a place does not carry across',
  office.width !== conference.width || office.height !== conference.height,
  { office: [office.width, office.height], conference: [conference.width, conference.height] },
);

// ------------------------------------------------- 6b. WA.state across a move
// The one line of the old teardown that is actively wrong for a door: `worldLeave`
// called `stReset`, which wipes every `WA.state` value. A move keeps the table and
// a room that is really left still clears it, and both halves are driven through
// the shipping `stSet`/`stKeys`/`worldLeave`.
{
  state.self = '111111111111';
  state.room = 'partsroom';
  check('the table starts empty', mapstate.stKeys() === 0);
  check('a script wrote a shared value', mapstate.stSet('count', 3) === true, mapStateStats);
  check('and the table holds it', mapstate.stKeys() === 1, mapstate.stKeys());
  check('and reads it back', mapstate.stRead('count') === 3);

  // A move between parts: the table is the room's and is kept.
  roomworld.worldLeave(true);
  check('a move between parts keeps WA.state', mapstate.stKeys() === 1, mapstate.stKeys());
  check(
    'and the value is the one that was written',
    mapstate.stRead('count') === 3,
    mapstate.stRead('count'),
  );

  // Leaving the room: the table goes, exactly as #127 §5 says.
  roomworld.worldLeave();
  check('leaving the room clears WA.state', mapstate.stKeys() === 0, mapstate.stKeys());
  check('and the value is gone with it', mapstate.stRead('count') === undefined);
}

// ------------------------------------------------------- 7. the loader, driven
// A part is a map of the same room, and the loader is what turns that sentence
// into geometry. `loadWorld` is run against the shipped maps: the room `office`
// with no part is the office, the same room with part `conference` is the
// conference map, and the room id it answers stays the room's — which is what
// every table keyed by a room reads.
{
  // A canvas is where the loader paints its layers, and this test draws nothing:
  // the context is a set of no-ops.
  const CTX = new Proxy(
    { imageSmoothingEnabled: false, globalAlpha: 1, fillStyle: '' },
    {
      get: (target, key) => (key in target ? target[key] : () => undefined),
      set: (target, key, value) => {
        target[key] = value;
        return true;
      },
    },
  );
  globalThis.document.createElement = (tag) => {
    if (tag !== 'canvas') return fakeNode();
    const one = fakeNode();
    one.width = 0;
    one.height = 0;
    one.getContext = () => CTX;
    return one;
  };
  // The stub answers the file on disk under `/world/`, so the bytes loaded are the
  // shipped ones and never a fixture invented here. A tileset is an image and this
  // test draws nothing, so it "loads" on the next turn of the loop.
  const seen = [];
  globalThis.fetch = async (url) => {
    const rel = String(url).replace(/^\/+/, '');
    seen.push(rel);
    const file = path.join(repoDir, 'static', rel);
    if (!fs.existsSync(file)) return { ok: false, status: 404, json: async () => null };
    return { ok: true, status: 200, json: async () => JSON.parse(fs.readFileSync(file, 'utf8')) };
  };
  globalThis.Image = class {
    constructor() {
      this.width = 32;
      this.height = 32;
    }
    set src(value) {
      this._src = value;
      setTimeout(() => this.onload && this.onload(), 0);
    }
    get src() {
      return this._src;
    }
  };

  const map = await import(
    'file://' + bundleOf(path.join(clientDir, 'src/room/map.ts'), 'map.mjs').out
  );
  const plainWorld = await map.loadWorld('office');
  check(
    'a room with no part is its own map',
    map.partStemOf(plainWorld.map) === 'office',
    plainWorld.map,
  );
  check('and the room id is still the room', plainWorld.room === 'office', plainWorld.room);
  check('the map names itself by its mapName', plainWorld.name === 'Office', plainWorld.name);

  seen.length = 0;
  const other = await map.loadWorld('office', undefined, 'conference');
  check(
    'a part of that room is the map it names',
    map.partStemOf(other.map) === 'conference',
    other.map,
  );
  check(
    'and it was the file the part named, not a probe',
    seen.includes('world/maps/conference.tmj'),
    seen.slice(0, 4),
  );
  check('and the room id is still the room', other.room === 'office', other.room);
  check('and the part names itself by its own mapName', other.name === 'Conference', other.name);
  check(
    'two parts of one room are different geometry',
    other.widthPx !== plainWorld.widthPx || other.heightPx !== plainWorld.heightPx,
    {
      office: [plainWorld.widthPx, plainWorld.heightPx],
      conference: [other.widthPx, other.heightPx],
    },
  );
  check(
    'a place on one part is not a place on the other',
    part.samePlace(map.partStemOf(plainWorld.map), map.partStemOf(other.map), 'office') === false,
  );
  check('a part door lands on the zone it named', other.startPoint('from-office') !== null);
  // The conference map's own start area is where a part door lands a guest, and it
  // is a real place inside the map: the acceptance is "lands on that part's start
  // area", so the check is the point and not the zone's existence.
  {
    const at = other.startPoint('from-office');
    const zone = other.zones.find((one) => one.id === 'from-office');
    const inside =
      !!zone &&
      zone.rects.some((r) => at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h);
    check('and that place is inside the start zone', inside, { at, zone: zone && zone.rects });
  }

  // The fixture pair: two small maps of one room, each with a part door back to
  // the other and a start area named for the door that lands on it. This is the
  // shape of the feature end to end, on maps small enough to read.
  const a = await map.loadWorld('partsroom', undefined, 'partsa');
  const b = await map.loadWorld('partsroom', undefined, 'partsb');
  check('the first fixture part loads as a part', map.partStemOf(a.map) === 'partsa', a.map);
  check('the second fixture part loads as a part', map.partStemOf(b.map) === 'partsb', b.map);
  check('both are the same room', a.room === 'partsroom' && b.room === 'partsroom');
  check(
    'the two fixture parts are different maps',
    part.samePlace(map.partStemOf(a.map), map.partStemOf(b.map), 'partsa') === false,
  );
  {
    const door = a.zones.find((one) => one.exit);
    check(
      'the first fixture part carries a door',
      !!door,
      a.zones.map((z) => z.id),
    );
    const to = door ? part.doorTarget(door.exit) : { kind: 'none' };
    check(
      'and that door names the other part, not a room',
      to.kind === 'part' && to.part === 'partsb',
      to,
    );
    check(
      'and the door of one part is refused from the other side of the same move',
      part.partStep(to.part, 'partsb', 'partsa').move === false,
    );
    const zone = to.kind === 'part' && to.start ? b.zones.find((one) => one.id === to.start) : null;
    const at = zone ? b.startPoint(zone.id) : null;
    check('and the part it names has the landing area it asked for', !!zone, to);
    check(
      'and that landing is inside the zone',
      !!zone &&
        !!at &&
        zone.rects.some((r) => at.x >= r.x && at.x < r.x + r.w && at.y >= r.y && at.y < r.y + r.h),
      { at, rects: zone && zone.rects },
    );
  }

  // A part this tree does not serve is a failed load and not a fallback: the guest
  // is meant to stay where it stands, and the probe in `roomworld.ts` asks before
  // the old map is torn down.
  let refused = '';
  try {
    await map.loadWorld('office', undefined, 'nosuchpart');
  } catch (err) {
    refused = String((err && err.message) || err);
  }
  check('a part that is not there fails rather than falling back', /no map/.test(refused), refused);
  let climbed = '';
  try {
    await map.loadWorld('office', undefined, '../secret');
  } catch (err) {
    climbed = String((err && err.message) || err);
  }
  check('a part that climbs is refused before any fetch', /bad part/.test(climbed), climbed);
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exit(1);
}
console.log('all checks passed');
