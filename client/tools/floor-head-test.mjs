/* The visitors heading keeps its word when the floor paints (#14).
 *
 * `paintFloor` writes the head of the raised-hands panel. The page has two
 * panels with a head of that class: `#visitors` ("in the room now") comes first
 * in index.html, and `#hand-queue` ("hands up") comes after it. A lookup by class
 * alone finds the visitors head. On a page that holds the role, `paintVisitors`
 * rewrites the list but not the word, so the wrong heading stays.
 *
 * This file drives the shipped `ui/floor.ts` bundle over a small page of two
 * panels. It pins one thing: after a paint with a floor held, the visitors head
 * still reads "in the room now", and the raised-hands head reads "floor: <name>".
 *
 *   node client/tools/floor-head-test.mjs
 *   FLOOR_HEAD_SRC=/path/to/old/client/src node client/tools/floor-head-test.mjs
 */
'use strict';

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = join(here, '..');
// FLOOR_HEAD_SRC points the bundle at another copy of the sources, which shows
// this file red on the tree before the change.
const srcDir = process.env.FLOOR_HEAD_SRC
  ? resolve(process.env.FLOOR_HEAD_SRC)
  : join(clientDir, 'src');

const { build } = await import('esbuild');
const out = mkdtempSync(join(tmpdir(), 'floor-head-'));
const bundle = join(out, 'floor.mjs');
await build({
  entryPoints: [join(srcDir, 'ui/floor.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
});

// ---- the page: the two panels index.html draws, and the classes they carry.

const noop = () => {};

function node(text = '') {
  return {
    textContent: text,
    hidden: false,
    children: [],
    classList: { toggle: noop },
    getAttribute: () => null,
    querySelector: () => null,
  };
}

// The visitors panel is drawn first in index.html. Only its head is read here.
const visitorsHead = node('in the room now');
const handHead = node('hands up');
const handQueue = { id: 'hand-queue', hidden: true, children: [handHead] };
const handList = { children: [] };

// `#hand-queue .hq-head` matches the raised-hands head and not the visitors one.
// `.hq-head` alone matches the visitors head, which the page draws first.
function matches(el, selector) {
  if (selector === '.hq-head') return el === visitorsHead || el === handHead;
  if (selector === '#hand-queue .hq-head') return el === handHead;
  return false;
}
const heads = [visitorsHead, handHead];

globalThis.document = {
  querySelector(selector) {
    return heads.find((el) => matches(el, selector)) || null;
  },
  getElementById(id) {
    if (id === 'hand-queue') return handQueue;
    if (id === 'hand-queue-list') return handList;
    return null;
  },
};

const { handFloor, paintFloor } = await import(bundle);

// A host gave ana the floor, and ana's own state frame carries no hand.
const SELF = 'aaaaaaaaaaaa';
const ANA = 'bbbbbbbbbbbb';
handFloor.setHost((id) => id === SELF);
handFloor.sync([{ id: ANA, name: 'ana', ts: 100 }]);
assert.ok(handFloor.grant(SELF, ANA), 'the host grants the head of the queue the floor');

paintFloor();

assert.equal(
  visitorsHead.textContent,
  'in the room now',
  'the visitors head keeps its word after the floor paints',
);
assert.equal(handHead.textContent, 'floor: ana', 'the raised-hands head names the floor holder');

console.log('all floor head checks passed');
