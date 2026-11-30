// The signaling vocabulary, pinned across the Go/TS boundary — the client half.
//
//   npm --prefix client test -- protocol-wire
//
// The plan's item 11 is "one wire vocabulary per language, pinned across them".
// The end state is a `const` block in Go and a table in `client/src/base/
// protocol.ts`, with a test that reads both. That migration is a follow-up (the
// design is docs/PROTOCOL.md); this file is the pin that lands first, and it is
// deliberately a READER: it changes no production code, so it cannot regress the
// wire, and it turns a rename on either side into a named failure instead of a
// dropped frame in a browser suite that may not cover the path.
//
// What it asserts, and why each is the measured value and not the hoped-for one:
//
//   - the words the client SENDS (`send({ t: '…' })`) are a subset of the frame
//     kinds the server accepts, read from the Go switch;
//   - the words the client RECEIVES (every `case '…'` of the dispatcher, plus
//     the pre-switch `msg.t === 'error'`) are exactly the kinds the server
//     writes, read from `serverMsg{T: "…"}`;
//   - every error code the server can emit (`Code: "…"`) is handled by the
//     client — as an ERROR_LINES key or a named special case — and every
//     ERROR_LINES key is a code the server can emit.
//
// That last one already found something real: the server emits `bad-frame` (an
// `enc` payload that is not a JSON string) and the client handled neither that
// code nor any other it does not know, so the failure was silence. The line in
// signaling.ts `ERROR_LINES` is the fix, and the recorded-drift entry went with
// it. The UNHANDLED map stays empty: a gap that is not recorded fails, and a
// recorded one fails the moment it stops being true, so recording is forced
// rather than forgotten and the record cannot outlive the gap.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const clientDir = resolve(here, '..');
const root = resolve(clientDir, '..');
const srcDir = join(clientDir, 'src');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS ' + name);
  else {
    fails += 1;
    console.log('FAIL ' + name + (detail === undefined ? '' : ' [' + JSON.stringify(detail) + ']'));
  }
}

// The server side: the switch arms of the room's frame router, the kinds every
// `serverMsg{T: …}` writes, and the codes every `Code: …` writes. Reading the
// Go source is what the `*_bounds_test.go` files already do, from the other end.
const goFiles = readdirSync(root).filter((n) => n.endsWith('.go') && !n.endsWith('_test.go'));
const goSrc = goFiles.map((n) => readFileSync(join(root, n), 'utf8')).join('\n');

// `case "a", "b":` arms of the room router; the refused kinds are named here too.
const SERVER_ACCEPTS = new Set();
for (const m of goSrc.matchAll(/^\s*case ((?:"[a-z-]+"(?:, )?)+):/gm)) {
  for (const w of m[1].matchAll(/"([a-z-]+)"/g)) SERVER_ACCEPTS.add(w[1]);
}
// Join and the relay ask are gated before the switch, each with its own word.
for (const m of goSrc.matchAll(/m\.T != "([a-z-]+)"/g)) SERVER_ACCEPTS.add(m[1]);

// The kinds the server writes. Most are `serverMsg{T: "…"}`, but `enc` is not:
// the relay forwards it by hand-building `{"t":"enc",…}` in `encFrame`, because
// it is opaque and never decoded. Both forms are read, so a forwarded kind is in
// the written set and the dispatcher side does not call it unknown.
const SERVER_WRITES = new Set();
for (const m of goSrc.matchAll(/\bT: "([a-z-]+)"/g)) SERVER_WRITES.add(m[1]);
for (const m of goSrc.matchAll(/\{"t":"([a-z-]+)"/g)) SERVER_WRITES.add(m[1]);

// The codes the server can put on an error frame. Two shapes: a literal
// `Code: "…"`, and a literal handed to `tooBig(p, "…")` (which writes the code
// it is given). Reading only the first is how `too-big` and `bad-frame` hid.
const SERVER_CODES = new Set();
for (const m of goSrc.matchAll(/\bCode: "([a-z-]+)"/g)) SERVER_CODES.add(m[1]);
for (const m of goSrc.matchAll(/\btooBig\(\s*[^,]+,\s*"([a-z-]+)"\s*\)/g)) SERVER_CODES.add(m[1]);

// The client side: every send site and every dispatch arm, across the tree.
const tsFiles = [];
(function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) walk(p);
    else if (entry.name.endsWith('.ts')) tsFiles.push(p);
  }
})(srcDir);

