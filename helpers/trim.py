s=open(".b105.md").read()
old="An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers on this box, no person's nick or real name in this repo or its issues."
new="An orchestrator runs every ten minutes: merges, deploys when main is ahead of live, keeps this current, dispatches the next wave, rotates audits. Two rules: no browsers, no person's nick or real name in this repo or its issues."
assert old in s
open(".b105.md","w").write(s.replace(old,new))
print(len(s.replace(old,new)))
