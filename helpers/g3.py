import sys
sys.path.insert(0,'helpers')
from gh import api
for n in ['124','81','12','48','25']:
    i=api('/issues/'+n)
    print('==='+n, i['title'])
    print(i['body'][:700].replace('\n',' | '))