const SENT = new Set();
const RECEIVED = new Set();
for (const path of tsFiles) {
  const text = readFileSync(path, 'utf8');
  for (const m of text.matchAll(/\bsend\(\s*\{\s*t:\s*'([a-z-]+)'/g)) SENT.add(m[1]);
  // The signaling vocabulary's receive side is the dispatcher: `signaling.ts`
  // `switch (msg.t)` and the `msg.t === '…'` checks around it. A `case '…':` in
  // a sealed-message handler or a data-channel frame handler is a different
  // channel (`frame.ts` `type ===`, `files.ts` `frame.t === 'pos'`) and is not
  // this vocabulary, so it is read only inside a module that dispatches on
  // `msg.t`.
  if (!/switch\s*\(\s*msg\.t\s*\)/.test(text)) continue;
  for (const m of text.matchAll(/case '([a-z-]+)':/g)) RECEIVED.add(m[1]);
  for (const m of text.matchAll(/msg\.t\s*===\s*'([a-z-]+)'/g)) RECEIVED.add(m[1]);
}

// ERROR_LINES' keys, read from the client's own table.
const signaling = readFileSync(join(srcDir, 'p2p', 'signaling.ts'), 'utf8');
const errorBlock = /const ERROR_LINES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(signaling);
const ERROR_KEYS = new Set();
if (errorBlock) for (const m of errorBlock[1].matchAll(/'([a-z-]+)':/g)) ERROR_KEYS.add(m[1]);
// Codes the client handles outside the table, by name.
const SPECIAL = new Set();
for (const m of signaling.matchAll(/msg\.code\s*===\s*'([a-z-]+)'/g)) SPECIAL.add(m[1]);

// The recorded, explained drift, keyed by the side that is short:
//
//   server → client   a code the server emits that the client handles neither
//                     in ERROR_LINES nor as a special case. Today: none.
//                     `bad-frame` was the first entry here; the line in
//                     signaling.ts ERROR_LINES resolved it, and deleting the
//                     entry was part of that change.
//   client → server   an ERROR_LINES line with no Go emitter. Today: none.
//
// An entry fails the moment it stops being true (the server stops emitting it,
// or the client starts handling it), so resolving the drift means deleting the
// entry in the same change, not letting it rot into a permanent excuse.
const UNHANDLED = {};
const ORPHAN_LINE = {};

const missing = (want, have) => [...want].filter((x) => !have.has(x)).sort();

// The client must not send a word the server does not accept, and must not
// receive a word the server does not write. A word in the server set the client
// does not use is fine: `ping`/`pong`, `leave` and the refused kinds are the
// server's to read or answer.
const sentButRefused = missing(SENT, SERVER_ACCEPTS);
const recvUnknown = missing(RECEIVED, SERVER_WRITES);

check('every frame the client sends is a kind the server accepts', sentButRefused.length === 0, {
  refused: sentButRefused,
  sent: [...SENT].sort(),
  accepted: [...SERVER_ACCEPTS].sort(),
});
check('every frame the client dispatches is a kind the server writes', recvUnknown.length === 0, {
  unknown: recvUnknown,
  received: [...RECEIVED].sort(),
  written: [...SERVER_WRITES].sort(),
});

// A code the server can emit must have a line (ERROR_LINES) or a special case,
// or be a recorded drift. The drift map is empty today because `bad-frame` is
// handled (signaling.ts ERROR_LINES); it stays here because a future gap should
// be recorded with its reason and fail the moment it stops being true, not
// pass as a silent unknown.
const handled = new Set([...ERROR_KEYS, ...SPECIAL]);
const unhandled = missing(SERVER_CODES, handled).filter((c) => !(c in UNHANDLED));
check(
  'every error code the server emits is handled by the client, or a recorded drift',
  unhandled.length === 0,
  {
    unhandled,
    emitted: [...SERVER_CODES].sort(),
    errorLines: [...ERROR_KEYS].sort(),
    special: [...SPECIAL].sort(),
  },
);

// And the other way: every line the client has is a code the server emits, or a
// recorded drift.
const orphanLines = missing(ERROR_KEYS, SERVER_CODES).filter((c) => !(c in ORPHAN_LINE));
check(
  'every client error line is a code the server emits, or a recorded drift',
  orphanLines.length === 0,
  {
    orphanLines,
    emitted: [...SERVER_CODES].sort(),
    errorLines: [...ERROR_KEYS].sort(),
  },
);

// The recorded drifts must still be drifts. A code recorded as unhandled that the
// client now handles, or one recorded as unemitted that the server now emits, is
// stale and has to be deleted in the change that fixed it.
const staleUnhandled = Object.keys(UNHANDLED).filter((c) => !SERVER_CODES.has(c) || handled.has(c));
const staleOrphan = Object.keys(ORPHAN_LINE).filter(
  (c) => !ERROR_KEYS.has(c) || SERVER_CODES.has(c),
);
check(
  'no recorded drift has been resolved and left behind',
  staleUnhandled.length + staleOrphan.length === 0,
  {
    stale: [...staleUnhandled, ...staleOrphan],
  },
);

// The peer-id shape is the sibling pin and is cheap to carry here: the server
// mints six bytes as lowercase hex, and the client accepts exactly twelve
// lowercase hex. If the server's byte count changes, every peer id is refused on
// every client and the room looks empty.
const newPeerID = /func newPeerID\(\) \(string, error\) \{([\s\S]*?)\n\}/.exec(goSrc)?.[1] ?? '';
const PEER_ID_BYTES = Number(/make\(\[\]byte, (\d+)\)/.exec(newPeerID)?.[1] ?? 0);
const peerRe = /export const PEER_ID = \/\^\[0-9a-f\]\{(\d+)\}\$\/;/.exec(
  readFileSync(join(srcDir, 'state', 'config.ts'), 'utf8'),
);
check(
  'the client PEER_ID is the hex the server mints (' + PEER_ID_BYTES + ' bytes)',
  !!peerRe && Number(peerRe[1]) === PEER_ID_BYTES * 2,
  { mintedBytes: PEER_ID_BYTES, clientHex: peerRe ? Number(peerRe[1]) : null },
);

// A guard for the reader: the sets above are the measured contract, so an empty
// read (a moved file, a renamed field) fails here rather than passing vacuously.
check(
  'the Go vocabulary was found (not an empty read)',
  SERVER_WRITES.size >= 5 && SERVER_ACCEPTS.size >= 5,
  {
    writes: SERVER_WRITES.size,
    accepts: SERVER_ACCEPTS.size,
  },
);
check('the client vocabulary was found (not an empty read)', SENT.size >= 5 && RECEIVED.size >= 5, {
  sent: SENT.size,
  received: RECEIVED.size,
});

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS (' + relative(root, join(here, 'protocol-wire-test.mjs')) + ')');
