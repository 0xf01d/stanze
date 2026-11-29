/*
 The socket and the frames that leave this page.

 A rule module that decides a frame should not have to reach the menu bar to
 send it, so the address of the socket and the one send path live here. What is
 on the other end — the relay, the join, the reconnect — is `signaling.ts`.
*/

import { state } from './state.js';
import { auditWire } from './audit.js';

// wsURL is the address this page's socket opens on, from the page's own origin:
// the scheme follows https, so a page served over TLS never asks for a clear
// socket and a browser never refuses the connection as mixed content.
export function wsURL() {
  const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
  return proto + location.host + '/ws';
}

// send writes one frame to the relay. It is the only place a frame leaves this
// page, so the audit sees every one of them, in both directions, which is the
// client half of the proof that a name or a chat line never goes clear.
export function send(msg) {
  const raw = JSON.stringify(msg);
  auditWire('out', raw);
  // Every frame follows the join frame of an open socket; one that meets a
  // closed socket names a peer that the close already dropped.
  if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(raw);
}
