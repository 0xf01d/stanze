import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
pr=api('/pulls','POST',{'title':sys.argv[1],'head':'merg/fleet2','base':'main','body':sys.argv[2]})
print('PR',pr['number']); open('/tmp/prnum','w').write(str(pr['number']))
