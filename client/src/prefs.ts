/*
 What a browser keeps between loads: name, room, devices, volume,
 quality, camera look, and each room's own chat log.
*/

// ---------------------------------------------------------------- preferences
// Small strings under a rooms. prefix: name, room, devices, denoise, and
// each peer's volume under its key fingerprint. A storage that throws keeps nothing.
export function store(key, value) {
  if (!window.localStorage) return;
  try {
    localStorage.setItem('rooms.' + key, String(value));
  } catch {
    /* private mode */
  }
}

export function load(key) {
  if (!window.localStorage) return '';
  try {
    return localStorage.getItem('rooms.' + key) || '';
  } catch {
    return '';
  }
}

// has answers whether this browser ever stored a value under `key`, which is not
// the same question as what the value is: a stored `0` and a key that was never
// written both read as falsy through `load`, and a guest who picked the first
// sheet of a list is a guest who picked. The read is written this way because the
// avatar roll asks it: a sheet is rolled only for a browser that never chose.
export function has(key) {
  if (!window.localStorage) return false;
  try {
    return localStorage.getItem('rooms.' + key) !== null;
  } catch {
    return false;
  }
}

// drop removes one stored value. It is the write that makes a clear a clear: a
// value that is only forgotten in the page comes back on the next load.
export function drop(key) {
  if (!window.localStorage) return;
  try {
    localStorage.removeItem('rooms.' + key);
  } catch {
    /* private mode, or a storage that has gone away */
  }
}

// keys lists the stored keys that start with `prefix`, without the rooms. prefix
// and without the query, so a caller that keeps one entry per room can count and
// bound them. A storage that throws is an empty list.
export function keys(prefix) {
  if (!window.localStorage) return [];
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i) || '';
      if (key.startsWith('rooms.' + prefix)) out.push(key.slice('rooms.'.length));
    }
  } catch {
    return [];
  }
  return out;
}
