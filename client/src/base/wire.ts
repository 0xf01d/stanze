/*
 The one place a page joins its modules.

 `hooks.ts` declares a slot for every call a module needs to make upwards, and
 leaves them empty. This file is the only thing that fills them: it imports the
 modules that own the real functions and puts each one in its slot. `boot.ts`
 calls `wirePage()` once, before anything else runs, and a test that drives the
 modules without the page calls the same function.

 That is why the import graph points one way. A module below asks a slot; the
 binding is here, above everything; nothing below ever learns where a function
 really lives. Before this file existed the same twenty bindings were twenty
 pairs of imports that had to point both ways at once.

 Nothing here runs at import time: an assignment of a function is not a call, so
 this file is a list, and its order means nothing.
*/

import { up } from '../state/hooks.js';
import { refreshSelf, attach as devicesAttach, paintSelfCam } from '../audio/devices.js';
import { handPlace, sendState, updateButtons } from '../ui/flags.js';
import { hearsOnly, isRouted, reachesVoice, stageLayoutSoon } from '../room/presence.js';
import {
  paintWaiting,
  hostMenu,
  wireDots,
  wireAdmit,
  admitPeer,
  markAdmins,
} from '../room/host.js';
import { ownTile } from '../video/tiles.js';
import { lookPublish, lookRestart, lookStop, lookTrack } from '../video/look.js';
import { paintState, refreshCodeCard, sealedSetE2E } from '../p2p/gate.js';
import { sealedSend } from '../state/sealed.js';
import { sealedRestart, wipeKeys } from '../p2p/handshake.js';
import { connectPeer, dropPeer, onCandidate, onDescription } from '../p2p/peers.js';
import { leave } from '../room/room.js';
import { cancelReconnect, connectWS, dropPeers } from '../p2p/signaling.js';

let done = false;

// wirePage fills every slot. It is idempotent: a second call changes nothing, so
// a test that calls it after the page did costs one comparison.
export function wirePage(): void {
  if (done) return;
  done = true;

  up.audio.refreshSelf = refreshSelf;
  up.audio.sendState = sendState;
  up.audio.sealedSend = sealedSend;

  up.tiles.updateButtons = updateButtons;
  up.tiles.wireAdmit = wireAdmit;
  up.tiles.wireDots = wireDots;

  up.volume.handPlace = handPlace;
  up.volume.isRouted = isRouted;

  up.devices.paintWaiting = paintWaiting;
  up.devices.attach = devicesAttach;
  up.devices.paintSelfCam = paintSelfCam;
  up.devices.lookRestart = lookRestart;
  up.devices.lookStop = lookStop;
  up.devices.lookTrack = lookTrack;
  up.look.publish = lookPublish;
  up.devices.hearsOnly = hearsOnly;
  up.devices.isRouted = isRouted;
  up.devices.reachesVoice = reachesVoice;
  up.devices.stageLayoutSoon = stageLayoutSoon;

  up.look.attach = devicesAttach;
  up.look.paintSelfCam = paintSelfCam;

  up.screen.attach = devicesAttach;

  up.sealed.sealedSetE2E = sealedSetE2E;
  up.sealed.connectPeer = connectPeer;
  up.sealed.onCandidate = onCandidate;
  up.sealed.onDescription = onDescription;

  up.host.admitPeer = admitPeer;
  up.host.hostMenu = hostMenu;
  up.host.markAdmins = markAdmins;
  up.host.paintWaiting = paintWaiting;
  up.host.ownTile = ownTile;
  up.host.wireAdmit = wireAdmit;
  up.host.wireDots = wireDots;

  up.identity.paintState = paintState;
  up.identity.refreshCodeCard = refreshCodeCard;
  up.identity.sealedRestart = sealedRestart;

  up.peers.dropPeer = dropPeer;
  up.peers.wipeKeys = wipeKeys;

  up.room.leave = leave;

  up.signaling.cancelReconnect = cancelReconnect;
  up.signaling.connectWS = connectWS;
  up.signaling.dropPeers = dropPeers;
}
