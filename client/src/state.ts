/*
 The client state, one object per page.
*/

// ---------------------------------------------------------------- the shapes
//
// The fields that start empty are typed here, because an object literal is
// inferred from its first value: a field that starts `null` would be typed
// `null` and one that starts `[]` would be typed `never[]`, so every later
// write would be a type error. These are the shapes those fields hold.

// The face and background pipeline one look builds: the source track, the
// canvases it draws on and the frames it hands to peers.
type LookPipe = {
  src: MediaStreamTrack;
  video: HTMLVideoElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  sample: HTMLCanvasElement;
  sctx: CanvasRenderingContext2D | null;
  meshCanvas: HTMLCanvasElement;
  meshCtx: CanvasRenderingContext2D | null;
  segCanvas?: HTMLCanvasElement | null;
  segCtx?: CanvasRenderingContext2D | null;
  stream: MediaStream;
  track: MediaStreamTrack;
  fps: number;
  clock: Worker | null;
  clockURL: string;
  anchor: unknown;
  frame: number;
  mesh: unknown;
  meshTried: boolean;
  meshBusy: boolean;
  meshLast: number;
  wake: (() => void) | null;
  armApply: boolean;
};

// One second of the stats graph.
type StatsSample = { down: number; rtt: number | null; loss: number | null };

// The result of the pq self test, read once per page as a gate.
type WasmTest = {
  sas: unknown;
  sasMatch: boolean;
  pad: boolean;
  confirm: boolean;
  open: boolean;
  wrongKeyRefused: boolean;
  idSign: boolean;
  idUnsigned: boolean;
  idFp: boolean;
  passGood: boolean;
  passBad: boolean;
};

// The key bundle of one call, and the long-term identity that signs for it.
type PageIdentity = { xpub: string; ek: string; xsk: Uint8Array; dk: Uint8Array };
type IdentityKey = {
  kind: string;
  pub: string;
  fp: string;
  sign: (msg: string) => Promise<string>;
  store: () => Promise<unknown>;
};

