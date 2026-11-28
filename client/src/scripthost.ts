/*
 The script host: the JS file a map names in its `script` property, run in a
 frame of its own origin with no access to this page's DOM, this page's keys or
 this page's sealed channel.

 The frame is sandboxed to `allow-scripts` alone, so its origin is opaque: it
 cannot read a cookie, a storage key, the room id, or anything else this page
 holds, and it cannot reach the DOM of the page that made it. Everything a script
 can do to the room crosses this file as a message, and every message is a small
 closed shape this file checks before it acts on it.

 A map with no script keeps a null host, and the page runs nothing.

 The channel runs both ways. A script talks to the room with `say` and `npc`;
 the room hands it the lines other guests say with `chat`. A script never hears
 the lines of its own page, because the feed is written where another guest's
 line lands in the room log and nowhere else: a script that answers every line
 it hears can not answer itself into a loop.
*/

// HOST_PAGE is the document the frame loads: a file of this origin that hands
// its WA to whatever `src` names and nothing else. It is a real file rather than
// a srcdoc or a blob because the page's own policy refuses both: a srcdoc is a
// TrustedHTML assignment, which the strict policy blocks, and a blob: frame is
// outside the frame-src list. A same-origin file is the shape the existing CSP
// already allows, so the policy is not widened for this.
const HOST_PAGE = '/script-host.html';

// A script may ask for a handful of things; nothing else is acted on. The list
// is closed on purpose: a message a script invents is dropped, never guessed at.
// The bounds a script's message is held to before it is read. A script is a
// file a map names and can be wrong, so every field is clamped here and the rest
// of the page never sees an unbounded string.
const SAY_MAX = 500;
const NPC_MAX = 8;
const NAME_MAX = 24;
// A chat line handed to a script is bounded before it goes near the frame,
// exactly as a line coming the other way is: the page's sizes are the frame's
// sizes, so a script can not be fed a string the room log would not draw.
const CHAT_NAME_MAX = 32;
const CHAT_TEXT_MAX = 500;
// CHAT_QUEUE_MAX is how many lines a script that has not answered yet may miss
// and still get. A frame that never answers keeps the tail of the conversation
// and nothing else, so a broken script cannot grow this page's memory.
const CHAT_QUEUE_MAX = 20;

export type ScriptHost = {
  // url is the script the map named, or an empty string for a map that named
  // none.
  url: string;
  // frame is the element to put on the page; null when the map has no script.
  frame: HTMLIFrameElement | null;
  // phase says what the host is doing: idle (no script), loading, ready (the
  // script said hello), or failed.
  phase(): string;
  // says is every line a script has asked the room to say, oldest first, with
  // the count capped so a runaway script cannot grow this page's memory.
  says(): string[];
  // first is the first line the script said, or an empty string. It is the
  // observable the browser suite reads.
  first(): string;
  // npcs is the avatars a script asked to be drawn, as it named them. The map
  // draws them; this file only carries the request.
  npcs(): { id: string; name: string; x: number; y: number }[];
  // chat hands the script one line another guest said. It is called by the room
  // log and never by the script, so the feed can not be turned into an echo. A
  // line that arrives before the frame says ready waits in a short queue and
  // goes out when it does; a frame that never answers keeps the tail and no more.
  chat(name: string, text: string): void;
  // close takes the frame out of the page and stops listening.
  close(): void;
};

// inert is the host of a map that names no script: every read answers nothing,
// so a caller needs no branch of its own.
function inert(reason: string): ScriptHost {
  return {
    url: '',
    frame: null,
    phase: () => reason,
    says: () => [],
    first: () => '',
    npcs: () => [],
    chat: () => {},
    close: () => {},
  };
}

