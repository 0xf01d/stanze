import sys
sys.path.insert(0,"helpers")
from gh import api
pr=api("/pulls","POST",{"title":"Merged waves 167/169/171: the earshot gate covers voice, file offers are capped, the overhead paint ends at the map","head":"merge/fleet7","base":"main","body":"Waves #167, #169 and #171 merged. Gates run once on the merged tree: check, lint, format:check, readme:check, test (all harnesses, incl. the new earshot, gains, file-offer-cap and bands harnesses), fe-check PASS, gofmt clean, go test ./... ok.\n\nOne real conflict, in devices.ts attach and presence.ts setRouted: both #167 and the podium direction work edit the same two rules. Kept both - every kind is gated by earshot now, and a hear-only pair sends nothing back."})
print("PR",pr["number"],pr["html_url"])
