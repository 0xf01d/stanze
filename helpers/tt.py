import sys
sys.path.insert(0,"helpers")
from gh import api
for n in ("62","25","18"):
    i=api("/issues/"+n)
    print("###",n,i["title"])
    print(i["body"][:1200])
    print()
