"""Invert the five upward edges that keep the client in one import cycle.

Each cut is the same shape: the module that imported upwards stops importing and
calls the slot instead; wire.ts fills the slot from the module that owns the
function. The rules and the bodies do not move, only the direction of the call.
"""
import re

SRC = '/opt/data/cache/scratch/hsweep/client/src/'


def sub(path, pairs, must_all=True):
    p = SRC + path
    t = open(p, encoding='utf8').read()
    for a, b in pairs:
        if a not in t:
            print(f'  !! MISSING in {path}: {a[:70]}')
            if must_all:
                continue
        t = t.replace(a, b)
    open(p, 'w', encoding='utf8').write(t)
    print('  patched', path)


# 1. sealed -> peers: connectPeer, onCandidate, onDescription
sub('sealed.ts', [
    ("import { connectPeer, onCandidate, onDescription } from './peers.js';\n", ""),
    ("  const target = connectPeer(peer.id, false);\n"
     "  for (const cand of target.candEarly || []) onCandidate(target, cand);\n"
     "  target.candEarly = [];\n"
     "  await onDescription(target, 'offer', sdp);",
     "  const target = up.sealed.connectPeer(peer.id, false);\n"
     "  for (const cand of target.candEarly || []) up.sealed.onCandidate(target, cand);\n"
     "  target.candEarly = [];\n"
     "  await up.sealed.onDescription(target, 'offer', sdp);"),
])

# 2. tiles -> host: wireAdmit, wireDots
sub('tiles.ts', [
    ("import { wireAdmit, wireDots } from './host.js';\n", ""),
    ("wireDots(tile)", "up.tiles.wireDots(tile)"),
    ("wireAdmit(tile)", "up.tiles.wireAdmit(tile)"),
    ("wireDots(row)", "up.tiles.wireDots(row)"),
    ("wireAdmit(row)", "up.tiles.wireAdmit(row)"),
])

# 3. look -> devices: attach, paintSelfCam
sub('look.ts', [
    ("import { attach, paintSelfCam } from './devices.js';\n", ""),
    ("for (const peer of state.peers.values()) attach(peer, 'video', track);",
     "for (const peer of state.peers.values()) up.look.attach(peer, 'video', track);"),
    ("for (const peer of state.peers.values()) attach(peer, 'video', track || null);",
     "for (const peer of state.peers.values()) up.look.attach(peer, 'video', track || null);"),
    ("  paintSelfCam(true);", "  up.look.paintSelfCam(true);"),
    ("  paintSelfCam(!!track && state.cam);", "  up.look.paintSelfCam(!!track && state.cam);"),
])

# 4. devices -> presence: hearsOnly, isRouted, reachesVoice, stageLayoutSoon
sub('devices.ts', [
    ("import { hearsOnly, isRouted, reachesVoice, stageLayoutSoon } from './presence.js';\n", ""),
    ("  const out = kind === 'audio' && reachesVoice(peer.id);\n"
     "  if (track && (hearsOnly(peer.id) || (!isRouted(peer.id) && !out))) return;",
     "  const out = kind === 'audio' && up.devices.reachesVoice(peer.id);\n"
     "  if (track && (up.devices.hearsOnly(peer.id) || (!up.devices.isRouted(peer.id) && !out)))\n"
     "    return;"),
    ("!peer.cam !== false && isRouted(peer.id)", "!peer.cam !== false && up.devices.isRouted(peer.id)"),
    ("peer.cam !== false && isRouted(peer.id)", "peer.cam !== false && up.devices.isRouted(peer.id)"),
    ("    isRouted(peer.id) &&", "    up.devices.isRouted(peer.id) &&"),
    ("  stageLayoutSoon();", "  up.devices.stageLayoutSoon();"),
])

# 5. gate -> host: admitPeer, hostMenu, markAdmins, paintWaiting
sub('gate.ts', [
    ("import { admitPeer, hostMenu, markAdmins, paintWaiting } from './host.js';\n", ""),
    ("  markAdmins();\n  paintWaiting();", "  up.host.markAdmins();\n  up.host.paintWaiting();"),
    ("if (wasHeld && !seated.waiting && of !== state.self) admitPeer(of);",
     "if (wasHeld && !seated.waiting && of !== state.self) up.host.admitPeer(of);"),
    ("    admitPeer(state.self);", "    up.host.admitPeer(state.self);"),
    ("\n    paintWaiting();", "\n    up.host.paintWaiting();"),
])
