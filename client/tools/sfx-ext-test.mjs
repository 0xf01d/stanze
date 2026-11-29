/* A cue ships in two containers, and a browser that plays neither is told so.
 *
 * Issue #256. Every cue shipped three times — `.ogg`, `.webm` and `.mp3`, ten
 * names, thirty files — and `pickSfxExt` tried them in that order for the whole
 * page. The mp3 set existed for a browser that decodes neither Ogg Opus nor WebM
 * Opus, and no such browser reaches a room: the lobby already requires
 * `RTCRtpScriptTransform`, WebCrypto X25519 and a wasm worker before a guest can
 * join (`sealed.ts` `sealingAvailable`). A third of the cue bytes were files
 * nothing in this tree played, nothing decoded in a test, and nothing would have
 * missed until the day one was the only fallback left.
 *
 * Three things are pinned here, and each is a way the removal can go wrong:
 *
 *   1. the table the page picks from has exactly two entries, both Opus, and no
 *      mp3. A third entry is a fetch that 404s for every cue at once if its file
 *      is gone, which is worse than the fallback it was meant to be.
 *
 *   2. every name the page fetches has both files on disk, and the sound
 *      directory holds nothing else. This is the count written down: ten names
 *      times two containers is twenty files, and a stray third container is the
 *      regression this commit is.
 *
 *   3. a browser that decodes neither container is a LOUD failure. The page says
 *      so on the console and on the notice line, once, and fetches nothing — it
 *      does not guess a container and let ten fetches fail into an empty catch.
 *
 * The modules come through esbuild, as the page builds them, so the code under
 * test is the code that ships. The two probes below are the only browser
 * globals `sfx.ts` reads at this point: `document.createElement('audio')` for
 * `canPlayType`, and `AudioContext` for the decode.
 *
 *   node client/tools/sfx-ext-test.mjs
 */
'use strict';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const sfxDir = path.join(root, 'static', 'sfx');
const sfxSrc = fs.readFileSync(path.join(root, 'client', 'src', 'state/sfx.ts'), 'utf8');

// ------------------------------------------------------------------ the table
//
// `SFX_TYPES` is read out of the source, not imported: importing sfx.ts is what
// the second half of this file does, and the table has to be checkable before a
// browser global exists. The parse is the literal list of pairs, and a table
// this cannot read is a failure rather than an empty answer.
function typesFromSource() {
  const at = sfxSrc.indexOf('export const SFX_TYPES = [');
  if (at < 0) throw new Error('sfx.ts no longer exports SFX_TYPES: the page has no table to check');
  const open = sfxSrc.indexOf('[', at);
  let depth = 0;
  let end = -1;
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
  if (end < 0) throw new Error('SFX_TYPES is not a closed array');
  const body = sfxSrc.slice(open + 1, end);
  return [...body.matchAll(/\['([a-z0-9]+)',\s*'([^']+)'\]/g)].map((m) => ({
    ext: m[1],
    type: m[2],
  }));
}

const types = typesFromSource();

check('the page picks from exactly two containers', types.length === 2, `got ${types.length}`);
check(
  'the two containers are ogg and webm, in that order',
  types[0]?.ext === 'ogg' && types[1]?.ext === 'webm',
  types.map((t) => t.ext).join(','),
);
check(
  'every entry is an Opus container',
  types.every((t) => /codecs=opus$/.test(t.type)),
  types.map((t) => t.type).join(' | '),
);
check(
  'no mp3 is left in the table',
  !types.some((t) => t.ext === 'mp3' || /mpeg/.test(t.type)),
  types.map((t) => t.type).join(' | '),
);

// ------------------------------------------------------------- the files
//
// The count is the point of the issue: thirty files where twenty would do. So
// the directory is enumerated rather than spot checked, and anything beyond the
// names times the containers is a failure — that is what a stray mp3 is.
const byBase = new Map();
for (const f of fs.readdirSync(sfxDir)) {
  const ext = path.extname(f).slice(1);
  const base = path.basename(f, path.extname(f));
  if (!byBase.has(base)) byBase.set(base, new Set());
  byBase.get(base).add(ext);
}

const wanted = [...byBase.keys()].sort();
const surplus = [...byBase.entries()].flatMap(([base, exts]) =>
  [...exts].filter((e) => !types.some((t) => t.ext === e)).map((e) => `${base}.${e}`),
);
check(
  'the sound directory holds only the two containers',
  surplus.length === 0,
  `a third container is back: ${surplus.join(', ')}`,
);

const missing = [];
for (const base of wanted) {
  for (const t of types) {
    if (!byBase.get(base).has(t.ext)) missing.push(`${base}.${t.ext}`);
  }
}
check('every name has every container the page may pick', missing.length === 0, missing.join(', '));

const files = wanted.length * types.length;
const onDisk = fs.readdirSync(sfxDir).length;
check(
  'the directory is exactly the names times the containers',
  onDisk === files,
  `${onDisk} files for ${wanted.length} names x ${types.length} containers`,
);
check('ten names ship', wanted.length === 10, wanted.join(','));
check(
  'no mp3 file is left on disk',
  !fs.existsSync(path.join(sfxDir, 'joined.mp3')) && !surplus.some((f) => f.endsWith('.mp3')),
  surplus.join(', '),
);

