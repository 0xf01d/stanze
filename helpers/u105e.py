import sys
sys.path.insert(0,"helpers")
from gh import api
i=api("/issues/105")
b=i["body"]
b=b.replace("An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits when the list empties. Two rules: no browsers on this box, and no person's nick or real name anywhere in this repo or its issues.","An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers on this box, no person's nick or real name in this repo or its issues.")
b=b.replace("the eight-direction A* in `path.ts` that never cuts a corner (#17), click or tap to walk there and a click that missed walking nowhere (#16), the dead `AVATAR_SORT_OFFSET` and the comment that counted it (#124).","the eight-direction A* in `path.ts` that never cuts a corner (#17), click to walk there and a click that missed walking nowhere (#16), the dead `AVATAR_SORT_OFFSET` (#124).")
api("/issues/105","PATCH",{"body":b})
j=api("/issues/105")
print(len(j["body"]),"chars")
assert "e5df7af" in j["body"] and "#62" in j["body"] and "#124" in j["body"]
print("ok")