// A frame the sealed worker reported, kept for the in-page proof.
type FrameSample = { type?: string };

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
  ws: null as WebSocket | null,
  self: '', // the peer id the room gave this page
  room: '',
  name: '',
  ice: [] as RTCIceServer[],
  // iceAsked is the one relay ask of this connection. The credential is minted
  // for a named pair, so the ask happens at the first proven pair and never
  // again: a second frame would be answered relay-exhausted anyway.
  iceAsked: false,
  peers: new Map(),
  admins: new Set(), // the role list of the sealed claim; empty until one arrives
  camTrack: null as unknown as MediaStreamTrack | null,
  freeze: false, // the outgoing camera picture is locked to one frame
  freezeTrack: null as MediaStreamTrack | null, // the still that carries that frame
  freezeCanvas: null as HTMLCanvasElement | null, // the canvas behind the still, kept so it stays live
  freezeSource: null as HTMLCanvasElement | null, // a copy of the frozen picture, drawn into the canvas again
  freezeTimer: null as number | null, // redraws the frozen canvas so late peers get a frame
  freezeVideo: null as HTMLVideoElement | null, // hidden video on the camera, used when no look draws a frame
  micTrack: null as unknown as MediaStreamTrack | null,
  outStream: null as MediaStream | null, // what is sent to peers
  lookParked: false, // true while a hidden tab sends the raw camera
  // Face effect knobs, each a percent of a face measure, so they hold near and far from the camera.
  cust: { ...CUST_DEFAULTS },
  audioCtx: null as AudioContext | null | null, // the microphone graph
  mixer: null as unknown as MediaStreamAudioDestinationNode | null,
  micGain: null as unknown as GainNode | null,
  micSource: null as unknown as MediaStreamAudioSourceNode | null,
  micAnalyser: null as unknown as AnalyserNode | null, // tap on the microphone input, for the stats level
  meterPeak: 0 as number, // decaying peak, so one tick per second can see a word
  denoise: null as AudioWorkletNode | null,
  denoiseFeId: 0 as number, // worker lane of the microphone filter when FastEnhancer owns it
  denoiseOn: false,
  feStats: new Map<number, { frames: number; dropped: number; ms: number }>(),
  gtStats: new Map<string, { dir: string; frames: number; ms: number; starved: number }>(),
  gtSeq: 0 as number, // ids of the GTCRN nodes, so their counters can be told apart
  denoiseEngine: 'off', // the filter on the microphone now, 'off' on the raw path
  noiseWasm: null as Promise<ArrayBuffer> | null, // one fetch of the noise model, shared by every node
  feWorker: null as Worker | null, // the worker that holds FastEnhancer, shared by every stream
  feSeq: 0 as number, // lane ids of the streams that attach to that worker
  playCtx: null as AudioContext | null | null, // the remote audio graph, so a peer can go over 100%
  screen: null as MediaStream | null, // display stream while sharing
  screenSource: null as unknown as MediaStreamAudioSourceNode | null,
  screenTile: null as HTMLDivElement | null, // own screen tile while sharing
  mic: false, // live in this call, and the stored choice
  cam: false,
  deaf: false, // this browser plays no sound and sends no microphone
  micBeforeDeaf: false, // the microphone state to restore when deaf mode ends
  micAway: false, // the tab mute is in force, and the return turns it back on
  muteOnHidden: true, // a hidden tab mutes the microphone, unless the guest says no
  camBeforeDeaf: false, // the camera state to restore when deaf mode ends
  camId: '', // deviceId of the chosen camera, '' = the system device
  micId: '', // the same for the microphone
  devCams: [] as MediaDeviceInfo[], // last enumerateDevices() video inputs
  devMics: [] as MediaDeviceInfo[], // last enumerateDevices() audio inputs
  path: 'auto',
  quality: '1280x720@30',
  shareQuality: '1920x1080@30', // the screen has its own quality step
  perf: 0 as number, // performance step, 0 = full quality (the default)
  sounds: true, // the room's event cues and the lost connection chime
  statsBytes: false, // the stats panel reads its rates in kibibytes and mebibytes
  waitingRoom: false, // the room switch an admin sets
  waiting: false, // this guest is held outside until a member lets it in
  hand: false, // this guest has a raised hand
  handTs: 0 as number, // when it went up, so every guest orders the queue the same
  status: 0 as number, // the availability bits this guest put in the position frame (busy, away)
  idleMs: 300000, // five minutes still and silent, and this page says it is away
  insideFps: new Set(), // fingerprints of proven guests seen inside this call, for a quick return
  mirror: true,
  selfPip: false, // the own picture is a small preview, not a tile in the grid
  voiceTiles: true, // a guest without a camera also gets a tile in the large area
  look: 'none', // the look of the own camera, drawn in this tab
  masks: [] as string[], // masks drawn on the face, any number at once
  backdrop: 'none', // the room behind this guest: none, blur or flat
  backdropState: 'off', // why the choice is or is not drawn: off, loading, ready, no model
  meshState: 'off', // the face landmarker: off, loading, ready, or no model (the colour test places the mask)
  maskPlace: 'none', // what placed the mask on the last painted frame: none, box, mesh
  lookPipe: null as unknown as LookPipe | null, // the canvas pipeline while a look or a mask is on
  lookOut: null as MediaStreamTrack | null, // the canvas video track that peers receive
  lookSrc: null as unknown as MediaStreamTrack | null, // the camera track the running pipeline was built from
  lookGrace: 0 as number, // when the kept look pipeline goes off, 0 = no grace running
  lookGraceMs: 120000, // how long that grace lasts, for a test to shorten
  lookSwaps: 0 as number, // sender track swaps made by lookPublish, for a test
  lookTimer: null as number | null, // the timer that ends that grace
  noiseWanted: true, // the microphone filter is on
  noiseEngine: 'gtcrn', // the model that filter uses, the incoming side is not touched
  leaving: false,
  entering: false, // a join is loading; a second submit is refused
  reconnectTimer: null as number | null,
  reconnectDelay: 500,
  fatal: '',
  statsTimer: null as number | null,
  statsBusy: false,
  notice: '', // the text on the status line now, so a later step can tell whose it is
  statHist: [] as StatsSample[], // one sample a second, for the graph in the stats panel
  callStart: 0 as number, // ms at the join, for the header timer
  callTimer: null as number | null,
  sfxCtx: null as AudioContext | null | null,
  sfxSource: null as unknown as AudioBufferSourceNode | null,
  lostSource: null as unknown as AudioBufferSourceNode | null, // the loop that plays while the socket is down
  lostGain: null as unknown as GainNode | null,
  lostWanted: false,
  speakTimer: null as number | null, // the green light on each tile while a person talks
  ownSpoke: null as { last: number } | null,
  spotlight: '', // peer id or 'self' while one guest holds the large area

  // Sealed state for one join: the worker, the identity and the counters die with it.
  wasmOk: false, // /pq.wasm loaded and the self test passed once
  wasmTest: null as unknown as WasmTest | null, // the result of that self test, for the stats panel
  identity: null as unknown as PageIdentity | null, // our per-call key bundle, wiped in leave
  idKey: null as unknown as IdentityKey | null, // our long-term Ed25519 identity; a WebCrypto one lives for this page only
  device: '', // kept, page (per-page WebCrypto key), fresh (a record would not reopen) or session (nothing kept)
  sid: '', // session id of this call, public, never a secret
  w: '', // SPAKE2 scalar of the room passphrase, never sent
  wGen: 0 as number, // the generation of the derivation in flight, so the newest one wins
  gate: { v: null, n: 0 }, // the room passphrase the members hold now, with a counter
  auth: { n: -1, admins: [] as string[], by: '', sig: '' }, // the signed role claim this page holds
  root: '', // the identity fingerprint that roots this room, '' while it is unknown
  authTimer: null as number | null, // the one timer that seeds step 0 on the page that made the room
  warmed: false, // the module is loaded and the room key derived
  passTries: 0 as number, // passphrase guesses this browser has spent in this room, kept across loads
  passRecorded: 0 as number, // the tries this page has already stored, so a write is skipped when nothing rose
  passRefusals: 0 as number, // pairs closed for exceeding that budget
  seqGaps: 0 as number, // sealed frames that arrived with a gap in their counter
  wait: { on: false, n: 0 }, // the sealed waiting-room switch, with a counter
  kickedFps: new Set(), // identities this page removed for good in this call
  banned: new Map(), // "room length:room fp" -> {fp, room, at, until, by, label}, bans kept across calls
  pins: new Map(), // local label -> {label, fp, first, last}
  revoked: new Map(), // fingerprint -> {fp, label, at}, a pin that was replaced
  identityFailures: 0 as number, // a peer that sent no identity or could not prove one
  worker: null as Worker | null, // /e2e-transform.js, one per sealed call
  keyWait: new Map(), // pair -> {gen, resolve}, waiting for the worker to import keys
  keyGen: 0 as number, // one rising number for every key agreement on the page
  frames: {} as Record<string, { pair?: string; dir?: string; ok?: number; fail?: number }>, // pair|dir|kind -> last counter message of the worker
  encryptFrames: 0 as number,
  decryptFrames: 0 as number,
  chatSent: 0 as number,
  chatRecv: 0 as number,
  sideSent: 0 as number, // whisper lines this guest sent
  sideRecv: 0 as number, // whisper lines this guest received
  oversizeFrames: 0 as number, // sealed frames refused here because the relay would drop them
  replayDrops: 0 as number, // a sealed app or file frame out of order or replayed
  fileOffers: 0 as number, // file offers this guest sent
  fileRecv: 0 as number, // file offers this guest received and saved
  fileChunksSent: 0 as number, // sealed chunks that went over a data channel
  fileChunksRecv: 0 as number,
  fileRefused: 0 as number,
  fileCancelled: 0 as number,
  files: new Map(), // transfer id -> offer this guest sent
  filesIn: new Map(), // peer id and transfer id -> offer this guest received
  fileLinks: new Set<string>(), // blob urls handed to the guest, revoked on leave
  confirmFailures: 0 as number,
  workerErrors: [] as string[], // a red row in the stats panel
  sealFault: '', // why this browser can not seal media
  wireFrames: 0 as number, // signaling frames inspected by the audit
  wireLeaks: [] as { where: string; canary: string }[], // a canary that appeared on the wire, must stay empty
  clearSignaling: 0 as number, // frames that still carried a clear sdp or candidate
  canaries: new Set<string>(), // the passphrase, names, chat lines and file names that must never leak
  samples: [] as FrameSample[], // a few frame samples, for the in-page lab proof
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
