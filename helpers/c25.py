import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
api('/issues/25/comments','POST',{'body':'An ordered hand queue and a floor the host grants are in, in `floor.ts`: the queue is the order hands went up and the floor holder is named in the panel. Shipped in the wave above.'})
api('/issues/25','PATCH',{'state':'closed','state_reason':'completed'})
print(api('/issues/25')['state'])
