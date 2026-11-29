import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
for n,c in [(23,'A speaker zone is the megaphone: the guest in it is heard by the whole room, one way, with silence and capacity still the map\'s to say. Shipped in the wave above.'),
(7,'`WA.room.load` and `WA.room.setTiles` are on the page half, held to the bounds the wire checks; the zone hook was already delivered and is unchanged. Shipped in the wave above.')]:
    api(f'/issues/{n}/comments','POST',{'body':c})
    api(f'/issues/{n}','PATCH',{'state':'closed','state_reason':'completed'})
    print(n, api(f'/issues/{n}')['state'])
