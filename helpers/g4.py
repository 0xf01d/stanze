import sys
sys.path.insert(0,'helpers')
from gh import api
for n in ['23','24','18','48','25','12']:
    i=api('/issues/'+n)
    print('==='+n, i['title'][:70], '| labels:', ','.join(l['name'] for l in i['labels']))
    b=i['body']
    import re
    for line in b.split('\n'):
        if any(k in line for k in ['.ts','.go','.js','file','#145','decided','Decision']):
            print('   ',line[:160])
