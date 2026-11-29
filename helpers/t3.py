import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
b=api('/issues/105')['body']
b=b.replace("""**The world:** the loader out of `world.ts` into `map.ts`, A* that never cuts a corner, click to walk, a web page named by a zone in the side panel (#48), a door that keeps the call (#159) and the character (#161), following a guest (#18), the overhead paint ending at the map's last band (#171).""","""**The world:** the loader out of `world.ts` into `map.ts`, A* that never cuts a corner, click to walk, a web page named by a zone in the side panel (#48), a door that keeps the call (#159) and the character (#161), following a guest (#18), the overhead paint ending at the last band (#171).""")
b=b.replace("""An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers, no person's nick or real name in this repo or its issues.""","""An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers, no person's nick or real name in this repo or its issues.""")
api('/issues/105','PATCH',{'body':b})
print(len(api('/issues/105')['body']))
