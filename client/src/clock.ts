/*
 The call clock: the header timer, and the water meter that counts with it.

 The clock owns the two facts of a call that everything else asks about — when it
 started and the timer that paints it — as fields of `CallClock`. It is the only
 writer of both, and the water meter is told the same join through the same two
 calls.
*/

import { $ } from './dom.js';
import { water } from './water.js';

// clockText renders a duration as h:mm:ss.
export function clockText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export class CallClock {
  // The moment of the join, 0 while there is no call. The water meter is told
  // the same number, because the meter over the map and the timer in the header
  // count one call.
  start = 0;
  // The interval that paints the timer, or null while no call is running.
  timer: ReturnType<typeof setInterval> | null = null;

  // running answers whether a call is counted now.
  running(): boolean {
    return this.start > 0;
  }

  // begin counts from the moment the call UI appears. A second begin ends the
  // first: one page shows one call.
  begin(now = Date.now()): void {
    this.end();
    this.start = now;
    const el = $('call-timer');
    if (el) el.textContent = clockText(0);
    water.join(now);
    this.timer = setInterval(() => {
      if (!this.start) return;
      const at = Date.now();
      const box = $('call-timer');
      if (box) box.textContent = clockText(at - this.start);
      water.tick(at);
    }, 1000);
  }

  // end stops the count and clears the field. It is called from a leave, and by
  // begin before it starts the next one.
  end(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.start = 0;
    const el = $('call-timer');
    if (el) el.textContent = '';
    water.end();
  }
}

// The page's one call clock.
export const callClock = new CallClock();
