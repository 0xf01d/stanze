import re
p='client/package.json'
s=open(p).read()
m=re.search(r'<<<<<<< HEAD\n(.*?)\n=======\n(.*?)\n>>>>>>> wave/w61\n', s, re.S)
head,tail=m.group(1),m.group(2)
def steps(block):
    got=[]
    for line in block.split('\n'):
        mm=re.search(r'"test":\s*"(.*?)",?\s*$', line.strip())
        if mm: got=[x.strip() for x in mm.group(1).split('&&')]
    return got
out=list(steps(head))
for x in steps(tail):
    if x not in out: out.append(x)
line='    "test": "' + ' && '.join(out) + '"\n  },'
s=s[:m.start()]+line+s[m.end():]
open(p,'w').write(s)
print(len(out), 'steps')
