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

// needPack skips when this binary has no client archive in it.
func needPack(t *testing.T) {
	t.Helper()
	if !packBuilt(packedFS) {
		t.Skip("no client artifacts in this tree: run ./build.sh artifacts")
	}
}

// needArtifact skips when a generated file the test reads is not there.
func needArtifact(t *testing.T, path string) {
	t.Helper()
	if st, err := os.Stat(path); err != nil || st.Size() == 0 {
		t.Skipf("%s is not there: run ./build.sh artifacts", path)
	}
}
