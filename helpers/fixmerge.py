import re
p="client/src/devices.ts"
s=open(p).read()
old="""// Audio is not gated by earshot: its gain is what silences it, and its
// transceiver has to stay live so the return is one gain change.
//
// `track` set to null takes the track off, which is how a pair that walked out
// of earshot is stopped and how a stopped share leaves the sender."""
new="""// The voice is gated the same way and for the same reason. A gain is a receiver
// side mute, and a modified client sets it back: the only way a pair out of
// earshot carries no voice is the track never reaching its sender. The return
// into earshot re-attaches it in `setRouted`, which does not renegotiate.
//
// `track` set to null takes the track off, which is how a pair that walked out
// of earshot is stopped and how a stopped share leaves the sender."""
assert old in s
s=s.replace(old,new)
old2="  if (track && kind !== \x27audio\x27 && (!isRouted(peer.id) || hearsOnly(peer.id))) return;"
new2="  if (track && (!isRouted(peer.id) || hearsOnly(peer.id))) return;"
assert old2 in s
s=s.replace(old2,new2)
open(p,"w").write(s)
q="client/src/presence.ts"
t=open(q).read()
o3="""  // The same one path the senders use: on gives the pair what it may have, off
  // takes the picture away. Audio is left to its gain.
  const send = on && direction === \x27both\x27;
  for (const kind of [\x27video\x27, \x27screen\x27]) attach(peer, kind, send ? undefined : null);"""
n3="""  // The same one path the senders use, for every kind: on gives the pair what it
  // may have, off takes the track away. A listening pair sends nothing back, so
  // `send` is false for it and its voice leaves the sender with the pictures.
  const send = on && direction === \x27both\x27;
  for (const kind of [\x27audio\x27, \x27video\x27, \x27screen\x27]) attach(peer, kind, send ? undefined : null);"""
assert o3 in t
t=t.replace(o3,n3)
open(q,"w").write(t)
print("resolved")
