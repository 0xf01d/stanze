# Roadmap: what is live, what is in flight, and what is next

Pinned index of the project's state, maintained by the fleet; if it disagrees with the issue list, the issue list wins.

## What is live

`f5e2ee4`, shipped 2026-11-29. Verified by hash against the tree: `/version.txt`, the served `app.js`, `script-host.js` and `style.css`.

## What landed

Nineteen waves.

**Scripting API:** `WA.event`, `WA.state`, zone enter/leave, the chat hook, NPCs, `WA.player.*`, `WA.nav.*`/`WA.controls.*` allowlisted at both ends, `WA.ui`, `WA.room.load`/`setTiles`.

**The room:** chat persistence, keys and run, busy/away, DMs, tab mute, drag to look, world-or-call from the room record, several guests on one uplink, the ordered hand queue and the host's floor grant, a typed room name keeping the lobby's kind (#160), the waiting room as the server's record (#62).

**The world:** the loader out of `world.ts` into `map.ts`, A* that never cuts a corner, click to walk, a web page named by a zone in the side panel (#48), a door that does not leave the call (#159) or re-roll the character (#161), following a guest (#18), the overhead paint ending at the map's last band (#171).

**Presence and media:** the speaker zone as a place (#23, one way), the 1 euro filter pinned by a frame series (#50), the segmenter model and its licence rows (#33), the voice no longer exempt from the earshot gate and the stage keeping its outward half (#167), a position counter owned by a session (#172).

**Security and build:** pair-proof gates, relay quota lifecycle, per-address room shares, the passphrase budget across a reload, role claim push, a guest adopting the root's claim so the role is enforced on every page (#168), a held guest's map event dropped at the channel (#170), the same for its variable, whisper forged-`open`, held file offers capped per peer and per page (#169), `govulncheck` with no excludes, artifacts gitignored, real quality gates in place of the net-line check (#54). Closed not planned: #12, #36.

## In flight

Three off `f5e2ee4`: #173 (the second avatar sort, the text metrics, the 5 Hz tick tail), #176 (a delegated admin's step and the unrooted room), #121 (one gain rule, not four spellings), plus the clean-code audit.

## What is next

**Dispatchable:** #115 then #81 (strict flags, one at a time). **Needs a decision:** #98 (worlds — shape B is recommended in the issue), #24 (podium: the speak half has landed as a place, the listen half is the gap), #14. **Parked:** #84, #109. **Indexes:** #126 #127 #128 #133 #145.

## How this stays true

An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers, no person's nick or real name in this repo or its issues.