// --------------------------------------------------------- the loud failure
//
// The shipped module, bundled by the client's own esbuild, driven against a
// browser that decodes neither container. `canPlayType` answers '' for both,
// which is what Safari answers for Ogg Opus, and `fetch` counts a call: a page
// that guesses a container asks for ten files that can not play, and a page
// that fails loudly asks for none.
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfxext-'));
const entry = path.join(bundleDir, 'entry.ts');
const bundle = path.join(bundleDir, 'sfxext.mjs');
fs.writeFileSync(
  entry,
  `export * as sfx from ${JSON.stringify(path.join(root, 'client', 'src', 'state/sfx.ts'))};\n`,
  'utf8',
);
execFileSync(
  path.join(root, 'client', 'node_modules', '.bin', 'esbuild'),
  [entry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + bundle],
  { stdio: 'inherit' },
);

const errors = [];

function browser({ decodes }) {
  // The element `pickSfxExt` builds, and the two nodes `say` paints. A node is
  // the whole of what `say` touches: it sets `textContent` and `hidden`, and
  // `focus` on the lobby box.
  const nodes = new Map();
  const node = () => ({ textContent: '', hidden: true, focus() {} });
  globalThis.window = globalThis;
  globalThis.document = {
    createElement: () => ({ canPlayType: (t) => (decodes.includes(t) ? 'probably' : '') }),
    getElementById: (id) => {
      if (!nodes.has(id)) nodes.set(id, node());
      return nodes.get(id);
    },
  };
  globalThis.AudioContext = function () {
    return {
      state: 'running',
      createGain: () => ({ gain: { value: 1 } }),
      createBufferSource: () => ({ connect() {}, start() {} }),
      destination: {},
      decodeAudioData: () => Promise.resolve({ duration: 9 }),
      resume: () => Promise.resolve(),
    };
  };
  const asked = [];
  globalThis.fetch = (url) => {
    asked.push(url);
    return Promise.resolve({ arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)) });
  };
  console.error = (...args) => errors.push(args.join(' '));
  console.warn = (...args) => errors.push(args.join(' '));
  return asked;
}

const mod = await import(bundle);
const { sfx } = mod;

// `say` writes the notice on the box it picks: the lobby one while there is no
// room, which is the state `preloadSfx` runs in at the first join. The line is
// read back off that box, so this asserts what a guest reads, not a field.
const noticeBox = () => globalThis.document.getElementById('lobby-error');

// -- a browser that decodes neither container
errors.length = 0;
const askedNeither = browser({ decodes: [] });
sfx.preloadSfx();
await new Promise((r) => setTimeout(r, 10));
check(
  'a browser that decodes neither container asks for no cue',
  askedNeither.length === 0,
  `asked for ${askedNeither.join(', ')}`,
);
check(
  'it says so on the console',
  errors.some((e) => /Ogg Opus/.test(e) && /WebM Opus/.test(e)),
  errors.join(' | ') || 'nothing was said',
);
check(
  'it says so on the notice line',
  /sound cue/.test(noticeBox().textContent) && noticeBox().hidden === false,
  `${noticeBox().textContent} hidden=${noticeBox().hidden}`,
);
const saidLine = noticeBox().textContent;
const saidAfter = errors.length;
sfx.preloadSfx();
await new Promise((r) => setTimeout(r, 10));
check(
  'the same line is not repeated for the next join',
  noticeBox().textContent === saidLine && errors.length === saidAfter,
  `${errors.length - saidAfter} extra lines after two joins`,
);

// -- a browser that decodes the first container: one fetch per name, ogg only
const askedOgg = browser({ decodes: ['audio/ogg; codecs=opus'] });
sfx.preloadSfx();
await new Promise((r) => setTimeout(r, 20));
check(
  'a browser that decodes Ogg asks for one ogg file per name',
  askedOgg.length === wanted.length && askedOgg.every((u) => u.endsWith('.ogg')),
  `${askedOgg.length} asks: ${askedOgg.join(', ')}`,
);

// -- a browser that decodes only WebM falls to the second entry, not to a fault.
// `preloadSfx` is read out of the module by source, so a fresh graph is bundled
// for this one: the cache and the picked extension are per module instance.
const webmDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sfxwebm-'));
const webmEntry = path.join(webmDir, 'entry.ts');
const webmBundle = path.join(webmDir, 'sfxwebm.mjs');
fs.writeFileSync(
  webmEntry,
  `export * as sfx from ${JSON.stringify(path.join(root, 'client', 'src', 'state/sfx.ts'))};\n`,
  'utf8',
);
execFileSync(
  path.join(root, 'client', 'node_modules', '.bin', 'esbuild'),
  [webmEntry, '--bundle', '--format=esm', '--log-level=error', '--outfile=' + webmBundle],
  { stdio: 'inherit' },
);
const askedWebm = browser({ decodes: ['audio/webm; codecs=opus'] });
const webmMod = await import(webmBundle);
webmMod.sfx.preloadSfx();
await new Promise((r) => setTimeout(r, 20));
check(
  'a browser that decodes only WebM is served, not refused',
  askedWebm.length > 0 && askedWebm.every((u) => u.endsWith('.webm')),
  `${askedWebm.length} asks: ${askedWebm.join(', ')}`,
);

fs.rmSync(bundleDir, { recursive: true, force: true });
fs.rmSync(webmDir, { recursive: true, force: true });
report();
