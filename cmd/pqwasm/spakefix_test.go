package main

// The shared fixture of the two passphrase-table tests: the scalar both sides of
// one exchange share, one side of an exchange, and a way to read the table back.

import (
	"encoding/base64"
	"testing"

	"stanze/internal/spake2"
)

// spakeW is the scalar both sides of one exchange share, encoded the way the
// page hands it over: base64 of the padded 32 byte form.
func spakeW(t *testing.T) string {
	t.Helper()
	w, err := spake2.Passphrase([]byte("a room passphrase"), []byte("room"))
	if err != nil {
		t.Fatal(err)
	}
	out := make([]byte, 32)
	w.FillBytes(out)
	return base64.StdEncoding.EncodeToString(out)
}

// freshSide is one side of an exchange, as spakeBegin would build it.
func freshSide(t *testing.T, w string) *spake2.Side {
	t.Helper()
	scalar, err := spakeScalar(w)
	if err != nil {
		t.Fatal(err)
	}
	side, err := spake2.Start(spake2.A, scalar, []byte("a"), []byte("b"))
	if err != nil {
		t.Fatal(err)
	}
	return side
}

// resetRuns empties the table and the queue, so one check does not read the runs
// of another.
func resetRuns() {
	spakeMu.Lock()
	defer spakeMu.Unlock()
	spakeRuns = map[int]*spake2.Side{}
	spakeFifo = nil
	spakeSeq = 0
}

func runsLen() int {
	spakeMu.Lock()
	defer spakeMu.Unlock()
	return len(spakeRuns)
}

func fifoLen() int {
	spakeMu.Lock()
	defer spakeMu.Unlock()
	return len(spakeFifo)
}

func runsHas(id int) bool {
	spakeMu.Lock()
	defer spakeMu.Unlock()
	_, ok := spakeRuns[id]
	return ok
}
