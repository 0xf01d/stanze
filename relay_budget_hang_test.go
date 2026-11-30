package main

import (
	"testing"
	"time"
)

// The relay-budget guard must answer each call. A refused frame returns false
// at once, and the test says so. On the old code a guard without its refusal
// shows itself only as a hang: the loops below never end. The deadline makes
// that a test failure, not a hang of the whole package.
//
// Use it on a scratch copy with the refusal line in spend removed:
//
//	sed -i '/if b.tokens < 1 || b.bytes < float64(size) {/,+2d' signaling.go
func TestRelayBudgetGuardRefusesAtOnce(t *testing.T) {
	deadline := time.Now().Add(5 * time.Second)
	if d, ok := t.Deadline(); ok {
		deadline = d
	}
	srv := newRoomServer()
	p := joinRoom(t, srv, "room", "p")

	// The frame wall: 64-byte frames drain the burst, then the refusal comes.
	frames := 0
	for srv.spend(p, 64) {
		frames++
		if time.Now().After(deadline) {
			t.Fatalf("the frame budget never refused: %d frames of 64 bytes went out", frames)
		}
	}
	if frames == 0 {
		t.Fatal("the first frame was refused")
	}

	// The byte wall: the tokens are back, but one frame is over the whole
	// byte allowance of the room.
	srv.setTokens("room", roomBudget.burst)
	if srv.spend(p, int(roomBudget.bytes)+1) {
		t.Fatalf("a frame of %d bytes was allowed against a %v byte account", int(roomBudget.bytes)+1, roomBudget.bytes)
	}

	// The loss mark: a sender that reached nobody for the whole window is
	// refused, and the deadline is not the thing that says so.
	shortLossWindow(t)
	srv.nothingReached(p)
	start := time.Now()
	if srv.spend(p, 64) {
		t.Fatal("a sender that reached nobody for a window was still allowed to relay")
	}
	if wait := time.Since(start); wait > time.Second {
		t.Fatalf("the loss mark took %v to refuse a frame", wait)
	}
	if time.Now().After(deadline) {
		t.Fatal("the loss mark never refused the sender")
	}
}
