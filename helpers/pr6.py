import sys, json
sys.path.insert(0, '/opt/data/cache/scratch/shipwork/helpers')
from gh import api
body = """Three waves in, gates run once on the merged tree.

- #160 a room made by typing its name keeps the kind picked in the lobby
- #62 the waiting room is the server's record: a seat is a permission, and one page holds the door
- #54 per-file, per-function and complexity limits with the debt capped; the client net-line gate is gone in favour of real checks

Conflicts were mechanical: client/package.json (the test line, taken from the younger side and revalidated as JSON), client/README.md (regenerated with tools/overview.mjs), and one real one in client/src/signaling.ts's `joined` arm, where both the room-kind record and the admit seat apply before first paint; both kept.

Lint came back at 1: `paintPodium` measured complexity 25 against the cap of 20 that #54 had just installed. Split into the line element, the queue-row marks and the tile marks with no change in behaviour; the podium harness passes.
"""
pr = api('/pulls','POST',{'title':'Three waves: room kind (#160), the waiting room record (#62), quality gates (#54)','head':'merge/fleet6','base':'main','body':body})
print('PR', pr['number'], pr.get('mergeable_state'))
open('/tmp/prnum','w').write(str(pr['number']))
