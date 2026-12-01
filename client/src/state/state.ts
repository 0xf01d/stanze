/*
 The client state, one object per page.
*/

// CUST_DEFAULTS are the knobs of the custom effect: each a percent of a face
// measure, so they hold near and far from the camera. 100 is neutral for a size
// and 0 for a shift or the pinch.
export const CUST_DEFAULTS = {
  head: 100,
  width: 100,
  eyes: 100,
  spread: 100,
  eyey: 0,
  nose: 100,
  mouth: 100,
  mshift: 0,
  pinch: 0,
  swap: false,
};

export const state = {
  ws: null,
  self: null,
  room: '',
  name: '',
  ice: [],
  // iceAsked is the one relay ask of this connection. The credential is minted
  // for a named pair, so the ask happens at the first proven pair and never
  // again: a second frame would be answered relay-exhausted anyway.
  iceAsked: false,
  peers: new Map(),
  admins: new Set(), // the role list of the sealed claim; empty until one arrives
  camTrack: null,
  freeze: false, // the outgoing camera picture is locked to one frame
  micTrack: null,
  outStream: null, // what is sent to peers
  // Face effect knobs, each a percent of a face measure, so they hold near and far from the camera.
  audioCtx: null, // the microphone graph
  mixer: null,
  micGain: null,
  micSource: null,
  micAnalyser: null, // tap on the microphone input, for the stats level
  meterPeak: 0, // decaying peak, so one tick per second can see a word
  denoiseOn: false,
  denoiseEngine: 'off', // the filter on the microphone now, 'off' on the raw path
  playCtx: null, // the remote audio graph, so a peer can go over 100%
  screen: null, // display stream while sharing
  screenTile: null, // own screen tile while sharing
  mic: false, // live in this call, and the stored choice
  cam: false,
  deaf: false, // this browser plays no sound and sends no microphone
  // quietPlace is a NO-AUDIO ZONE the guest is standing in: the map says nothing
  // here is heard, so incoming sound is off while the guest stays. It is not the
  // deafen — that is the guest's own hammer and it also drops camera and screen —
  // and it is not the microphone hold, which is the audience area's rule. Left by
  // walking out, never stored.
  quietPlace: false,
  path: 'auto',
  quality: '1280x720@30',
  shareQuality: '1920x1080@30', // the screen has its own quality step
  waitingRoom: false, // the room switch an admin sets
  waiting: false, // this guest is held outside until a member lets it in
  hand: false, // this guest has a raised hand
  handTs: 0, // when it went up, so every guest orders the queue the same
  status: 0, // the availability bits this guest put in the position frame (busy, away)
  insideFps: new Set(), // fingerprints of proven guests seen inside this call, for a quick return
  mirror: true,
  selfPip: false, // the own picture is a small preview, not a tile in the grid
  voiceTiles: true, // a guest without a camera also gets a tile in the large area
  backdrop: 'none', // the room behind this guest: none, blur or flat
  lookPipe: null, // the canvas pipeline while a look or a mask is on
  lookOut: null, // the canvas video track that peers receive
  noiseWanted: true, // the microphone filter is on
  noiseEngine: 'gtcrn', // the model that filter uses, the incoming side is not touched
  leaving: false,
  reconnectDelay: 500,
  fatal: '',
  notice: '', // the text on the status line now, so a later step can tell whose it is
  // The moment of the join and the timer that paints it are the call clock's
  // own fields (clock.ts `CallClock`), not page state: one owner, one writer.
  spotlight: '', // peer id or 'self' while one guest holds the large area

  // Sealed state for one join: the worker, the identity and the counters die with it.
  statsTimer: null, // the panel's poll, a handle the browser test reads
  micAway: false, // the microphone muted because the tab went away
  muteOnHidden: true, // the switch that decides whether that happens
  lostSource: null, // the noise played while the socket is down
  wasmOk: false, // /pq.wasm loaded and the self test passed once
  wasmTest: null, // the result of that self test, for the stats panel
  identity: null, // our per-call key bundle, wiped in leave
  idKey: null, // our long-term Ed25519 identity; a WebCrypto one lives for this page only
  sid: '', // session id of this call, public, never a secret
  w: '', // SPAKE2 scalar of the room passphrase, never sent
  gate: { v: null, n: 0 }, // the room passphrase the members hold now, with a counter
  auth: { n: -1, admins: [], by: '', sig: '' }, // the signed role claim this page holds
  root: '', // the identity fingerprint that roots this room, '' while it is unknown
  passRefusals: 0, // pairs closed for exceeding that budget
  wait: { on: false, n: 0 }, // the sealed waiting-room switch, with a counter
  kickedFps: new Set(), // identities this page removed for good in this call
  banned: new Map(), // "room length:room fp" -> {fp, room, at, until, by, label}, bans kept across calls
  worker: null, // /e2e-transform.js, one per sealed call
  keyWait: new Map(), // pair -> {gen, resolve}, waiting for the worker to import keys
  frames: {} as Record<string, { pair?: string; dir?: string; ok?: number; fail?: number }>, // pair|dir|kind -> last counter message of the worker
  workerErrors: [], // a red row in the stats panel
  sealFault: '', // why this browser can not seal media
  wireLeaks: [] as { where: string; canary: string }[], // a canary that appeared on the wire, must stay empty
  canaries: new Set<string>(), // the passphrase, names, chat lines and file names that must never leak
  samples: [], // a few frame samples, for the in-page lab proof
};

