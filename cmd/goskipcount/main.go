// goskipcount reads a `go test -json` log and fails on any test that skipped.
//
// The CI steps that run the Go suite with the client artifacts in place ("vet
// and test" and "race") are meant to run every test the artifacts gate. A skip
// there is a bug, and the guard that used to look for it grepped one sentence out
// of the human output, in a pattern no reason in this tree matched: it never
// fired, and the step stayed green with the archive missing. This reads the
// structured events instead — `Action: "skip"` is what `go test -json` writes for
// a test that called t.Skip, whatever its reason, at any -v setting — so the
// guard cannot depend on wording, line wrapping, or whether a reason reached
// stdout.
//
//	go run ./cmd/goskipcount -log /tmp/test.json [-v]
//
// Exit 0 when no test skipped, 1 when one did (each is named, with its package),
// and 2 when the log cannot be read — a guard that cannot see its input fails
// closed rather than passing.
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"os"
	"sort"
)

// event is the part of a `go test -json` line this tool reads.
type event struct {
	Action  string
	Package string
	Test    string
}

// skipped is one test that did not run, named for the failure message.
type skipped struct {
	Package string
	Test    string
}

// skippedTests reads a `go test -json` stream and returns the tests that
// skipped, sorted, and the number of events read (so a caller can tell an empty
// log from a log with nothing to skip).
//
// A line that is not a JSON event is ignored: `go test` may interleave a
// `# package` build error or another tool's output into the same stream, and a
// build failure is already red on the caller's exit status.
//
// Only events that name a `Test` are counted. `go test -json` also writes an
// `Action: "skip"` with no Test for a package that has no test files (`? pkg
// [no test files]`), and that is not a test that skipped: counting six of them
// in this module's own `./...` is what the first version did.
func skippedTests(r io.Reader) ([]skipped, int, error) {
	var out []skipped
	events := 0
	sc := bufio.NewScanner(r)
	// A test's output line is bounded by the JSON encoding of one line of its
	// output; 1 MiB is far over any of them and still a bound.
	sc.Buffer(make([]byte, 64*1024), 1024*1024)
	for sc.Scan() {
		var e event
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil {
			continue
		}
		events++
		if e.Action != "skip" || e.Test == "" {
			continue
		}
		out = append(out, skipped{Package: e.Package, Test: e.Test})
	}
	if err := sc.Err(); err != nil {
		return nil, events, err
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Package != out[j].Package {
			return out[i].Package < out[j].Package
		}
		return out[i].Test < out[j].Test
	})
	return out, events, nil
}

func main() {
	log := flag.String("log", "", "the `go test -json` log to read")
	verbose := flag.Bool("v", false, "name every skipped test on stderr")
	flag.Parse()
	if *log == "" {
		fmt.Fprintln(os.Stderr, "goskipcount: -log is required")
		os.Exit(2)
	}
	f, err := os.Open(*log)
	if err != nil {
		fmt.Fprintf(os.Stderr, "goskipcount: %v\n", err)
		os.Exit(2)
	}
	defer f.Close()

	skips, events, err := skippedTests(f)
	if err != nil {
		fmt.Fprintf(os.Stderr, "goskipcount: reading %s: %v\n", *log, err)
		os.Exit(2)
	}
	if events == 0 {
		fmt.Fprintf(os.Stderr, "goskipcount: %s holds no test events; the run did not happen\n", *log)
		os.Exit(2)
	}
	if len(skips) == 0 {
		fmt.Printf("goskipcount: %d events, no test skipped\n", events)
		return
	}
	if *verbose {
		for _, s := range skips {
			fmt.Fprintf(os.Stderr, "skipped: %s %s\n", s.Package, s.Test)
		}
	}
	fmt.Fprintf(os.Stderr, "goskipcount: %d test(s) skipped; with the artifacts in place every gated test should have run\n", len(skips))
	os.Exit(1)
}
