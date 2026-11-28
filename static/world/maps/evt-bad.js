/*
 The script of the evtbad fixture map: a map script that breaks every bound of
 WA.event on purpose.

 A script is untrusted code that a map names, so nothing here may reach another
 guest or this page: a payload over the cap, a name outside the alphabet, a
 value that can not cross a frame boundary at all, and more handler names than
 the bridge keeps.

 The four emits repeat, because a guest only has a pair some time after its map
 script starts and a map that breaks a bound has to get the chance to. Every
 copy is the same four, so whatever a receiver holds is a verdict on the bounds
 and not on the clock.
*/

for (let i = 0; i < 40; i++) WA.event.on('filler-' + i, () => {});

setInterval(() => {
  // Over the payload cap of 1024: dropped, and counted.
  WA.event.emit('door', { text: 'x'.repeat(4096) });

  // Not a name this tree accepts, so no handler and no frame can ever match it.
  WA.event.emit('Not A Name!', { n: 1 });

  // A function can not be cloned across a frame boundary. The bridge swallows
  // the throw, so a mistake here is this frame's console and never a page's.
  WA.event.emit('door', () => {});

  // The one legal emit: the control that proves the others were dropped for
  // what they were and not because the script was refused outright.
  WA.event.emit('door', { ok: true });
}, 300);

WA.chat.sendChatMessage('the hostile script is running');
