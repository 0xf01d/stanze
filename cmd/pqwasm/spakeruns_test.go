//go:build !js

package main

// The passphrase run table is a local resource: one run per exchange lives in
// the wasm module, and only its id reaches the page. Two properties keep it from
// growing with the life of the tab. The table is capped, with the oldest run
// evicted first, and the start-order queue that the eviction walks is bounded
// too. A run the exchange is done with then gives its slot back.
//
// These are the native build's tests of that table. The table carries no
// browser type (spakeruns.go), so the gate that runs on every commit covers it;
// the JSON shells over it are checked in spakeentry_test.go for the wasm build.

import (
	"encoding/base64"
	"testing"
)

// TestSpakeRunsIsCapped starts more exchanges than the table may hold and
// answers two questions for every start: the table never grows past the cap,
// and what went is the oldest run, not the newest.
func TestSpakeRunsIsCapped(t *testing.T) {
	resetRuns()
	w := spakeW(t)
	const first = 1000
	total := spakeRunsMax + 64
	for i := 0; i < total; i++ {
		id := first + i
		spakeKeep(id, freshSide(t, w))
		if n := runsLen(); n > spakeRunsMax {
			t.Fatalf("the table holds %d runs after %d starts, the cap is %d", n, i+1, spakeRunsMax)
		}
	}
	if n := runsLen(); n != spakeRunsMax {
		t.Fatalf("the table holds %d runs after %d starts, want the cap of %d", n, total, spakeRunsMax)
	}
	for id := first; id < first+total-spakeRunsMax; id++ {
		if runsHas(id) {
			t.Fatalf("run %d outlived %d later starts", id, spakeRunsMax)
		}
	}
	if !runsHas(first + total - 1) {
		t.Fatalf("the newest run %d was the one evicted", first+total-1)
	}
	// The slot of an evicted run is refused rather than answered, which is what
	// a page sees when its own start was the oldest.
	if _, err := spakeLookup(first); err == nil {
		t.Fatal("an evicted run can still be looked up")
	}
}

// TestSpakeQueueIsBounded keeps one run live for the whole check and starts and
// drops another over and over. Every drop leaves its id behind the live front,
// which is the shape a queue that is only trimmed from the front grows on: a
// page that completes exchanges in a loop beside one older live run would grow
// it for as long as that run lives, whatever the table itself is capped at.
func TestSpakeQueueIsBounded(t *testing.T) {
	resetRuns()
	w := spakeW(t)
	spakeKeep(1, freshSide(t, w))
	for i := 0; i < 4*spakeRunsMax; i++ {
		id := 100 + i
		spakeKeep(id, freshSide(t, w))
		spakeDrop(id)
		if n := fifoLen(); n > spakeFifoMax {
			t.Fatalf("the queue holds %d ids after %d exchanges, the bound is %d", n, i+1, spakeFifoMax)
		}
	}
	if !runsHas(1) {
		t.Fatal("the run that stayed live was evicted")
	}
	if n := runsLen(); n != 1 {
		t.Fatalf("the table holds %d runs after the drops, want 1", n)
	}
	// A rebuilt queue keeps the start order, so the eviction still takes the
	// oldest live run first.
	push := spakeRunsMax - 1
	for i := 0; i < push; i++ {
		id := 100000 + i
		spakeKeep(id, freshSide(t, w))
		spakeDrop(id)
	}
	spakeKeep(999, freshSide(t, w))
	if !runsHas(1) {
		t.Fatal("the oldest live run went before the cap was reached")
	}
	for i := 0; i < spakeRunsMax; i++ {
		spakeKeep(200000+i, freshSide(t, w))
	}
	if runsHas(1) {
		t.Fatal("the oldest live run outlived the cap after a rebuild")
	}
}

// TestSpakeFinishedRunIsDropped runs one exchange between two sides exactly as
// two pages do and checks where the run goes. A finish is not the end of a run:
// the module still needs it to check the peer's confirmation tag, so the slot
// comes back at the verify and not before. A run kept after that holds the
// derived scalar for the life of the tab.
func TestSpakeFinishedRunIsDropped(t *testing.T) {
	resetRuns()
	a, b := spakeW(t), spakeW(t)
	idA, msgA, err := spakeBegin(a, "A", "YQ==", "Yg==")
	if err != nil {
		t.Fatal(err)
	}
	idB, msgB, err := spakeBegin(b, "B", "YQ==", "Yg==")
	if err != nil {
		t.Fatal(err)
	}
	if idA == 0 || idB == 0 || idA == idB {
		t.Fatalf("two starts got ids %d and %d", idA, idB)
	}
	if !runsHas(idA) || !runsHas(idB) {
		t.Fatal("a run that just started is not in the table")
	}

	// The success path: the point decodes and is on the curve.
	keA, confA, err := spakeFinishRun(idA, msgB)
	if err != nil || keA == "" || confA == "" {
		t.Fatalf("the success path answered %q %q %v", keA, confA, err)
	}
	if !runsHas(idA) {
		t.Fatal("the finish dropped the run its confirmation tag is checked against")
	}
	keB, confB, err := spakeFinishRun(idB, msgA)
	if err != nil || keB != keA {
		t.Fatalf("the two sides did not agree on a key: %v", err)
	}

	// A checks B's confirmation, which is the end of the exchange on this side.
	ok, err := spakeVerifyRun(idA, confB)
	if err != nil || !ok {
		t.Fatalf("the peer's confirmation answered %v %v", ok, err)
	}
	if runsHas(idA) {
		t.Fatal("the run that completed an exchange is still in the table")
	}
	if !runsHas(idB) {
		t.Fatal("one side completing dropped the other side's run")
	}

	// A completed run is refused, not replayed.
	if _, _, err := spakeFinishRun(idA, msgB); err == nil {
		t.Fatal("a run that completed was finished again")
	}
	if n := runsLen(); n != 1 {
		t.Fatalf("the table holds %d runs after one completed exchange, want 1", n)
	}

	// The other side closes its own run the same way.
	ok, err = spakeVerifyRun(idB, confA)
	if err != nil || !ok {
		t.Fatalf("the second side's confirmation answered %v %v", ok, err)
	}
	if n := runsLen(); n != 0 {
		t.Fatalf("the table holds %d runs after the exchange completed, want 0", n)
	}
}

// TestSpakeFailuresDropTheRun is the other two ways an exchange ends badly: a
// peer message that is not base64, and one that decodes but is not a point.
// Neither can finish, so neither may hold a slot. A peer that sends points a
// page can not use must not be able to fill the table.
func TestSpakeFailuresDropTheRun(t *testing.T) {
	resetRuns()
	w := spakeW(t)
	for i := 0; i < spakeRunsMax; i++ {
		id, _, err := spakeBegin(w, "A", "YQ==", "Yg==")
		if err != nil {
			t.Fatal(err)
		}
		switch i % 2 {
		case 0:
			if _, _, err := spakeFinishRun(id, "not base64 at all"); err == nil {
				t.Fatal("a peer message that is not base64 was accepted")
			}
		case 1:
			// 65 bytes of zero is the right length for a point and is not one.
			if _, _, err := spakeFinishRun(id, base64.StdEncoding.EncodeToString(make([]byte, 65))); err == nil {
				t.Fatal("a peer message that is not a point was accepted")
			}
		}
		if runsHas(id) {
			t.Fatalf("run %d survived a finish it could not complete", id)
		}
	}
	if n := runsLen(); n != 0 {
		t.Fatalf("the table holds %d runs after %d failed finishes", n, spakeRunsMax)
	}
}
