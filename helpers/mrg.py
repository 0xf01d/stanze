import sys,time
sys.path.insert(0,'helpers')
from gh import api
n=sys.argv[1]
for i in range(10):
    try:
        r=api('/pulls/%s/merge'%n,'PUT',{'merge_method':'merge'})
        print('merged',r.get('merged'),r.get('sha'))
        break
    except Exception as e:
        print('wait',e); time.sleep(5)
