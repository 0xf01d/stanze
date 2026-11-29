import sys
sys.path.insert(0,'helpers')
from gh import api
notes={
 '16':'Click or tap to walk there along a path, and a click that missed walks nowhere. Merged in 819c66b as part of #155.',
 '22':'The availability word a guest says about itself, with the idle `away` guess it never has to set, read on the map and on the tile. Merged in 819c66b as part of #155.',
 '61':'The Argon2id room key derivation runs off the main thread, and `derive-room-test.mjs` pins the generation rules. Merged in 819c66b as part of #155.'}
for n,body in notes.items():
    api('/issues/%s/comments'%n,'POST',{'body':body})
    api('/issues/%s'%n,'PATCH',{'state':'closed'})
    print(n,'closed')
