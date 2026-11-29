import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
for i in api('/issues?state=open&per_page=100'):
    if 'pull_request' in i: continue
    print(i['number'],'|',i['title'],'|',','.join(l['name'] for l in i.get('labels',[])))
