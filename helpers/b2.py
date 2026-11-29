import sys
sys.path.insert(0,'helpers')
from gh import api
for n in sys.argv[1:]:
    i=api('/issues/%s'%n)
    print('#####', n, i['title'])
    print(i['body'][:1400])
    print()
