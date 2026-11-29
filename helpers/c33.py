import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
print(api('/issues/33/events?per_page=5'))
