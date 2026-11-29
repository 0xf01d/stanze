import sys
sys.path.insert(0,"helpers")
from gh import api
api("/issues/48/comments","POST",{"body":"A zone that names a page opens it in a side panel beside the map on entering, and closes it on leaving. The URL passes the scheme allowlist or opens nothing, silently. The shape is in NAV_CONTROLS.md and `sidepanel-test.mjs` pins it. Merged as d3be38c."})
api("/issues/48","PATCH",{"state":"closed"})
print("48 closed")
