"""Shrink the page state.

A field reached by exactly two modules is the owner's, not the page's, whenever
the second module ALREADY imports the owner: moving it to the owner's `own`
object then changes nothing about the import graph, so the cycle count stays at
zero. Fields whose second module does not import the owner are left alone — they
would need a new edge, and that is a decision, not a sweep.

The move is a plain field move, not an accessor: `state.k` becomes `owner.own.k`
at both ends, so a read and a write stay a read and a write on the same object.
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


def imports(m):
    out = set()
    for names, spec in imp.findall(mods[m]):
        out.add(spec.split('/')[-1])
    return out


IMPORTS = {m: imports(m) for m in mods}

# The fields of the page state.
state_text = mods['state']
start = state_text.index('export const state = {')
lines = state_text[start:].split('\n')
decls = {}
keep = []
for line in lines:
    m = re.match(r'^  ([A-Za-z_$][\w$]*):(.*)$', line)
    if m:
        decls[m.group(1)] = line.rstrip()
    keep.append(line)
state_block = '\n'.join(keep)

FIELDS = list(decls)

# Who touches each field.
touch = defaultdict(list)
for m, text in mods.items():
    if m == 'state':
        continue
    for k in FIELDS:
        if re.search(r'\bstate\.' + re.escape(k) + r'\b', text):
            touch[k].append(m)

moves = {}
skipped = []
for k, owners in touch.items():
    if len(owners) != 2:
        continue
    a, b = owners
    # The owner is the one that is NOT boot: boot only restores and stores prefs,
    # it does not own a value.
    if a == 'boot':
        owner, second = b, a
    elif b == 'boot':
        owner, second = a, b
    else:
        # Two real modules: the one that writes it owns it.
        writes = {m: len(re.findall(r'\bstate\.' + re.escape(k) + r'\s*=', mods[m])) for m in owners}
        owner = max(owners, key=lambda m: (writes[m], m))
        second = a if owner == b else b
    # A move is free only when the second module already imports the owner, or
    # when the second module IS boot (boot imports everything it wires).
    if second == 'boot' or owner in IMPORTS[second]:
        moves[k] = (owner, second)
    else:
        skipped.append((k, owner, second))

print(f'fields {len(FIELDS)}, moving {len(moves)}, leaving {len(skipped)} for a decision')
print('left alone (second module does not import the owner):')
for k, owner, second in sorted(skipped):
    print(f'  {k:20s} owner {owner:12s} second {second}')

# --- apply
new_state = state_block
for k in moves:
    new_state = '\n'.join(l for l in new_state.split('\n')
                          if not re.match(r'^  ' + re.escape(k) + r':', l))
mods['state'] = mods['state'][:start] + new_state
open(SRC + 'state.ts', 'w', encoding='utf8').write(mods['state'])
print('state.ts fields now', len(new_state.split('\n')) and
      len(re.findall(r'^  [A-Za-z_$][\w$]*:', new_state, re.M)))

by_owner = defaultdict(list)
for k, (owner, second) in moves.items():
    by_owner[owner].append(k)

for owner, fields in sorted(by_owner.items()):
    path = SRC + owner + '.ts'
    text = open(path, encoding='utf8').read()
    for k in fields:
        text = re.sub(r'\bstate\.' + re.escape(k) + r'\b', 'own.' + k, text)
    if re.search(r'^export const own = \{', text, re.M):
        block_anchor = 'export const own = {'
        text = text.replace(block_anchor, block_anchor + '\n' +
                            '\n'.join('  ' + decls[k].strip() for k in fields), 1)
    elif re.search(r'^const own = \{', text, re.M):
        text = text.replace('const own = {', 'const own = {\n' +
                            '\n'.join('  ' + decls[k].strip() for k in fields), 1)
    else:
        text = text.replace("import { state } from './state.js';",
                            "import { state } from './state.js';\n\n// The page state only this module owns.\nexport const own = {\n" +
                            '\n'.join('  ' + decls[k].strip() for k in fields) + '\n};', 1)
    open(path, 'w', encoding='utf8').write(text)
    print(f'  {owner:12s} <- {", ".join(fields)}')

# --- the second module reads the owner's object
for k, (owner, second) in moves.items():
    if second == 'boot':
        continue
    path = SRC + second + '.ts'
    text = open(path, encoding='utf8').read()
    text = re.sub(r'\bstate\.' + re.escape(k) + r'\b', owner + '.own.' + k, text)
    # the namespace or a named `own` has to be in scope
    if re.search(r'import \{[^}]*\bown\b[^}]*\} from \'\./' + owner + r'\.js\'', text):
        pass
    elif re.search(r"import \{([^}]*)\} from '\./" + owner + r"\.js';", text):
        text = re.sub(r"import \{([^}]*)\} from '\./" + owner + r"\.js';",
                      lambda m: "import {" + m.group(1).rstrip().rstrip(',') + ", own } from './" + owner + ".js';",
                      text, count=1)
    else:
        text = text.replace("import { state } from './state.js';",
                            "import { own } from './" + owner + ".js';\nimport { state } from './state.js';", 1)
    open(path, 'w', encoding='utf8').write(text)

# boot calls the owner for the same value.
boot = open(SRC + 'boot.ts', encoding='utf8').read()
for k, (owner, second) in moves.items():
    if second != 'boot':
        continue
    boot = re.sub(r'\bstate\.' + re.escape(k) + r'\b', owner + '.own.' + k, boot)
    if not re.search(r"import \{[^}]*\bown\b[^}]*\} from '\./" + owner + r"\.js'", boot):
        if re.search(r"import \{([^}]*)\} from '\./" + owner + r"\.js';", boot):
            boot = re.sub(r"import \{([^}]*)\} from '\./" + owner + r"\.js';",
                          lambda m: "import {" + m.group(1).rstrip().rstrip(',') + ", own as " + owner + "Own } from './" + owner + ".js';",
                          boot, count=1)
            boot = re.sub(r'\b' + owner + r'\.own\.', owner + 'Own.', boot)
        else:
            boot = boot.replace("import { state } from './state.js';",
                                "import { own as " + owner + "Own } from './" + owner + ".js';\nimport { state } from './state.js';", 1)
            boot = re.sub(r'\b' + owner + r'\.own\.', owner + 'Own.', boot)
open(SRC + 'boot.ts', 'w', encoding='utf8').write(boot)
print('boot patched')
