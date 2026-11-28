p='client/package.json'
s=open(p).read()
s=s.replace('  },  "devDependencies"', '  },\n  "devDependencies"')
if 'derive-room-test' not in s:
    s=s.replace('node tools/click-walk-test.mjs"', 'node tools/click-walk-test.mjs && node tools/derive-room-test.mjs"')
open(p,'w').write(s)
print('derive-room in test:', 'derive-room-test' in s)
