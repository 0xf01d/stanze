import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
c='The 1 euro filter was already in positions.ts; what was missing was the proof. A frame series now pins it: the noise it takes out of a still guest and the lag it adds to a moving one, measured, no browser. Shipped in the wave above.'
api('/issues/50/comments','POST',{'body':c})
api('/issues/50','PATCH',{'state':'closed','state_reason':'completed'})
print(api('/issues/50')['state'])
