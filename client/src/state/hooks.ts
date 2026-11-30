/*
 The seams between modules, and the one place a page joins them.

 A module that needs to call upwards — a paint that a lower layer triggers, a
 rule that lives higher up — does not import that module. It calls a slot in
 `up`, and this file holds those slots as plain fields: no page state, no clock,
 no imports, so it sits under everything and can be read in one screen.

 `wire.ts` is the only file that fills the slots, and `boot.ts` calls it once,
 first. So the import graph points one way for every module, and every
 cross-module binding on the page is written in one place instead of being
 spread across twenty import statements.

 A slot is a no-op until it is filled. Nothing on a wired page runs a slot
 before `boot` fills them, and a module a test drives without the page passes
 its own function in through the `set…Up` call its module exports.
*/

const noop = (): void => {};

// One slot object per seam, named for the module that asks upwards through it.
export const up = {
  // audio asks the device layer to re-read the device list, and the sealed
  // channel to put the flags of a state change on a pair.
  audio: {
    sendState: noop as () => void,
    refreshSelf: noop as () => void,
    sealedSend: noop as (peer: unknown, frame: unknown) => void,
  },
  // the tile layer asks for a toolbar repaint when a layout pass changed what a
  // button shows, and for the host controls of one tile and one row.
  tiles: {
    updateButtons: noop as () => void,
    wireAdmit: noop as (host: unknown) => void,
    wireDots: noop as (host: unknown) => void,
  },
  // the volume panel asks the hand queue for the place of a raised hand.
  volume: {
    handPlace: (() => 0) as (id: string) => number,
    isRouted: (() => false) as (id: string) => boolean,
  },
  // the device layer asks the waiting room to repaint, the earshot rule whether
  // a track may go to a guest, and the face pipeline to follow a new track.
  devices: {
    paintWaiting: noop as () => void,
    attach: noop as (peer: unknown, kind: string, track: unknown) => void,
    paintSelfCam: noop as (on: boolean) => void,
    lookRestart: (() => null) as () => unknown,
    lookStop: noop as () => void,
    lookTrack: noop as (track: unknown) => void,
    hearsOnly: (() => false) as (id: string) => boolean,
    isRouted: (() => false) as (id: string) => boolean,
    reachesVoice: (() => false) as (id: string) => boolean,
    stageLayoutSoon: noop as () => void,
  },
  // the face pipeline asks the device layer to attach its output track.
  look: {
    attach: noop as (peer: unknown, kind: string, track: unknown) => void,
    paintSelfCam: noop as (on: boolean) => void,
    publish: (async () => {}) as (track: unknown) => Promise<void>,
  },
  // the screen share asks the device layer for the same.
  screen: {
    attach: noop as (peer: unknown, kind: string, track: unknown) => void,
  },
  // the sealed channel asks the pair layer to build the connection its keys
  // belong to, and hands it the early candidates and the offer.
  sealed: {
    sealedSetE2E: noop as (peer: unknown, state: string) => void,
    connectPeer: (() => null) as (id: string, initiator: boolean) => any,
    onCandidate: noop as (peer: unknown, cand: unknown) => void,
    onDescription: (() => Promise.resolve()) as (
      peer: unknown,
      type: string,
      sdp: unknown,
    ) => Promise<unknown>,
  },
  // the sealed panel and the seat rules ask the host layer for the tile of a
  // guest and for the menu rows of one.
  host: {
    admitPeer: noop as (id: string) => void,
    hostMenu: (() => null) as (host: unknown) => any,
    markAdmins: noop as () => void,
    paintWaiting: noop as () => void,
    ownTile: (() => null) as () => unknown,
    wireAdmit: noop as (host: unknown) => void,
    wireDots: noop as (host: unknown) => void,
  },
  // the identity panel asks the gate for the fingerprint rows of a pair, and the
  // handshake for a restart of one.
  identity: {
    paintState: noop as (peer: unknown) => void,
    refreshCodeCard: noop as (host: unknown, peer: unknown) => void,
    sealedRestart: noop as (peer: unknown, force?: boolean) => void,
  },
  // the gate asks the pair layer to end a pair, and the handshake to forget the
  // keys of one.
  peers: {
    dropPeer: noop as (id: string) => void,
    wipeKeys: noop as (peer: unknown) => void,
  },
  // the gate and the handshake ask the room to end the call.
  room: {
    leave: noop as (reason: string) => void,
  },
  // the handshake asks the signaling layer for the room's three socket moves.
  signaling: {
    cancelReconnect: noop as () => void,
    connectWS: noop as () => void,
    dropPeers: noop as () => void,
  },
};

// wired answers whether the page has filled its slots, which is what a test
// asserts before it drives a module that calls upwards.
export function wired(): boolean {
  return up.audio.sealedSend !== noop;
}
