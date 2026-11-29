/*
 File offers and the data channel that carries the bytes.
*/

import { $ } from '../state/dom.js';
import { counters } from '../state/metrics.js';
import { state } from '../state/state.js';

// The state only this module owns: `state` is the page's, and these
// are not shared with any other module.
export const own = {
  files: new Map(), // transfer id -> offer this guest sent
  filesIn: new Map(), // peer id and transfer id -> offer this guest received
  fileLinks: new Set<string>(), // blob urls handed to the guest, revoked on leave
};
import { clamp, say } from '../state/util.js';
import { CHAT_MAX, addChatLine, chatEmpty, chatTime } from '../ui/chat.js';
import {
  b64d,
  b64e,
  fileAAD,
  forEachReachable,
  peerName,
  pqCall,
  pqModule,
} from '../state/sealed.js';
import { canary } from '../p2p/audit.js';
import { sealedSend } from '../state/sealed.js';
import { hearsOnly, isRouted } from './presence.js';
import { posOnMessage } from '../state/positions.js';
import { worldOnPos } from './roomworld.js';

// ------------------------------------------------------------ chat files
//
// An offer is a chat line: name, size and type go as a sealed `app` frame on the
// chat key, so the server never reads them. Bytes use one ordered data channel
// per pair, one sealed frame per chunk, and a Blob behind a link, never disk.
export const FILE_LABEL = 'files';

// 16 KiB of plaintext seals to about 22 KiB with the 16 byte tag and base64.
// Every stack must accept 64 KiB in one SCTP message, so a chunk stays under it.
const FILE_CHUNK = 16 * 1024;

// The sender pauses when the channel holds this much and resumes on the low mark,
// so a large file never fills the send buffer of the call.
const FILE_BUFFER = 256 * 1024;

const FILE_LOW = 64 * 1024;

const FILE_OPEN_WAIT = 15000;

// FILE_MAX is the largest file one offer may name, and it is the one number this
// path had that a peer could choose. The offer used to be bounded in its name, its
// type and its id and not in its size: a proved guest sealed `z: 40 GB` and this
// page held the record, drew the row, and on accept booked whatever its disk path
// allowed — which on Firefox and Safari, with no `showSaveFilePicker`, is the
// whole declared size in `rec.chunks`. The size was the only field of an offer
// that could grow the page's memory after a click.
//
// The number is a hundred MiB: a picture, a document, a chat-sized video, whole
// and sealed, and nothing that a chat is not. It sits two orders above PIC_MAX, so
// no preview an honest page takes without a click can come near it, and two orders
// below what a disk-to-disk transfer would want, which is not what this is: the
// bytes go one sealed frame at a time over the same data channel as the call, and
// they are held in this tab when there is no file picker.
//
// It is applied on both sides of the boundary and it is exported for the sender
// that names it in its own message. A receiver that trusts the sender's number is
// the receiver the issue is about: `fileOnOffer` asks this before a record exists,
// so an oversize offer costs one frame and not one row.
export const FILE_MAX = 100 * 1024 * 1024; // bytes one offer may name

// A transfer in one of these states has ended, so a peer that leaves can not
// change it again.
const FILE_DONE = new Set(['done', 'refused', 'cancelled', 'gone']);

// ------------------------------------------------------- inline preview
//
// The type and the bytes of an offer both come from another page, so a drawn
// picture is bounded three ways: the declared type on a short allowlist, a byte
// cap, and the frame size read out of the header here, before any decoder runs.
// A header that names a 60000 by 60000 frame is refused while the page holds a
// few hundred bytes, not after it has allocated the pixels.
const PIC_MAX = 8 << 20; // bytes one preview may carry
const PIC_SIDE = 8192; // pixels on one side
const PIC_PIXELS = 32 << 20; // pixels of the whole frame

// Rasters only. No SVG, which is a document that may carry script and remote
// references, and no container that an outside viewer opens. A video plays in
// the page's own player, with controls, and never starts on its own.
const PIC_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const VID_TYPES = ['video/mp4', 'video/webm'];

const u16 = (b, i) => b[i] | (b[i + 1] << 8);
const u32 = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const word = (b, i) => String.fromCharCode(b[i] || 0, b[i + 1] || 0, b[i + 2] || 0, b[i + 3] || 0);

// jpegSize walks the marker segments to the first frame header, which is where
// the height and the width sit. The walk is bounded by the head it was given, so
// a file of segments that never names a frame is simply not a picture.
function jpegSize(b) {
  for (let p = 2; p + 9 < b.length;) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    const len = (b[p + 2] << 8) | b[p + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc)
      return { w: (b[p + 7] << 8) | b[p + 8], h: (b[p + 5] << 8) | b[p + 6] };
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) p += 2;
    else if (m === 0xd9 || m === 0xda || len < 2) return null;
    else p += 2 + len;
  }
  return null;
}

