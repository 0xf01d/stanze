import sys
sys.path.insert(0,'helpers')
from gh import api
print(api('/issues/18')['body'][:1400])
