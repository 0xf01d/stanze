/*
 The raised hands in raise order, and who the host gave the floor to.

 The hand bit and its raise stamp already travel on the sealed state frame
 (`hand`, `ts` in audio.ts, applied in gate.ts), and `paintHandQueue` already
 draws that list. What neither of them carries is the floor: the guest the host
 picked to speak. This module is a plain data structure over ids, names and
 numbers — it reaches into no media, no pair and no socket, the caller hands it
 the facts a page already holds and reads a queue back.

 The order. A hand is stamped once, when it goes up, and the stamp is the number
 the raiser wrote into `ts`; this module never samples a clock (`Date.now`,
 `performance.now`) itself, so two pages told the same stamps read the same
 order. Entries sort by (stamp, id), both ascending: the stamp is the rule, and
 the id breaks a tie the same way on every page. A hand with no stamp yet sorts
 last, never first, because a page that was not told when a hand went up can not
 honestly put it at the head.

 What a hostile page can do to its place in the queue, spelled out: it owns its
 own stamp, so it can claim to have raised before everybody and take the head of
 the queue. gate.ts clamps the stamp against the future (a `ts` above this page's
 own clock is pinned to now), so it can not park itself at the head for tomorrow,
 and one page holds one hand, so it can not take two places. It can therefore be
 first in the queue and nothing more: the floor is granted by the host, not won
 by the order, and a page that lies about its stamp is still only a hand at the
 head of a list. What it can not do is move anybody else's hand.

 The queue is one object: `HandFloor` holds the hands, the names, the one holder
 and the host rule as fields, so a test can build a second queue that shares
 nothing with the page's.
*/

export interface Hand {
  id: string;
  name: string;
  ts: number;
}

// IsHost answers whether an id may give the floor. The page passes isAdmin; the
// default refuses everybody, so a queue that was never wired gives nothing.
export type IsHost = (id: string) => boolean;

const clean = (text: unknown): string => String(text === undefined || text === null ? '' : text);

