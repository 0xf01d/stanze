/*
 The numbers of a call: what was sent, what was refused, what failed.

 A counter is not shared state. Every one of these starts at zero on the
 page and only ever rises, and a module that raises one is reporting
 something it just did rather than agreeing a value with another module.
 They sat in the page state object because that is where a shared number
 used to go, which made twenty counters read like twenty couplings. They
 are one object here, grouped the way the stats panel reports them, and a
 module reads them through `counters` exactly as it read them through
 `state` — no read became a call.
 */

// One rising number, so a group can be summed without naming every field.
export class Counter {
  value = 0;

  add(n = 1): number {
    this.value += n;
    return this.value;
  }
}

// The call's counters, flat: `counters.chatSent`, not a path through a
// group. The grouping below is only the order they are declared in and the
// order the stats panel reports them, so a reader sees the families without
// every call site paying for the nesting.
export const counters = {
  chatSent: 0,
  chatRecv: 0,
  sideSent: 0, // whisper lines this guest sent,
  sideRecv: 0, // whisper lines this guest received,
  confirmFailures: 0,
  identityFailures: 0, // a peer that sent no identity or could not prove one,
  replayDrops: 0, // a sealed app or file frame out of order or replayed,

  fileOffers: 0, // file offers this guest sent,
  fileRecv: 0, // file offers this guest received and saved,
  fileChunksSent: 0, // sealed chunks that went over a data channel,
  fileChunksRecv: 0,
  fileRefused: 0,
  fileCancelled: 0,

  wireFrames: 0, // signaling frames inspected by the audit,
  clearSignaling: 0, // frames that still carried a clear sdp or candidate,
  encryptFrames: 0,
  decryptFrames: 0,

  oversizeFrames: 0, // sealed frames refused here because the relay would drop them,
  seqGaps: 0, // sealed frames that arrived with a gap in their counter,
};
