package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"stanze/internal/artifact"
)

// dirWith is a client directory holding one module and one record, for the
// round trip below.
func dirWith(t *testing.T, module []byte, record string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, artifact.PQModule), module, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, artifact.PQRecordName), []byte(record), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

// The record of the key agreement module, as the server and the packer read it
// (internal/artifact). The refusal cases end to end are in
// artifact_integrity_test.go, against a real packer run and the real loader;
// these are the format itself, so a record an operator wrote by hand is read
// the way `sha256sum` wrote it would be.

func TestParsePQRecord(t *testing.T) {
	good := strings.Repeat("ab", 32)
	for _, tc := range []struct {
		name string
		text string
		ok   bool
	}{
		{"sha256sum's two spaces and a newline", good + "  pq.wasm\n", true},
		{"one space", good + " pq.wasm\n", true},
		{"no trailing newline", good + "  pq.wasm", true},
		{"uppercase hex is not the format", strings.ToUpper(good) + "  pq.wasm\n", false},
		{"a short digest", good[:60] + "  pq.wasm\n", false},
		{"a name we did not ask about", good + "  app.js\n", false},
		{"a path, not a name", good + "  static/pq.wasm\n", false},
		{"prose", "the module looked fine\n", false},
		{"empty", "", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := artifact.ParsePQRecord(tc.text)
			if tc.ok {
				if err != nil || got != good {
					t.Fatalf("ParsePQRecord(%q) = %q, %v; want the digest", tc.text, got, err)
				}
				return
			}
			if err == nil {
				t.Fatalf("ParsePQRecord(%q) accepted %q", tc.text, got)
			}
		})
	}
}

// TestPQRecordRoundTrip is the pair of functions build.sh depends on: the text
// it writes is the text the check reads.
func TestPQRecordRoundTrip(t *testing.T) {
	data := []byte("\x00asm\x01\x00\x00\x00a build\n")
	line := artifact.PQRecordLines(data)
	if _, err := artifact.ParsePQRecord(line); err != nil {
		t.Fatalf("the record build.sh writes is not one the check reads: %v (%q)", err, line)
	}
	if err := artifact.CheckPQModule(dirWith(t, data, line)); err != nil {
		t.Fatalf("a module and the record for it were refused: %v", err)
	}
}
