import sys,time
sys.path.insert(0,"helpers")
from gh import api
p=None
for i in range(40):
    p=api("/pulls/158")
    if p.get("mergeable"): break
    time.sleep(3)
print("state",p["mergeable_state"],p["mergeable"])
r=api("/pulls/158/merge","PUT",{"merge_method":"squash","commit_title":"world: a zone that names a web page opens it in a side panel (48) (#158)"})
print("merged",r.get("merged"),r.get("sha"))
