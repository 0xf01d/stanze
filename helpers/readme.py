p='client/README.md'
lines=open(p).read().split('\n')
for i,l in enumerate(lines):
    if 'src/presence.ts' in l:
        row='| [src/status.ts](src/status.ts) | 205 | The availability word a guest says about itself and the idle guess it never has to set: online, busy, away, the four wire words, and the one clock a still, silent page reads `away` off. |'
        lines.insert(i+1,row)
        break
open(p,'w').write('\n'.join(lines))
print('added')
