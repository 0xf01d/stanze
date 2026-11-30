package main

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The four *_bounds_test.go files are drift pins and not bound guards. Each one
// compares the frame's copy of a bound with the page's copy for equality. It
// never compares a copy with an absolute value. So a change that widens both
// ends in one edit passes, and that is correct for what the pin is for: it
// catches one end that moved alone.
//
// A test that calls itself a bound guard gives a reviewer a promise it does not
// keep. This test holds the words each file uses to name what it does. A file
// whose header claims to guard a bound, or that checks an absolute value, fails
// here. The rule is in the report that the row cites.

// driftPinFiles are the four pins and no others.
var driftPinFiles = []string{
	"mapstate_bounds_test.go",
	"nav_bounds_test.go",
	"room_bounds_test.go",
	"ui_bounds_test.go",
}

// TestBoundsPinsAreDriftPins reads each file and checks two things. First, the
// header says the file compares two copies and calls that a drift pin. Second,
// the file compares no bound with a hard-coded value: every number it writes is
// a digit class in a regexp, and not a literal bound.
func TestBoundsPinsAreDriftPins(t *testing.T) {
	// A header is the comment block before the first func. The file name is
	// used to say which file failed.
	for _, name := range driftPinFiles {
		name := name
		t.Run(name, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join(".", name))
			if err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			src := string(raw)
			header := src
			if i := strings.Index(src, "\nfunc "); i >= 0 {
				header = src[:i]
			}
			// The header must name the pin for what it is.
			if !strings.Contains(header, "drift pin") {
				t.Fatalf("%s: the header does not call the file a drift pin: a pin that reads two copies for equality is not a bound guard", name)
			}
			// And it must say what it does not hold.
			if !strings.Contains(header, "widens") {
				t.Fatalf("%s: the header does not say that a change that widens both ends passes: a reviewer would read a guard", name)
			}
			// A bound guard would compare a copy with an absolute value. These
			// files have none: every bound is a capture group in one regexp.
			if regexp.MustCompile("(?:==|!=)\\s*['\"`]?\\d{2,}").MatchString(src) {
				t.Fatalf("%s: the file compares a bound with a literal value: it is a bound guard, and this list must hold only drift pins", name)
			}
			if regexp.MustCompile(`MustCompile\([^)]*` + "`" + `const \w+ = \(\d`).MatchString(src) {
				t.Fatalf("%s: the file anchors a literal bound in its regexp: it is a bound guard", name)
			}
		})
	}
}
