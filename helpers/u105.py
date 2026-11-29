import sys, re
sys.path.insert(0,'helpers')
from gh import api
b=open('/tmp/105.md').read()

b=b.replace("`07a7ac2`, shipped 2026-11-29.", "`97f1032`, shipped 2026-11-29.")

# What landed: append a sentence about this wave
b=b.replace("Closed not planned: #12 (superseded by #48), #36.",
 "Closed not planned: #12 (superseded by #48), #36.\n\n**The seventeenth wave:** a room made by typing its name keeps the kind the lobby picked (#160); the waiting room is the server's record and the join frame carries the seat, applied before first paint (#62); the client net-line gate is gone in favour of per-file, per-function (complexity 20) and size limits with the debt capped (#54).")

old_flight = re.search(r"## In flight\n\n.*?\n\n## What is next", b, re.S).group(0)
new_flight = """## In flight

Four workers off `97f1032`: #168 (a guest page never adopts a role, so every admin-gated frame is unenforced there — the claim chain must let a guest adopt and never author), #169 (the file-offer path has no cap on held offers per peer), #172 (a rejoined guest is frozen by a stale sequence high-water mark, and two tables leak per join cycle), #171 (every repaint copies ~700 overhead bands that draw nothing).

## What is next"""
b=b.replace(old_flight, new_flight)

old_next = re.search(r"## What is next\n\n.*?\n\n## How this stays true", b, re.S).group(0)
new_next = """## What is next

**Audit findings open, not yet dispatched:** #170 (a held guest's map event reaches every script while its variable write is dropped), #173 (the second avatar sort, the text metrics and the 5 Hz tick tail). **Dispatchable:** #81 (strict flags — #54 opened the door). **Needs the owner's word:** #98 (worlds), #14 (inline editor), #40 (present visitors only). **Parked:** #84, #109. **Indexes:** #126 #127 #128 #133 #145.

## How this stays true"""
b=b.replace(old_next, new_next)
print(len(b))
open('/tmp/105new.md','w').write(b)
