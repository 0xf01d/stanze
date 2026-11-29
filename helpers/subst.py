import json,sys
p=sys.argv[1]
s=open(p).read()
old=sys.argv[2]; new=sys.argv[3]
assert old in s, "not found"
open(p,"w").write(s.replace(old,new))
json.load(open(p)); print("ok")
