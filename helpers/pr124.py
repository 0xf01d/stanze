import sys
sys.path.insert(0,'helpers')
from gh import api
body='Removes AVATAR_SORT_OFFSET, a constant no code reads any more, and the WALK_SPEED comment whose world.ts line count the deletion changed. The README module row is regenerated, not hand-edited.'
body+='\n\nGates on the merged tree: check, lint, format:check, readme:check, test, fe-check, gofmt -l, go test ./... all clean.'
body+='\n\nCloses #124.'
pr=api('/pulls','POST',{'title':'client: drop the dead AVATAR_SORT_OFFSET constant (124)','head':'merge/w124','base':'main','body':body})
print(pr['number'], pr['state'])
