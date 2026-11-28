p='client/src/world.ts'
s=open(p).read()
s=s.replace("""<<<<<<< HEAD
import { cellAt, Follower, findPath, free } from './path.js';
=======
import { statusColour, statusLive } from './status.js';
>>>>>>> wave/w22
""","""import { cellAt, Follower, findPath, free } from './path.js';
import { statusColour, statusLive } from './status.js';
""")
open(p,'w').write(s)
p='client/tools/pair-harness.mjs'
s=open(p).read()
s=s.replace("""<<<<<<< HEAD
    `export * as screen from ${JSON.stringify(srcFile('screen.ts'))};`,
    `export * as media from ${JSON.stringify(srcFile('media.ts'))};`,
=======
    `export * as status from ${JSON.stringify(srcFile('status.ts'))};`,
>>>>>>> wave/w22
""","""    `export * as screen from ${JSON.stringify(srcFile('screen.ts'))};`,
    `export * as media from ${JSON.stringify(srcFile('media.ts'))};`,
    `export * as status from ${JSON.stringify(srcFile('status.ts'))};`,
""")
open(p,'w').write(s)
print("done")