// start builds the frame of one map's script and wires the one channel it has.
// onSay is called for every line the script asks the room to say, so the room
// log is written by the page and never by the frame.
export function startScript(url: string, onSay?: (text: string) => void): ScriptHost {
  if (!url) return inert('idle');
  if (typeof document === 'undefined') return inert('idle');

  let phase = 'loading';
  const said: string[] = [];
  const npcs: { id: string; name: string; x: number; y: number }[] = [];
  // The conversation as the frame has not taken it yet. A line that arrives
  // while the frame is still loading is held here for the moment it says hello;
  // past CHAT_QUEUE_MAX the oldest goes, because the frame that is not reading
  // is not a reason to keep a room's whole history on this page.
  const pending: { name: string; text: string }[] = [];
  // The frame is the script's whole world. allow-scripts alone keeps it on an
  // opaque origin: no same-origin access to this page, no storage, no forms.
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', 'the script of this map');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.position = 'absolute';
  frame.style.width = '0';
  frame.style.height = '0';
  frame.style.border = '0';
  frame.style.visibility = 'hidden';

  // The parent side of the one channel. Every message is read as data and
  // checked: a string field is sliced, a number is clamped, and a kind this file
  // does not name is dropped.
  const onMessage = (event: MessageEvent) => {
    // Only the frame this host made may speak, and only from its own window:
    // the origin of a sandboxed frame is opaque, so the source is the check.
    if (!frame.contentWindow || event.source !== frame.contentWindow) return;
    const data = event.data;
    if (!data || typeof data !== 'object') return;
    const kind = typeof data.k === 'string' ? data.k : '';
    if (kind === 'ready') {
      phase = 'ready';
      // The script has run its whole body, so its handlers exist: the lines that
      // arrived while it was loading are handed over now, oldest first.
      while (pending.length) {
        const one = pending.shift();
        if (one && frame.contentWindow) frame.contentWindow.postMessage(one, '*');
      }
      return;
    }
    if (kind === 'say') {
      const text = typeof data.text === 'string' ? data.text.slice(0, SAY_MAX).trim() : '';
      if (!text) return;
      said.push(text);
      // A script that keeps talking is bounded: the oldest line goes.
      if (said.length > 50) said.shift();
      if (onSay) onSay(text);
      return;
    }
    if (kind === 'npc') {
      if (npcs.length >= NPC_MAX) return;
      const x = Number(data.x);
      const y = Number(data.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const id = String(data.id || 'npc-' + npcs.length)
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, '-')
        .slice(0, NAME_MAX);
      if (!id) return;
      const name = String(data.name || id)
        .replace(/[\p{C}]/gu, '')
        .trim()
        .slice(0, NAME_MAX);
      npcs.push({ id, name: name || id, x: Math.round(x), y: Math.round(y) });
    }
  };
  window.addEventListener('message', onMessage);

  // A frame that never answers is a failed script, not a page that waits
  // forever: the phase is read by the status line.
  const timer = setTimeout(() => {
    if (phase === 'loading') phase = 'failed';
  }, 8000);

  // The frame loads the bridge document and is told which script to run. The
  // path is already resolved and bounded by the loader, so the query carries one
  // of this origin's own files and never a URL a map chose.
  frame.src = HOST_PAGE + '?src=' + encodeURIComponent(url);

  return {
    url,
    frame,
    phase: () => phase,
    says: () => said.slice(),
    first: () => said[0] || '',
    npcs: () => npcs.map((one) => ({ ...one })),
    chat(name: string, text: string) {
      const who = typeof name === 'string' ? name.slice(0, CHAT_NAME_MAX).trim() : '';
      const line = typeof text === 'string' ? text.slice(0, CHAT_TEXT_MAX) : '';
      if (!line.trim()) return;
      const msg = { k: 'chat', name: who, text: line };
      // A frame that has said hello holds the handlers; one that has not is
      // still loading, and the line waits with the others it missed.
      if (phase !== 'ready') {
        pending.push(msg);
        if (pending.length > CHAT_QUEUE_MAX) pending.shift();
        return;
      }
      if (!frame.contentWindow) return;
      frame.contentWindow.postMessage(msg, '*');
    },
    close() {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (frame.parentNode) frame.parentNode.removeChild(frame);
      pending.length = 0;
      phase = 'idle';
    },
  };
}
