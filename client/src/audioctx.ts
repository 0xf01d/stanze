/*
 The one way this page builds an AudioContext.
*/

// newAudioCtx opens one audio context. Older Safari exposes only the prefixed
// constructor, which the DOM lib omits, so the page asks for both names once.
export function newAudioCtx(opts?: AudioContextOptions): AudioContext | null {
  const Ctx = window.AudioContext || (window as any).webkitAudioContext;
  if (!Ctx) return null;
  try {
    return new Ctx(opts);
  } catch {
    return null;
  }
}
