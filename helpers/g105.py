import sys
sys.path.insert(0,'helpers')
from gh import api
i=api('/issues/105')
print(len(i['body']))
print(i['body'])
