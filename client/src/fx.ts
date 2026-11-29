/*
 The page's effects port.

 A module that decides something also has to say something about it: a cue when
 a guest joins, a line in the room log when a transcript arrives. Those are the
 page's effects and not the rule's, so the rule calls them here and the entry
 wires them once. Nothing in this file knows what a sound is or where a log
 lives.
*/

export type Fx = {
  // play sounds one cue in full, at an optional rate below its own gain.
  play(name: string, rate?: number): void;
  // log draws one line this page noticed, in the room log it does not own. The
  // stamp is the moment the rule saw it, not the moment the line is drawn.
  log(name: string, text: string, ts?: number): void;
};

// A port with nothing behind it is the state of a page that has not been wired
// yet, and of a test that reads a rule on its own. Both are silent on purpose:
// a rule must be able to run where no log and no speaker exist.
const silent: Fx = { play() {}, log() {} };

let sink: Fx = silent;

// fxWire installs the page's effects, once, from the entry.
export function fxWire(fx: Fx) {
  sink = fx;
}

// fxRestore puts the silence back. A page has one lifetime, but a test that
// installs a port for one case and the next case in the same process each need
// the slot to start empty again.
export function fxRestore() {
  sink = silent;
}

// play is the cue, from wherever a rule decided one was earned.
export function play(name: string, rate?: number) {
  sink.play(name, rate);
}

// log is the note: a debug line, a transcript, a word from the map. It is drawn
// and forgotten, and it is never a guest's chat line, which the sealed path
// stores.
export function log(name: string, text: string, ts?: number) {
  sink.log(name, text, ts);
}
