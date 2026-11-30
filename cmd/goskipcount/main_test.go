package main

import (
	"strings"
	"testing"
)

// The guard must answer "did any test skip" from the events and not from the
// text of a reason: that wording is what the old CI grep was pinned to, and it
// matched nothing.

func TestSkippedTestsNamesEverySkip(t *testing.T) {
	log := strings.Join([]string{
		`{"Action":"start","Package":"stanze"}`,
		`{"Action":"run","Package":"stanze","Test":"TestRuns"}`,
		`{"Action":"pass","Package":"stanze","Test":"TestRuns"}`,
		`{"Action":"run","Package":"stanze","Test":"TestWorldFolderIsRouted"}`,
		`{"Action":"output","Package":"stanze","Test":"TestWorldFolderIsRouted","Output":"    world_test.go:18: skip: no client artifacts in this tree, run ./build.sh artifacts\n"}`,
		`{"Action":"skip","Package":"stanze","Test":"TestWorldFolderIsRouted"}`,
		`{"Action":"run","Package":"stanze","Test":"TestSfxFolderIsRouted"}`,
		`{"Action":"skip","Package":"stanze","Test":"TestSfxFolderIsRouted"}`,
		`{"Action":"pass","Package":"stanze"}`,
	}, "\n")
	got, events, err := skippedTests(strings.NewReader(log))
	if err != nil {
		t.Fatalf("skippedTests: %v", err)
	}
	if events != 9 {
		t.Errorf("events = %d, want 9 (every JSON line, output included)", events)
	}
	want := []string{"TestSfxFolderIsRouted", "TestWorldFolderIsRouted"}
	if len(got) != len(want) {
		t.Fatalf("skips = %v, want %v", got, want)
	}
	for i, s := range got {
		if s.Package != "stanze" || s.Test != want[i] {
			t.Errorf("skip %d = %s %s, want stanze %s", i, s.Package, s.Test, want[i])
		}
	}
}

// A skip is a skip whatever its reason says, and the guard does not read the
// reason at all: the reason here names no command and it is still counted.
func TestSkippedTestsIgnoresTheReason(t *testing.T) {
	log := strings.Join([]string{
		`{"Action":"output","Package":"stanze","Test":"TestX","Output":"    x_test.go:9: skipped because the moon is full\n"}`,
		`{"Action":"skip","Package":"stanze","Test":"TestX"}`,
	}, "\n")
	got, _, err := skippedTests(strings.NewReader(log))
	if err != nil {
		t.Fatalf("skippedTests: %v", err)
	}
	if len(got) != 1 || got[0].Test != "TestX" {
		t.Fatalf("skips = %v, want TestX", got)
	}
}

func TestSkippedTestsCleanRun(t *testing.T) {
	log := strings.Join([]string{
		`{"Action":"run","Package":"stanze","Test":"TestA"}`,
		`{"Action":"pass","Package":"stanze","Test":"TestA"}`,
		`{"Action":"pass","Package":"stanze"}`,
	}, "\n")
	got, events, err := skippedTests(strings.NewReader(log))
	if err != nil || len(got) != 0 || events != 3 {
		t.Fatalf("got %v, %d events, %v; want no skips, 3 events", got, events, err)
	}
}

// `go test -json` writes `Action: "skip"` with no Test for a package that has no
// test files. That is not a test that skipped: counting it would make every
// clean run of `./...` red, because this module has six such packages.
func TestSkippedTestsIgnoresPackagesWithNoTestFiles(t *testing.T) {
	log := strings.Join([]string{
		`{"Action":"skip","Package":"stanze/cmd/x","Output":"?   \tstanze/cmd/x\t[no test files]\n"}`,
		`{"Action":"run","Package":"stanze","Test":"TestA"}`,
		`{"Action":"pass","Package":"stanze","Test":"TestA"}`,
	}, "\n")
	got, events, err := skippedTests(strings.NewReader(log))
	if err != nil {
		t.Fatalf("skippedTests: %v", err)
	}
	if len(got) != 0 || events != 3 {
		t.Fatalf("got %v, %d events; want no skips, 3 events", got, events)
	}
}

// Text that is not an event is not an event: a build error line in the same
// stream must not be read as JSON, and must not be read as a skip.
func TestSkippedTestsSkipsNonJSON(t *testing.T) {
	log := "# stanze\n./main.go:3:2: undefined: x\n"
	got, events, err := skippedTests(strings.NewReader(log))
	if err != nil {
		t.Fatalf("skippedTests: %v", err)
	}
	if len(got) != 0 || events != 0 {
		t.Fatalf("got %v, %d events; want none", got, events)
	}
}
