import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
c=("Superseded by #48, which shipped in d3be38c: client/src/sidepanel.ts holds a zone's "
   "`openWebsite` in the #145 shape (own origin framed inside the panel, any other host "
   "offered as a button that opens a tab, never on entry), through the one `navUrl` "
   "allowlist. The wave/w12 branch added a second `page`/`pageTrigger` reading of the same "
   "map property and collided with it, so it is dropped rather than merged twice.")
api('/issues/12/comments','POST',{'body':c})
api('/issues/12','PATCH',{'state':'closed','state_reason':'not_planned'})
print(api('/issues/12')['state'])
