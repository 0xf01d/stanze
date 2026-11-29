"""Shrink the page state: a two-module field is the owner's when the second
module already imports the owner, so the import graph does not change at all and
the ring count stays zero.
"""
import os
import re
from collections import defaultdict

SRC = '/opt/data/cache/scratch/hsweep/client/src/'

mods = {}
for name in sorted(os.listdir(SRC)):
    if name.endswith('.ts'):
        mods[name[:-3]] = open(os.path.join(SRC, name), encoding='utf8').read()

imp = re.compile(r"import\s*\{([^}]*)\}\s*from\s*['\"]\./([A-Za-z0-9_.\-]+)\.js['\"]", re.S)
IMPORTS = {m: {s.split('/')[-1] for _, s in imp.findall(t)} for m, t in mods.items()}

state_text = mods['state']
start = state_text.index('export const state = {')
block = state_text[start:]

decls = {}
for m in re.finditer(r'^  ([A-Za-z_$][\w$]*):.*$', block, re.M):
    decls[m.group(1)] = m.group(0)

touch = defaultdict(list)
for m, text in mods.items():
    if m == 'state':
        continue
    for k in decls:
        if re.search(r'\bstate\.' + re.escape(k) + r'\b', text):
            touch[k].append(m)

moves = {}
left = []
for k, owners in touch.items():
    if len(owners) != 2:
        continue
    a, b = owners
    if 'boot' in owners:
        second = 'boot'
        owner = b if a == 'boot' else a
    else:
        writes = {m: len(re.findall(r'\bstate\.' + re.escape(k) + r'\s*=', mods[m])) for m in owners}
        owner = max(owners, key=lambda m: (writes[m], m))
        second = b if owner == a else a
    if second == 'boot' or owner in IMPORTS[second]:
        moves[k] = (owner, second)
    else:
        left.append((k, owner, second))

print(f'{len(decls)} fields; moving {len(moves)}; {len(left)} left for a decision')
for k, o, s in sorted(left):
    print(f'  left {k:16s} owner {o:12s} second {s}')

# --- 1. the declaration leaves state.ts
body = block
for k in moves:
    body = re.sub(r'^  ' + re.escape(k) + r':.*\n', '', body, flags=re.M)
mods['state'] = state_text[:start] + body
open(SRC + 'state.ts', 'w', encoding='utf8').write(mods['state'])
print('state fields now', len(re.findall(r'^  [A-Za-z_$][\w$]*:', body, re.M)))

# --- 2. each owner gets the field on a line of its own
by_owner = defaultdict(list)
for k, (owner, _second) in moves.items():
    by_owner[owner].append(k)

for owner, fields in sorted(by_owner.items()):
    path = SRC + owner + '.ts'
    text = open(path, encoding='utf8').read()
    lines = '\n'.join(decls[k] for k in fields)
    # an existing own object: insert before its closing brace
    m = re.search(r'^(export )?const own = \{\n((?:.*\n)*?)\};$', text, re.M)
    if m:
        prefix = m.group(1) or ''
        text = text[: m.end(2)] + lines + '\n' + text[m.end(2):]
    else:
        block = ('\n// The page state only this module owns.\n'
                 + ('export ' if True else '')
                 + 'const own = {\n' + lines + '\n};\n')
        anchor = "import { state } from './state.js';\n"
        assert anchor in text, owner
        text = text.replace(anchor, anchor + block, 1)
    # this module's own reads become own reads
    for k in fields:
        text = re.sub(r'\bstate\.' + re.escape(k) + r'\b', 'own.' + k, text)
    open(path, 'w', encoding='utf8').write(text)
    print(f'  {owner:11s} <- {", ".join(fields)}')

# --- 3. the second module reads the owner's object
for k, (owner, second) in moves.items():
    target = SRC + second + '.ts'
    text = open(target, encoding='utf8').read()
    text = re.sub(r'\bstate\.' + re.escape(k) + r'\b', owner + '.own.' + k, text)
    if not re.search(r"import \{[^}]*\bown\b[^}]*\} from '\./" + owner + r"\.js'", text) and not re.search(r'^import \* as ' + owner, text, re.M):
        if re.search(r"import \{([^}]*)\} from '\./" + owner + r"\.js';", text):
            text = re.sub(r"import \{([^}]*)\} from '\./" + owner + r"\.js';",
                          lambda mm: "import {" + mm.group(1).rstrip().rstrip(',') + ", own } from './" + owner + ".js';",
                          text, count=1)
        else:
            text = text.replace("import { state } from './state.js';",
                                "import { own } from './" + owner + ".js';\nimport { state } from './state.js';",
                                1)
    open(target, 'w', encoding='utf8').write(text)
print('second modules patched')
