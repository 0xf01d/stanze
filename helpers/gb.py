import sys
sys.path.insert(0,"helpers")
from gh import api
i=api("/issues/105")
open(".i105.body","w").write(i["body"])
print(len(i["body"]))
