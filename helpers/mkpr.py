import sys, json
sys.path.insert(0, '/opt/data/cache/scratch/shipwork/helpers')
from gh import api
nt = int(sys.argv[1])
pr = api('/pulls','POST',{
 'title': sys.argv[2], 'head': 'merg/fleet', 'base': 'main',
 'body': sys.argv[3] if len(sys.argv)>3 else 'Merged wave work, gates run once on the merged tree.',
})
print('PR', pr['number'], pr['html_url'], pr['mergeable_state'] if 'mergeable_state' in pr else '')
open('/tmp/prnum','w').write(str(pr['number']))
