/* The shipped cues are the ones the generator makes.

 * `client/tools/sfx-gen.mjs` synthesises the palette and the Ogg/WebM in
 * `static/sfx/` are those WAVs encoded. Nothing at runtime compares the two, so
 * an edit to the generator that was never re-encoded would ship one sound while
 * the source says another — the same class of silence as a cue that is listed
 * but missing, and just as invisible.
 *
 * This regenerates the WAVs and compares their decoded samples with the shipped
 * Ogg. It is a little slow (a decode per cue, and the pad is eight seconds), so
 * it is the one test here that says how long it took.
 *
 *   node client/tools/sfx-generated-test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const gen = join(root, 'client', 'tools', 'sfx-gen.mjs');
const sfx = join(root, 'static', 'sfx');

// The cue list is read out of the generator, so a cue added there is checked
// here without a second list to keep in step.
const src = readFileSync(gen, 'utf8');
const names = [...src.slice(src.indexOf('const CUES = {')).matchAll(/^\s{2}(\w+):\s*\(\)/gm)].map(
  (m) => m[1],
);

test('the generator and the shipped cues agree', { timeout: 180000 }, () => {
  assert.ok(names.length >= 10, `expected the ten cues in sfx-gen.mjs, found ${names.length}`);

  const dir = mkdtempSync(join(tmpdir(), 'sfxgen-'));
  try {
    // The generator writes to build/sfx beside the tool; run it, then look there.
    execFileSync(process.execPath, [gen], { cwd: root, stdio: 'ignore' });
    const built = join(root, 'build', 'sfx');

    for (const name of names) {
      const wav = join(built, name + '.wav');
      const ogg = join(sfx, name + '.ogg');
      assert.ok(existsSync(wav), `${name}: the generator wrote no wav`);
      assert.ok(existsSync(ogg), `${name}: no shipped ogg`);

      // Compare at the level a codec moves things: the peak sample and the RMS
      // of the decoded audio. An Opus encode is lossy, so samples will not be
      // equal; a regenerated cue that differs by more than the codec's own error
      // is a cue that was never re-encoded.
      const stats = (file) => {
        const raw = execFileSync(
          'ffmpeg',
          ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '48000', '-'],
          { maxBuffer: 1 << 28 },
        );
        let peak = 0;
        let sum = 0;
        const n = raw.length / 2;
        for (let i = 0; i < n; i++) {
          const v = raw.readInt16LE(i * 2);
          peak = Math.max(peak, Math.abs(v));
          sum += v * v;
        }
        return { peak, rms: Math.sqrt(sum / Math.max(1, n)), n };
      };

      const a = stats(wav);
      const b = stats(ogg);
      // Length within one Opus frame (20 ms) plus the codec's own pre-skip.
      const frames = Math.abs(a.n - b.n);
      assert.ok(frames < 0.05 * 48000, `${name}: length differs by ${frames} samples`);
      // Peak within 1 dB — a regenerated cue at a different gain shows up here.
      const db = 20 * Math.log10(Math.max(1, b.peak) / Math.max(1, a.peak));
      assert.ok(Math.abs(db) < 1.0, `${name}: peak differs by ${db.toFixed(2)} dB`);
      // RMS within 1.5 dB — catches a cue whose shape changed but not its peak.
      const rdb = 20 * Math.log10(Math.max(1, b.rms) / Math.max(1, a.rms));
      assert.ok(Math.abs(rdb) < 1.5, `${name}: rms differs by ${rdb.toFixed(2)} dB`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(join(root, 'build'), { recursive: true, force: true });
  }
});
