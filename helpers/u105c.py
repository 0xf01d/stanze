import sys
sys.path.insert(0,'helpers')
from gh import api
body = """# Roadmap: what is live, what is in flight, and what is next

Pinned index of the project's state, maintained by the fleet; if it disagrees with the issue list, the issue list wins.

## What is live

`97f1032`, shipped 2026-11-29. Verified by hash against the tree: `/version.txt`, the served `app.js`, `script-host.js` and `style.css`.

## What landed

Seventeen waves.

**Scripting API:** `WA.event`, `WA.state`, zone enter/leave, the chat hook, NPCs, `WA.player.*`, `WA.nav.*`/`WA.controls.*` allowlisted at both ends, `WA.ui`, `WA.room.load`/`setTiles`.

**The room:** chat persistence, keys and run, busy/away, DMs, tab mute, drag to look, world-or-call from the room record, several guests sharing one uplink, the ordered hand queue and the host's floor grant, a room made by typing its name keeping the lobby's kind (#160), the waiting room as the server's record (#62).

**The world:** the loader out of `world.ts` into `map.ts`, A* that never cuts a corner, click to walk there, a web page named by a zone arriving in the side panel (#48), a door inside one room that does not leave the call (#159) and does not re-roll the character (#161), following another guest (#18).

**Presence and media:** the speaker zone as a place (#23, one way), the 1 euro filter pinned by a frame series (#50), the segmenter model with its licence rows (#33), the landmarker load through the page's own policy.

**Security and build:** pair-proof gates, relay quota lifecycle, per-address room shares, the passphrase budget across a reload, role claim push, whisper forged-`open`, `govulncheck` with no excludes, Argon2id off the main thread, an unclaimed admin root asserted in CI, artifacts gitignored, and now real quality gates in place of the net-line check (#54). Closed not planned: #12, #36.

## In flight

Four workers off `97f1032`: #168 (a guest page never adopts a role, so every admin-gated frame is dead there — a guest must adopt and never author), #169 (no cap on the offers a peer may leave held), #172 (a rejoined guest is frozen by a stale sequence high-water mark, and two tables leak per join), #171 (every repaint copies ~700 overhead bands that draw nothing).

## What is next

**Audit findings open:** #170 (a held guest's map event reaches every script while its variable write is dropped), #173 (the second avatar sort, the text metrics, the tick tail). **Dispatchable:** #81 (strict flags — #54 opened the door). **Needs the owner's word:** #98, #14, #40. **Parked:** #84, #109. **Indexes:** #126 #127 #128 #133 #145.

## How this stays true

An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers on this box, no person's nick or real name in this repo or its issues.
"""
print(len(body))
api('/issues/105','PATCH',{'body':body})
i=api('/issues/105')
print('readback', len(i['body']), '97f1032' in i['body'], '#168' in i['body'])
