import sys
sys.path.insert(0, '/opt/data/cache/scratch/shipwork/helpers')
from gh import api
pairs=[('167','Every kind is gated by the earshot, and the stage keeps its outward voice half. Shipped in f5e2ee4 (PR #177).'),
('168','A guest adopts the root claim, so the role is enforced on every page. Shipped in f5e2ee4 (PR #177).'),
('170','A held guest map event is dropped at the channel, like its variable. Shipped in f5e2ee4 (PR #177).'),
('172','A position counter belongs to a session, not a peer id. Shipped in f5e2ee4 (PR #177).')]
for n,c in pairs:
    api(f'/issues/{n}/comments','POST',{'body':c})
    api(f'/issues/{n}','PATCH',{'state':'closed','state_reason':'completed'})
    print(n, api(f'/issues/{n}')['state'])
