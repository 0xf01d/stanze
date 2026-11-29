import sys
sys.path.insert(0,'helpers')
from gh import api
for n in ('33','36','24','18'):
    i=api('/issues/'+n)
    print('###',n,i['state'],i['title'])
    print(i['body'][:700])
    print()
