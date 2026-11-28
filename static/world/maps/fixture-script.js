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
