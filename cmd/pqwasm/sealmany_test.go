//go:build js && wasm

// The burst entry point, over the real module. `sealMany` is the crossing a
// room pays once per burst instead of once per guest, so what is checked here
// is the property a batching bug breaks first: every blob of the burst opens
// with its own key and its own associated data, in the order it was given, and
// a burst that can not be sealed answers an error rather than a short list.
//
//	GOOS=js GOARCH=wasm go test \
//	  -exec="$(go env GOROOT)/lib/wasm/go_js_wasm_exec" ./cmd/pqwasm/
package main

import (
	"encoding/base64"
	"encoding/json"
	"syscall/js"
	"testing"

	"stanze/internal/pq"
)

// keyOf is a key of the shape a pair holds: 32 bytes, a different one per pair.
func keyOf(n byte) []byte {
	key := make([]byte, 32)
	for i := range key {
		key[i] = n + byte(i)
	}
	return key
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

func TestSealManyOpensPerPair(t *testing.T) {
	// Three pairs, one shared plaintext: the shape of a broadcast, where only
	// the associated data and the key differ between the frames.
	pt := []byte(`{"k":"chat","x":"ciao"}`)
	frames := []map[string]string{}
	keys := [][]byte{keyOf(1), keyOf(40), keyOf(80)}
	aads := []string{"pair one 1", "pair two 1", "pair three 1"}
	for i, key := range keys {
		frames = append(frames, map[string]string{"key": b64(key), "aad": b64([]byte(aads[i]))})
	}
	got := ask(t, sealMany, map[string]any{"pt": b64(pt), "many": frames})
	blobs, ok := got["b"].([]any)
	if !ok || len(blobs) != len(frames) {
		t.Fatalf("the burst answered %v, want %d blobs", got, len(frames))
	}
	for i, blob := range blobs {
		raw, err := base64.StdEncoding.DecodeString(blob.(string))
		if err != nil {
			t.Fatalf("blob %d is not base64: %v", i, err)
		}
		opened, err := pq.Open(keys[i], []byte(aads[i]), raw)
		if err != nil {
			t.Fatalf("blob %d does not open with its own key and AAD: %v", i, err)
		}
		if string(opened) != string(pt) {
			t.Fatalf("blob %d opened %q, want %q", i, opened, pt)
		}
		// The AAD is what keeps the frames apart: a blob of one pair must not
		// open under another pair's key, in either direction.
		other := (i + 1) % len(keys)
		if _, err := pq.Open(keys[other], []byte(aads[other]), raw); err == nil {
			t.Fatalf("blob %d opened under another pair's key", i)
		}
	}
}

func TestSealManyCarriesItsOwnText(t *testing.T) {
	// A position burst: one key per pair and one text per pair, so the shared
	// plaintext of the burst is empty and every frame names its own.
	key := keyOf(7)
	frames := []map[string]string{
		{"aad": b64([]byte("pos 1")), "pt": b64([]byte(`{"n":1}`))},
		{"aad": b64([]byte("pos 2")), "pt": b64([]byte(`{"n":2}`))},
	}
	got := ask(t, sealMany, map[string]any{"key": b64(key), "many": frames})
	blobs, ok := got["b"].([]any)
	if !ok || len(blobs) != 2 {
		t.Fatalf("the burst answered %v, want 2 blobs", got)
	}
	for i, want := range []string{`{"n":1}`, `{"n":2}`} {
		raw, err := base64.StdEncoding.DecodeString(blobs[i].(string))
		if err != nil {
			t.Fatal(err)
		}
		aad := string([]byte("pos " + string(rune('1'+i))))
		opened, err := pq.Open(key, []byte(aad), raw)
		if err != nil {
			t.Fatalf("frame %d does not open: %v", i, err)
		}
		if string(opened) != want {
			t.Fatalf("frame %d opened %q, want %q", i, opened, want)
		}
	}
}

func TestSealManyFailsWhole(t *testing.T) {
	// A frame whose AAD is not base64 is a burst the module can not seal, and
	// the answer is an error: a caller that took a short list would spend
	// sequence numbers on frames that never went.
	got := ask(t, sealMany, map[string]any{
		"many": []map[string]string{
			{"key": b64(keyOf(1)), "aad": b64([]byte("ok")), "pt": b64([]byte("x"))},
			{"key": b64(keyOf(2)), "aad": "not base64!!", "pt": b64([]byte("x"))},
		},
	})
	if _, has := got["b"]; has {
		t.Fatalf("a burst with a bad frame answered blobs: %v", got)
	}
	if _, has := got["error"]; !has {
		t.Fatalf("a burst with a bad frame answered neither blobs nor an error: %v", got)
	}
}

func TestSealManyEmpty(t *testing.T) {
	// A burst of nothing is a burst the page should not have sent, and it answers
	// an empty list rather than an error: the call crossed the boundary and the
	// caller takes its own decision about having nothing to say.
	raw, ok := sealMany(js.Value{}, []js.Value{js.ValueOf("{}")}).(js.Value)
	if !ok {
		t.Fatalf("the module answered a %T, not a js.Value", raw)
	}
	var got struct {
		B []string `json:"b"`
	}
	if err := json.Unmarshal([]byte(raw.String()), &got); err != nil {
		t.Fatalf("the module answered %q, which is not JSON: %v", raw.String(), err)
	}
	if len(got.B) != 0 {
		t.Fatalf("an empty burst answered %v", got.B)
	}
}
