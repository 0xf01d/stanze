import sys
sys.path.insert(0,'helpers')
from gh import api
api('/issues/124/comments','POST',{'body':'The dead AVATAR_SORT_OFFSET constant is gone, and the WALK_SPEED comment no longer claims a world.ts line count the deletion moved. Merged as e5df7af.'})
api('/issues/124','PATCH',{'state':'closed'})
print('closed 124')
