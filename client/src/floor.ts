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
*/

export interface Hand {
  id: string;
  name: string;
  ts: number;
}

// IsHost answers whether an id may give the floor. The page passes isAdmin; the
// default refuses everybody, so a queue that was never wired gives nothing.
export type IsHost = (id: string) => boolean;

export interface HandFloor {
  setHost(fn: IsHost): void;
  raise(id: string, name: string, ts: number): void;
  sync(rows: Hand[]): void;
  lower(id: string): void;
  drop(id: string): void;
  grant(by: string, to: string): boolean;
  queue(): Hand[];
  head(): string;
  holder(): string;
  holderName(): string;
  nameOf(id: string): string;
  place(id: string): number;
  reset(): void;
}

const clean = (text) => String(text === undefined || text === null ? '' : text);

const stampOf = (ts) => {
  const n = Math.floor(Number(ts));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// order is the whole rule: the stamp first, the id to break a tie, and a hand
// with no stamp yet behind every hand that has one. Plain comparisons and no
// localeCompare, because two pages must sort the same strings the same way.
function order(a: Hand, b: Hand) {
  const az = a.ts > 0 ? 0 : 1;
  const bz = b.ts > 0 ? 0 : 1;
  if (az !== bz) return az - bz;
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export function createFloor(host?: IsHost): HandFloor {
  let isHost: IsHost = typeof host === 'function' ? host : () => false;
  const hands = new Map<string, Hand>();
  const names = new Map<string, string>();
  let floor = '';

  const sorted = () => [...hands.values()].sort(order);
  const headOf = () => {
    const rows = sorted();
    return rows.length ? rows[0].id : '';
  };

  // queued puts one hand in the list. The guest that holds the floor is not in
  // it: that guest is speaking, not waiting for the host to answer it, and the
  // hand bit it still carries must not queue it again behind the hands it has
  // already passed.
  const queued = (key: string, ts) => {
    if (!key || key === floor || hands.has(key)) return;
    hands.set(key, { id: key, name: names.get(key) || '', ts: stampOf(ts) });
  };

  const lower = (id: string) => {
    const key = clean(id);
    hands.delete(key);
    if (floor && floor === key) floor = '';
  };

  // award makes one guest the holder and takes its hand down. It is the bare
  // state change: the check that only a host may decide lives in grant, and a
  // page that receives a grant somebody else's host decided applies it here.
  const award = (to: string) => {
    const key = clean(to);
    if (!key) return false;
    floor = key;
    hands.delete(key);
    return true;
  };

  return {
    setHost(fn) {
      isHost = typeof fn === 'function' ? fn : () => false;
    },
    // raise adds a hand, or updates the name of one that is already up. A raise
    // that repeats does not restamp: the place of a hand is decided when it went
    // up, and a page that sends its state frame again has not raised again.
    raise(id, name, ts) {
      const key = clean(id);
      if (!key) return;
      if (clean(name)) names.set(key, clean(name));
      const was = hands.get(key);
      if (was) was.name = names.get(key) || was.name;
      else queued(key, ts);
    },
    // sync replaces the whole list from the facts a page holds, which is how a
    // hand raised on another page reaches this queue. The list is derived and
    // never accumulated, so a repaint can not drift it and an arrival order can
    // not reorder it. A guest no longer in the facts has no hand, and a holder
    // gone from them frees the floor: the floor is given, never inherited.
    sync(rows) {
      const present = new Set<string>();
      hands.clear();
      for (const row of rows || []) {
        const key = clean(row && row.id);
        if (!key) continue;
        present.add(key);
        if (clean(row.name)) names.set(key, clean(row.name));
        queued(key, row.ts);
      }
      if (floor && !present.has(floor)) floor = '';
    },
    lower,
    // drop is a guest that left the room: the hand, the name and the floor it
    // may have held go with it, and nothing else moves.
    drop(id) {
      const key = clean(id);
      lower(key);
      names.delete(key);
    },
    // grant is the host's and only the host's. It answers the head of the queue,
    // because a host that could skip the queue would be deciding an order the
    // room already agreed on. One floor at a time, so a second grant replaces
    // the first.
    grant(by, to) {
      const who = clean(by);
      const target = clean(to);
      if (!who || !target || !isHost(who)) return false;
      if (floor === target) return true;
      if (headOf() !== target) return false;
      return award(target);
    },
    queue() {
      return sorted();
    },
    head() {
      return headOf();
    },
    holder() {
      return floor;
    },
    holderName() {
      return floor ? names.get(floor) || '' : '';
    },
    nameOf(id) {
      return names.get(clean(id)) || '';
    },
    // place is the 1 based position in the raised hand queue, or 0 while that
    // hand is down. A holder is out of the queue, so it reads 0: the panel names
    // it as the floor instead of as a place.
    place(id) {
      const key = clean(id);
      if (!key) return 0;
      const at = sorted().findIndex((row) => row.id === key);
      return at < 0 ? 0 : at + 1;
    },
    reset() {
      hands.clear();
      names.clear();
      floor = '';
    },
  };
}

// The page's one queue. host.ts tells it who a host is, so a page that never
// reaches that line gives nothing.
export const handFloor = createFloor();

// paintFloor is the thin render hook over the panel `paintHandQueue` draws: the
// head of the raised-hands panel names the floor holder, the panel shows while a
// floor is held even when the queue behind it is empty, and the row of a guest
// that still carries its hand bit is marked as answered. It writes two strings
// and one class and decides nothing.
export function paintFloor() {
  const holder = handFloor.holder();
  const head = document.querySelector('.hq-head');
  if (head) {
    head.textContent = holder ? 'floor: ' + (handFloor.holderName() || 'one guest') : 'hands up';
  }
  const panel = document.getElementById('hand-queue');
  if (panel && holder) panel.hidden = false;
  const list = document.getElementById('hand-queue-list');
  if (!list) return;
  const name = handFloor.holderName();
  for (const row of list.children) {
    const label = row.querySelector('.hq-name');
    const mine = !!(holder && name && label && String(label.textContent) === name);
    row.classList.toggle('hq-floor', mine);
  }
}
