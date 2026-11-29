import sys
sys.path.insert(0,'helpers')
from gh import api
body="Merges the three finished waves.\n\n- wave/w16 (#16): click-to-walk along a path, and a click that misses walks nowhere.\n- wave/w22 (#22): the availability word a guest says about itself, the idle `away` guess, `src/status.ts` and its wiring through world, presence and roomworld.\n- wave/w61 (#61): the Argon2id room key derivation moved off the main thread, pinned by `derive-room-test.mjs`.\n\nGates on the merged tree: check, lint, format:check, readme:check, test (33 steps), fe-check, gofmt, go test ./... all clean."
pr=api('/pulls','POST',{'title':'Merge wave/w16, wave/w22, wave/w61','head':'merge/w1622','base':'main','body':body})
print(pr['number'], pr['state'])
