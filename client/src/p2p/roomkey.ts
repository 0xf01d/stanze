/*
 The room key: Argon2id off this thread, and one answer in force.

 A gate change turns the room word into the SPAKE2 scalar, and Argon2id is priced
 to be slow: 32 MiB and two passes for one guess. Run on the page's own thread it
 stops the socket reader, the media decoder and the paint for the length of the
 run, and a peer that changes the gate in a loop can keep it stopped for as long
 as it likes. So the run happens in a worker, and one run is one object: the run
 in flight, the request waiting for the timer and that timer are fields of
 `RoomKey`.

 The order the answers keep:

   one run       a burst of changes in one turn pays for one derivation, not one
                each. The worker starts on a timer, so a second request before
                the timer fires replaces the first instead of adding a run.
   newest wins   a change that arrives while a worker is running supersedes it:
                its caller is answered at once with a tagged error, so the word
                moving on is not read as a failure, and the worker is
                terminated. The run can not be interrupted from here, and its
                answer would be for a passphrase the room has left behind.
   teardown      a worker is terminated the moment its answer lands, and a run
                that never answers is terminated and failed rather than left to
                hold the module and the passphrase it was handed.
   no fallback   a browser with no Worker derives here, as it always did: slow,
                never wrong, and never pretending to be off-thread.
*/

import { roomW } from './gate.js';
import { scriptURL } from '../state/trust.js';

type Job = {
  pass: string;
  room: string;
  resolve: (w: string) => void;
  reject: (err: unknown) => void;
  settled: boolean;
};

type Run = { worker: any; job: Job; timer: any };

// DERIVE_MS bounds one run. The worker's own module start allows thirty
// seconds, so a page that gave up sooner would fail a derivation that was about
// to succeed on a slow phone.
const DERIVE_MS = 30000;

// tookSuperseded tells the rejection of a request a newer one replaced from a
// derivation that failed.
export function tookSuperseded(err: any) {
  return !!(err && err.superseded);
}

function superseded() {
  return Object.assign(new Error('the room key was superseded'), { superseded: true });
}

// settle answers one job exactly once: a superseding call and a failing worker
// can both reach the same job, and a promise resolves once.
function settle(job: Job, w: string, err: unknown) {
  if (job.settled) return;
  job.settled = true;
  if (err) job.reject(err);
  else job.resolve(w);
}

class RoomKey {
  // The run in flight and the request waiting for the timer. One of each,
  // because only the newest word is worth deriving.
  private run: Run | null = null;
  private queued: Job | null = null;
  private startTimer: any = null;

  // busy answers whether a scalar is on its way, which is what a caller that
  // finds no scalar must ask before it decides the page holds none.
  busy(): boolean {
    return this.run !== null || this.queued !== null;
  }

  // derive asks for the scalar of one room word. It resolves with the scalar,
  // rejects with the tagged superseded error when a newer request replaced it,
  // and rejects with the failure when the derivation fails.
  derive(pass: string, room: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      if (typeof Worker !== 'function') {
        // The old stall, kept for a browser that has no worker at all: the same
        // scalar, computed the same way, on the thread that asked.
        try {
          resolve(roomW(pass, room));
        } catch (err) {
          reject(err);
        }
        return;
      }
      // A request still waiting for the timer loses to this one: it is an older
      // word, and no worker has been paid for it yet.
      if (this.queued) settle(this.queued, '', superseded());
      this.stopRun();
      const job: Job = { pass, room, resolve, reject, settled: false };
      this.queued = job;
      // One turn of grace, which is what makes a burst one derivation: ten
      // changes in one event cost the last one, and the first nine never build a
      // worker.
      if (!this.startTimer) this.startTimer = setTimeout(() => this.fire(), 0);
    });
  }

  // stopRun ends the run in flight. Its caller is answered as superseded, so
  // nothing waits on a worker that is being taken away, and its answer is
  // dropped when it lands because the run is no longer the one on the books.
  private stopRun(): void {
    const held = this.run;
    if (!held) return;
    this.run = null;
    clearTimeout(held.timer);
    try {
      held.worker.terminate();
    } catch {
      /* the worker is already gone */
    }
    settle(held.job, '', superseded());
  }

  // fire starts the newest request in a worker of its own. One worker per run
  // and not one per page: each loads the wasm module, and a worker that outlived
  // its answer would hold the module and the passphrase it was given.
  private fire(): void {
    this.startTimer = null;
    const job = this.queued;
    this.queued = null;
    if (!job) return;
    let worker;
    try {
      worker = new Worker(scriptURL('/wasm-derive.js'));
    } catch (err) {
      settle(job, '', err);
      return;
    }
    const live: Run = { worker, job, timer: null };
    this.run = live;
    live.timer = setTimeout(
      () => this.finish(live, '', new Error('the room key took too long')),
      DERIVE_MS,
    );
    worker.onmessage = (ev) => {
      const msg = ev.data || {};
      if (msg.error || typeof msg.w !== 'string') {
        this.finish(live, '', new Error(msg.error || 'derive'));
      } else {
        this.finish(live, msg.w, null);
      }
    };
    worker.onerror = () => this.finish(live, '', new Error('the room key could not be derived'));
    // An open room has no passphrase, and an empty password would make SPAKE2
    // prove the same public constant to everyone: the worker is given the fixed
    // label, exactly as roomW would have.
    worker.postMessage({ pass: job.pass === '' ? '\u0000open room' : job.pass, salt: job.room });
  }

  // finish is the one exit of a run: the worker is torn down here, so no worker
  // outlives the answer it was made for.
  private finish(live: Run, w: string, err: unknown): void {
    if (this.run === live) this.run = null;
    clearTimeout(live.timer);
    try {
      live.worker.terminate();
    } catch {
      /* already gone */
    }
    settle(live.job, w, err);
  }
}

// The page's one room key: one derivation in force for the page, because the
// room has one word and the newest answer is the word in force.
export const roomKeys = new RoomKey();
