/*
 The script of the scripted fixture map. It is a real map script in the shape
 WorkAdventure authors write one: it speaks in the room through WA.chat and it
 asks for an avatar the map draws.

 A map script is a module of its own frame. It has no DOM of the page and no
 guest of its own; everything it does to the room is a message the page checks.
*/

// A line the room can see, and the one the browser suite reads first.
WA.chat.sendChatMessage('the map script is running');

// A second line, so a test can tell a script that ran once from one that ran
// its whole body.
WA.chat.sendChatMessage('second line from the map');
