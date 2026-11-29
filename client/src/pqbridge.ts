/*
 The bridge to the WebAssembly half: the build query, the module handle, the
 base64 the JSON protocol speaks, and the call wrapper that turns a broken
 bridge into null. This is transport, not cryptography. A module that only
 needs to encode bytes must not import the sealed channel to do it.
*/

// The join carries no name, the chat avoids the server message, and every
// encoded media frame goes through an AES-GCM transform in a worker. The keys
// come from the WebAssembly build of X25519 + ML-KEM-768 (pq.wasm) through the
// JSON bridge in wasm_exec.js, so the relay only ever sees opaque blobs.
// The wasm and its shim must be the build this page is: app.js carries the build
// query, so both fetches inherit it and a cached old pair can never meet a newer
// page, which would fail every handshake without a word.
export const BUILD_Q =
  '?' + (((document.currentScript as HTMLScriptElement) || { src: '' }).src.split('?')[1] || 'v=1');

export const sealUtf8 = new TextEncoder();

/** @returns {any} */

export function win() {
  return window as any;
}

/** @returns {any} */

export function pqModule() {
  return win().stanzePQ;
}

export function b64e(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if ('toBase64' in view) return (view as any).toBase64();
  let raw = '';
  for (let i = 0; i < view.length; i += 0x8000)
    raw += String.fromCharCode.apply(null, Array.from(view.subarray(i, i + 0x8000)));
  return btoa(raw);
}

export function b64d(s) {
  const raw = atob(s);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function encOpaque(obj) {
  return b64e(sealUtf8.encode(JSON.stringify(obj)));
}

export function decOpaque(s) {
  return JSON.parse(new TextDecoder().decode(b64d(s)));
}

// pqCall parses one JSON answer of the module and turns any fault into null, so
// a broken bridge can never throw through an event handler.
/** @param {(json: string) => string} fn @param {any} input @returns {any} */

export function pqCall(fn, input) {
  try {
    return JSON.parse(fn(JSON.stringify(input)));
  } catch {
    return null;
  }
}
