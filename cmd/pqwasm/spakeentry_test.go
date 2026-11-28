//go:build js && wasm

// The same table, reached the way the page reaches it: the three JSON entry
// points of the module. The native build tests the table itself
// (spakeruns_test.go); this one checks that the shell over it decodes what the
// page sends, answers ids and points, and gives the run's slot back, because a
// shell that answered the wrong shape would leave the table untouched while the
// page believed an exchange had run.
//
//	GOOS=js GOARCH=wasm go test \
//	  -exec="$(go env GOROOT)/lib/wasm/go_js_wasm_exec" ./cmd/pqwasm/
package main

import (
	"encoding/base64"
	"encoding/json"
	"syscall/js"
	"testing"

	"stanze/internal/spake2"
)

// ask calls one entry point with the JSON string the page would send.
func ask(t *testing.T, fn func(js.Value, []js.Value) any, in any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	out, ok := fn(js.Value{}, []js.Value{js.ValueOf(string(raw))}).(js.Value)
	if !ok {
		t.Fatalf("the module answered a %T, not a js.Value", out)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(out.String()), &got); err != nil {
		t.Fatalf("the module answered %q, which is not JSON: %v", out.String(), err)
	}
	return got
}

// TestSpakeEntryPointsFreeTheirSlots drives a whole exchange through the module
// as the page does and checks the table after each step.
func TestSpakeEntryPointsFreeTheirSlots(t *testing.T) {
	resetRuns()
	w, err := spake2.Passphrase([]byte("a room passphrase"), []byte("room"))
	if err != nil {
		t.Fatal(err)
	}
	raw := make([]byte, 32)
	w.FillBytes(raw)
	enc := base64.StdEncoding.EncodeToString(raw)

	a := ask(t, spakeStart, map[string]string{"w": enc, "role": "A", "a": "YQ==", "b": "Yg=="})
	b := ask(t, spakeStart, map[string]string{"w": enc, "role": "B", "a": "YQ==", "b": "Yg=="})
	idA, idB := int(a["id"].(float64)), int(b["id"].(float64))
	if idA == 0 || idB == 0 || a["msg"] == nil || b["msg"] == nil {
		t.Fatalf("the module did not answer two runs: %v %v", a, b)
	}
	if !runsHas(idA) || !runsHas(idB) {
		t.Fatal("a started run is not in the table")
	}

	fin := ask(t, spakeFinish, map[string]any{"id": idA, "msg": b["msg"]})
	if fin["error"] != nil || fin["ke"] == nil || fin["conf"] == nil {
		t.Fatalf("the success path of spakefinish answered %v", fin)
	}
	if !runsHas(idA) {
		t.Fatal("spakefinish dropped the run the tag is still checked against")
	}

	// A tag that is not this side's drops the run all the same: the exchange is
	// over for this page either way.
	bad := ask(t, spakeverify, map[string]any{"id": idA, "tag": base64.StdEncoding.EncodeToString(make([]byte, 32))})
	if bad["ok"] != false {
		t.Fatalf("a tag that is not the peer's was accepted: %v", bad)
	}
	if runsHas(idA) {
		t.Fatal("the run that the verify answered is still in the table")
	}
	if !runsHas(idB) {
		t.Fatal("one side closing dropped the other side's run")
	}

	// A run that is gone answers an error, not a second key.
	if again := ask(t, spakeFinish, map[string]any{"id": idA, "msg": b["msg"]}); again["error"] == nil {
		t.Fatalf("a closed run answered a key: %v", again)
	}
	if n := runsLen(); n != 1 {
		t.Fatalf("the table holds %d runs after one exchange, want 1", n)
	}
}

// TestSpakeStartIsCappedThroughTheShell asks the module for more runs than the
// table may hold the way a page would, one call at a time.
func TestSpakeStartIsCappedThroughTheShell(t *testing.T) {
	resetRuns()
	w, err := spake2.Passphrase([]byte("a room passphrase"), []byte("room"))
	if err != nil {
		t.Fatal(err)
	}
	raw := make([]byte, 32)
	w.FillBytes(raw)
	enc := base64.StdEncoding.EncodeToString(raw)
	first := 0
	for i := 0; i < spakeRunsMax+16; i++ {
		out := ask(t, spakeStart, map[string]string{"w": enc, "role": "A", "a": "YQ==", "b": "Yg=="})
		id, ok := out["id"].(float64)
		if !ok {
			t.Fatalf("start %d answered %v", i, out)
		}
		if i == 0 {
			first = int(id)
		}
		if n := runsLen(); n > spakeRunsMax {
			t.Fatalf("the table holds %d runs after %d starts", n, i+1)
		}
	}
	if runsHas(first) {
		t.Fatalf("the first run %d outlived the cap", first)
	}
}
