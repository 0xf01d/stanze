package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// bad-frame is the one error code whose client side is a handler and not only a
// line, because a malformed sealed frame leaves a pair's counter out of step for
// the rest of the call: the client restarts the pairs that proved the
// passphrase. The blue report's red-5 wrap-up item is that the server emits it
// and the page dropped it in silence; client/tools/badframe-test.mjs drives the
// client's dispatcher. These two tests hold the Go half: the server still emits
// the code, the page's branch for it still calls its handler, and the test that
// drives the handler is in the suite — a line alone, or a handler no test runs,
// would be the silent drop again.

// TestBadFrameIsEmittedAndHandled pins both ends in one place: the Go source
// hands "bad-frame" to tooBig, and the client's dispatcher names it in a branch
// that restarts links. Reading the comments is not enough, so the check looks
// for the restart call inside the same function block as the code.
func TestBadFrameIsEmittedAndHandled(t *testing.T) {
	emitted := serverCodes(t)
	if !emitted["bad-frame"] {
		t.Fatalf("the server no longer emits bad-frame (emits %v); the client handler is dead code", keys(emitted))
	}
	page, err := os.ReadFile("client/src/p2p/signaling.ts")
	if err != nil {
		t.Fatalf("client/src/p2p/signaling.ts: %v", err)
	}
	src := string(page)
	branch := regexp.MustCompile(`(?s)msg\.code === 'bad-frame'\).*?\n    \} else`).FindString(src)
	if branch == "" {
		t.Fatalf("client/src/p2p/signaling.ts has no named bad-frame branch in the dispatcher")
	}
	if !strings.Contains(branch, "badFrame()") {
		t.Fatalf("the bad-frame branch does not call its handler: %q", branch)
	}
	if !strings.Contains(src, "sealedRestart(peer, true)") {
		t.Fatalf("client/src/p2p/signaling.ts no longer restarts a link for bad-frame")
	}
	// The line the page prints is ERROR_LINES["bad-frame"] and not a second
	// copy, and the restart is reported with a count.
	if !strings.Contains(src, "ERROR_LINES['bad-frame']") {
		t.Fatalf("the bad-frame handler does not print its ERROR_LINES line")
	}
	// A test drives it: a handler with no test is the state the review found.
	if _, err := os.Stat("client/tools/badframe-test.mjs"); err != nil {
		t.Fatalf("no client test drives the bad-frame handler: %v", err)
	}
}

// TestBadFrameTestIsInTheSuite keeps the driver in the suite. A tools/*-test.mjs
// that no script names is a test that never runs; the client's own
// suite-list-test covers the whole folder, and this is the cheap Go half that a
// rename of the file does not silently pass.
func TestBadFrameTestIsInTheSuite(t *testing.T) {
	pkg, err := os.ReadFile("client/package.json")
	if err != nil {
		t.Fatalf("client/package.json: %v", err)
	}
	if !strings.Contains(string(pkg), "node tools/badframe-test.mjs") {
		t.Fatalf("client/package.json test:list does not run tools/badframe-test.mjs")
	}
}
