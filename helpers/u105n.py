import sys
sys.path.insert(0,'/opt/data/cache/scratch/shipwork/helpers')
from gh import api
body=open('/opt/data/cache/scratch/shipwork/helpers/b105new.md').read()
api('/issues/105','PATCH',{'body':body})
b=api('/issues/105')['body']
print(len(b), 'f5e2ee4' in b, '#121' in b)
