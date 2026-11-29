package main

import (
	"testing"
	"time"
)

// The two frame paths the read loop was split into still answer the way the one
// body did. handleWS is now readFrame, then routeFrame, then joinFirst for a
// socket with no room and routeRoomFrame for one with a room; these pin the
// branch that a reader of the new shape has to trust without reading it.

// A socket with no room has one word: join. Anything else is answered with
// `unavailable` and the socket is closed, so a peer that asks before it knocks
// learns nothing and keeps no slot.
func TestAFrameBeforeTheJoinIsRefused(t *testing.T) {
	_, url := newTestServer(t, &Config{})
	c := newWireClient(t, dialWS(t, url))

	c.send(map[string]any{"t": "ping"})
	m, ok := c.next("error", 2*time.Second)
	if !ok {
		t.Fatal("a frame before the join got no answer")
	}
	if m["code"] != "unavailable" {
		t.Fatalf("code = %v, want unavailable", m["code"])
	}
	if _, ok := c.next("pong", 300*time.Millisecond); ok {
		t.Fatal("a socket with no room answered a ping")
	}
	if !closedWithin(c.conn, 2*time.Second) {
		t.Fatal("the socket was left open without a room")
	}
}

// A clear description from a joined peer is refused by name and the socket
// stays open: the arm that used to be a `break` in the type switch is the one
// the sealed-only answer sits next to now, and it must not close the peer that
// sends it, nor take the ping off the same socket.
func TestAClearDescriptionIsAnsweredSealedOnly(t *testing.T) {
	_, url := newTestServer(t, &Config{})
	c, _ := wireJoin(t, url, "sealed-only-test")

	for _, t2 := range []string{"offer", "answer", "ice"} {
		if t2 == "ice" {
			// `ice` is also a relay request, and the relay is off in a bare
			// test config, so it is answered `relay-off` before the switch.
			continue
		}
		c.send(map[string]any{"t": t2, "sdp": "v=0"})
		m, ok := c.next("error", 2*time.Second)
		if !ok {
			t.Fatalf("%q got no answer", t2)
		}
		if m["code"] != "sealed-only" {
			t.Fatalf("%q answered %v, want sealed-only", t2, m["code"])
		}
	}

	// Still joined, still answering: a refused frame is not a closed socket.
	c.send(map[string]any{"t": "ping"})
	if _, ok := c.next("pong", 2*time.Second); !ok {
		t.Fatal("a sealed-only refusal closed the socket")
	}
}
