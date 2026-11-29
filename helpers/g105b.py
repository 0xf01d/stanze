import sys, json
sys.path.insert(0,'helpers')
from gh import api
i=api('/issues/105')
open('/tmp/105.md','w').write(i['body'])
print(len(i['body']))
print(i['body'][-1400:])
