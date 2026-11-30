/* The shared expectation, checked as an expectation.
 *
 * `expected-404.js` decides which failed resource load a suite treats as a
 * feature answering "not here" and which one is a fault. Getting that wrong is
 * silent in both directions: too narrow and every suite goes red on the normal
 * case (a room with no world file, #98 §5), too wide and a real missing map is
 * swallowed. So the shapes are asserted here rather than trusted.
 *
 *   node tools/expected-404-test.js
 */
'use strict';

const { expectedMiss, expectedStatus } = require('./e2e/expected-404');

let fails = 0;
function check(name, ok, detail) {
  if (ok) console.log('PASS  ' + name);
  else {
    fails++;
    console.log('FAIL  ' + name + (detail === undefined ? '' : '  [' + JSON.stringify(detail) + ']'));
  }
}

// A response the page received: status plus path is the whole answer.
const STATUS = [
  // The two optional transcription engines, and the one probe every room makes
  // for a world it probably does not have.
  ['/vosk/models', 404, true],
  ['/omni/models', 404, true],
  ['/world/worlds/office.wam', 404, true],
  ['/world/worlds/a-room-with-no-map.wam', 404, true],
  // A world file that exists but failed is a fault, not a "no world here".
  ['/world/worlds/office.wam', 500, false],
  ['/world/worlds/office.wam', 403, false],
  // One plain file name, not a folder: a nested miss is not the probe.
  ['/world/worlds/sub/office.wam', 404, false],
  ['/world/worlds/office.wam.bak', 404, false],
  // A map is not a world: a missing map is the fallback the loader handles, and
  // the suites judge that themselves.
  ['/world/maps/office.tmj', 404, false],
  ['/world/maps/office.json', 404, false],
];

for (const [path, status, want] of STATUS) {
  check(status + ' ' + path, expectedStatus(status, path) === want, expectedStatus(status, path));
}

// The same answer for a console error, which carries a full URL and no status.
const miss = (url) => expectedMiss({ location: () => ({ url }) });
check(
  'a console miss of a world file is expected',
  miss('http://stanze.test/world/worlds/office.wam') === true,
);
check(
  'a console miss of a nested world file is not',
  miss('http://stanze.test/world/worlds/sub/office.wam') === false,
);
check(
  'a console miss of a map is not expected here',
  miss('http://stanze.test/world/maps/office.tmj') === false,
);
check('a console line with no location is not expected', expectedMiss({}) === false);

if (fails) {
  console.log('RESULT: FAIL (' + fails + ')');
  process.exit(1);
}
console.log('RESULT: PASS');
