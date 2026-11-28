/*
 The script of the evtshare fixture map: a map script that broadcasts a named
 event and also hears the copies other guests broadcast.

 Both guests on this map run this same file, so each of them emits and each of
 them hears the others. A guest never hears its own event back: the page sends
 to its pairs and never to itself.
*/

// A counter that moves a few times a second, so a browser test does not have to
// race the moment a script starts against the moment two guests are paired.
let beat = 0;
setInterval(() => WA.event.emit('tick', { n: beat++ }), 400);

// The first events a guest hears are said in the room, so a test can tell that
// a handler ran inside this frame and not only that a page received a frame.
// It stops after two lines: a map that repeats itself would bury the log.
let heard = 0;
WA.event.on('tick', (data) => {
  if (heard++ < 2) WA.chat.sendChatMessage('heard tick ' + (data && data.n));
});
