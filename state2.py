import os, re
from collections import defaultdict

SRC = '/opt/data/cache/scratch/hsweep/client/src'
mods = {}
for name in sorted(os.listdir(SRC)):
    if name.endswith('.ts'):
        mods[name[:-3]] = open(os.path.join(SRC, name), encoding='utf8').read()

t = mods['state']
start = t.index('export const state = {')
block = t[start:]
keys = [(m.group(1), m.group(2)) for m in re.finditer(r'^  ([A-Za-z_$][\w$]*):(.*)$', block, re.M)]
print('fields', len(keys))

TOOLS = '/opt/data/cache/scratch/hsweep/client/tools'
tooltext = ''.join(open(os.path.join(TOOLS, n), encoding='utf8').read()
                   for n in os.listdir(TOOLS) if n.endswith('.mjs'))
GOTOOLS = '/opt/data/cache/scratch/hsweep'
go = ''
for n in os.listdir(GOTOOLS):
    if n.endswith('_test.go'):
        go += open(os.path.join(GOTOOLS, n), encoding='utf8').read()

rows = []
for k, decl in keys:
    owners = sorted(m for m, txt in mods.items() if m != 'state'
                    and re.search(r'\bstate\.' + re.escape(k) + r'\b', txt))
    n = sum(len(re.findall(r'\bstate\.' + re.escape(k) + r'\b', txt)) for txt in mods.values())
    rows.append((len(owners), n, k, owners))

rows.sort()
print()
print('=== fields reached by exactly one module (candidates to leave state)')
one = [r for r in rows if r[0] == 1]
for cnt, n, k, owners in one:
    print(f'  {k:22s} {owners[0]:14s} {n}')
print('count', len(one))
print()
print('=== fields reached by two modules')
two = [r for r in rows if r[0] == 2]
for cnt, n, k, owners in two:
    print(f'  {k:22s} {",".join(owners):34s} {n}')
print('count', len(two))
print()
print('=== fields reached by three or more')
more = [r for r in rows if r[0] >= 3]
for cnt, n, k, owners in more:
    print(f'  {k:22s} {cnt:2d} {n:4d}  {",".join(owners)}')
print('count', len(more))
