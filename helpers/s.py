import sys
sys.path.insert(0,'helpers')
from gh import api
for n in ('143','12','36','50','18','25'):
    i=api('/issues/'+n)
    print('###',n,i['state'],i['title'])
print()
