/* The floor never crosses the wire.
 *
 * QUEUE row "The floor never crosses the wire". The premise, as this file pins
 * it:
 *
 *   the queue   `handFloor` is a module-level singleton of `ui/floor.ts`
 *               (`export const handFloor = new HandFloor()`). One page holds one
 *               copy of it, in one module registry.
 *   the frame   the page's dispatcher reads `{k:'floor', to}` and calls
 *               `handFloor.receive` on the queue of that page (handshake.ts,
 *               `sealedFloor`).
 *
 * This file builds five copies of `ui/floor.ts`, each behind a module object of
 * its own, and each copy is a page:
 *
 *   the copies  a grant on one copy is not read on the next.
 *   the gap     the module exports no function that moves a holder from one copy
 *               to another, so the only holder a page has is the one its own
 *               queue took.
 *   the frame   the frame call writes the holder of the copy that takes it, and
 *               no other copy.
 *   the holder  a page that takes a frame keeps its holder out of the queue, a
 *               repaint keeps it, and a holder gone from the facts frees it.
 *
 * The host page holds `floor: ana` and the page beside it holds nothing: that
 * one line is the defect this row names.
 *
 *   node client/tools/floor-wire-test.mjs
 *
 * The runner counts a FAIL line as a failure, even on exit 0. The gap below is
 * printed as one.
 *
 * These checks drive the module as it is. FLOOR_SRC points the build at another
 * copy of the sources.
 */
'use strict';

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
const srcDir = process.env.FLOOR_SRC
  ? path.resolve(process.env.FLOOR_SRC)
  : path.join(clientDir, 'src');
console.log('TREE ' + srcDir + ' (' + (process.env.FLOOR_SRC ? 'FLOOR_SRC' : 'default') + ')');

const { build } = await import('esbuild');

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-wire-'));
process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }));

// copy builds one copy of `ui/floor.ts` in an IIFE and loads it into a module
// object of its own. This is the shape of a page: one bundle, one registry. A
// second page is a second copy, and nothing is shared between the two.
async function copy(tag) {
  const factory = path.join(work, tag + '.cjs');
  await build({
    entryPoints: [path.join(srcDir, 'ui/floor.ts')],
    bundle: true,
    format: 'iife',
    globalName: '__floor',
    platform: 'neutral',
    logLevel: 'error',
    target: 'es2022',
    footer: { js: 'module.exports = __floor;' },
    outfile: factory,
  });
  const mod = { exports: {} };
  const doc = { querySelector: () => null, getElementById: () => null, createElement: () => null };
  new Function('module', 'document', fs.readFileSync(factory, 'utf8'))(mod, doc);
  return mod.exports;
}

let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails += 1;
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + extra);
}

// The gap, named on one line. A holder reaches a second page only when a frame
// carries it there, and a page shows the holder only of its own queue. The line
// starts with FAIL, so the runner reads this file as a failure while the gap is
// open. Delete it when a frame carries the holder, and the file goes green.
const GAP = 'a grant made on one page reaches no other page: the floor is state of one page';
console.log('FAIL  ' + GAP);

const HOST = '111111111111'; // the guest that made the room
const ANA = 'bbbbbbbbbbbb';
const BIA = 'cccccccccccc';

// The host's sealed grant is the frame the dispatcher reads: one kind and one
// target, in plain JSON so the padding ladder can carry it. This file checks the
// frame's shape, and the pages below check that it reaches them on its own.
const GRANT = { k: 'floor', to: ANA };
check(
  'a grant frame is one short plain-JSON object',
  JSON.stringify(GRANT) === '{"k":"floor","to":"bbbbbbbbbbbb"}' &&
    JSON.stringify(GRANT).length < 128,
  GRANT,
);

// FACTS are the hands a page holds, in raise order. `sync` is the call
// `paintHandQueue` makes on every repaint, so this is the state of a page when
// the frame arrives.
const FACTS = [
  { id: ANA, name: 'ana', ts: 100 },
  { id: BIA, name: 'bia', ts: 200 },
];
const seat = (page) => {
  page.handFloor.setHost((id) => id === HOST);
  page.handFloor.reset();
  page.handFloor.sync(FACTS);
};

const host = await copy('host');
const bob = await copy('bob');
const carol = await copy('carol');
const dave = await copy('dave');
const erin = await copy('erin');

// ---- the copies: a page holds its own holder, and no other page knows it
{
  check('two pages hold two queues', host.handFloor !== bob.handFloor);

  seat(host);
  check('the host page has ana at the head of its queue', host.handFloor.head() === ANA, {
    head: host.handFloor.head(),
  });
  const granted = host.handFloor.grant(HOST, ANA);
  check('the host page gives ana the floor', granted === true && host.handFloor.holder() === ANA, {
    granted,
    holder: host.handFloor.holder(),
  });

  seat(bob);
  check('the page beside it reads no holder', bob.handFloor.holder() === '', {
    holder: bob.handFloor.holder(),
  });

  // The defect, on one line: the host decided, and the room is not told.
  check(
    'the host page and the page beside it disagree about the floor',
    host.handFloor.holder() === ANA && bob.handFloor.holder() === '',
    { host: host.handFloor.holder(), bob: bob.handFloor.holder() },
  );
}

// ---- the gap: floor.ts exports no function that moves a holder to a page
//
// The exports, as one page holds them: the factory, the page's queue, and the
// paint. A function that carried a holder to another page would be a fourth
// name, and there is none.
{
  const names = Object.keys(host).sort();
  check(
    'the module exports no function that carries a holder',
    JSON.stringify(names) === '["createFloor","handFloor","paintFloor"]',
    { names },
  );
}

// ---- the frame: one call writes one page, and no other
{
  // `sealedFloor` calls `handFloor.receive(peer.id, obj.to)`.
  seat(carol);
  const taken = carol.handFloor.receive(HOST, GRANT.to);
  check(
    'the frame call writes the holder of the page that takes it',
    taken === true && carol.handFloor.holder() === ANA,
    { taken, holder: carol.handFloor.holder() },
  );

  seat(dave);
  check('a page that takes no frame is told by nobody', dave.handFloor.holder() === '', {
    holder: dave.handFloor.holder(),
  });
}

// ---- the power: a frame from a guest that is not the host takes nothing
{
  seat(erin);
  const refused = erin.handFloor.receive(BIA, ANA);
  check(
    'a floor frame from a guest that is not the host is refused',
    refused === false && erin.handFloor.holder() === '',
    { refused, holder: erin.handFloor.holder() },
  );
}

// ---- the holder: the floor is given, never inherited
{
  // The holder is out of the queue, so a repeated hand from that guest does not
  // put it back behind the hands it has already passed.
  carol.handFloor.raise(ANA, 'ana', 100);
  check('a told page keeps its holder out of the queue', carol.handFloor.head() === BIA, {
    head: carol.handFloor.head(),
  });
  // A repaint keeps a holder the facts still name, and a holder gone from the
  // facts frees the floor. No other page inherits it.
  carol.handFloor.sync(FACTS);
  check('a repaint keeps the floor on its holder', carol.handFloor.holder() === ANA, {
    holder: carol.handFloor.holder(),
  });
  carol.handFloor.sync([FACTS[1]]);
  check('a holder gone from the facts frees the floor', carol.handFloor.holder() === '');
  check('and the page that took no frame still holds nothing', dave.handFloor.holder() === '');
}

if (fails) {
  console.log(fails + ' check(s) failed');
  process.exitCode = 1;
} else {
  console.log('all floor wire checks passed');
}
