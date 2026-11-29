import sys
sys.path.insert(0,"helpers")
from gh import api
i=api("/issues/"+sys.argv[1])
print(i["body"][int(sys.argv[2]):int(sys.argv[3])])
