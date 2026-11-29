import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
body=open('/tmp/105.md').read()
api('/issues/105','PATCH',{'body':body})
i=api('/issues/105')
b=i['body']
print(len(b), '07a7ac2' in b, '#160' in b, 'In flight' in b)
