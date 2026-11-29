import sys
sys.path.insert(0, '/opt/data/cache/scratch/shipwork/helpers')
from gh import api
pairs=[('18','Follow another guest is in: the target kept, the path re-planned on a budget, a stop when either side leaves. Shipped in 02eb03f.'),
('68','Both halves are in: govulncheck gates the build, and the workflow now asserts an unclaimed admin root and a squatted id. Shipped in 02eb03f.')]
for n,c in pairs:
    api(f'/issues/{n}/comments','POST',{'body':c})
    api(f'/issues/{n}','PATCH',{'state':'closed','state_reason':'completed'})
    print(n, api(f'/issues/{n}')['state'])
