import sys
sys.path.insert(0,'helpers')
from gh import api
for n in sys.argv[1:]:
    i=api('/issues/%s'%n)
    b=i['body']
    print('#####',n,i['title'])
    print(b[:900])
    print('...WHERE...')
    import re
    for l in b.split('\n'):
        if re.search(r'(src/|tools/|\.ts|\.mjs|\.go)\b', l) and ('`' in l or '/' in l):
            print(l[:160])
    print()
