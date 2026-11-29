import sys
sys.path.insert(0,"helpers")
from gh import api
body="A map zone that names a web page opens that page in a panel beside the map on entering the zone, and closes it on leaving. The URL goes through the same scheme allowlist the rest of the scripting API uses; a URL that fails it opens nothing and says nothing. No frame is ever granted without that pass."
body+="\n\nThe shape is written into NAV_CONTROLS.md and the map contract, the reader is the existing zone reader in `zones.ts` and the enter/leave of `roomworld.ts`, and `sidepanel-test.mjs` pins the allowlist, the open and the close."
body+="\n\nGates on the merged tree: check, lint, format:check, readme:check, test, fe-check, gofmt -l, go test ./... all clean."
body+="\n\nCloses #48."
p=api("/pulls","POST",{"title":"world: a zone that names a web page opens it in a side panel (48)","head":"merge/w48","base":"main","body":body})
print(p["number"],p["state"])
