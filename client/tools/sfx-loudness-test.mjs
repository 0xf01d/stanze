/* Every cue is the loudness the room has always had.

 * `playSfx` scales every cue by SFX_RATE, so the file's own peak is the volume a
 * guest hears. The cues this replaced peaked at -18.3 dBFS and the replacement
 * has to match: a re-encode from a hotter master is 15 dB louder and nothing
 * else in the tree notices — the file still decodes, the name test still passes,
 * and the only evidence is a room that suddenly barks.
 *
 * The first pass of this overhaul shipped exactly that bug in a smaller form:
 * a fixed `volume=-18.3dB` filter is a shift, not a normalisation, and the cues
 * landed 13 dB apart from each other. This holds the line.
 *
 *   node client/tools/sfx-loudness-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const sfx = join(root, 'static', 'sfx');
const src = readFileSync(join(root, 'client', 'src', 'state', 'sfx.ts'), 'utf8');

const TARGET = -18.3;
const SLACK = 1.5;

// Both lists are read out of the source, so a cue added there is measured here
// without a second list to keep in step. PAD_NAMES is the looping outage bed,
// which is a sound a guest hears like any other and is measured like one.
const listOf = (which) => {
  const at = src.indexOf(`const ${which} = [`);
  if (at < 0) return [];
  return [...src.slice(at, src.indexOf('];', at)).matchAll(/'(\w+)'/g)].map((m) => m[1]);
};
const names = [...listOf('SFX_NAMES'), ...listOf('PAD_NAMES')];

// ffmpeg writes volumedetect to stderr, and execFileSync drops it on success,
// so the run goes through a shell that keeps it.
const measure = (file) => {
  const probe = execFileSync('sh', ['-c', `ffmpeg -v info -i '${file}' -af volumedetect -f null - 2>&1`], {
    encoding: 'utf8',
  });
  const m = probe.match(/max_volume:\s*(-?[\d.]+) dB/);
  assert.ok(m, `no max_volume for ${file}`);
  return Number(m[1]);
};

test('the cue list is the ten names the room plays', () => {
  assert.equal(names.length, 10, `expected 10 cues, found ${names.length}: ${names.join(', ')}`);
});

test('every cue peaks at the loudness the room has always had', { timeout: 120000 }, () => {
  const off = [];
  for (const name of names) {
    const file = join(sfx, name + '.ogg');
    assert.ok(existsSync(file), `${name}: no ogg`);
    const db = measure(file);
    if (Math.abs(db - TARGET) > SLACK) off.push(`${name} ${db} dB`);
  }
  assert.equal(off.length, 0, `cues outside ${TARGET}±${SLACK} dB: ${off.join(', ')}`);
});
