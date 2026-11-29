import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
for n in sys.argv[1:]:
    i=api('/issues/'+n)
    print('####',n,i['title'])
    print((i['body'] or '')[:1500])
    print()
