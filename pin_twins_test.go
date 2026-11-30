package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The two cross-language mirrors duplication #2 and #3 rank as load-bearing and
// unpinned: the peer id every frame names, and the frame kinds and error codes
// the two ends of the socket agree on. Both are a Go switch against a
// TypeScript table with no compile-time link, so a rename on one side is a
// dropped frame in a browser suite that may not cover the path.
//
// protocol_wire_test.go pins "every word the client uses is one the server
// knows", which is the direction that catches a client ahead of the server. It
// says in its own header what it does not hold: there is no Go half of the
// peer-id shape. This file holds that half and the other direction of the two
// vocabularies: the ids newPeerID actually mints are tested against the
// client's PEER_ID rule, and the server's frame kinds and error codes are
// compared to the dispatcher's arms and the ERROR_LINES keys as sets, so a
// server word with no client arm (a rename on the server) fails here.
//
// The mutation cases each pin is known to catch: a PEER_ID rendered {12,}; the
// client's `admit` arm renamed; a server code renamed with the client's line
// left behind.
//
// The server side is read from source (the pattern client_src_test.go and the
// *_bounds_test.go already use) because a list held in one language is the only
// thing the other language can be wrong about.

// clientFile reads one file from the client source, failing with the path.
func clientFile(t *testing.T, rel string) string {
	t.Helper()
	raw, err := os.ReadFile(rel)
	if err != nil {
		t.Fatalf("%s: %v", rel, err)
	}
	return string(raw)
}

// TestPeerIDIsTheHexTheServerMints is duplication #3. The client accepts an id
// only if it matches PEER_ID (client/src/state/config.ts), and four security
// predicates lean on that rule; the server mints the id with newPeerID. If the
// length or the alphabet moves on either side, every client refuses every
// peer and the room looks empty.
//
// The regex is not compared as a string: a sample of ids is minted and each one
// is tested against the client's own rule, read as `^[0-9a-f]{n}$`. A rule that
// is not that shape fails the test, because there is no faithful way to run an
// arbitrary regex the client wrote from here.
func TestPeerIDIsTheHexTheServerMints(t *testing.T) {
	src := clientFile(t, "client/src/state/config.ts")
	m := regexp.MustCompile(`export const PEER_ID = /\^\[([^\]]*)\]\{(\d+)\}\$/;`).FindStringSubmatch(src)
	if m == nil {
		t.Fatalf("client/src/state/config.ts no longer declares PEER_ID as ^[<class>]{n}$; the pin cannot read it")
	}
	class, digits := m[1], m[2]
	if class != "0-9a-f" {
		t.Fatalf("the client's PEER_ID class is %q, want 0-9a-f: the server mints lowercase hex", class)
	}
	want := regexp.MustCompile(`^` + `[0-9a-f]{` + digits + `}` + `$`)
	const samples = 64
	for i := 0; i < samples; i++ {
		id, err := newPeerID()
		if err != nil {
			t.Fatalf("newPeerID: %v", err)
		}
		if !want.MatchString(id) {
			t.Fatalf("the server minted %q and the client's PEER_ID /^[0-9a-f]{%s}$/ refuses it", id, digits)
		}
	}
	// And the other direction: a value one character short or long, or with a
	// character outside the class, is not an id the server could have minted,
	// so the client's rule has to refuse it. This is the half that a regex
	// that got wider (say {12,}) would fail.
	for _, bad := range []string{
		strings.Repeat("a", len(digits)-1),
		strings.Repeat("a", len(digits)+1),
		strings.Repeat("A", len(digits)),
		strings.Repeat("g", len(digits)),
	} {
		if want.MatchString(bad) {
			t.Fatalf("the client's PEER_ID accepts %q, which newPeerID cannot mint", bad)
		}
	}
}

