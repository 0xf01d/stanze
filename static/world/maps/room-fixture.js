/*
 The script of the room fixture map (`roomfixture.tmj`).

 It exists to be driven by `client/tools/room-api-test.mjs`, which loads this
 map through the page's own `worldEnter` and then makes this script ask for the
 two things `WA.room` adds: a room to walk to and a repaint of the map it stands
 on. Both are messages the page decides on; this frame has no map, no room and no
 URL of its own.

 Nothing here runs on its own: a map script is the map's, and a browser that
 loads this map through the bridge is the only thing that gives it a `WA`. The
 calls are made in response to the page's own chat feed, so a test can drive
 them one at a time and read the page's answer after each.
*/

const say = (text) => WA.chat.sendChatMessage(text);

// Two lines in the room, in the shape a real map script writes, so the page
// knowing this frame is alive is not a matter of faith.
say('room fixture script is running');

// `WA.room.load`: a room the page's door is asked for. The text is what a
// WorkAdventure map writes for a door, and the page applies the same rule it
// applies to a map's own `exitUrl`; nothing here resolves it.
WA.chat.onChatMessage((text) => {
  if (text === 'ask load') WA.room.load('conference.tmj#from-office');
  // A room that is not one on this host: the page answers with one line and
  // walks nowhere.
  if (text === 'ask load bad') WA.room.load('javascript:alert(1)');
});

// `WA.room.setTiles`: a bounded repaint of the map in front of this guest, in
// the map's own floor layer. A tile id this map's own tileset holds, so the page
// has a picture to draw and the answer is two cells and not a refusal.
WA.chat.onChatMessage((text) => {
  if (text === 'ask tiles')
    WA.room.setTiles(
      [
        [0, 0, 2],
        [1, 0, 3],
      ],
      'floor',
    );
  // One cell past the map's own width: the page refuses the whole list, and the
  // cell at 0,0 is not painted either.
  if (text === 'ask tiles bad')
    WA.room.setTiles(
      [
        [0, 0, 2],
        [99, 0, 3],
      ],
      'floor',
    );
});
