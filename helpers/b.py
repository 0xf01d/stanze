import sys
sys.path.insert(0,'helpers')
from gh import api
for n in ('18','25','36','50','81','24','35'):
    i=api('/issues/'+n)
    print('#####',n,i['title'])
    print(i['body'][:900])
    print()
