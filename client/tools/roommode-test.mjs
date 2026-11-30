/* The kind of a room: one mode per room, decided by the room and not by the
 * browser.
 *
 * Issue #52. A room used to be both a walkable map and a call grid, switched per
 * visitor and kept in `localStorage` (`load('world')`/`store('world')`), so two
 * people in one room could look at two different apps and the join link told
 * nobody which they would get. The mode is now a property of the room: the
 * server writes it into the room record when the room is made and names it on
 * the `joined` frame, and this module is what the page reads.
 *
 * What this test pins, in the order the module's own rules are written:
 *
 *   the vocabulary    two words, and a word that is not one of them is a
 *                     refusal and never a repaired `world`
 *   the default       a world, so a room that predates the mode behaves as it
 *                     did; the office is the world a room falls back to when
 *                     it names none (#98 §5)
 *   the lobby's pick  what the page asks for when it makes a room, and that it
 *                     does not outlive the room it was asked for
 *   the room's answer what the page believes after `joined`, and that a second
 *                     answer from the same room cannot flip it back and forth
 *   the wait          a page parked on the answer is let go by it, by the
 *                     timeout, and by a leave, and never twice
 *   no storage        the module imports no prefs and reads no `localStorage`,
 *                     which is the whole bug: a stored mode can disagree with
 *                     the room
 *
 * The blocks below run in file order and share nothing: the module holds the
 * room's mode in module scope, which is the point, so each block asks the bundle
 * for a fresh page. A failed assert throws and node exits non-zero.
 *
 *   node client/tools/roommode-test.mjs
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, '..');
const srcDir = join(clientDir, 'src');

const { build } = await import('esbuild');
const out = mkdtempSync(join(tmpdir(), 'roommode-'));
const bundle = join(out, 'roommode.mjs');
await build({
  entryPoints: [join(srcDir, 'room/roommode.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
});

// The module is loaded fresh per block where state matters: it holds the mode of
// the room in module scope, which is the point, so a test that wants a clean page
// asks the bundle for one with a query string.
let generation = 0;
const fresh = async () => import(pathToFileURL(bundle).href + '?n=' + ++generation);

// ---- the vocabulary, and a refusal that is not a repair
{
  const m = await fresh();
  assert.deepEqual([...m.ROOM_MODES], ['world', 'call']);
  assert.equal(m.ROOM_MODE_DEFAULT, 'world');
  for (const good of ['world', 'call']) {
    assert.equal(m.legalRoomMode(good), true, `${good} is a mode`);
  }
  // The spellings a "helpful" sanitiser would accept are refused here, and the
  // same list is what the server refuses a join for: `World`, a padded word, a
  // synonym and the strings a `<select>` might carry instead of a value.
  for (const bad of [
    'World',
    'CALL',
    ' world',
    'world ',
    'grid',
    'map',
    '',
    '0',
    '1',
    null,
    undefined,
    0,
    1,
    {},
    ['world'],
  ]) {
    assert.equal(m.legalRoomMode(bad), false, `${JSON.stringify(bad)} is not a mode`);
  }
}

// ---- the default, and what the room says
{
  const m = await fresh();
  // A page that has not heard from the server yet is a world: the office is the
  // world a room falls back to when it names none, and an existing room has
  // always been one.
  assert.equal(m.roomMode(), 'world');
  assert.equal(m.roomIsCall(), false);

  m.adoptRoomMode('call');
  assert.equal(m.roomMode(), 'call');
  assert.equal(m.roomIsCall(), true);

  // An older server sends no field at all, which is a world and not a hang.
  m.adoptRoomMode(undefined);
  assert.equal(m.roomMode(), 'world');

  // A value this build does not know falls back to the default rather than
  // becoming a guess, and the room is still usable.
  m.adoptRoomMode('grid');
  assert.equal(m.roomMode(), 'world');
  m.adoptRoomMode('WORLD');
  assert.equal(m.roomMode(), 'world');
}

// ---- the lobby's pick, which is a request and not a decision
{
  const m = await fresh();
  // Before anything is picked, the page asks for what it believes the room is.
  assert.equal(m.roomModeWanted(), 'world');

  m.requestRoomMode('call');
  assert.equal(m.roomModeWanted(), 'call');
  // It believes it too, so a world page does not load a map for a call it is
  // about to make.
  assert.equal(m.roomMode(), 'call');

  // A pick that is not a mode asks for nothing, rather than being coerced.
  m.requestRoomMode('nonsense');
  assert.equal(m.roomModeWanted(), 'world');

  m.requestRoomMode('call');
  // The room's answer ends the request: after it, the page asks for what the
  // room said, not for what the lobby picked. A stale pick cannot fight it.
  m.adoptRoomMode('world');
  assert.equal(m.roomModeWanted(), 'world');
  assert.equal(m.roomMode(), 'world');
}

// ---- a second answer cannot flip the room
{
  const m = await fresh();
  m.adoptRoomMode('call');
  m.adoptRoomMode('call');
  assert.equal(m.roomMode(), 'call');
  // Even after a pick, the room's word stands: `requestRoomMode` is the lobby's
  // and a page inside a room has no lobby.
  m.adoptRoomMode('world');
  assert.equal(m.roomMode(), 'world');
}

// ---- the wait: let go by the answer, by the clock, and by a leave
{
  const m = await fresh();
  let released = 0;
  const parked = m.roomModeSettled().then(() => released++);
  // Two guests of one page park on the same answer; both are let go by it.
  const also = m.roomModeSettled().then(() => released++);
  assert.equal(released, 0, 'a page waits for the room before it draws');
  m.adoptRoomMode('call');
  await Promise.all([parked, also]);
  assert.equal(released, 2);
  // After an answer the promise is already resolved, so a second wait costs
  // nothing and does not park.
  await m.roomModeSettled();
  assert.equal(released, 2);
}

{
  const m = await fresh();
  // A leave lets go of everyone parked on the old room: their answer is not
  // coming and a stale promise would hold the next room's map.
  let released = 0;
  const parked = m.roomModeSettled().then(() => released++);
  m.roomModeReset();
  await parked;
  assert.equal(released, 1);
  assert.equal(m.roomMode(), 'world');
  assert.equal(m.roomModeWanted(), 'world');
  // The next room asks and is answered on its own.
  const next = m.roomModeSettled();
  m.adoptRoomMode('call');
  await next;
  assert.equal(m.roomMode(), 'call');
}

{
  const m = await fresh();
  // A socket that never answers must not hold the map forever. The wait is
  // bounded and answers with the default, which is a room this page can use.
  assert.equal(m.ROOM_MODE_WAIT, 8000);
  const started = Date.now();
  await m.roomModeSettled();
  const waited = Date.now() - started;
  assert.ok(waited >= m.ROOM_MODE_WAIT - 50, `waited ${waited}ms, want about ${m.ROOM_MODE_WAIT}`);
  assert.equal(m.roomMode(), 'world');
}

// ---- no storage, which is the bug the issue names
{
  const src = readFileSync(join(srcDir, 'room/roommode.ts'), 'utf8');
  // The mode is the room's. A module that reads `prefs` can disagree with the
  // room, which is exactly the state two guests in one room were in before.
  assert.ok(!/from '\.\/prefs\.js'/.test(src), 'roommode.ts does not import prefs');
  assert.ok(!/localStorage\.(get|set|remove)Item/.test(src), 'roommode.ts touches no localStorage');
  assert.ok(!/\bstore\(|\bload\(/.test(src), 'roommode.ts stores and loads nothing');
  // Nor does it reach for the map loader or the view: issue #143 is splitting
  // `world.ts` and issue #98 will read this module, so the dependency runs one
  // way only.
  assert.ok(!/from '\.\/world\.js'/.test(src), 'roommode.ts does not import world.ts');
  assert.ok(!/from '\.\/roomworld\.js'/.test(src), 'roommode.ts does not import roomworld.ts');
}

// ---- and nothing else in the client keeps a mode of its own
{
  // The stored switch is gone. This is the check that fails if it comes back:
  // a `world` pref anywhere in `src` is a per-visitor mode again.
  const files = [
    'base/boot.ts',
    'room/room.ts',
    'room/roomworld.ts',
    'p2p/signaling.ts',
    'room/roommode.ts',
  ];
  for (const name of files) {
    const src = readFileSync(join(srcDir, name), 'utf8');
    assert.ok(!/load\('world'\)/.test(src), `${name} still reads the stored world pref`);
    assert.ok(!/store\('world'/.test(src), `${name} still writes the stored world pref`);
  }
}

// One line, because this file asserts with `node:assert` and a throw is the
// only failure it used to print. The runner reads what a script says it proved;
// a script that says nothing is a failure however it exited.
console.log('all checks passed');
