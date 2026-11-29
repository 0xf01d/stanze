import sys
sys.path.insert(0,"helpers")
from gh import api
r=api("/pulls/175/merge","PUT",{"merge_method":"merge"})
print(r.get("merged"),r.get("sha"),r.get("message"))
