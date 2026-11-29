import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
i=api('/issues/'+sys.argv[1])
print(i['body'])
