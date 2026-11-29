import io
p="client/README.md"
L=open(p).read().split("\n")
row="| [src/sidepanel.ts](src/sidepanel.ts) | 347 | The page a zone offers: the scheme allowlist it must pass, the panel that opens beside the map on entering a zone and closes on leaving, and the frame it never grants without that pass. |"
out=[]
done=False
for l in L:
    if (not done) and l.startswith("| [src/status.ts]"):
        out.append(row); done=True
    out.append(l)
open(p,"w").write("\n".join(out))
print("inserted" if done else "NOT INSERTED")
