/* A door writes the whole room flow, and the room flow keeps no dead words.
 *
 * The debt audit of the door (a WorkAdventure map link is a room change) found
 * the seam the door joins through opening the next room with a passphrase that
 * was always empty: `Leave` read it through a cast from a `state.pass` that no
 * file declares or writes, so a password-protected room was opened with the one
 * fixed key of an open room and the guest paired with nobody. Two other words
 * drifted with it — an unused `was` in `leave` and a `PART_PREFIX` block that said
 * the opposite of the code.
 *
 * A join needs pq.wasm, a browser identity and a socket, and a test has none of
 * the three. What it can read, and what this file reads, is the room flow's own
 * text: that the passphrase the door opens with is the one the page joined with,
 * and that nothing in the two functions reads a field the page does not have.
 * The join this file can not run is `room-kind-test`'s and `room-api-test`'s,
 * and the one line here is the word the door hands it.
 *
 *   node client/tools/door-pass-test.mjs
 *   DOOR_PASS_SRC=/path/to/an/older/src node client/tools/door-pass-test.mjs
 */
'use strict';

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(here, '..');
// DOOR_PASS_SRC points this file at another copy of the sources, which is how it
// is run against a tree before the change and shown to fail on it.
const srcDir = process.env.DOOR_PASS_SRC
  ? path.resolve(process.env.DOOR_PASS_SRC)
  : path.join(clientDir, 'src');
const src = (name) => path.join(srcDir, name);

let fails = 0;
function check(name, ok, detail) {
  const extra = detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']';
  if (ok) console.log('PASS ' + name + extra);
  else {
    fails++;
    console.log('FAIL ' + name + extra);
  }
}

const roomDir = path.dirname(src('room/room.tsx'));
const text = (name) => fs.readFileSync(path.join(roomDir, name), 'utf8');
const room = text('room.ts');
const world = text('roomworld.ts');
const state = text('../state/state.ts');
// one answers the body of a top-level function, from its first line to the `}`
// that closes it at column zero. The room flow is written in that shape.
function one(source, head) {
  const at = source.indexOf(head);
  if (at < 0) return '';
  const end = source.indexOf('\n}\n', at);
  return source.slice(at, end < 0 ? undefined : end + 3);
}

const enterRoom = one(room, 'export async function enterRoom(');
const leaveFor = one(room, 'function leaveFor(');
const leave = one(room, 'export function leave(');
check('the room flow is where this file reads it', !!enterRoom && !!leaveFor && !!leave, {
  enterRoom: !!enterRoom,
  leaveFor: !!leaveFor,
  leave: !!leave,
});

// The passphrase lives in the room flow and in no state field: `state.ts` has no
// `pass`, so a cast at `state['pass']` is a read of nothing.
check(
  'the passphrase is not read through a cast on state',
  !/as unknown as Record<string, unknown>\)\['pass'\]/.test(leaveFor) && !/state\.pass/.test(leaveFor),
  leaveFor.slice(0, 80),
);
{
  const body = one(state, 'export const state = {');
  check('and nothing in the page declares a state pass', !/^\s*pass:/m.test(body), 'state.ts');
}
check(
  'the passphrase the join was handed is kept by the room flow',
  /joinedPass = String\(pass \|\| ''\)/.test(enterRoom),
  enterRoom.slice(0, 120),
);
// The door reads it before it leaves: `leave` clears it, so the order is the
// whole of the rule.
check(
  'and the door reads it before it leaves',
  /const pass = joinedPass;/.test(leaveFor) &&
    leaveFor.indexOf('const pass = joinedPass;') < leaveFor.indexOf("leave("),
  leaveFor.slice(0, 200),
);
check(
  'and it opens the room it names with that one',
  /enterRoom\(room, pass, start \|\| ''\)/.test(leaveFor),
  leaveFor.slice(-120),
);
check(
  'and leaving clears it, so the next join is never the last one',
  /joinedPass = '';/.test(leave),
  leave.slice(0, 120),
);

// The unused word: `leave` read `state.room` into a `was` it never used, and two
// statements shared a line.
// The room `leave` remembers is the one the lobby field gets back at the end of
// it, so the only question is whether it is read at all.
{
  const reads = leave.split('const was = state.room;').length - 1;
  const uses = leave.split(/was\)/).length - 1;
  check('leave reads the room it remembers', reads === 1 && uses >= 1, { reads, uses });
}
check(
  'and its statements are one to a line',
  !/state\.room;\s{2,}state\.leaving/.test(leave),
  'crammed',
);

// The words the page's own door opens the next room with are the flow's: one
// seam, and it is `setWorldLeave`.
check(
  'the door is handed the room flow through the one seam',
  /setWorldLeave\(leaveFor\)/.test(room),
  'setWorldLeave',
);
check(
  'and the door calls it in one place',
  (world.match(/\bleaveRoom\(/g) || []).length === 1,
  (world.match(/\bleaveRoom\(/g) || []).length,
);

console.log(fails ? '\nRESULT: FAIL (' + fails + ')' : '\nRESULT: PASS');
process.exit(fails ? 1 : 0);
