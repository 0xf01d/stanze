import sys
sys.path.insert(0,'helpers')
from gh import api
b=api('/issues/105')['body']
print(len(b))
for k in ['819c66b','#124','#48','#61','Eleven waves','#16']:
    print(k, k in b)