const stampOf = (ts: unknown): number => {
  const n = Math.floor(Number(ts));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// order is the whole rule: the stamp first, the id to break a tie, and a hand
// with no stamp yet behind every hand that has one. Plain comparisons and no
// localeCompare, because two pages must sort the same strings the same way.
function order(a: Hand, b: Hand): number {
  const az = a.ts > 0 ? 0 : 1;
  const bz = b.ts > 0 ? 0 : 1;
  if (az !== bz) return az - bz;
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

class HandFloor {
  // The hands up, by id, and the names they were raised under. A name outlives
  // its hand on purpose: the panel names a holder that no longer has a hand.
  private readonly hands = new Map<string, Hand>();
  private readonly names = new Map<string, string>();
  // The guest that holds the floor, '' while nobody does.
  private floor = '';
  // This page's answer to "may this id give the floor". It refuses everybody
  // until a page wires it, so a queue that was never wired gives nothing.
  private isHost: IsHost;

  constructor(host?: IsHost) {
    this.isHost = typeof host === 'function' ? host : () => false;
  }

  setHost(fn: IsHost | null | undefined): void {
    this.isHost = typeof fn === 'function' ? fn : () => false;
  }

  private sorted(): Hand[] {
    return [...this.hands.values()].sort(order);
  }

  private headOf(): string {
    const rows = this.sorted();
    return rows.length ? rows[0].id : '';
  }

  // queued puts one hand in the list. The guest that holds the floor is not in
  // it: that guest is speaking, not waiting for the host to answer it, and the
  // hand bit it still carries must not queue it again behind the hands it has
  // already passed.
  private queued(key: string, ts: unknown): void {
    if (!key || key === this.floor || this.hands.has(key)) return;
    this.hands.set(key, { id: key, name: this.names.get(key) || '', ts: stampOf(ts) });
  }

  // award makes one guest the holder and takes its hand down. It is the bare
  // state change: the check that only a host may decide lives in grant, and a
  // page that receives a grant somebody else's host decided applies it here.
  private award(to: unknown): boolean {
    const key = clean(to);
    if (!key) return false;
    this.floor = key;
    this.hands.delete(key);
    return true;
  }

  // raise adds a hand, or updates the name of one that is already up. A raise
  // that repeats does not restamp: the place of a hand is decided when it went
  // up, and a page that sends its state frame again has not raised again.
  raise(id: unknown, name: unknown, ts: unknown): void {
    const key = clean(id);
    if (!key) return;
    if (clean(name)) this.names.set(key, clean(name));
    const was = this.hands.get(key);
    if (was) was.name = this.names.get(key) || was.name;
    else this.queued(key, ts);
  }

  // sync replaces the whole list from the facts a page holds, which is how a
  // hand raised on another page reaches this queue. The list is derived and never
  // accumulated, so a repaint can not drift it and an arrival order can not
  // reorder it. A guest no longer in the facts has no hand, and a holder gone
  // from them frees the floor: the floor is given, never inherited.
  sync(rows: Hand[] | null | undefined): void {
    const present = new Set<string>();
    this.hands.clear();
    for (const row of rows || []) {
      const key = clean(row && row.id);
      if (!key) continue;
      present.add(key);
      if (clean(row.name)) this.names.set(key, clean(row.name));
      this.queued(key, row.ts);
    }
    if (this.floor && !present.has(this.floor)) this.floor = '';
  }

  // lower takes one hand down, and frees the floor if that guest held it.
  lower(id: unknown): void {
    const key = clean(id);
    this.hands.delete(key);
    if (this.floor && this.floor === key) this.floor = '';
  }

  // drop is a guest that left the room: the hand, the name and the floor it may
  // have held go with it, and nothing else moves.
  drop(id: unknown): void {
    const key = clean(id);
    this.lower(key);
    this.names.delete(key);
  }

  // grant is the host's and only the host's. It answers the head of the queue,
  // because a host that could skip the queue would be deciding an order the room
  // already agreed on. One floor at a time, so a second grant replaces the first.
  grant(by: unknown, to: unknown): boolean {
    const who = clean(by);
    const target = clean(to);
    if (!who || !target || !this.isHost(who)) return false;
    if (this.floor === target) return true;
    if (this.headOf() !== target) return false;
    return this.award(target);
  }

  receive(by: string, to: string): boolean {
    return this.isHost(by) && this.hands.has(to) && this.award(to);
  }

  queue(): Hand[] {
    return this.sorted();
  }

  head(): string {
    return this.headOf();
  }

  holder(): string {
    return this.floor;
  }

  holderName(): string {
    return this.floor ? this.names.get(this.floor) || '' : '';
  }

  nameOf(id: unknown): string {
    return this.names.get(clean(id)) || '';
  }

  // place is the 1 based position in the raised hand queue, or 0 while that hand
  // is down. A holder is out of the queue, so it reads 0: the panel names it as
  // the floor instead of as a place.
  place(id: unknown): number {
    const key = clean(id);
    if (!key) return 0;
    const at = this.sorted().findIndex((row) => row.id === key);
    return at < 0 ? 0 : at + 1;
  }

  reset(): void {
    this.hands.clear();
    this.names.clear();
    this.floor = '';
  }
}

// createFloor builds a queue over its own host answer. It is what a test uses;
// the page has the one instance below.
export function createFloor(host?: IsHost): HandFloor {
  return new HandFloor(host);
}

// The page's one queue. host.ts tells it who a host is, so a page that never
// reaches that line gives nothing.
export const handFloor = new HandFloor();

// paintFloor is the thin render hook over the panel `paintHandQueue` draws: the
// head of the raised-hands panel names the floor holder, the panel shows while a
// floor is held even when the queue behind it is empty, and the row of a guest
// that still carries its hand bit is marked as answered. It writes two strings
// and one class and decides nothing.
export function paintFloor(): void {
  const holder = handFloor.holder();
  // The head belongs to this panel. `document.querySelector('.hq-head')` found
  // whichever one came first in the document, and `#visitors` — "in the room
  // now" — is written before `#hand-queue` in index.html, so every page that
  // painted the floor renamed the visitors heading instead: on a host that
  // overwrite was permanent, because `paintVisitors` writes `.hq-head` but
  // rebuilds the list, not the word.
  const head = document.querySelector('#hand-queue .hq-head');
  if (head) {
    const name = handFloor.holderName() || 'one guest';
    head.textContent = holder ? 'floor: ' + name : 'hands up';
  }
  const panel = document.getElementById('hand-queue');
  if (panel && holder) panel.hidden = false;
  const list = document.getElementById('hand-queue-list');
  if (!list) return;

  for (const row of list.children) {
    row.classList.toggle('hq-floor', !!holder && row.getAttribute('data-peer') === holder);
  }
}
