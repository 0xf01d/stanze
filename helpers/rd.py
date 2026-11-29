import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
i=api('/issues/105')
print(len(i['body']))
print(i['body'])
