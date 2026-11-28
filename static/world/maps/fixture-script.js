/*
 The script of the scripted fixture map. It is a real map script in the shape
 WorkAdventure authors write one: it speaks in the room through WA.chat, it
 listens to the room through WA.chat.onChatMessage, and it answers what it
 hears.

 A map script is a module of its own frame. It has no DOM of the page and no
 guest of its own; everything it does to the room is a message the page checks.
*/

// A line the room can see, and the one the browser suite reads first.
WA.chat.sendChatMessage('the map script is running');

// A second line, so a test can tell a script that ran once from one that ran
// its whole body.
WA.chat.sendChatMessage('second line from the map');

// Every line another guest says, answered with one the page draws under the
// map's name. The suite reads the answer out of the room log to prove a line
// crossed into the frame, and reads the absence of one after the guest of this
// page speaks to prove a script never hears its own room back.
//
// A long line is answered with its length instead of its text, because the page
// cuts the line before the script sees it and the echo would be cut as well.
WA.chat.onChatMessage((text, event) => {
  if (text.length > 60) {
    WA.chat.sendChatMessage('a long line arrived as ' + text.length);
    return;
  }
  const who = (event && event.name) || 'somebody';
  WA.chat.sendChatMessage('heard ' + who + ': ' + text);
});

// Two figures the map draws, where the author put them. `addNpc` names a figure
// and a place; the page decides whether it is drawn and where, so a script can
// ask for one and can not make it stand on a guest.
WA.room.addNpc('greeter', 'the greeter', 32, 32);
WA.room.addNpc('porter', 'the porter', 352, 224);

// A script can be wrong about its own map, and this one is: the place is past
// the far corner and the name carries a control character. The page clamps the
// place to the map and strips the character, so this figure is drawn on the far
// corner of the top row and reads as `stray`.
WA.room.addNpc('stray', 'stray\u0007', 99999, -5);

// A second request under an id already asked for is the same figure moved, not a
// second one: the page keeps one `greeter` and draws it where the latest request
// put it. A script that steers a figure on a timer does this every tick.
WA.room.addNpc('greeter', 'the greeter', 64, 64);
