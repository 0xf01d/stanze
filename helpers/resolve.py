import sys
def unresolve(path, choices):
    lines = open(path).read().split("\n")
    out=[]; i=0; idx=0
    while i < len(lines):
        l=lines[i]
        if l.startswith("<<<<<<<"):
            ours=[]; theirs=[]
            i+=1
            while not lines[i].startswith("======="):
                ours.append(lines[i]); i+=1
            i+=1
            while not lines[i].startswith(">>>>>>>"):
                theirs.append(lines[i]); i+=1
            i+=1
            pick=choices[idx]; idx+=1
            out.extend(ours if pick=="ours" else theirs if pick=="theirs" else ours+theirs)
            continue
        out.append(l); i+=1
    open(path,"w").write("\n".join(out))
    return idx
print("devices", unresolve("client/src/devices.ts", ["ours","ours"]))
print("presence", unresolve("client/src/presence.ts", ["ours","ours"]))
print("harness", unresolve("client/tools/pair-harness.mjs", ["both"]))
