package main

import (
	"os"
	"testing"
)

// The client archive is generated and gitignored (#125), so a clone that has
// not run ./build.sh artifacts holds the placeholder README and nothing else.
// A test that serves the page or reads the bundle then has nothing to look at,
// and failing it would mean `go test ./...` needs a wasi-sdk and an npm install
// — the cost this shape exists to keep off the Go-only path.
//
// So those tests skip, and the message names the one command that turns them
// back on. CI runs the suite twice: once on a bare clone (these skipped, which
// is the promise being tested) and once after ./build.sh artifacts (these run,
// which is the coverage). A skip here is honest about what it did not check;
// a green failure-free run that silently checked nothing is the thing to avoid,
// which is why the reason is the command and not "skipped".

// needPack skips when this binary has no client archive in it. The leading word
// is `skip:` and not part of a sentence, because `go test` without -v prints a
// passed package's output and drops a skipped test's: the one line that must
// always reach a bare `go test` is the reason, so it starts with a word a reader
// can grep and stays a single line under 200 bytes (the longest package banner
// plus `name_test.go:NN: ` is under 60). A two-line message is split there, and
// the second line never prints without -v.
func needPack(t *testing.T) {
	t.Helper()
	if !packBuilt(packedFS) {
		t.Skip("skip: no client artifacts in this tree, run ./build.sh artifacts")
	}
}

// needArtifact skips when a generated file the test reads is not there. The
// reason is `skip: <path> is not there, run ./build.sh artifacts`, with the path
// relative to the tree for the same length reason as needPack.
func needArtifact(t *testing.T, path string) {
	t.Helper()
	if st, err := os.Stat(path); err != nil || st.Size() == 0 {
		t.Skipf("skip: %s is not there, run ./build.sh artifacts", path)
	}
}
