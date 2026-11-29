import sys, json
sys.path.insert(0, '/opt/data/cache/scratch/shipwork/helpers')
from gh import api
for n in sys.argv[1:]:
    i=api('/issues/'+str(n).lstrip('#'))
    print(n, '|', i['state'], '|', i['title'], '|', len(i.get('body') or ''))
