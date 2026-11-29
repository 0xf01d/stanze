import js from '@eslint/js';
import globals from 'globals';
import security from 'eslint-plugin-security';
import noUnsanitized from 'eslint-plugin-no-unsanitized';
import tseslint from 'typescript-eslint';

// A file that grows past what a reader can hold is the fault the old net-line
// gate was reaching for, and it could not see it: a 2000-line file and a 20-line
// one counted the same, and the gate passed a change that deleted live code to
// pay for a new module. These are per unit, so they fail on the file that became
// unreadable and on the function that swallowed a fourth responsibility, and a
// new file starts clean.
//
// The limits are one notch above the worst module in the tree at the commit
// that set them (2020 lines of `look.ts`, a 380-line `scripthost` function, a
// `map.ts` function of complexity 100), because a limit set at the worst case
// lets the next change add a line to it and a limit below it would be red on
// arrival. Nowhere to grow is the point; somewhere to start is not a defect.
const LIMITS = { lines: 2100, fn: 400, complexity: 110 };

// The modules already over the target the issue names (700 lines, 120 lines per
// function, complexity 20). Moving one of these down is a refactor; the list is
// the record of what is left, and it may only shrink. A name added here is a new
// offence dressed as an exception, so the entry has to come out of this comment
// and into a commit message first.
//
//   look.ts       2018 lines, a 205-line function, complexity 33
//   roomworld.ts  1095 lines, a 240-line function, complexity 40
//   asr.ts        1037 lines, a 302-line function
//   map.ts         941 lines, a 343-line function, complexity 100
//   files.ts       902 lines, complexity 25
//   fawkes.ts      878 lines, a 205-line function, complexity 30
//   boot.ts        860 lines
//   stats.ts       844 lines, complexity 30
//   world.ts       829 lines, complexity 33
//   handshake.ts   773 lines, complexity 41
//   devices.ts     701 lines, complexity 26
//   gate.ts        595 lines, complexity 35
//   scripthost.ts  545 lines, a 380-line function
//   tiles.ts       455 lines, complexity 33
//   room.ts        293 lines, a 142-line function, complexity 22
//   path.ts        265 lines, complexity 27
//   positions.ts   265 lines, complexity 35
//   host.ts        228 lines, complexity 24
//   whisper.ts     201 lines, complexity 22
//   follow.ts      165 lines, complexity 32
//   signaling.ts   155 lines, complexity 22
//   bounds.ts      153 lines, complexity 23
//   zones.ts       147 lines, complexity 23
//   lab.ts         131 lines, a 129-line function
//   volume.ts      106 lines, complexity 24
//   npcs.ts         45 lines, complexity 21
const OVER_LIMITS = [
  'src/look.ts',
  'src/roomworld.ts',
  'src/asr.ts',
  'src/map.ts',
  'src/files.ts',
  'src/fawkes.ts',
  'src/boot.ts',
  'src/stats.ts',
  'src/world.ts',
  'src/handshake.ts',
  'src/devices.ts',
  'src/gate.ts',
  'src/scripthost.ts',
  'src/tiles.ts',
  'src/room.ts',
  'src/path.ts',
  'src/positions.ts',
  'src/host.ts',
  'src/whisper.ts',
  'src/follow.ts',
  'src/signaling.ts',
  'src/bounds.ts',
  'src/zones.ts',
  'src/lab.ts',
  'src/volume.ts',
  'src/npcs.ts',
];

// The client is a browser bundle with no framework. The recommended sets are
// the baseline; the few rules below are off because the code predates them and
// they fire on patterns that are deliberate here.
export default tseslint.config(
  { ignores: ['node_modules/**'] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: { ...globals.browser, ...globals.worker },
    },
    plugins: { security, 'no-unsanitized': noUnsanitized },
    rules: {
      // The page calls into the sealed worker and into browser APIs that the
      // DOM lib types as any; the checker reports those on its own.
      '@typescript-eslint/no-explicit-any': 'off',
      // An empty catch is how a lost device or a closed socket is ignored.
      'no-empty': ['error', { allowEmptyCatch: true }],

      // Security rules. Everything the client writes into the document goes
      // through textContent or a DOM builder, so an HTML sink is a finding and
      // not a style choice.
      'no-unsanitized/method': 'error',
      'no-unsanitized/property': 'error',
      'security/detect-eval-with-expression': 'error',
      'security/detect-unsafe-regex': 'error',
      // The plugin spells this rule with a camel case tail.
      'security/detect-pseudoRandomBytes': 'error',
      'security/detect-bidi-characters': 'error',
      'security/detect-invisible-characters': 'error',
      'security/detect-child-process': 'error',
      'security/detect-new-buffer': 'error',
      'security/detect-buffer-noassert': 'error',
      // A regexp or a computed member with a variable is worth a look, but the
      // client builds both from its own tables and from parsed messages.
      'security/detect-non-literal-regexp': 'error',
      'security/detect-possible-timing-attacks': 'error',
      // object-injection is off: it fires on every computed member, which in
      // this client is a loop counter over a typed array or a lookup in one of
      // the page's own constant tables, and it cannot tell those from a key
      // that came off the wire. The lookups that do read stored or parsed data
      // guard the key with Object.hasOwn at the site.
      'security/detect-object-injection': 'off',
    },
  },
  {
    // The two cleaners exist to drop control characters, so the expression
    // that names them is the point and not a mistake.
    files: ['src/files.ts', 'src/sealed.ts'],
    rules: { 'no-control-regex': 'off' },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    // The target the issue names: 700 lines a file, 120 a function, complexity
    // 20. The 44 modules not named below already meet all three, so this is
    // green today and a new module starts under it.
    files: ['src/**/*.ts'],
    rules: {
      'max-lines': ['error', { max: 700, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'error',
        { max: 120, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      complexity: ['error', 20],
    },
  },
  {
    // The debt, capped rather than exempt. Each module below is already over the
    // target, so a limit at the target is red on arrival; it gets the notched
    // ceiling instead, which it does not have room to cross. Removing a module
    // from this list is what "the list may only shrink" means: the refactor that
    // brings it under 700/120/20 deletes its entry, and the next one deletes the
    // next entry. Reaching for the list instead of the refactor is the failure
    // it exists to make visible, so an entry added here needs a commit message
    // that names the module it retired.
    files: OVER_LIMITS,
    rules: {
      'max-lines': ['error', { max: LIMITS.lines, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': [
        'error',
        { max: LIMITS.fn, skipBlankLines: true, skipComments: true, IIFEs: true },
      ],
      complexity: ['error', LIMITS.complexity],
    },
  },
);
