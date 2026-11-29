import sys,time
sys.path.insert(0,'helpers')
from gh import api
for i in range(40):
    p=api('/pulls/157')
    if p.get('mergeable_state') in ('clean','unstable') or p.get('mergeable'):
        break
    time.sleep(3)
print('state',p['mergeable_state'],p['mergeable'])
r=api('/pulls/157/merge','PUT',{'merge_method':'squash','commit_title':'client: drop the dead AVATAR_SORT_OFFSET constant (124) (#157)'})
print('merged',r.get('merged'),r.get('sha'))
