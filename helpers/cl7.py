import sys
sys.path.insert(0,"helpers")
from gh import api
for n,msg in ((167,"Live in 364d3d3: the earshot gate now covers the voice as well as the picture and the screen, and the hear-only podium pair is a listen with nothing back. Harnesses: earshot-gate, gains, podium."),(169,"Live in 364d3d3: held inbound offers are capped per peer and per page, over-cap offers refused before a record or a row exists, refusals counted. Harness: file-offer-cap-test."),(171,"Live in 364d3d3: the overhead paint stops at the map last band and the second sort is gone. Harness: bands-test.")):
    api("/issues/"+str(n)+"/comments","POST",{"body":msg})
    api("/issues/"+str(n),  "PATCH",{"state":"closed","state_reason":"completed"})
    print("closed",n)
