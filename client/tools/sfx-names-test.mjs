/* Every sound on disk is a sound the page can play, and every sound the page
 * plays is a sound on disk.
 *
 * This exists because the deafen toggle was silent for as long as it shipped:
 * `playSfx` drops a name that is not in `SFX_NAMES`, and `hammer` and `timp`
 * were in neither the list nor any test, so the files sat in `static/sfx/`
 * unplayable and nothing said so. A missing name is not an error anywhere — it
 * is a sound that quietly does not happen — which is exactly the kind of bug a
 * test has to hold, because no gate and no console message will.
 *
 * Three directions are checked, and each one is a real failure mode:
 *
 *   1. every file in static/sfx/ is listed for playing (the deafen bug);
 *   2. every listed name has a file for each extension a browser might pick
 *      (a name that plays nothing is the same silence, spelled differently);
 *   3. every name the source plays is listed (a call site with a typo sounds
 *      like a bug that never happened).
 *
 *   node client/tools/sfx-names-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const sfxSrc = readFileSync(join(root, 'client', 'src', 'sfx.ts'), 'utf8');
const dir = join(root, 'static', 'sfx');

// The list is read out of the source rather than imported, because importing
// sfx.ts drags in the AudioContext the module holds at load. The list is the
// only thing this test needs from it.
function listFromSource(which = 'SFX_NAMES') {
  const at = sfxSrc.indexOf(`const ${which} = [`);
  // PAD_NAMES is allowed to be absent: the point of the test is to catch a
  // sound that ships without being fetchable, and a missing list is exactly
  // that case. SFX_NAMES must exist, or this file cannot read the source.`
  if (at < 0) {
    assert.notEqual(which, 'SFX_NAMES', `${which} is missing from sfx.ts`);
    return [];
  }
  const open = sfxSrc.indexOf('[', at);
  let depth = 0;
  let end = open;
  for (let i = open; i < sfxSrc.length; i++) {
    if (sfxSrc[i] === '[') depth++;
    else if (sfxSrc[i] === ']') {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const body = sfxSrc.slice(open + 1, end);
  return [...body.matchAll(/'([a-z0-9]+)'/g)].map((m) => m[1]);
}

const names = listFromSource();

// The looping outage pad is fetched and decoded with the cues but is not one:
// `playSfx` only takes a name in SFX_NAMES. It has its own list, and a name in
// it still has to be a file on disk and still has to be fetched — which is the
// bug this test was extended for, because `lost` sat in neither list and
// `startLost` read an always-empty cache for as long as it shipped.
const pads = listFromSource('PAD_NAMES');
const fetched = [...names, ...pads];

// The extensions the page will ask for, in `pickSfxExt`'s order of preference.
// It is `SFX_TYPES` in sfx.ts read out of the source: two containers, and no
// third. `client/tools/sfx-ext-test.mjs` reads the same table and is the test
// that says two is the whole set; this one says every name has each of them.
const EXTS = ['ogg', 'webm'];

const files = readdirSync(dir);
const byBase = new Map();
for (const f of files) {
  const b = basename(f, extname(f));
  if (!byBase.has(b)) byBase.set(b, new Set());
  byBase.get(b).add(extname(f).slice(1));
}

test('the list is not empty and has no duplicates', () => {
  assert.ok(names.length >= 7, `expected at least the seven room cues, got ${names.length}`);
  assert.equal(new Set(names).size, names.length, 'a name is listed twice');
});

test('every sound file on disk is a sound the page will play', () => {
  const unplayable = [...byBase.keys()].filter((b) => !fetched.includes(b));
  assert.deepEqual(
    unplayable,
    [],
    `these files ship but playSfx drops them, so they are silent: ${unplayable.join(', ')}`,
  );
});

test('every listed name has a file in each extension the page may pick', () => {
  const missing = [];
  for (const n of fetched) {
    const have = byBase.get(n) || new Set();
    for (const e of EXTS) if (!have.has(e)) missing.push(`${n}.${e}`);
  }
  assert.deepEqual(missing, [], `listed but not on disk: ${missing.join(', ')}`);
});

test('every name the source plays is listed', () => {
  // playSfx(x) and startLost() are the two ways a sound is reached. A literal
  // is checked against the list; the deafen toggle is the one that is played
  // through a ternary, so both arms are read too.
  const played = new Set();
  for (const m of sfxSrc.matchAll(/playSfx\(\s*'([a-z0-9]+)'/g)) played.add(m[1]);
  for (const m of sfxSrc.matchAll(/playSfx\([^)]*?'([a-z0-9]+)'\s*:\s*'([a-z0-9]+)'/g)) {
    played.add(m[1]);
    played.add(m[2]);
  }
  // A rule module names its cue through the effects port, `play` in `fx.ts`, so
  // every call site is scanned for that name and not for the sound module it is
  // wired to: a typo at a call site is a sound that never happens.
  const others = [
    'whisper.ts',
    'handshake.ts',
    'host.ts',
    'signaling.ts',
    'gate.ts',
    'devices.ts',
  ];
  const callSites = [];
  for (const f of others) {
    let text;
    try {
      text = readFileSync(join(root, 'client', 'src', f), 'utf8');
    } catch {
      continue;
    }
    for (const m of text.matchAll(/(?<![.\w])play\(\s*'([a-z0-9]+)'/g)) {
      played.add(m[1]);
      callSites.push(m[1]);
    }
    for (const m of text.matchAll(/(?<![.\w])play\([^)]*?'([a-z0-9]+)'\s*:\s*'([a-z0-9]+)'/g)) {
      played.add(m[1]);
      played.add(m[2]);
      callSites.push(m[1], m[2]);
    }
  }
  // The scan has to have found the calls. A rename that moved every cue behind
  // another spelling would leave this set empty and the check above silent.
  assert.ok(
    callSites.length >= 10,
    `the call-site scan found ${callSites.length} cues, so it is reading the wrong name`,
  );
  const unlisted = [...played].filter((n) => !names.includes(n));
  assert.deepEqual(unlisted, [], `played but not listed, so silent: ${unlisted.join(', ')}`);
});

test('the deafen toggle is playable', () => {
  // Named on its own, because this is the bug the file was written for and a
  // rewrite of the checks above should not be able to lose it quietly.
  for (const n of ['hammer', 'timp']) {
    assert.ok(names.includes(n), `${n} is not in SFX_NAMES, so the deafen toggle is silent`);
    assert.ok(byBase.get(n)?.has('ogg'), `${n}.ogg is not on disk`);
  }
});
