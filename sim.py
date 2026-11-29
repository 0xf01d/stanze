import os, re
from collections import defaultdict

SRC = '/opt/data/cache/scratch/hsweep/client/src'
mods = {}
for name in sorted(os.listdir(SRC)):
    if name.endswith('.ts'):
        mods[name[:-3]] = open(os.path.join(SRC, name), encoding='utf8').read()

imp = re.compile(r"import\s*\{([^}]*)\}\s*from\s*['\"]\./([A-Za-z0-9_.\-]+)\.js['\"]", re.S)
base = defaultdict(dict)
for m, text in mods.items():
    for names, spec in imp.findall(text):
        tgt = spec.split('/')[-1]
        if tgt in mods and tgt != m:
            base[m][tgt] = [n.strip() for n in names.split(',') if n.strip()]


def sccs(edges, nodes):
    index, low, on, stack, out = {}, {}, set(), [], []
    nxt = [0]

    def visit(v):
        index[v] = low[v] = nxt[0]
        nxt[0] += 1
        stack.append(v)
        on.add(v)
        for w in edges.get(v, {}):
            if w not in index:
                visit(w)
                low[v] = min(low[v], low[w])
            elif w in on:
                low[v] = min(low[v], index[w])
        if low[v] == index[v]:
            comp = []
            while True:
                w = stack.pop()
                on.discard(w)
                comp.append(w)
                if w == v:
                    break
            out.append(comp)

    for v in nodes:
        if v not in index:
            visit(v)
    return out


def measure(edges):
    c = sccs(edges, list(mods))
    cyc = [x for x in c if len(x) > 1]
    return sum(len(x) for x in cyc), sorted((len(x) for x in cyc), reverse=True)


cur = {m: dict(v) for m, v in base.items()}
n0, sizes0 = measure(cur)
print('start', n0, sizes0)

cands = [(m, t) for m in cur for t in cur[m]]
steps = []
while True:
    best = None
    for m, t in cands:
        if t not in cur.get(m, {}):
            continue
        saved = cur[m].pop(t)
        n, sizes = measure(cur)
        if n == n0:
            pass
        if best is None or n < best[0]:
            best = (n, sizes, m, t, saved)
        cur[m][t] = saved
    if not best or best[0] >= n0:
        break
    n, sizes, m, t, names = best
    del cur[m][t]
    # an edge is fully inverted only when the reverse edge is gone too
    print(f'cut {m:12s} -> {t:12s}  rings {n0} -> {n}  sizes {sizes}  ({", ".join(names[:3])})')
    steps.append((m, t, names))
    n0, sizes0 = n, sizes

print()
print('final rings', n0, sizes0)
print('edges to invert:', len(steps))
for m, t, names in steps:
    print(f'  {m} -> {t}: {", ".join(names)}')