// picSize says which of the four pictures a head of bytes is and how big the
// frame it names is. The type comes from the signature, never from the sender.
function picSize(b) {
  if (b.length > 25 && u32(b, 0) === 0x89504e47 && u32(b, 4) === 0x0d0a1a0a)
    return { t: 'image/png', w: u32(b, 16), h: u32(b, 20) };
  if (b.length > 9 && word(b, 0).slice(0, 3) === 'GIF')
    return { t: 'image/gif', w: u16(b, 6), h: u16(b, 8) };
  if (b.length > 11 && b[0] === 0xff && b[1] === 0xd8) {
    const s = jpegSize(b);
    return s && { t: 'image/jpeg', ...s };
  }
  if (b.length > 29 && word(b, 0) === 'RIFF' && word(b, 8) === 'WEBP') {
    const c = word(b, 12);
    // Extended, lossy and lossless keep the canvas size in three places.
    if (c === 'VP8X')
      return {
        t: 'image/webp',
        w: 1 + u16(b, 24) + (b[26] << 16),
        h: 1 + u16(b, 27) + (b[29] << 16),
      };
    if (c === 'VP8 ' && b[23] === 0x9d && u16(b, 24) === 0x012a)
      return { t: 'image/webp', w: u16(b, 26) & 0x3fff, h: u16(b, 28) & 0x3fff };
    if (c === 'VP8L' && b[20] === 0x2f) {
      const v = u32(b, 21);
      return { t: 'image/webp', w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}

// vidOk is the signature of the two containers the page can play.
function vidOk(m, b) {
  if (m === 'video/mp4') return b.length > 8 && word(b, 4) === 'ftyp';
  return b.length > 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3;
}

// picHead joins the first few KiB of a transfer, which is all a frame header
// needs and all the page ever reads before the blob exists.
function picHead(chunks) {
  const out = new Uint8Array(4096);
  let at = 0;
  for (const c of chunks) {
    if (at >= out.length) break;
    const n = Math.min(c.length, out.length - at);
    out.set(c.subarray(0, n), at);
    at += n;
  }
  return out.subarray(0, at);
}

function fileMime(type) {
  return String(type || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
}

// fileAuto is the rule at the offer: a small picture on the allowlist is taken
// without a click. Everything else keeps accept and refuse.
const fileAuto = (type, size) => PIC_TYPES.includes(fileMime(type)) && size > 0 && size <= PIC_MAX;

// A click used to be the rate limit: nothing downloaded unless a guest asked for
// it. Taking pictures without one opens that up, so the page keeps its own cap:
// at most PREVIEW_MAX previews are carried at once, across every pair, and a
// chat that already holds PREVIEW_BUSY rows that have not finished is draining as
// fast as it can. Both numbers are small on purpose: a chat is not a gallery, and
// each carried preview may be PIC_MAX bytes in memory.
const PREVIEW_MAX = 4;
const PREVIEW_BUSY = 24;

// previewBusy counts the offers this page is carrying right now, across every
// pair: a page of five guests must not get five times the allowance.
function previewBusy() {
  let n = 0;
  for (const rec of own.filesIn.values()) if (rec.auto && !FILE_DONE.has(rec.status)) n++;
  return n;
}

// seeAuto accepts one offer without a click only while there is room. Over the
// cap the row keeps its accept and refuse buttons, so the guest decides, and a
// page that floods the chat gets no free bytes at all.
function seeAuto(rec) {
  if (!fileAuto(rec.type, rec.size)) return false;
  if (own.filesIn.size > PREVIEW_BUSY) return false;
  return previewBusy() < PREVIEW_MAX;
}

// fileDrawn decides what finished bytes may become: a kind, and the type to keep
// on the blob. An empty kind is the save row every file got before.
function fileDrawn(type, size, chunks) {
  const m = fileMime(type);
  if (!(size > 0 && size <= PIC_MAX)) return { kind: '', m };
  const head = picHead(chunks);
  if (PIC_TYPES.includes(m)) {
    const f = picSize(head);
    if (!f || f.t !== m || f.w * f.h > PIC_PIXELS) return { kind: '', m };
    if (!f.w || !f.h || f.w > PIC_SIDE || f.h > PIC_SIDE) return { kind: '', m };
    return { kind: 'image', m };
  }
  if (VID_TYPES.includes(m) && vidOk(m, head)) return { kind: 'video', m };
  return { kind: '', m };
}

// filePreview draws the sealed bytes in the slot the row already has. The source
// is the blob URL of this transfer and nothing else: no data: URL, no remote
// fetch, no markup. A decoder that refuses the file clears the slot and leaves
// the save row, so a broken picture never costs the guest the file.
function filePreview(rec) {
  const box = rec.el && rec.el.preview;
  if (!box) return;
  const leaf =
    rec.kind === 'image'
      ? Object.assign(document.createElement('img'), { alt: rec.name, decoding: 'async' })
      : Object.assign(document.createElement('video'), { controls: true, preload: 'metadata' });
  leaf.className = 'file-' + rec.kind;
  leaf.addEventListener('error', () => {
    box.replaceChildren();
    box.hidden = true;
    rec.kind = '';
    if (rec.el) rec.el.status.textContent = fileInDone(rec);
  });
  leaf.src = rec.url;
  box.replaceChildren(leaf);
  box.hidden = false;
}

// A file name is shown in the chat only, but it comes from another page, so it is
// cleaned like a sealed guest name.
function cleanFileName(raw) {
  return String(raw || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .trim()
    .slice(0, 64);
}

function fileID() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

function fileBytes(n) {
  if (!n) return '0 B';
  if (n < 1024) return n + ' B';
  const units = ['kB', 'MB', 'GB'];
  let value = n / 1024;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + ' ' + units[i];
}

// fileRateText is the speed shown beside a transfer, in 1024 based kB/s, whole
// above ten so the line keeps its width.
function fileRateText(kbs) {
  if (!kbs || !isFinite(kbs) || kbs <= 0) return '';
  return (kbs >= 10 ? Math.round(kbs) : kbs.toFixed(1)) + ' kB/s';
}

// fileMarkRate keeps a 500 ms window per transfer, so the number is the rate now
// and not the average. The first chunk shows the average so far.
function fileMarkRate(o, bytes, now) {
  if (!o.rateT) {
    o.rateT = now;
    o.rateB = bytes;
    const secs = (now - (o.rateAt || now)) / 1000;
    o.rate = secs > 0.05 ? bytes / 1024 / secs : 0;
    return;
  }
  const dt = now - o.rateT;
  if (dt < 500) return;
  o.rate = (bytes - o.rateB) / 1024 / (dt / 1000);
  o.rateT = now;
  o.rateB = bytes;
}

// fileAverageRate is the one number kept after the end: the whole file over the
// whole time it took.
function fileAverageRate(bytes, start, now) {
  if (!start || !bytes) return '';
  const secs = (now - start) / 1000;
  if (secs < 0.2) return '';
  return fileRateText(bytes / 1024 / secs);
}

function fileButton(label, fn) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', () => {
    button.disabled = true;
    fn(button);
  });
  return button;
}

// addFileRow draws one offer in the room log with the time and speaker spans of a
// chat line. The bar is a span, not a native meter, so the row styles it.
function addFileRow(who, name, size) {
  const log = $('chat-log');
  if (!log) return null;
  const li = document.createElement('li');
  li.className = 'chat-file';
  const when = document.createElement('span');
  when.className = 'when';
  when.textContent = chatTime();
  const speaker = document.createElement('span');
  speaker.className = 'who';
  speaker.textContent = (who || 'guest') + ':';
  const head = document.createElement('span');
  head.className = 'file-head';
  const label = document.createElement('span');
  label.className = 'file-name';
  label.textContent = name;
  label.title = name;
  const labelSize = document.createElement('span');
  labelSize.className = 'file-size';
  labelSize.textContent = fileBytes(size);
  head.append(label, labelSize);
  const bar = document.createElement('span');
  bar.className = 'file-bar';
  bar.hidden = true;
  const fill = document.createElement('span');
  fill.className = 'file-fill';
  bar.appendChild(fill);
  const status = document.createElement('span');
  status.className = 'file-status';
  const acts = document.createElement('span');
  acts.className = 'file-acts';
  // The preview slot sits between the head and the bar: empty until a picture
  // or a video is drawn there, so a row of any other kind is unchanged.
  const preview = document.createElement('span');
  preview.className = 'file-preview';
  preview.hidden = true;
  li.append(when, speaker, head, preview, bar, status, acts);
  log.appendChild(li);
  while (log.children.length > CHAT_MAX) log.removeChild(log.firstChild);
  log.scrollTop = log.scrollHeight;
  chatEmpty(log);
  return { li, bar, fill, status, acts, preview };
}

function fileSetBar(el, show, frac) {
  if (!el) return;
  el.bar.hidden = !show;
  el.fill.style.width = clamp(Math.round(frac * 100), 0, 100) + '%';
}

// inConversation is the pair rule a file offer shares with a camera frame: the
// pair is in this page's conversation (`isRouted`) and it is not the podium's
// listening pair (`hearsOnly`), which receives and gives nothing back. It is the
// same two calls `attach` makes in `devices.ts` and it is deliberately asked at
// the offer, on the pair as the judge left it, with no second copy of the answer
// kept here.
//
// It is asked on both sides of the boundary. A sender that is modified simply
// does not run `fileOffer`, so the arm is worth nothing on the page that is
// being written to: the receiving page is the one that has to ask, and it asks
// this page's own judge, not a number the sender put in the frame. The rule is
// symmetric because a file is a thing given back: an offer arrives from somebody
// this page is talking to or it does not arrive at all.
function inConversation(peerId) {
  return isRouted(peerId) && !hearsOnly(peerId);
}

// fileOffer announces one file to every pair this page is in a conversation with;
// each peer keeps its own state, so one refusal never stops another transfer.
//
// The pair rule is `attach`'s, asked here rather than copied: a file is a picture
// or a document from somebody this page is talking to, which is the same rule as a
// camera frame, and the bytes travel over the data channel, so the sender gate in
// `devices.ts` does not see them at all. `isRouted` is the conversation and
// `hearsOnly` is the podium's listening pair, which gives this page a speaker's
// voice and gets nothing back — an offer is a thing given back. The judge is asked
// on every offer and nothing is cached: a pair that walked out of earshot a tick
// ago must not be handed an offer because a copy of the answer went stale.
export function fileOffer(file) {
  if (!file || !state.self || state.leaving || state.waiting) return;
  const size = Number(file.size);
  if (!Number.isSafeInteger(size) || size < 0) {
    say('that file cannot be read');
    return;
  }
  // The ceiling is asked here, before the id, the row or the offer exists, so an
  // honest page never arms the pump for a file it would have to cancel.
  if (size > FILE_MAX) {
    say('that file is over the ' + fileBytes(FILE_MAX) + ' limit for a chat file');
    return;
  }
  const name = cleanFileName(file.name) || 'file';
  const type = String(file.type || '').slice(0, 64);
  const x = fileID();
  const out = { x, file, name, size, type, peers: new Map(), cancelled: false, el: null };
  forEachReachable(state.peers, (peer) => {
    if (!inConversation(peer.id)) return;
    out.peers.set(peer.id, { peer, status: 'offered', sent: 0, dead: false, wake: null });
    sealedSend(peer, { k: 'file', a: 'offer', x, n: name, z: size, m: type });
  });
  if (!out.peers.size) {
    addChatLine(state.name, 'no sealed peer for ' + name, Date.now());
    return;
  }
  canary(name);
  counters.fileOffers++;
  own.files.set(x, out);
  out.el = addFileRow(state.name, name, size);
  if (out.el) out.el.acts.append(fileButton('cancel', () => fileCancelOut(out)));
  filePaintOut(out);
}

// fileOnMessage handles the sealed metadata of one offer; bytes only use the data
// channel.
export function fileOnMessage(peer, msg) {
  switch (msg.a) {
    case 'offer':
      fileOnOffer(peer, msg);
      break;
    case 'accept':
      fileOnAccept(peer, msg);
      break;
    case 'refuse':
      fileOnRefuse(peer, msg);
      break;
    case 'cancel':
      fileOnCancel(peer, msg);
      break;
    case 'done':
      fileOnDone(peer, msg);
      break;
    default:
      break;
  }
}

// A held offer is the cheapest thing a peer can leave on this page: one sealed
// frame, one record in `filesIn`, one row in the chat log. Every field of the
// offer is bounded above; the count was not. A fresh `x` on every frame means
// the dedupe below never fires, and nothing ever cancels an offer that is not
// accepted (`fileArmIn` is armed on accept), so a peer in a loop grew the map
// and the log for as long as it cared to keep sending.
//
// These are the bounds that were missing, and they are the two the rest of the
// tree uses: FILE_IN_PEER offers one peer may leave held, FILE_IN_MAX over the
// whole page, because a room of guests must not get five times the allowance and
// one peer must not take the whole of it. The numbers are small on purpose: a
// guest sends a picture and maybe another, not a folder, and each held record is
// a row somebody is meant to read.
//
// Over a cap the *new* offer is refused and the oldest are kept. Dropping the
// oldest is the cheaper rule and the worse one: a flood would then evict the
// offers a guest is reading and may be about to accept, so the attacker would
// take the slots and the rows both, and an honest offer already on screen would
// disappear under a stranger's traffic. A refusal keeps what the guest can see
// stable, costs an honest sender nothing it can not send again once the guest
// has answered one, and is checked before any record or row exists - which is
// the whole point, since the row is half of what the flood was growing.
const FILE_IN_PEER = 4;
const FILE_IN_MAX = 12;

// Offers this page refused for want of room. A refusal is silent, like every
// other bound on this channel, and it adds no row: the count is the only trace
// it leaves, so a flood of offers can not become a flood of lines. Nothing on
// the page reads it yet - the stats panel would need a field beside
// `counters.fileRefused` - so the harness is the reader that keeps it honest.
let fileInRefused = 0;

// fileInRefusedCount answers how many offers this page has refused for want of
// room, over the life of the page.
export function fileInRefusedCount() {
  return fileInRefused;
}

// Offers this page refused because the pair was not in its conversation (#217).
// Separate from the count above on purpose: "no room" is an honest sender hitting
// a full page, "no pair" is a page not talking to whoever wrote the frame, and a
// reader that wants to know whether strangers are reaching this page asks this
// one. Silent, like every other bound on this channel, and a number and nothing
// else: a line per refused frame is the flood it is refusing.
let fileRuleRefused = 0;

// fileRuleRefusedCount answers how many offers this page has refused because the
// pair was out of earshot, over the life of the page.
export function fileRuleRefusedCount() {
  return fileRuleRefused;
}

// fileInRoom answers whether one more offer from `peerId` may be held: that
// peer's share and the page's total, counted over the records the map holds.
// Every record that ends is deleted from `filesIn` (fileFinishIn), so the map is
// exactly the set still waiting on the guest and there is no second counter to
// drift out of step with it.
function fileInRoom(peerId) {
  let mine = 0;
  let all = 0;
  for (const rec of own.filesIn.values()) {
    all += 1;
    if (rec.peerId === peerId) mine += 1;
  }
  return mine < FILE_IN_PEER && all < FILE_IN_MAX;
}

function fileOnOffer(peer, msg) {
  const x = String(msg.x || '').slice(0, 32);
  const name = cleanFileName(msg.n);
  const size = Number(msg.z);
  const type = String(msg.m || '').slice(0, 64);
  // The pair rule, asked here as well as at the sender (#217). `fileOffer` is the
  // sender's arm and a modified client does not run it, so the page that carries
  // the row, the record and the auto-accept has to ask its own judge: this page's
  // `isRouted`/`hearsOnly` for the pair the frame arrived on, never a number the
  // sender wrote. It is asked before the dedupe, before the cap and before any
  // state exists, so an offer from a pair this page is not in a conversation with
  // costs one comparison and no row.
  // The refusal is silent and it sends nothing back. The existing word would be
  // `refuse`, but a frame per refused frame turns this page into the attacker's
  // echo: one small offer in, one sealed frame out, for as long as it cares to
  // send. An honest sender never gets here — its own `fileOffer` asked the same
  // rule — and a pair that walked out of earshot between the two judges is not
  // owed an answer that a stranger can bill to it either. The count below is the
  // only trace, and the harness is its reader.
  if (!inConversation(peer.id)) {
    fileRuleRefused += 1;
    return;
  }
  // FILE_MAX is asked beside the safe-integer test and not on accept: the record,
  // the row and the armed timers are what an offer costs, so an oversize one is
  // refused while this page holds a frame and no state at all. The sender was
  // asked the same number (`fileOffer`), and that is the point of asking twice —
  // a modified client sends the frame anyway.
  if (!x || !name || !Number.isSafeInteger(size) || size < 0 || size > FILE_MAX) return;
  const key = peer.id + '|' + x;
  if (own.filesIn.has(key)) return;
  if (!fileInRoom(peer.id)) {
    fileInRefused += 1;
    return;
  }
  const rec = {
    key,
    x,
    peerId: peer.id,
    name,
    size,
    type,
    status: 'offered',
    chunks: [],
    got: 0,
    expect: 0,
    el: null,
    url: '',
    auto: false, // taken without a click, because the offer is a small picture
    kind: '', // 'image' or 'video' once the bytes proved one
    rateT: 0,
    rateB: 0,
    rate: 0,
    rateAt: 0,
  };
  own.filesIn.set(key, rec);
  canary(name);
  rec.el = addFileRow(peerName(peer), name, size);
  // A small picture on the allowlist comes without a click: the guest asked for
  // a chat, not for a download manager. Everything else keeps accept and refuse.
  if (rec.el && seeAuto(rec)) {
    rec.auto = true;
    fileAcceptAuto(rec);
  } else if (rec.el) {
    rec.el.acts.append(
      fileButton('accept', (button) => fileAccept(rec, button)),
      fileButton('refuse', () => fileRefuse(rec)),
    );
  }
  filePaintIn(rec);
}

// fileAcceptAuto takes an offer nobody clicked. It never asks for a file on
// disk: a preview lives in the Blob, and a picker that a guest did not ask for
// would be a dialog out of nothing.
function fileAcceptAuto(rec) {
  const peer = state.peers.get(rec.peerId);
  if (!peer || !peer.keys) {
    fileFinishIn(rec, 'gone');
    return;
  }
  fileAcceptGo(rec, peer, false);
}

// A big file should not sit in the tab twice: with the File System Access API each
// chunk is written to the file picked at the accept click, else bytes stay in
// memory behind a save link.
function fileDiskWanted() {
  const pick = (window as any).showSaveFilePicker;
  return typeof pick === 'function' && !(window as any).e2eNoPicker;
}

// fileDiskOpen asks for the place on disk: true when a writer is ready, false when
// the bytes must stay in memory, null when the guest closed the picker.
async function fileDiskOpen(rec) {
  if (!fileDiskWanted()) return false;
  let handle;
  try {
    handle = await (window as any).showSaveFilePicker({ suggestedName: rec.name });
  } catch (err) {
    if (err && (err as Error).name === 'AbortError') return null;
    return false;
  }
  try {
    rec.writer = await handle.createWritable();
    rec.disk = true;
    return true;
  } catch {
    return false;
  }
}

// fileDiskWrite queues one chunk on the writable, so a slow disk presses on the
// queue and not on the page. A failed write cancels the transfer and the file.
function fileDiskWrite(rec, bytes) {
  const writer = rec.writer;
  if (!writer) return;
  rec.writes = (rec.writes || Promise.resolve())
    .then(() => writer.write(bytes))
    .catch(() => {
      fileDiskAbort(rec);
      const peer = state.peers.get(rec.peerId);
      if (peer && peer.keys) sealedSend(peer, { k: 'file', a: 'cancel', x: rec.x });
      fileFinishIn(rec, 'cancelled');
    });
}

// fileDiskAbort drops a partial file after a cancel, behind the writes that are
// already queued, so the abort can not land in the middle of one.
function fileDiskAbort(rec) {
  const writer = rec.writer;
  rec.writer = null;
  rec.chunks = [];
  if (!writer) return;
  const pending = rec.writes || Promise.resolve();
  rec.writes = pending.then(() => writer.abort()).catch(() => {});
}

async function fileAccept(rec, button) {
  const peer = state.peers.get(rec.peerId);
  if (!peer || !peer.keys) {
    fileFinishIn(rec, 'gone');
    return;
  }
  // The picker must run inside the accepting click, or the browser refuses it. A
  // closed picker sends no accept and the offer stays for a second click.
  const ok = await fileDiskOpen(rec);
  if (ok === null) {
    if (button) button.disabled = false;
    return;
  }
  fileAcceptGo(rec, peer, ok);
}

function fileAcceptGo(rec, peer, disk) {
  if (disk === null || !state.peers.has(peer.id) || !peer.keys) return;
  rec.status = 'receiving';
  rec.got = 0;
  rec.expect = 0;
  rec.chunks = [];
  rec.rateT = 0;
  rec.rateB = 0;
  rec.rate = 0;
  rec.rateAt = performance.now();
  fileArmIn(rec);
  if (rec.el) {
    rec.el.acts.replaceChildren(fileButton('cancel', () => fileCancelIn(rec)));
  }
  sealedSend(peer, { k: 'file', a: 'accept', x: rec.x });
  filePaintIn(rec);
}

function fileRefuse(rec) {
  const peer = state.peers.get(rec.peerId);
  if (peer && peer.keys) sealedSend(peer, { k: 'file', a: 'refuse', x: rec.x });
  fileFinishIn(rec, 'refused');
}

function fileCancelIn(rec) {
  const peer = state.peers.get(rec.peerId);
  if (peer && peer.keys) sealedSend(peer, { k: 'file', a: 'cancel', x: rec.x });
  counters.fileCancelled++;
  fileFinishIn(rec, 'cancelled');
}

function fileCancelOut(out, why = '') {
  if (!out || out.cancelled) return;
  out.cancelled = true;
  counters.fileCancelled++;
  for (const st of out.peers.values()) {
    // A cancelled pair keeps its word; only a live one is stopped here.
    if (st.status === 'done' || st.status === 'refused' || st.status === 'gone') continue;
    st.status = 'cancelled';
    fileStop(st);
    if (st.peer.keys) sealedSend(st.peer, { k: 'file', a: 'cancel', x: out.x, y: why || '' });
  }
  // The File is not needed any more, so the page can free it.
  out.file = null;
  filePaintOut(out);
  fileSettle(out);
}

function fileCancelPeer(out, st, why) {
  if (FILE_DONE.has(st.status)) return;
  st.status = 'cancelled';
  fileStop(st);
  if (st.peer.keys) sealedSend(st.peer, { k: 'file', a: 'cancel', x: out.x, y: why || '' });
  filePaintOut(out);
  fileSettle(out);
}

function fileOnAccept(peer, msg) {
  const out = own.files.get(String(msg.x || ''));
  if (!out || out.cancelled) {
    if (peer.keys) sealedSend(peer, { k: 'file', a: 'cancel', x: String(msg.x || '') });
    return;
  }
  const st = out.peers.get(peer.id);
  if (!st || st.status !== 'offered') return;
  st.status = 'sending';
  st.rateAt = performance.now();
  filePaintOut(out);
  filePump(out, st).catch(() => fileCancelPeer(out, st, 'the transfer failed'));
}

function fileOnRefuse(peer, msg) {
  const out = own.files.get(String(msg.x || ''));
  if (!out || out.cancelled) return;
  const st = out.peers.get(peer.id);
  if (!st || st.status === 'refused') return;
  st.status = 'refused';
  fileStop(st);
  counters.fileRefused++;
  filePaintOut(out);
  fileSettle(out);
}

function fileOnCancel(peer, msg) {
  const x = String(msg.x || '');
  // A cancel from a receiver ends that one outgoing transfer; the other accepted
  // peers keep their own bytes. A cancel from the sender ends the incoming one.
  const out = own.files.get(x);
  if (out) {
    const st = out.peers.get(peer.id);
    if (st && !FILE_DONE.has(st.status)) {
      st.status = 'cancelled';
      fileStop(st);
      counters.fileCancelled++;
      filePaintOut(out);
      fileSettle(out);
    }
    return;
  }
  // An incoming transfer that already ended keeps its status: the bytes are
  // dropped and the row already says how.
  const rec = own.filesIn.get(peer.id + '|' + x);
  if (!rec || FILE_DONE.has(rec.status)) return;
  rec.status = 'cancelled';
  fileFinishIn(rec, 'cancelled');
}

function fileOnDone(peer, msg) {
  const rec = own.filesIn.get(peer.id + '|' + String(msg.x || ''));
  if (!rec || rec.status !== 'receiving') return;
  // Metadata comes over the WebSocket and bytes over the data channel, so the last
  // chunk can arrive after this frame; the byte count decides the end.
  if (rec.got !== rec.size) return;
  fileFinishIn(rec, 'done');
}

// fileOnFrame routes one message of the ordered channel of a pair. A frame
// with no kind is a file chunk, which is what the channel carried before any
// other use, so an older page still works. A position frame is opened sealed
// and never touches the file bookkeeping, and a position frame is not a
// chunk: one dropped chunk can be re-read, one dropped position is one tick.
function fileOnFrame(peer, raw) {
  if (typeof raw !== 'string') return;
  let frame;
  try {
    frame = JSON.parse(raw);
  } catch {
    return;
  }
  if (!frame || typeof frame !== 'object') return;
  if (frame.t !== undefined) {
    if (frame.t === 'pos' && posOnMessage(peer, frame)) worldOnPos(peer);
    return;
  }
  fileOnChunk(peer, frame);
}

function fileOnChunk(peer, frame) {
  if (!frame || typeof frame.b !== 'string') return;
  const rec = own.filesIn.get(peer.id + '|' + String(frame.x || ''));
  if (!rec || rec.status !== 'receiving' || !peer.keys) return;
  const q = Number(frame.q);
  // The channel is ordered, so only the next number can be current: a repeat, a
  // gap or a chunk of another transfer is dropped before it is opened.
  if (!Number.isSafeInteger(q) || q !== rec.expect) {
    counters.replayDrops++;
    return;
  }
  const out = pqCall((json) => pqModule().open(json), {
    key: b64e(peer.keys.recvChat),
    aad: b64e(
      fileAAD(peer.id, peer.id, rec.x, q, state.idKey && state.idKey.pub, peer.pub && peer.pub.id),
    ),
    b: frame.b,
  });
  if (!out || out.error) {
    counters.replayDrops++;
    return;
  }
  const bytes = b64d(out.pt);
  if (rec.got + bytes.length > rec.size) {
    sealedSend(peer, { k: 'file', a: 'cancel', x: rec.x });
    fileFinishIn(rec, 'cancelled');
    return;
  }
  if (rec.writer) fileDiskWrite(rec, bytes);
  else rec.chunks.push(bytes);
  rec.got += bytes.length;
  rec.expect = q + 1;
  counters.fileChunksRecv++;
  fileMarkRate(rec, rec.got, performance.now());
  filePaintIn(rec);
  fileArmIn(rec);
  if (rec.got === rec.size) fileFinishIn(rec, 'done');
}

// fileArmIn ends a transfer that stops halfway. Every chunk resets it, so a slow
// link is fine and a silent peer is not waited on forever.
function fileArmIn(rec) {
  if (rec.timer) clearTimeout(rec.timer);
  rec.timer = setTimeout(() => {
    rec.timer = 0;
    if (rec.status !== 'receiving') return;
    const peer = state.peers.get(rec.peerId);
    if (peer && peer.keys) sealedSend(peer, { k: 'file', a: 'cancel', x: rec.x });
    fileFinishIn(rec, 'cancelled');
  }, 20000);
}

// filePump sends one accepted offer to one peer: read a slice, seal it with the
// chat key of the pair, wait when the channel is full. A cancel, a closed channel
// or a missing peer ends the loop at the next step.
async function filePump(out, st) {
  const peer = st.peer;
  const dc = await fileWaitOpen(peer, st);
  if (!dc || st.dead || out.cancelled || !out.file) return;
  const total = Math.ceil(out.size / FILE_CHUNK);
  for (let q = 0; q < total; q++) {
    if (st.dead || out.cancelled || !out.file) return;
    if (!state.peers.has(peer.id) || !peer.keys) {
      fileStop(st);
      return;
    }
    let buf;
    try {
      buf = new Uint8Array(
        await out.file.slice(q * FILE_CHUNK, (q + 1) * FILE_CHUNK).arrayBuffer(),
      );
    } catch {
      fileCancelPeer(out, st, 'the file could not be read');
      return;
    }
    if (st.dead || out.cancelled) return;
    const sealed = pqCall((json) => pqModule().seal(json), {
      key: b64e(peer.keys.sendChat),
      aad: b64e(
        fileAAD(
          peer.id,
          state.self,
          out.x,
          q,
          state.idKey && state.idKey.pub,
          peer.pub && peer.pub.id,
        ),
      ),
      pt: b64e(buf),
    });
    if (!sealed || !sealed.b) {
      fileCancelPeer(out, st, 'a chunk could not be sealed');
      return;
    }
    const ready = await fileSpace(dc, st);
    if (!ready || st.dead || out.cancelled) return;
    try {
      dc.send(JSON.stringify({ x: out.x, q, b: sealed.b }));
    } catch {
      fileCancelPeer(out, st, 'the file channel closed');
      return;
    }
    st.sent = q + 1;
    counters.fileChunksSent++;
    fileMarkRate(st, st.sent * FILE_CHUNK, performance.now());
    filePaintOut(out);
  }
  if (st.dead || out.cancelled) return;
  st.status = 'done';
  if (peer.keys) sealedSend(peer, { k: 'file', a: 'done', x: out.x });
  filePaintOut(out);
  fileSettle(out);
}

// fileWaitOpen resolves with the open channel of the pair, or null when it never
// opens, closes or the transfer stops.
function fileWaitOpen(peer, st) {
  return new Promise<RTCDataChannel | null>((resolve) => {
    let timer = 0;
    let dc: RTCDataChannel | null = null;
    const done = (value: RTCDataChannel | null) => {
      if (st.wake !== wake) return;
      st.wake = null;
      clearTimeout(timer);
      if (dc) {
        dc.removeEventListener('open', onOpen);
        dc.removeEventListener('close', onClose);
      }
      resolve(value);
    };
    const wake = () => done(null);
    const onOpen = () => done(dc);
    const onClose = () => done(null);
    const attach = (channel: RTCDataChannel | null) => {
      dc = channel;
      if (!dc) return done(null);
      if (dc.readyState === 'open') return done(dc);
      if (dc.readyState !== 'connecting') return done(null);
      dc.addEventListener('open', onOpen);
      dc.addEventListener('close', onClose);
    };
    st.wake = wake;
    if (peer.dc) attach(peer.dc);
    else if (peer.dcPromise) {
      peer.dcPromise.then((channel) => {
        if (st.wake === wake) attach(channel);
      });
    }
    timer = setTimeout(wake, FILE_OPEN_WAIT);
  });
}

// fileSpace waits while the channel holds more than FILE_BUFFER. The low mark wakes
// it and a timer rechecks, so a lost event can not stall the transfer.
function fileSpace(dc: RTCDataChannel, st) {
  if (dc.readyState !== 'open') return Promise.resolve(false);
  if (dc.bufferedAmount <= FILE_BUFFER) return Promise.resolve(true);
  dc.bufferedAmountLowThreshold = FILE_LOW;
  return new Promise((resolve) => {
    let timer = 0;
    const done = (value) => {
      if (st.wake !== wake) return;
      st.wake = null;
      clearTimeout(timer);
      dc.removeEventListener('bufferedamountlow', onLow);
      resolve(value);
    };
    const wake = () => done(false);
    const onLow = () => {
      if (dc.bufferedAmount <= FILE_BUFFER) done(true);
    };
    st.wake = wake;
    dc.addEventListener('bufferedamountlow', onLow);
    timer = setTimeout(
      () => done(dc.readyState === 'open' && dc.bufferedAmount <= FILE_BUFFER),
      2000,
    );
  });
}

export function fileBindChannel(peer, dc) {
  if (!dc || peer.dc === dc) return;
  if (peer.dc) {
    peer.dc.onmessage = null;
    peer.dc.onclose = null;
    peer.dc.onerror = null;
  }
  peer.dc = dc;
  dc.onmessage = (event) => fileOnFrame(peer, typeof event.data === 'string' ? event.data : '');
  dc.onclose = () => {
    if (peer.dc !== dc) return;
    peer.dc = null;
    fileChannelClosed(peer);
  };
  dc.onerror = () => {
    /* the close event does the bookkeeping */
  };
  if (peer.dcResolve) {
    const resolve = peer.dcResolve;
    peer.dcResolve = null;
    peer.dcPromise = Promise.resolve(dc);
    resolve(dc);
  }
}

// fileChannelClosed ends every transfer of a pair whose channel went away; the
// guest may stay in the room, so only the files stop.
function fileOutGone(id) {
  for (const out of own.files.values()) {
    const st = out.peers.get(id);
    if (!st || FILE_DONE.has(st.status)) continue;
    st.status = 'gone';
    fileStop(st);
    if (!out.cancelled) filePaintOut(out);
    fileSettle(out);
  }
}

// fileChannelClosed is a data channel that went away under a live peer: the
// outgoing offers are gone and a half received file is dropped.
function fileChannelClosed(peer) {
  fileOutGone(peer.id);
  for (const rec of own.filesIn.values()) {
    if (rec.peerId === peer.id && rec.status === 'receiving') fileFinishIn(rec, 'cancelled');
  }
}

// fileDropPeer clears the channel listeners and the waits of a peer that leaves.
// dropPeer and sealedRestart call it before the connection closes.
export function fileDropPeer(peer) {
  const dc = peer.dc;
  peer.dc = null;
  if (dc) {
    dc.onopen = null;
    dc.onclose = null;
    dc.onerror = null;
  }
  if (peer.dcResolve) {
    const resolve = peer.dcResolve;
    peer.dcResolve = null;
    peer.dcPromise = Promise.resolve(null);
    resolve(null);
  }
  filePeerGone(peer.id);
}

function filePeerGone(id) {
  fileOutGone(id);
  for (const rec of own.filesIn.values()) {
    if (rec.peerId === id && !FILE_DONE.has(rec.status)) fileFinishIn(rec, 'gone');
  }
}

function fileStop(st) {
  st.dead = true;
  if (st.wake) st.wake();
}

function fileInText(rec) {
  if (rec.status === 'offered') return 'waiting for you';
  if (rec.status === 'receiving') {
    const pct = rec.size ? Math.round((rec.got / rec.size) * 100) : 0;
    const rate = fileRateText(rec.rate);
    return 'receiving ' + pct + ' percent' + (rate ? ', ' + rate : '');
  }
  if (rec.status === 'done') return fileInDone(rec);
  if (rec.status === 'refused') return 'refused';
  if (rec.status === 'cancelled') return 'cancelled';
  if (rec.status === 'gone') return 'the sender left';
  return '';
}

// fileInDone is the last line of a transfer that landed: a picture says it is
// drawn and keeps the save link beside it, anything else keeps the words it had.
function fileInDone(rec) {
  if (rec.disk) return 'saved to disk' + (rec.avg ? ', ' + rec.avg : '');
  if (rec.kind) return 'inline, save to keep it' + (rec.avg ? ', ' + rec.avg : '');
  return 'ready, click save' + (rec.avg ? ', ' + rec.avg : '');
}

function filePaintIn(rec) {
  if (!rec.el) return;
  const pct = rec.size ? rec.got / rec.size : 0;
  fileSetBar(rec.el, rec.status === 'receiving', pct);
  rec.el.status.textContent = fileInText(rec);
}

// fileFinishDisk closes the writable after the last queued chunk. The bytes are on
// disk with the name the guest chose, so the row carries no save link.
function fileFinishDisk(rec) {
  const writer = rec.writer;
  rec.writer = null;
  rec.avg = fileAverageRate(rec.size, rec.rateAt, performance.now());
  if (rec.el) rec.el.status.textContent = 'saving to disk' + (rec.avg ? ', ' + rec.avg : '');
  const pending = rec.writes || Promise.resolve();
  pending
    .then(() => writer.close())
    .then(() => {
      counters.fileRecv++;
      own.filesIn.delete(rec.key);
      if (rec.el) {
        rec.el.acts.replaceChildren();
        rec.el.status.textContent = fileInText(rec);
      }
    })
    .catch(() => {
      own.filesIn.delete(rec.key);
      if (rec.el) {
        rec.el.acts.replaceChildren();
        rec.el.status.textContent = 'the disk write failed';
      }
    });
}

function fileFinishIn(rec, status) {
  if (rec.timer) {
    clearTimeout(rec.timer);
    rec.timer = 0;
  }
  if (status === 'done' && rec.got !== rec.size) status = 'cancelled';
  rec.status = status;
  if (rec.el) rec.el.bar.hidden = true;
  if (status === 'done' && rec.writer) {
    fileFinishDisk(rec);
    return;
  }
  if (status === 'done') {
    // What the bytes are is decided here, from the header, and not from the
    // type the sender wrote: only a proof may become a drawn picture or a
    // player, and anything else keeps the save row it always had.
    rec.avg = fileAverageRate(rec.size, rec.rateAt, performance.now());
    const proof = fileDrawn(rec.type, rec.size, rec.chunks);
    const blob = new Blob(rec.chunks, { type: proof.m || 'application/octet-stream' });
    rec.chunks = [];
    rec.kind = proof.kind;
    if (rec.url) {
      URL.revokeObjectURL(rec.url);
      own.fileLinks.delete(rec.url);
    }
    rec.url = URL.createObjectURL(blob);
    own.fileLinks.add(rec.url);
    counters.fileRecv++;
    if (rec.el) {
      const link = document.createElement('a');
      link.className = 'file-save';
      link.href = rec.url;
      link.download = rec.name;
      link.textContent = 'save ' + fileBytes(rec.size);
      rec.el.acts.replaceChildren(link);
      if (rec.kind) filePreview(rec);
      rec.el.status.textContent = fileInDone(rec);
    }
    own.filesIn.delete(rec.key);
    return;
  }
  // A refused, cancelled or orphaned transfer keeps no bytes, and a half written
  // file on disk is dropped.
  fileDiskAbort(rec);
  if (rec.url) {
    URL.revokeObjectURL(rec.url);
    own.fileLinks.delete(rec.url);
    rec.url = '';
  }
  if (rec.el) {
    rec.el.acts.replaceChildren();
    rec.el.status.textContent = fileInText(rec);
  }
  own.filesIn.delete(rec.key);
}

function filePaintOut(out) {
  if (!out.el) return;
  const list = [...out.peers.values()];
  const accepted = list.filter((s) => s.status === 'sending' || s.status === 'done');
  const refused = list.filter((s) => s.status === 'refused');
  const gone = list.filter((s) => s.status === 'gone');
  const stopped = list.filter((s) => s.status === 'cancelled');
  const open = list.some((s) => s.status === 'offered' || s.status === 'sending');
  const bytes = accepted.reduce((n, s) => n + Math.min(out.size, s.sent * FILE_CHUNK), 0);
  const total = accepted.length * Math.max(1, out.size);
  const allDone = accepted.length > 0 && accepted.every((s) => s.status === 'done');
  const frac = out.size === 0 ? (allDone ? 1 : 0) : total ? bytes / total : 0;
  fileSetBar(out.el, !out.cancelled && accepted.length > 0 && !allDone, frac);
  if (out.cancelled) {
    out.el.acts.replaceChildren();
    out.el.status.textContent = 'cancelled';
    return;
  }
  const words = ['accepted ' + accepted.length + ' of ' + list.length];
  if (accepted.length) {
    words.push(
      accepted
        .map((s) => {
          const pct = out.size
            ? Math.round((Math.min(out.size, s.sent * FILE_CHUNK) / Math.max(1, out.size)) * 100)
            : s.status === 'done'
              ? 100
              : 0;
          const sent = Math.min(out.size, s.sent * FILE_CHUNK);
          const rate =
            s.status === 'done'
              ? fileAverageRate(sent, s.rateAt, performance.now())
              : fileRateText(s.rate);
          return (
            s.peer.name +
            ' ' +
            (s.status === 'done' ? 'done' : pct + ' percent') +
            (rate ? ', ' + rate : '')
          );
        })
        .join(', '),
    );
  }
  if (refused.length) words.push('refused ' + refused.map((s) => s.peer.name).join(', '));
  if (stopped.length) words.push('cancelled ' + stopped.map((s) => s.peer.name).join(', '));
  if (gone.length) words.push('left ' + gone.map((s) => s.peer.name).join(', '));
  out.el.status.textContent = words.join(' | ');
  // A settled offer keeps no button: nothing is left to cancel.
  if (!open) out.el.acts.replaceChildren();
}

// fileSettle drops the File of an offer once no peer can take it any more, so a
// long call keeps no closed transfers.
function fileSettle(out) {
  const list = [...out.peers.values()];
  if (!list.length) return;
  const open = list.some((s) => s.status === 'offered' || s.status === 'sending');
  if (open) return;
  out.file = null;
  own.files.delete(out.x);
}

export function fileClearAll() {
  for (const out of own.files.values()) {
    out.cancelled = true;
    for (const st of out.peers.values()) fileStop(st);
    out.file = null;
  }
  own.files.clear();
  for (const rec of own.filesIn.values()) {
    fileDiskAbort(rec);
    if (rec.url) URL.revokeObjectURL(rec.url);
    rec.url = '';
  }
  own.filesIn.clear();
  for (const url of own.fileLinks) URL.revokeObjectURL(url);
  own.fileLinks.clear();
  counters.fileOffers = 0;
  counters.fileRecv = 0;
  counters.fileChunksSent = 0;
  counters.fileChunksRecv = 0;
  counters.fileRefused = 0;
  counters.fileCancelled = 0;
}
