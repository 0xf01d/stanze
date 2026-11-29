/* The rules of this browser's copy of a room log, without a browser.
 *
 * The page keeps one stored log per room so a reload lands in the room it left.
 * Everything read back out of that store is attacker-controlled: it went through
 * localStorage, which any script on this origin can write. So what has to be
 * right on its own is the shape: one key per room, a cap on the restored lines,
 * a cap on every field, a value that is not a string dropped rather than
 * repaired, a document written for another room refused, and nothing but a name,
 * a text and a time stored at all.
 *
 *   node client/tools/chatstore-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, '..');
// esbuild comes from the client's own devDependencies: the same bundler the page
// is built with, so the code under test is the code that ships. It is bundled,
// not transformed, because config.ts is a real import and not a stub.
const { build } = await import('esbuild');
const out = mkdtempSync(join(tmpdir(), 'chatstore-'));
const bundle = join(out, 'chatstore.mjs');
await build({
  entryPoints: [join(clientDir, 'src', 'state/chatstore.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
});
// bounds.ts on its own, so the cap of the box can be read as the value it is
// rather than scraped out of chat.ts as text.
const boundsBundle = join(out, 'bounds.mjs');
await build({
  entryPoints: [join(clientDir, 'src', 'state/bounds.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: boundsBundle,
});
const { CHAT_MAX: BOX_MAX } = await import(pathToFileURL(boundsBundle).href);
const {
  CHAT_STORE_MAX,
  CHAT_ROOMS_MAX,
  CHAT_NAME_MAX,
  CHAT_TEXT_MAX,
  chatStoreKey,
  chatStoreLine,
  chatStoreAppend,
  chatStoreParse,
  chatStorePack,
  chatStoreAt,
} = await import(pathToFileURL(bundle).href);

const NOW = 1_800_000_000_000;
const line = (n, x, ts = NOW - 1000) => ({ n, x, ts });

// The cap of the box and the cap of the store are one value: the store re-exports
// the name bounds.ts declares, so there is no second declaration left to compare.
// What is still worth pinning is that number, since every stored line is sized
// against it, and the one copy that has not gone away: the frame's chat table,
// which can not import and is the only other place these two sizes are written.
test('the stored cap is the cap of the log, and it is 200', () => {
  assert.equal(CHAT_STORE_MAX, 200);
  assert.equal(BOX_MAX, CHAT_STORE_MAX);
});

test('the frame caps a chat line at the page sizes', () => {
  // static/script-host.js is sandboxed to `allow-scripts` alone, so its origin is
  // opaque and it can not import bounds.ts. That one copy is load-bearing; this
  // is the comparison across the boundary that still has two ends.
  const frame = readFileSync(join(clientDir, '..', 'static', 'script-host.js'), 'utf8');
  const m = frame.match(/const BOUNDS = \{ name: (\d+), text: (\d+) \};/);
  assert.ok(m, 'static/script-host.js still states the chat bounds as one table');
  assert.equal(Number(m[1]), CHAT_NAME_MAX, 'the frame cuts a name at the page size');
  assert.equal(Number(m[2]), CHAT_TEXT_MAX, 'the frame cuts a line at the page size');
});

test('a key names one room and never another', () => {
  assert.equal(chatStoreKey('room-a'), 'chat.room-a');
  // Legal ids that would collide under a plain concatenation are separate keys.
  assert.notEqual(chatStoreKey('ab'), chatStoreKey('a.b'));
  // A room id is the alphabet the join accepts; anything else has no key, so a
  // value off the fragment can not name a storage entry of its own choosing.
  assert.equal(chatStoreKey(''), '');
  assert.equal(chatStoreKey('Room A'), '');
  assert.equal(chatStoreKey('a/../b'), '');
  assert.equal(chatStoreKey('x'.repeat(65)), '');
  assert.equal(chatStoreKey('__proto__'), 'chat.__proto__');
  assert.equal(chatStoreKey(undefined), '');
});

test('a line is a name, a text and a time, and nothing else', () => {
  const kept = chatStoreLine(line('ada', 'hello', NOW), NOW);
  assert.deepEqual(kept, { n: 'ada', x: 'hello', ts: NOW });
  assert.deepEqual(Object.keys(kept).sort(), ['n', 'ts', 'x']);
  // A field that is not a string is dropped, not coerced: a stored `{n: {}, x:
  // 'hi'}` is a shape this page never wrote.
  assert.equal(chatStoreLine({ n: {}, x: 'hi', ts: NOW }, NOW), null);
  assert.equal(chatStoreLine({ n: 'ada', x: ['hi'], ts: NOW }, NOW), null);
  assert.equal(chatStoreLine({ n: 'ada', x: 'hi', ts: 'now' }, NOW), null);
  assert.equal(chatStoreLine({ n: 'ada', x: 'hi' }, NOW), null);
  assert.equal(chatStoreLine(null, NOW), null);
  assert.equal(chatStoreLine('ada: hi', NOW), null);
  assert.equal(chatStoreLine(['ada', 'hi', NOW], NOW), null);
  // A time in the future or from another age is not a line this page wrote.
  assert.equal(chatStoreLine(line('ada', 'hi', NOW + 86_400_001), NOW), null);
  assert.equal(chatStoreLine(line('ada', 'hi', 0), NOW), null);
  assert.equal(chatStoreLine(line('ada', 'hi', -5), NOW), null);
  assert.equal(chatStoreLine(line('ada', 'hi', NaN), NOW), null);
  // A line with no text is nothing to draw.
  assert.equal(chatStoreLine(line('ada', '', NOW), NOW), null);
  assert.equal(chatStoreLine(line('ada', '   ', NOW), NOW), null);
});

test('every field is cut to its cap, on the way in and on the way out', () => {
  const long = chatStoreLine(line('n'.repeat(500), 'x'.repeat(5000), NOW), NOW);
  assert.equal(long.n.length, CHAT_NAME_MAX);
  assert.equal(long.x.length, CHAT_TEXT_MAX);
  // The book is chronological (oldest first), so the cap keeps the tail.
  const list = [];
  for (let i = 0; i < CHAT_STORE_MAX + 20; i++)
    list.push(line('ada', 'line ' + i, NOW - 10_000 + i));
  const kept = chatStoreAppend(list, line('ada', 'last', NOW), NOW);
  assert.equal(kept.length, CHAT_STORE_MAX);
  assert.equal(kept[kept.length - 1].x, 'last');
  assert.equal(kept[kept.length - 2].x, 'line ' + (CHAT_STORE_MAX + 19));
  assert.equal(kept[0].x, 'line 21');
});

test('control and bidi marks are dropped from a stored line', () => {
  // A line that carries a raw escape or a right-to-left override would reorder
  // the rows around it in the box, which is a drawing a page never chose.
  const dirty = chatStoreLine(line('a\u202ed\u0007a', 'hi\u202ethere\u0000'), NOW);
  assert.equal(dirty.n, 'ada');
  assert.equal(dirty.x, 'hithere');
});

test('a document for another room is not this room\u2019s log', () => {
  const packed = chatStorePack([line('ada', 'hello')], 'room-a', NOW);
  assert.equal(chatStoreParse(packed, 'room-a', NOW).length, 1);
  assert.deepEqual(chatStoreParse(packed, 'room-b', NOW), []);
  // The same lines under another room's key must never be drawn.
  assert.deepEqual(chatStoreParse(packed, '', NOW), []);
});

test('a torn or foreign value is empty, never repaired', () => {
  assert.deepEqual(chatStoreParse('', 'room-a', NOW), []);
  assert.deepEqual(chatStoreParse(null, 'room-a', NOW), []);
  assert.deepEqual(chatStoreParse('{', 'room-a', NOW), []);
  assert.deepEqual(chatStoreParse('null', 'room-a', NOW), []);
  assert.deepEqual(chatStoreParse('[]', 'room-a', NOW), []);
  assert.deepEqual(chatStoreParse('{"v":2,"r":"room-a","lines":[]}', 'room-a', NOW), []);
  assert.deepEqual(chatStoreParse('{"v":1,"r":"room-a"}', 'room-a', NOW), []);
  // A document bigger than the largest one this build writes is refused before
  // it is parsed: nothing walks a value a script chose the size of.
  const huge = 'x'.repeat(2_000_000);
  assert.deepEqual(chatStoreParse(huge, 'room-a', NOW), []);
});

test('a restored document is bounded again, whatever it holds', () => {
  // A document with more entries than the cap, each tiny enough to pass the size
  // check: only the newest CHAT_STORE_MAX are drawn.
  const lines = [];
  for (let i = 0; i < 1000; i++) lines.push(line('ada', 'z', NOW - i));
  const kept = chatStoreParse(JSON.stringify({ v: 1, r: 'room-a', lines }), 'room-a', NOW);
  assert.equal(kept.length, CHAT_STORE_MAX);
  assert.equal(kept[kept.length - 1].x, 'z');
  // A field past its cap is cut here, not trusted because the document parsed.
  const long = JSON.stringify({
    v: 1,
    r: 'room-a',
    lines: [{ n: 'n'.repeat(900), x: 'x'.repeat(9000), ts: NOW }],
  });
  const cut = chatStoreParse(long, 'room-a', NOW);
  assert.equal(cut.length, 1);
  assert.equal(cut[0].n.length, CHAT_NAME_MAX);
  assert.equal(cut[0].x.length, CHAT_TEXT_MAX);
  // A list that holds things which are not lines keeps only the lines.
  const mixed = JSON.stringify({
    v: 1,
    r: 'room-a',
    lines: [null, 7, 'text', { n: 'ada', x: 'yes', ts: NOW }, { n: 'ada', x: {}, ts: NOW }],
  });
  assert.deepEqual(chatStoreParse(mixed, 'room-a', NOW), [{ n: 'ada', x: 'yes', ts: NOW }]);
});

test('a packed document says which room and when it was written', () => {
  const packed = chatStorePack([line('ada', 'hello')], 'room-a', NOW);
  const doc = JSON.parse(packed);
  assert.equal(doc.v, 1);
  assert.equal(doc.r, 'room-a');
  assert.equal(doc.at, NOW);
  assert.equal(chatStoreAt(packed), NOW);
  // The sweep reads a time off a stored value; a value that is not a document
  // has no time, so it sorts as the oldest and goes first.
  assert.equal(chatStoreAt(''), 0);
  assert.equal(chatStoreAt('{'), 0);
  assert.equal(chatStoreAt('{"at":"then"}'), 0);
  assert.ok(CHAT_ROOMS_MAX >= 1);
});
