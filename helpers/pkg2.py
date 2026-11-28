import re
p='client/package.json'
s=open(p).read()
m=re.search(r'<<<<<<< HEAD\n(.*?)\n=======\n(.*?)\n>>>>>>> wave/w61\n', s, re.S)
head,tail=m.group(1),m.group(2)
def steps(line):
    inner=re.search(r'"test": "(.*)"$', line.strip()).group(1)
    return [x.strip() for x in inner.split('&&')]
out=list(steps(head))
for x in steps(tail):
    if x not in out: out.append(x)
line='    "test": "' + ' && '.join(out) + '"'
s=s[:m.start()]+line+s[m.end():]
open(p,'w').write(s)
print(len(out), 'steps')
