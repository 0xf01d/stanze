import sys
sys.path.insert(0,'helpers')
from gh import api
b=api('/issues/145')['body']
import re
for line in b.split('\n'):
    if any(k in line for k in ['48','18','23','24','25','124','81','12','take','refus']):
        print(line[:200])