// The markup is the single source of truth for the element types: a listed id
// hands back the right DOM type, and an unlisted one is a typo.
/**
 * @typedef {{
 *   lobby: HTMLElement, 'join-form': HTMLFormElement, name: HTMLInputElement,
 *   room: HTMLInputElement, 'newid-btn': HTMLButtonElement, 'room-mode': HTMLSelectElement,
 *   pass: HTMLInputElement,
 *   path: HTMLSelectElement, noise: HTMLInputElement, 'enter-btn': HTMLButtonElement,
 *   'sealed-note': HTMLElement,
 *   'lobby-error': HTMLElement, stage: HTMLElement, 'copy-btn': HTMLButtonElement, grid: HTMLElement,
 *   'stage-main': HTMLElement, 'stage-rail': HTMLElement, 'self-pip': HTMLElement,
 *   'guest-pip': HTMLElement,
 *   'pin-count': HTMLElement,
 *   'stats-panel': HTMLElement, 'stats-graph-box': HTMLElement,
 *   'stats-graph-down': HTMLCanvasElement, 'stats-graph-rtt': HTMLCanvasElement,
 *   'stats-graph-loss': HTMLCanvasElement, 'stats-note-down': HTMLElement,
 *   'stats-note-rtt': HTMLElement, 'stats-note-loss': HTMLElement,
 *   'stats-sum': HTMLElement, 'stats-body': HTMLElement, 'chat-log': HTMLElement, 'chat-form': HTMLFormElement,
 *   'chat-text': HTMLInputElement, 'chat-note': HTMLElement, 'mic-btn': HTMLButtonElement,
 *   'chat-panel': HTMLElement, 'file-btn': HTMLButtonElement, 'file-input': HTMLInputElement,
 *   'cam-btn': HTMLButtonElement, 'deaf-btn': HTMLButtonElement,
 *   'hand-btn': HTMLButtonElement, 'share-btn': HTMLButtonElement,
 *   'stats-btn': HTMLButtonElement, 'stats-close': HTMLButtonElement,
 *   'leave-btn': HTMLButtonElement, 'call-timer': HTMLElement,
 *   mirror: HTMLInputElement, pip: HTMLInputElement,
 *   'voice-tiles': HTMLInputElement,
 *   'chrome-btn': HTMLButtonElement,
 *   'menu-settings-btn': HTMLButtonElement, 'menu-settings': HTMLElement,
 *   'menu-asr': HTMLElement,
 *   'menu-effects-btn': HTMLButtonElement, 'menu-effects': HTMLElement,
 *   'noise-live': HTMLInputElement, 'stage-error': HTMLElement,
 *   'cam-select': HTMLSelectElement, 'mic-select': HTMLSelectElement,
 *   'menu-devices-btn': HTMLButtonElement, 'menu-devices': HTMLElement,
 *   'dev-mic-list': HTMLElement, 'dev-cam-list': HTMLElement,
 *   'dev-camq-list': HTMLElement, 'dev-scrq-list': HTMLElement,
 *   perf: HTMLInputElement, sounds: HTMLInputElement, 'waiting-room': HTMLInputElement,
 *   'waiting-banner': HTMLElement, 'perf-live': HTMLInputElement,
 *   'perf-text': HTMLElement, 'perf-live-text': HTMLElement,
 *   'menu-asr-btn': HTMLButtonElement, 'asr-on': HTMLInputElement,
 *   'asr-lang': HTMLSelectElement,
 *   'asr-note': HTMLElement,
 *   'look-filter': HTMLSelectElement, freeze: HTMLInputElement,
 * }} Elements
 */

/**
 * @template {keyof Elements} K
 * @param {K} id
 * @returns {Elements[K]}
 */
