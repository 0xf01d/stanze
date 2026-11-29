import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
for n,c in [(159,'A `part:` exitUrl moves a guest between maps of the same room with the call, pairs and tracks untouched; the position frame carries which part. Shipped in e71db23.'),
            (161,'A door no longer re-rolls the character: the look is carried across the move instead of drawn again. Shipped in e71db23.')]:
    api(f'/issues/{n}/comments','POST',{'body':c})
    api(f'/issues/{n}','PATCH',{'state':'closed','state_reason':'completed'})
    print(n, api(f'/issues/{n}')['state'])
