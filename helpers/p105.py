import sys
sys.path.insert(0,"helpers")
from gh import api
b=open(".b105.md").read()
r=api("/issues/105","PATCH",{"body":b})
print(len(r["body"]), r["updated_at"])
print(r["body"][:120])
