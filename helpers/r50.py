import sys
sys.path.insert(0,'helpers')
from gh import api
i=api('/issues/50')
print(i['body'][600:2600])
print('COMMENTS:')
for c in api('/issues/50/comments'):
    print('-',c['body'][:200])
