/* The strip of faces beside the map: how wide it is, and what that width follows.
 *
 * Issue 53: in world mode the map held the stage and a camera was a 16:9
 * thumbnail in a `clamp(132px, 24%, 188px)` column, which on a laptop is about
 * 174 x 79 px of face. The fix is one number with two values:
 *
 *   --rail-w       clamp(132px, 24%, 188px)   the column a lone camera had
 *   --rail-w-loud  clamp(200px, 30%, 360px)   while a peer's picture is in it
 *
 * This reads `static/style.css` (no browser, no layout engine) and pins the
 * four things a browser is too expensive to be asked on every run:
 *
 *   1. the two widths, and that the loud one is wider at *every* container
 *      width. The proof is the constants and not the two viewports: the loud
 *      floor (200 px) is above the base ceiling (188 px), so even the narrowest
 *      attention column beats the widest base column, and 30 % > 24 % keeps it
 *      ahead in between. The viewports are the arithmetic shown, not the
 *      argument;
 *   2. that nothing sets a width on the strip in pixels. A second number is how
 *      a cap creeps back in and wins on source order, and a tile that can not
 *      grow is exactly the bug;
 *   3. that the note on the map and the own preview read `var(--rail-w)` and do
 *      not spell the clamp out again. They did spell it out, in two places, and
 *      that drift is the half of the bug a browser would only find by eye;
 *   4. that the wide column is gated on a tile that is playing and is *not*
 *      this page's own, and that a guest with no camera never reaches the strip
 *      at all.
 *
 * What this can not see, and a browser still has to: that a routed peer's tile
 * really carries `.playing` when its picture lands, that `:has()` re-evaluates
 * when the class moves, and that the two columns measure what is computed here.
 *
 *   node client/tools/rail-size-test.mjs
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const css = stripComments(readFileSync(join(root, 'static', 'style.css'), 'utf8'));
const tilesSrc = readFileSync(join(root, 'client', 'src', 'video/tiles.ts'), 'utf8');
const indexSrc = readFileSync(join(root, 'static', 'index.html'), 'utf8');

// ---------------------------------------------------------------- the stylesheet
// A reader small enough to trust: comments out, every rule at every depth with
// the at-rule it sits in, declarations as a map. Nothing here understands the
// cascade beyond "the last one with this selector wins", which is all the strip
// needs and all this file should claim.
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

function parseDecls(body) {
  const out = new Map();
  for (const part of body.split(';')) {
    const at = part.indexOf(':');
    if (at < 0) continue;
    const prop = part.slice(0, at).trim().toLowerCase();
    if (prop) out.set(prop, part.slice(at + 1).trim());
  }
  return out;
}

function parseRules(text) {
  const rules = [];
  let i = 0;
  const walk = (media) => {
    let prelude = '';
    while (i < text.length) {
      const ch = text[i];
      if (ch === '{') {
        i += 1;
        const head = prelude.trim().replace(/\s+/g, ' ');
        prelude = '';
        if (head.startsWith('@')) {
          walk(head);
          continue;
        }
        let body = '';
        let depth = 1;
        while (i < text.length) {
          const c = text[i];
          if (c === '{') {
            depth += 1;
            body += c;
            i += 1;
          } else if (c === '}') {
            depth -= 1;
            i += 1;
            if (depth === 0) break;
            body += c;
          } else {
            body += c;
            i += 1;
          }
        }
        rules.push({ head, media, decls: parseDecls(body) });
      } else if (ch === '}') {
        i += 1;
        return;
      } else {
        prelude += ch;
        i += 1;
      }
    }
  };
  walk(null);
  return rules;
}

const RULES = parseRules(css);

const selectors = (head) =>
  head
    .split(',')
    .map((sel) => sel.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

// decl is one declaration as the page would see it: the last rule with exactly
// this selector, outside every media block unless a needle names one.
function decl(sel, prop, mediaNeedle = null) {
  let found;
  for (const rule of RULES) {
    if (mediaNeedle === null ? rule.media !== null : !(rule.media || '').includes(mediaNeedle))
      continue;
    if (!selectors(rule.head).includes(sel)) continue;
    if (rule.decls.has(prop)) found = rule.decls.get(prop);
  }
  return found;
}

const px = (value, where) => {
  const m = /(-?\d+(?:\.\d+)?)px/.exec(value || '');
  assert.ok(m, `no px length in ${where}: ${JSON.stringify(value)}`);
  return Number(m[1]);
};

// ---------------------------------------------------------------- clamp and %%
// A clamp() as CSS evaluates it: max(floor, min(preferred, ceiling)). The rail's
// percentage resolves against its containing block's width, so a width is a
// function of that width and nothing else.
function parseClamp(value, where) {
  assert.ok(value, `${where} is not declared`);
  const m = /^clamp\(\s*([^,]+?)\s*,\s*([^,]+?)\s*,\s*([^)]+?)\s*\)$/.exec(value.trim());
  assert.ok(m, `${where} is not a single clamp(): ${JSON.stringify(value)}`);
  const length = (text, what) => {
    const t = text.trim();
    const p = /^(\d+(?:\.\d+)?)px$/.exec(t);
    if (p) return { kind: 'px', n: Number(p[1]) };
    const q = /^(\d+(?:\.\d+)?)%$/.exec(t);
    if (q) return { kind: 'pct', n: Number(q[1]) };
    assert.fail(`${where}: the ${what} is neither px nor %, it is ${JSON.stringify(t)}`);
    return null;
  };
  const lo = length(m[1], 'floor');
  const pref = length(m[2], 'preferred');
  const hi = length(m[3], 'ceiling');
  assert.equal(lo.kind, 'px', `${where}: the floor has to be a length, not a share`);
  assert.equal(hi.kind, 'px', `${where}: the ceiling has to be a length, not a share`);
  return { lo, pref, hi, text: value.trim() };
}

const width = (container, k) => {
  const preferred = k.pref.kind === 'pct' ? (k.pref.n / 100) * container : k.pref.n;
  return Math.max(k.lo.n, Math.min(preferred, k.hi.n));
};

const BASE = parseClamp(decl('.grid', '--rail-w'), '--rail-w on .grid');
const LOUD = parseClamp(decl('.grid', '--rail-w-loud'), '--rail-w-loud on .grid');

// The chain the percentage is a share of, read from the stylesheet instead of
// assumed: the stage body's padding, the room row's gap, the fixed side column,
// and the grid's own frame. A wider chat column moves these numbers with it.
const MODEL = {
  bodyPad: px(decl('.stage .stage-body', 'padding'), '.stage .stage-body padding'),
  rowGap: px(decl('.room-row', 'gap'), '.room-row gap'),
  side: px(decl('.side', 'flex'), '.side flex'),
  gridPad: px(decl('.grid', 'padding'), '.grid padding'),
  gridBorder: px(decl('.grid', 'border'), '.grid border'),
};

const worldViewWidth = (viewport) =>
  viewport -
  2 * MODEL.bodyPad -
  MODEL.side -
  MODEL.rowGap -
  2 * MODEL.gridBorder -
  2 * MODEL.gridPad;

// A picture in the strip, from the strip's width outwards: the rail's border and
// padding, the tile's border, the 16:9 of the tile, and the name bar under it.
const FRAME = {
  railBorder: px(decl('.world-rail', 'border'), '.world-rail border'),
  railPad: px(decl('.world-rail', 'padding'), '.world-rail padding'),
  // The strip tile does not restate its border: it inherits the 2 px frame of
  // every tile, so the lookup falls back to `.tile` rather than assuming zero.
  tileBorder: px(decl('.world-rail .tile', 'border') ?? decl('.tile', 'border'), '.tile border'),
  tag: px(decl('.world-rail .tile .tag', 'height'), '.world-rail .tile .tag height'),
};

const ratioText = decl('.world-rail .tile', 'aspect-ratio');
const ratioMatch = /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(ratioText || '');
assert.ok(ratioMatch, `the strip tile has no plain aspect-ratio: ${JSON.stringify(ratioText)}`);
const RATIO = Number(ratioMatch[1]) / Number(ratioMatch[2]);

function picture(railWidth) {
  // box-sizing is border-box for the whole tree, so the tile's 16:9 is the frame
  // it draws in: the border comes out of the height, and the tag out of that.
  const tile = railWidth - 2 * (FRAME.railBorder + FRAME.railPad);
  const frameH = tile / RATIO;
  return { w: tile - 2 * FRAME.tileBorder, h: frameH - 2 * FRAME.tileBorder - FRAME.tag };
}

const round = (n) => Math.round(n * 10) / 10;

// The wide layout is the column: wider than 760 px and wider than 5:4. Anything
// else is the row along the bottom, where the strip's width is its content's.
const columnLayout = (vw, vh) => vw > 760 && vw / vh > 5 / 4;

// ---------------------------------------------------------------- the widths
test('the strip has two widths, and the base is the column it always had', () => {
  assert.deepEqual(
    [BASE.lo.n, BASE.pref.n, BASE.hi.n],
    [132, 24, 188],
    `--rail-w is ${BASE.text}: a lone camera keeps the 132px / 24% / 188px box, ` +
      'because widening the base would take the map from everybody to fix a call ' +
      'that is not happening',
  );
  assert.deepEqual(
    [LOUD.lo.n, LOUD.pref.n, LOUD.hi.n],
    [200, 30, 360],
    `--rail-w-loud is ${LOUD.text}: the attention column`,
  );
  // Both are plain clamps of a length floor, a share and a length ceiling: a
  // calc() or a max() here would move the arithmetic this file does.
  assert.equal(BASE.pref.kind, 'pct');
  assert.equal(LOUD.pref.kind, 'pct');
});

test('the loud width is strictly wider at every container width', () => {
  // The argument, as arithmetic: the loud floor is above the base ceiling, so
  // the narrowest attention column already beats the widest base column, and the
  // share only pulls further ahead above that. No viewport check is needed for
  // "every" to hold, which is why the two viewports below are illustration.
  assert.ok(
    LOUD.lo.n > BASE.hi.n,
    `the loud floor ${LOUD.lo.n} has to exceed the base ceiling ${BASE.hi.n}, ` +
      'or some container width has the two columns the same size',
  );
  assert.ok(LOUD.pref.n > BASE.pref.n, 'the loud share has to be the larger one');
  assert.ok(LOUD.hi.n > BASE.hi.n, 'the loud ceiling has to be the larger one');

  const equal = [];
  for (let container = 0; container <= 4000; container += 1) {
    if (!(width(container, LOUD) > width(container, BASE))) equal.push(container);
  }
  assert.deepEqual(
    equal.slice(0, 8),
    [],
    `at a ${equal[0]} px containing block the two columns are not in order`,
  );
  // The two ends of both clamps, named, because a sweep is easy to trust and
  // hard to read in a failure.
  assert.equal(width(0, BASE), 132);
  assert.equal(width(4000, BASE), 188);
  assert.equal(width(0, LOUD), 200);
  assert.equal(width(4000, LOUD), 360);
});

test('1366x768 and 1920x1080: the face roughly doubles', () => {
  const lines = [];
  for (const [vw, vh] of [
    [1366, 768],
    [1920, 1080],
  ]) {
    assert.ok(
      columnLayout(vw, vh),
      `${vw}x${vh} is the narrow layout, where the strip is a row and the ` +
        'attention width is deliberately a column rule',
    );
    const container = worldViewWidth(vw);
    const base = width(container, BASE);
    const loud = width(container, LOUD);
    const small = picture(base);
    const big = picture(loud);
    lines.push(
      `${vw}x${vh}: containing block ${container} px ` +
        `(viewport ${vw} - side ${MODEL.side} - gaps ${MODEL.rowGap} ` +
        `- body padding ${2 * MODEL.bodyPad} - grid frame ${2 * MODEL.gridBorder + 2 * MODEL.gridPad})\n` +
        `  base ${round(base)} px = clamp(${BASE.lo.n}, 24% of ${container} = ` +
        `${round((container * BASE.pref.n) / 100)}, ${BASE.hi.n})` +
        `  -> picture ${Math.round(small.w)} x ${Math.round(small.h)}\n` +
        `  loud ${round(loud)} px = clamp(${LOUD.lo.n}, 30% of ${container} = ` +
        `${round((container * LOUD.pref.n) / 100)}, ${LOUD.hi.n})` +
        `  -> picture ${Math.round(big.w)} x ${Math.round(big.h)}` +
        `  (${round(big.w / small.w)}x wide)`,
    );
    assert.ok(
      big.w > small.w * 1.4,
      `at ${vw}x${vh} the loud picture is ${Math.round(big.w)} px against ` +
        `${Math.round(small.w)}: a wider column that does not draw a bigger face ` +
        'is the same thumbnail with more margin',
    );
    // The column takes the width from the map and the tile's height follows the
    // width, so the strip is a bigger face and not a taller list.
    assert.ok(big.h > small.h);
  }
  console.log(lines.join('\n'));
});

// ---------------------------------------------------------------- no second cap
test('nothing caps the strip at a fixed pixel width', () => {
  // Every rule that touches the strip or a tile inside it. A px width or a px
  // max-width is a cap: it wins on source order against a var() the author did
  // not notice, and a tile pinned at 178 px is the reported bug.
  const bad = [];
  for (const rule of RULES) {
    const sels = selectors(rule.head);
    if (!sels.some((sel) => sel.includes('.world-rail'))) continue;
    for (const prop of ['width', 'max-width', 'min-width']) {
      const value = rule.decls.get(prop);
      if (!value) continue;
      // A min-width of 0 is the flex floor that lets the strip shrink, not a cap.
      if (prop === 'min-width' && /^0(px)?$/.test(value)) continue;
      if (/var\(--rail-w(-loud)?\)/.test(value)) continue;
      if (/\d(px|rem|em)\b/.test(value)) bad.push(`${rule.head} { ${prop}: ${value} }`);
    }
  }
  assert.deepEqual(bad, [], 'these rules set a fixed length on the strip');

  // And the tile inside the strip is sized by the strip, not the other way round.
  assert.equal(decl('.world-rail .tile', 'width'), '100%');
  assert.equal(decl('.world-rail', 'width'), 'var(--rail-w)');
  assert.equal(decl('.world-rail', 'max-height'), '100%');
});

// ---------------------------------------------------------------- one number
test('the note on the map and the own preview read the same number', () => {
  const note = decl('.world-view:has(.world-rail:not([hidden])) .world-note', 'right');
  const pip = decl('.room-row:has(.world-view:not([hidden])) .self-pip[data-corner="tr"]', 'right');
  for (const [name, value] of [
    ['the note on the map', note],
    ['the own preview', pip],
  ]) {
    assert.ok(value, `${name} has no right offset beside the strip`);
    assert.match(value, /var\(--rail-w\)/, `${name} does not read the strip width: ${value}`);
    assert.ok(
      !/clamp\(/.test(value),
      `${name} spells the clamp out again, which is the drift that was fixed: ${value}`,
    );
  }
  // The clamp is written once in the file. A second copy is a number that
  // agrees with nothing, and the two readers above are where it used to be.
  const copies = css.split(BASE.text).length - 1;
  assert.equal(copies, 1, `the base clamp appears ${copies} times, it has to be defined once`);
  assert.equal(css.split(LOUD.text).length - 1, 1, 'the loud clamp has to be defined once');

  // The family rule lives on .grid and nowhere else: the preview is a sibling of
  // the map inside #grid, so a variable set inside .world-view would never reach
  // it. The order in the markup is what makes .grid the right place.
  const setsBase = RULES.filter((r) => r.decls.get('--rail-w') === BASE.text);
  assert.equal(setsBase.length, 1, 'exactly one rule defines --rail-w');
  assert.deepEqual(selectors(setsBase[0].head), ['.grid']);
  assert.ok(
    indexSrc.indexOf('id="grid"') < indexSrc.indexOf('id="self-pip"') &&
      indexSrc.includes('id="self-pip"'),
    'the preview is no longer inside #grid, so the number set there never reaches it',
  );
});

// ---------------------------------------------------------------- the gate
test('the wide column is gated on a peer picture that is playing', () => {
  const widens = RULES.filter((rule) =>
    selectors(rule.head).some(
      (sel) => rule.decls.get('--rail-w') === 'var(--rail-w-loud)' && sel.startsWith('.grid:has('),
    ),
  );
  assert.equal(widens.length, 1, 'exactly one rule widens the strip, and it is a :has() on .grid');
  assert.equal(widens[0].media, null, 'the attention width is the wide layout only');
  const guard = selectors(widens[0].head)[0];

  assert.ok(
    guard.includes('.world-rail:not([hidden])'),
    `the gate does not require a strip that is showing: ${guard}`,
  );
  assert.ok(
    guard.includes('.tile.playing'),
    `the gate does not require a picture that is drawing (.playing is set by ` +
      `paintPeerVideo and cleared by dropPeerCamera): ${guard}`,
  );
  assert.ok(
    guard.includes(':not([data-local])'),
    `the gate would widen the strip for this page's own camera, which is not ` +
      `attention: ${guard}`,
  );
  // A head count is the other way to widen it, and the wrong one: a strip of
  // three silent guests would take the map and show nothing. `data-count` still
  // says how many tiles are in the strip (a lone one aligns to the top), but it
  // no longer sets a width: `auto` in the narrow layout is the row sizing itself,
  // and anything that carries the variable or a length would be a second number.
  for (const rule of RULES) {
    if (!rule.head.includes('.world-rail[data-count')) continue;
    for (const prop of ['width', 'max-width']) {
      const value = rule.decls.get(prop);
      if (value === undefined) continue;
      assert.ok(
        value === 'auto' || /var\(--rail-w/.test(value),
        `the strip is sized by data-count again, which is a head count: ` +
          `${rule.head} { ${prop}: ${value} }`,
      );
    }
  }
  // `.playing` and `[data-local]` are the page's own names, and a gate spelled
  // with a class nobody sets is a rule that never fires.
  const devices = readFileSync(join(root, 'client', 'src', 'audio/devices.ts'), 'utf8');
  assert.match(devices, /classList\.add\('playing'\)/, 'nothing sets .playing any more');
  assert.match(devices, /dropPeerCamera[\s\S]*?classList\.remove\('playing'\)/);
  assert.match(
    tilesSrc,
    // Either access form: an index signature is read by dot or by bracket and
    // both compile to the same property write.
    /dataset(?:\.local|\[['"]local['"]\]) = 'yes'/,
    'the own tile no longer marks itself local',
  );
});

// ---------------------------------------------------------------- voice only
test('a guest with no camera never enters the strip', () => {
  // The member list keeps a 22 px row for a guest whose only presence is a
  // voice. That row is where a guest without a picture stays, and the strip
  // beside the map is not a second place to put them.
  assert.equal(
    decl('.plist-row', 'min-height'),
    '22px',
    'the member row lost its 22 px, so a voice-only guest has nowhere to be',
  );

  const rail = functionBody(tilesSrc, 'layoutWorldRail');
  assert.match(
    rail,
    /tileHasPicture\(tile\)/,
    'layoutWorldRail no longer asks whether a tile holds a picture, so a voice ' +
      'tile with a black box goes into the strip',
  );
  assert.match(rail, /rail\.hidden = want\.length === 0/, 'the empty strip has to stay collapsed');

  // And the question itself counts a live, unmuted track: a camera that is off,
  // a muted track and a stopped track all say no.
  const has = functionBody(tilesSrc, 'tileHasPicture');
  assert.match(has, /readyState === 'live'/);
  assert.match(has, /!track\.muted/);
  assert.match(
    has,
    /camoff/,
    'a tile whose camera is off still has a video element and no picture',
  );
});

// ---------------------------------------------------------------- the row
test('the narrow layout keeps its own size', () => {
  // On a short box the strip is a row along the bottom and the tile is sized by
  // the height of that row: a wider row only scrolls more pictures, so the
  // attention width must not reach it.
  const narrow = '(max-width: 760px)';
  assert.equal(
    decl('.world-rail', 'flex-direction', narrow),
    'row',
    'the narrow layout stopped being a row',
  );
  assert.equal(
    decl('.world-rail', 'width', narrow),
    'auto',
    'the narrow strip sets a width, so the column width leaks into the row',
  );
  assert.equal(
    decl('.world-rail', 'max-height', narrow),
    '34%',
    'the row lost the 34% it gives the map the rest of the height with',
  );
  // No rule inside that media block redefines the width: the two numbers stay a
  // column rule and nothing else.
  for (const rule of RULES) {
    if (!(rule.media || '').includes(narrow)) continue;
    if (!selectors(rule.head).some((sel) => sel.includes('.world-rail'))) continue;
    assert.ok(
      !rule.decls.has('--rail-w') && !rule.decls.has('--rail-w-loud'),
      `a narrow rule redefines the strip width: ${rule.head}`,
    );
  }
});

// ---------------------------------------------------------------- source text
// functionBody is the body of a top-level function in a TypeScript module: from
// its opening brace to the one that closes it. Good enough for a function whose
// braces are not inside a string or a template, which is how these are written.
function functionBody(source, name) {
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is not in the source any more`);
  const open = source.indexOf('{', at);
  assert.ok(open >= 0, `${name} has no body`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  assert.fail(`${name} is not closed`);
  return '';
}

// The two numbers a browser has to see for itself, worked out once so the
// message can not drift from the arithmetic.
const LAPTOP = worldViewWidth(1366);

test('what a browser still has to confirm', () => {
  console.log(
    'a browser still has to confirm: a routed peer tile carries .playing, the ' +
      ':has() follows that class both ways, and a 1366x768 window measures ' +
      `${round(width(LAPTOP, BASE))} px for a lone camera and ` +
      `${round(width(LAPTOP, LOUD))} px while a face is in the strip. Nothing ` +
      'here draws a pixel, so the two widths above are arithmetic and not a ' +
      'measurement.',
  );
});
