import sys
sys.path.insert(0,'helpers')
from gh import api
for n in ('84','109','98','81','129','52','12','6','9','10','14','17','18','20','23','24','25','33','34','35','36','50','53','70'):
    i=api('/issues/'+n)
    print(n, i['state'], i['title'][:70])
