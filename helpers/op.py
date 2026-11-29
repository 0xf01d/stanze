import sys,json
sys.path.insert(0,"helpers")
from gh import api
d=api("/issues?state=open&per_page=100")
for i in d: print(i["number"], i["title"][:65])
