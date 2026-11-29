import sys,time,json
sys.path.insert(0,"helpers")
from gh import api
n=175
for i in range(10):
    p=api("/pulls/"+str(n))
    print(p["mergeable"],p["mergeable_state"])
    if p["mergeable"]: break
    time.sleep(6)