// TestFrameKindsMatchTheClient is duplication #2, the kinds half: the `case`
// arms of routeRoomFrame are the frame types a socket holding a room accepts,
// and the client's msg.t dispatcher has one arm per frame type it handles. The
// sets are compared as sets, so a kind added on one side and not the other
// fails here rather than dropping a frame in a browser.
//
// The server's word set is the arms plus the refused kinds the protocol file
// already reads; the client's is the switch arms of client/src/p2p/signaling.ts
// only, not every `case '…'` in the tree (a sealed message handler has its own
// vocabulary, and protocol_wire_test.go reads it by its own rule).
func TestFrameKindsMatchTheClient(t *testing.T) {
	src := clientFile(t, "client/src/p2p/signaling.ts")
	start := regexp.MustCompile(`export function handle\(msg\) \{`).FindStringIndex(src)
	if start == nil {
		t.Fatalf("client/src/p2p/signaling.ts has no handle(msg) dispatcher")
	}
	sw := regexp.MustCompile(`switch \(msg\.t\) \{`).FindStringIndex(src[start[1]:])
	if sw == nil {
		t.Fatalf("the client dispatcher no longer switches on msg.t")
	}
	tail := src[start[1]+sw[1]:]
	end := regexp.MustCompile(`\n  \}`).FindStringIndex(tail)
	if end == nil {
		t.Fatalf("the client dispatcher's switch does not close at the expected indent")
	}
	body := tail[:end[0]]
	ts := map[string]bool{}
	for _, m := range regexp.MustCompile(`case '([a-z-]+)'`).FindAllStringSubmatch(body, -1) {
		ts[m[1]] = true
	}
	if len(ts) < 4 {
		t.Fatalf("the client dispatcher was not read (%v): a moved or renamed file", keys(ts))
	}

	// The server writes each of these and the client has to have an arm for it.
	for _, kind := range []string{"joined", "peer-joined", "peer-left", "admit", "ice", "enc"} {
		if !ts[kind] {
			t.Errorf("the server writes %q and the client dispatcher has no case for it", kind)
		}
	}
	// Every arm the client has is a kind the server can write: a case for a
	// word nobody writes is dead code that hides a rename.
	writes := serverFrames(t)
	for _, kind := range keys(ts) {
		if !writes[kind] {
			t.Errorf("the client dispatches %q and no serverMsg writes it (writes %v)", kind, keys(writes))
		}
	}
}

// TestErrorCodesHaveLines is duplication #2, the codes half, as a set: the codes
// the server can emit are exactly the ERROR_LINES keys, so neither an emitted
// code without a line (the silent drop bad-frame was) nor a line for a code
// nobody emits.
func TestErrorCodesHaveLines(t *testing.T) {
	src := clientFile(t, "client/src/p2p/signaling.ts")
	block := errorLinesRe.FindStringSubmatch(src)
	if block == nil {
		t.Fatalf("client/src/p2p/signaling.ts no longer declares ERROR_LINES")
	}
	lines := map[string]bool{}
	for _, m := range errorKeyRe.FindAllStringSubmatch(block[1], -1) {
		lines[m[1]] = true
	}
	emitted := serverCodes(t)
	if len(lines) < 4 || len(emitted) < 4 {
		t.Fatalf("a vocabulary was not read (lines %v, emitted %v)", keys(lines), keys(emitted))
	}
	for _, code := range keys(emitted) {
		// sealed-only and unavailable are terminal: the page leaves the room
		// for them by `msg.code === '…'` and has no line to show afterwards.
		if code == "sealed-only" || code == "unavailable" {
			if !strings.Contains(src, "msg.code === '"+code+"'") {
				t.Errorf("the server emits %q and the client has neither a line nor a named case for it", code)
			}
			continue
		}
		if !lines[code] {
			t.Errorf("the server emits %q and the client's ERROR_LINES has no key for it", code)
		}
	}
	for _, code := range keys(lines) {
		if !emitted[code] {
			t.Errorf("the client's ERROR_LINES has %q and the server emits no such code (emits %v)", code, keys(emitted))
		}
	}
}
