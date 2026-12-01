/*
 Constant tables: the quality and performance steps, the camera looks, the
 mask names, the face mesh rate and the room id alphabet.
*/

export const ROOM_RE = /^[a-z0-9._-]{1,64}$/;

// A peer id is twelve lowercase hex characters: the server mints one per socket
// and every frame that names a guest carries it. It is the key of a pair in
// state.peers, an entry of a role list and the membership of a whisper, so four
// places ask whether a value is one, and every one of them is a security
// predicate: handshake.ts asks before a stranger may create a pair at all,
// gate.ts twice and proximity.ts ask before a value may join a role list or a
// conversation. The rule is spelled once, here, and each of those sites calls
// legalPeerId.
export const PEER_ID = /^[0-9a-f]{12}$/;

// legalPeerId answers whether a value is a peer id: a string PEER_ID matches,
// and nothing else. Not a number, not a String object, not an object whose
// toString happens to spell one. Three of the four old spellings converted
// first and tested after (`String(id || '')`), so a JSON number or an object
// arrived as an id no other frame could name, and the pair it created was one
// no later string could address, drop or role. The strictest of the four is the
// rule that runs everywhere now.
export function legalPeerId(v: unknown): v is string {
  return typeof v === 'string' && PEER_ID.test(v);
}

export const B32 = 'abcdefghijklmnopqrstuvwxyz234567';

// The performance slider trades picture against bandwidth and compute in four
// steps, on top of the quality step: each later step sends fewer pixels from the
// camera itself, fewer frames and a lower bitrate ceiling. Sound is never touched.
// The performance steps, cheapest first: index 0 is the slider's leftmost stop
// and the default, so a fresh page is the lightest picture and a person who
// wants more drags right. The order is the slider's order and nothing reverses
// it downstream.
export const PERF = [
  { name: 'minimum', scale: 0.35, fps: 15, bits: 0.18 },
  { name: 'light', scale: 0.5, fps: 20, bits: 0.35 },
  { name: 'balanced', scale: 0.75, fps: 24, bits: 0.6 },
  { name: 'full quality', scale: 1, fps: 0, bits: 1 },
];

// PERF_MIN_STEP is the index of the cheapest step, and the one a page with no
// stored choice uses. It is named so nothing downstream has to spell `0` and
// mean "the good one" or "the bad one" by memory.
export const PERF_MIN_STEP = 0;

// PERF_FULL_STEP is the index of the best picture, the slider's rightmost stop.
// It is named because two kinds of reader want it and neither should count the
// array: the camera fallback, and the screen share, which is captured in full
// and is not stepped by this slider at all.
export const PERF_FULL_STEP = 3;

export const QUALITY = {
  '640x360@30': { w: 640, h: 360, fps: 30, max: 400000 },
  '1280x720@30': { w: 1280, h: 720, fps: 30, max: 1500000 },
  '1920x1080@30': { w: 1920, h: 1080, fps: 30, max: 3000000 },
  '1920x1080@60': { w: 1920, h: 1080, fps: 60, max: 5000000 },
  '2560x1440@30': { w: 2560, h: 1440, fps: 30, max: 6000000 },
};

// A colour step is a canvas filter, a mask is drawn on the face patch that a
// small skin tone search finds. Both run in this tab before the frame is sealed:
// the other side needs nothing and the camera light stays on.
/** @type {Record<string, string>} */

export const LOOKS = {
  none: '',
  soft: 'brightness(1.05) contrast(0.97) saturate(1.03) blur(0.5px)',
  warm: 'saturate(1.15) sepia(0.18) brightness(1.04)',
  cool: 'saturate(1.06) hue-rotate(-10deg) brightness(1.02)',
  mono: 'grayscale(1) contrast(1.06)',
  sepia: 'sepia(0.85) contrast(1.04)',
  vivid: 'saturate(1.4) contrast(1.08)',
};
/** @type {string[]} */

export const MASKS = [
  'none',
  'big',
  'wide',
  'small',
  'glasses',
  'moustache',
  'cat',
  'dog',
  'halo',
  'shades',
  'miku',
  'fawkes',
  'potion',
  'custom',
];

// The landmarker: module, wasm and model from this origin, so no face leaves
// the tab and no byte comes from outside.
export const MESH_DIR = '/facemesh/';

// A small copy of the frame is the mesh input: wide enough for a mesh, cheap
// enough to keep the sent picture running on a laptop.
export const MESH_W = 256;

// The mesh runs on every painted frame, so its rate is the camera rate and the
// clock ticks at that rate too. A slow machine drops a frame instead of queueing.
export const MESH_HZ_MIN = 5;

export const MESH_HZ_MAX = 60;

// The long side of the look canvas. A larger camera step is scaled down before
// the look runs, so a filter never costs more pixels than it has to.
export const LOOK_MAX = 1280;
