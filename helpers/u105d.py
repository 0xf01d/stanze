import sys,re
sys.path.insert(0,"helpers")
from gh import api
i=api("/issues/105")
b=i["body"]
b=b.replace("camera leak at one attach path (#56), pair-proof gates (#57), relay quota lifecycle (#59), per-address room shares (#64), read deadline (#58), passphrase budget across a reload (#69), role claim push (#86), whisper forged-`open` (#28), `govulncheck` as a real gate with no excludes (#68), a per-page key named as such (#63), Argon2id key derivation off the main thread and pinned as such (#61).","pair-proof gates (#57), relay quota lifecycle (#59), per-address room shares (#64), passphrase budget across a reload (#69), role claim push (#86), whisper forged-`open` (#28), `govulncheck` with no excludes (#68), Argon2id key derivation off the main thread (#61).")
b=b.replace("`WA.event` (#11), `WA.state` (#8), zone enter/leave (#7), chat hook (#5), NPCs (#13), `WA.player.*` (#6), `WA.nav.*` / `WA.controls.*` allowlisted at both ends (#10), `WA.ui` as a message box and one menu row (#9).","`WA.event` (#11), `WA.state` (#8), zone enter/leave (#7), chat hook (#5), NPCs (#13), `WA.player.*` (#6), `WA.nav.*` / `WA.controls.*` allowlisted at both ends (#10), `WA.ui` (#9).")
api("/issues/105","PATCH",{"body":b})
j=api("/issues/105")
print(len(j["body"]),"chars")
assert "e5df7af" in j["body"] and "#62" in j["body"] and "#36" in j["body"] and "#57" in j["body"]
print("ok")
