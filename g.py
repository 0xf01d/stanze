import os, re
from collections import defaultdict

SRC = '/opt/data/cache/scratch/hsweep/client/src'
mods = {}
for name in sorted(os.listdir(SRC)):
    if name.endswith('.ts'):
        mods[name[:-3]] = open(os.path.join(SRC, name), encoding='utf8').read()

SCC = set('asr audio bans devices events files gate host identity look mapstate media peers phone positions presence roomworld screen sealed sfx stats tiles volume whisper'.split())

imp = re.compile(r"import\s*\{([^}]*)\}\s*from\s*['\"]\./([A-Za-z0-9_.\-]+)\.js['\"]", re.S)
edges = defaultdict(dict)
for m, text in mods.items():
    for names, spec in imp.findall(text):
        tgt = spec.split('/')[-1]
        if tgt in SCC and m in SCC and tgt != m:
            clean = [n.strip() for n in names.split(',') if n.strip()]
            edges[m][tgt] = clean

# in-SCC degree
print(f'{"module":12s} {"in":>3s} {"out":>4s}   out -> names')
for m in sorted(SCC):
    outn = sum(len(v) for v in edges[m].values())
    inn = sum(1 for o in SCC if m in edges[o])
    print(f'{m:12s} {inn:3d} {outn:4d}')
print()
print('=== every intra-SCC edge, with the names crossing it')
for m in sorted(SCC):
    for tgt in sorted(edges[m]):
        names = edges[m][tgt]
        if len(names) > 4:
            names = names[:4] + ['...%d' % (len(names) - 4)]
        print(f'{m:12s} -> {tgt:12s} {", ".join(names)}')
