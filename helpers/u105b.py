import sys, re
sys.path.insert(0,'helpers')
from gh import api
b=open('/tmp/105new.md').read()
b=b.replace("Sixteen waves. **Scripting API:**","Seventeen waves. **Scripting API:**")
b=b.replace("**Security and build:** pair-proof gates, relay quota lifecycle, per-address room shares, passphrase budget across a reload, role claim push, whisper forged-`open`, `govulncheck` with no excludes, Argon2id off the main thread, an unclaimed admin root and a squatted id asserted in CI (#68). Artifacts gitignored; `./build.sh` is the entry point. Closed not planned: #12 (superseded by #48), #36.",
"**Security and build:** pair-proof gates, relay quota lifecycle, per-address room shares, passphrase budget across a reload, role claim push, whisper forged-`open`, `govulncheck` with no excludes, Argon2id off the main thread, an unclaimed admin root and a squatted id asserted in CI (#68). Artifacts gitignored; `./build.sh` is the entry point. Closed not planned: #12, #36.")
b=b.replace("**Presence and media:** the speaker zone as a place (#23 \u2014 one way, silence and capacity still the map's), the 1 euro filter pinned by a frame series (#50), the segmenter model in the tree with its licence rows (#33), the landmarker load through the page's own policy.",
"**Presence and media:** the speaker zone as a place (#23, one way), the 1 euro filter pinned by a frame series (#50), the segmenter model with its licence rows (#33), the landmarker load through the page's own policy.")
b=b.replace("**The world:** the loader out of `world.ts` into `map.ts`, A* that never cuts a corner, click to walk there, a web page named by a zone arriving in the side panel (#48), a door inside one room that does not leave the call (#159) and no longer re-rolls the character (#161), following another guest (#18).",
"**The world:** the loader out of `world.ts` into `map.ts`, A* that never cuts a corner, click to walk there, a web page named by a zone arriving in the side panel (#48), a door inside one room that does not leave the call (#159) and does not re-roll the character (#161), following another guest (#18).")
b=b.replace("An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers on this box, no person's nick or real name in this repo or its issues.",
"An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers on this box, no person's nick or real name in this repo or its issues.")
print(len(b))
open('/tmp/105new.md','w').write(b)
