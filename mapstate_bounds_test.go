package main

import (
	"os"
	"regexp"
	"strconv"
	"testing"
)

// The bounds a map script's WA.state variables are held to live in three files,
// because a value crosses three boundaries: the frame a script writes into
// (static/script-host.js), the page that forwards it (client/src/scripthost.ts)
// and the page that adopts it from a peer (client/src/mapstate.ts). They have to
// be the same number in all three, or a value one hop accepts is dropped by the
// next and a map degrades with no error anywhere. This test reads the three files
// as text and fails when one of them drifts.
//
// It is the shape world_art_test.go uses for the atlas geometry: the bytes on
// disk are the contract, and a copy that disagrees is a failed build and not a
// review note.
func TestStateBoundsAgree(t *testing.T) {
	read := func(path string) string {
		t.Helper()
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		return string(raw)
	}

	// Each pattern is one bound as it is written in that file. A file that stops
	// stating a bound fails here rather than at a guest.
	cases := []struct {
		name string
		file string
		re   string
		want string
	}{
		{"frame key alphabet", "static/script-host.js", `const STATE_KEY = (/[^\n]+/);`, "/^[A-Za-z0-9_.-]{1,32}$/"},
		{"host key alphabet", "client/src/scripthost.ts", `const STATE_KEY = (/[^\n]+/);`, "/^[A-Za-z0-9_.-]{1,32}$/"},
		{"page key alphabet", "client/src/mapstate.ts", `const KEY_RE = (/[^\n]+/);`, "/^[A-Za-z0-9_.-]{1,32}$/"},
		{"frame key count", "static/script-host.js", `const STATE_MAX = (\d+);`, "64"},
		{"host key count", "client/src/scripthost.ts", `const STATE_LIST_MAX = (\d+);`, "64"},
		{"page key count", "client/src/mapstate.ts", `const KEYS_MAX = (\d+);`, "64"},
		{"frame string cap", "static/script-host.js", `const STATE_TEXT_MAX = (\d+);`, "256"},
		{"host string cap", "client/src/scripthost.ts", `const STATE_TEXT_MAX = (\d+);`, "256"},
		{"page string cap", "client/src/mapstate.ts", `const TEXT_MAX = (\d+);`, "256"},
		{"frame number cap", "static/script-host.js", `const STATE_NUM_MAX = ([0-9e.+]+);`, "1e9"},
		{"host number cap", "client/src/scripthost.ts", `const STATE_NUM_MAX = ([0-9e.+]+);`, "1e9"},
		{"page number cap", "client/src/mapstate.ts", `const NUM_MAX = ([0-9e.+]+);`, "1e9"},
		{"page counter cap", "client/src/mapstate.ts", `const COUNT_MAX = ([0-9e.+]+);`, "1e9"},
		{"page write rate", "client/src/mapstate.ts", `const WRITES_PER_SEC = (\d+);`, "10"},
	}
	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			m := regexp.MustCompile(c.re).FindStringSubmatch(read(c.file))
			if m == nil {
				t.Fatalf("%s no longer states %s", c.file, c.name)
			}
			got := m[1]
			if got != c.want {
				t.Fatalf("%s: %s is %s, want %s (the three files must agree)", c.file, c.name, got, c.want)
			}
		})
	}

	// The two halves of the bridge have to be published, or a ported map gets a
	// TypeError in its own console and no clue why.
	frame := read("static/script-host.js")
	for _, member := range []string{"state: {", "player: {", "loadVariable:", "saveVariable:", "onVariableChange:"} {
		if !regexp.MustCompile(regexp.QuoteMeta(member)).MatchString(frame) {
			t.Fatalf("static/script-host.js no longer publishes %q", member)
		}
	}

	// A per-player write must never be sealed: pvSet is the one place it lands,
	// and it takes no peer. The guard is the absence of sealedSend in that arm,
	// which a future edit could add by accident.
	page := read("client/src/mapstate.ts")
	pv := regexp.MustCompile(`(?s)export function pvSet\(.*?\n}`).FindString(page)
	if pv == "" {
		t.Fatal("client/src/mapstate.ts no longer has pvSet")
	}
	if regexp.MustCompile(`sealedSend`).MatchString(pv) {
		t.Fatal("pvSet seals a frame: a per-player variable must never cross a pair")
	}

	// And the counter is a number, never coerced: a string that looks like one
	// would let a carelessly built frame order against a real write.
	stIn := regexp.MustCompile(`(?s)export function stIn\(.*?\n}`).FindString(page)
	if stIn == "" {
		t.Fatal("client/src/mapstate.ts no longer has stIn")
	}
	if !regexp.MustCompile(`typeof c !== 'number'`).MatchString(stIn) {
		t.Fatal("stIn no longer checks the counter's type: Number() coercion would accept \"3\"")
	}
	_ = strconv.Itoa(0)
}
