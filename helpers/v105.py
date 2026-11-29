import sys
sys.path.insert(0,"helpers")
from gh import api
b=api("/issues/105")["body"]
print("364d3d3" in b, "#173" in b, "#170" in b, len(b))
