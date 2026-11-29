/*
 The call clock.
*/

import { $ } from './dom.js';
import { state } from './state.js';
import { waterReset, waterTick } from './water.js';

// The clockOwn object is this module's own: each field here was read by no
// other module, so it is a local variable that used to live in the page state.
const clockOwn = {
  callTimer: null as number | null,
};

// ---------------------------------------------------------------- call clock
// clockText renders a duration as h:mm:ss.
function clockText(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

// startCallClock counts from the moment the call UI appears, and the water
// meter counts with it: the clock is in the header and the meter is over the
// map, and both count the same call from its join.
export function startCallClock() {
  stopCallClock();
  state.callStart = Date.now();
  $('call-timer').textContent = clockText(0);
  waterReset();
  clockOwn.callTimer = setInterval(() => {
    if (!state.callStart) return;
    const now = Date.now();
    $('call-timer').textContent = clockText(now - state.callStart);
    waterTick(now);
  }, 1000);
}

// stopCallClock ends the count and clears the field.
export function stopCallClock() {
  if (clockOwn.callTimer) clearInterval(clockOwn.callTimer);
  clockOwn.callTimer = null;
  state.callStart = 0;
  const el = $('call-timer');
  if (el) el.textContent = '';
  waterReset();
}
