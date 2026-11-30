/* The paint hook of the floor: the head, the panel and the marked row.
 *
 * `floor-test.mjs` pins the queue as a data structure: raise order, the grant,
 * the drop. It builds its own queue through `createFloor`, so it says nothing
 * about `paintFloor`. A `return` at the top of `paintFloor` left every check in
 * `floor-test.mjs` green. This file closes that hole and drives the shipped
 * function:
 *
 *   the head     with a floor held, the head of the panel names the holder;
 *                with no floor, it says hands up
 *   the panel    a floor held shows the panel, even with an empty queue
 *   the row      the row of the holder carries `hq-floor`, and no other row does
 *
 * `pair-harness` supplies the DOM and the browser globals the client reads at
 * load. `PAIR_SRC` points the bundle at another copy of the sources, which is
 * how this file is shown to fail on the code before its change.
 *
 *   node client/tools/floor-paint-test.mjs
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, element, report } from './pair-harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = process.env.PAIR_SRC
  ? path.resolve(process.env.PAIR_SRC)
  : path.join(clientDir, 'src');

const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-paint-'));
process.on('exit', () => fs.rmSync(bundleDir, { recursive: true, force: true }));

const { build } = await import('esbuild');
const bundle = path.join(bundleDir, 'floor.mjs');
await build({
  entryPoints: [path.join(srcDir, 'ui/floor.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error',
  outfile: bundle,
});

const { handFloor, paintFloor } = await import(bundle);

const HOST = 'aaaaaaaaaaaa';
const ANA = 'bbbbbbbbbbbb';
const BIA = 'cccccccccccc';

handFloor.setHost((id) => id === HOST);
handFloor.sync([
  { id: ANA, name: 'ana', ts: 100 },
  { id: BIA, name: 'bia', ts: 200 },
]);

// The panel as `index.html` builds it: the aside, its head and its list.
const panel = element('hand-queue');
const head = element('hq-head');
head.className = 'hq-head';
const list = element('hand-queue-list');
panel.appendChild(head);
panel.appendChild(list);

function rows(ids) {
  list.replaceChildren();
  for (const id of ids) {
    const li = element('floor-row-' + id);
    li.className = 'hq-row';
    li.setAttribute('data-peer', id);
    realToggle(li);
    list.appendChild(li);
  }
}

// paintFloor asks `querySelector('#hand-queue .hq-head')`. The harness answers a
// compound selector with null, so this stub answers the one form the function
// reads: the head under the raised-hands panel. Real nodes have a `classList`,
// and the harness node stub has none, so each row gets one.
const dom = globalThis.document;
const asked = dom.querySelector;
dom.querySelector = (selector) =>
  String(selector) === '#hand-queue .hq-head' ? head : asked(selector);
const realToggle = (node) => {
  if (node.__realClassList) return;
  node.__realClassList = true;
  const set = new Set(
    String(node.className || '')
      .split(/\s+/)
      .filter(Boolean),
  );
  node.classList = {
    add: (name) => set.add(name),
    remove: (name) => set.delete(name),
    contains: (name) => set.has(name),
    toggle: (name, on) => (on ? set.add(name) : set.delete(name)),
    replace: () => {},
  };
};

const marked = (id) => element('floor-row-' + id).classList.contains('hq-floor');

// ---- no floor: the head says hands up, and no row is the floor
{
  panel.hidden = true;
  rows([ANA, BIA]);
  paintFloor();
  check('with no floor the head says hands up', head.textContent === 'hands up', {
    head: head.textContent,
  });
  check('and no row is marked as the floor', !marked(ANA) && !marked(BIA));
}

// ---- a floor held: the head names the holder, the panel shows, one row is marked
{
  handFloor.grant(HOST, ANA);
  panel.hidden = true;
  rows([ANA, BIA]);
  paintFloor();
  check('the head names the floor holder', head.textContent === 'floor: ana', {
    head: head.textContent,
  });
  check('a held floor shows the panel', panel.hidden === false);
  check('the row of the holder is marked', marked(ANA) === true);
  check('and a row that is not the holder is not marked', marked(BIA) === false);
}

// ---- the floor goes: the mark goes with it
{
  handFloor.lower(ANA);
  rows([ANA, BIA]);
  paintFloor();
  check('a lowered floor reads hands up again', head.textContent === 'hands up', {
    head: head.textContent,
  });
  check('and its row is no longer marked', marked(ANA) === false);
}

report();
