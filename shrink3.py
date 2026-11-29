"""Fix-ups for the state shrink: every `own` is exported, and boot — which reads
several modules' own objects — imports each one under the module's name instead
of a bare `own` it would collide on.
"""
import os
import re
from collections import defaultdict

SRC = '/opt/data/cache/scratch/hsweep/client/src/'


def read(p):
    return open(SRC + p, encoding='utf8').read()


def write(p, t):
    open(SRC + p, 'w', encoding='utf8').write(t)


# 1. export every own object.
for name in sorted(os.listdir(SRC)):
    if not name.endswith('.ts'):
        continue
    t = read(name)
    t2 = re.sub(r'^const own = \{', 'export const own = {', t, count=1, flags=re.M)
    if t2 != t:
        write(name, t2)

# 2. boot: one aliased import per module whose own it reads.
boot = read('boot.ts')
used = sorted(set(re.findall(r'\b([a-z][a-z0-9]*)\.own\.', boot)))
print('boot reads own from:', used)

# Undo the bare `own` imports the previous script added.
boot = re.sub(r"^import \{ own \} from '\./([a-z0-9]+)\.js';\n", '', boot, flags=re.M)
boot = re.sub(r"import \{([^}]*?), own \} from '\./([a-z0-9]+)\.js';",
              lambda m: "import {" + m.group(1).rstrip().rstrip(',') + "} from './" + m.group(2) + ".js';",
              boot)

aliases = []
for mod in used:
    alias = mod + 'Own'
    aliases.append(f"import {{ own as {alias} }} from './{mod}.js';")
    boot = re.sub(r'\b' + mod + r'\.own\.', alias + '.', boot)
if aliases:
    anchor = "import { state } from './state.js';"
    boot = boot.replace(anchor, '\n'.join(aliases) + '\n' + anchor, 1)
write('boot.ts', boot)
print('boot rewired with aliases')

# 3. any other module that got a bare `own` import but reads two owners.
for name in sorted(os.listdir(SRC)):
    if not name.endswith('.ts') or name == 'boot.ts':
        continue
    t = read(name)
    owners = sorted(set(re.findall(r'\b([a-z][a-z0-9]*)\.own\.', t)))
    bare = re.search(r"^import \{ own \} from '\./([a-z0-9]+)\.js';$", t, re.M)
    if bare and len(owners) == 1:
        # a bare import is fine only when it IS that owner
        if bare.group(1) != owners[0]:
            t = t.replace(bare.group(0), f"import {{ own as {owners[0]}Own }} from './{owners[0]}.js';")
            t = re.sub(r'\b' + owners[0] + r'\.own\.', owners[0] + 'Own.', t)
            write(name, t)
            print('  fixed', name)
    elif len(owners) > 1:
        aliases = []
        for mod in owners:
            aliases.append(f"import {{ own as {mod}Own }} from './{mod}.js';")
            t = re.sub(r'\b' + mod + r'\.own\.', mod + 'Own.', t)
        t = re.sub(r"^import \{ own \} from '\./[a-z0-9]+\.js';\n", '', t, flags=re.M)
        t = t.replace("import { state } from './state.js';",
                      '\n'.join(aliases) + "\nimport { state } from './state.js';", 1)
        write(name, t)
        print('  multi-owner fixed', name, owners)
