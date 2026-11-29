import sys, json, time
sys.path.insert(0, '/opt/data/cache/scratch/shipwork/helpers')
from gh import api
n=int(open('/tmp/prnum').read())
for _ in range(6):
    pr=api(f'/pulls/{n}')
    st=pr.get('mergeable_state')
    if pr.get('mergeable') is not None: break
    time.sleep(3)
print('state', st, 'mergeable', pr.get('mergeable'), 'files', pr.get('changed_files'))
if st in ('clean','unstable','has_hooks') or pr.get('mergeable'):
    r=api(f'/pulls/{n}/merge','PUT',{'merge_method':'merge','commit_title': sys.argv[1] if len(sys.argv)>1 else None})
    print('merged', r.get('merged'), r.get('message'))
else:
    print('NOT merged')
