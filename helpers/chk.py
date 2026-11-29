import sys
sys.path.insert(0,"helpers")
from gh import api
for n in ("36","50"):
    i=api("/issues/"+n)
    print("###",n,i["state"],i.get("state_reason"))
    for c in api("/issues/"+n+"/comments"):
        print("  C:",c["body"][:160])
