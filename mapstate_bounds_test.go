package main

import (
	"os"
	"regexp"
	"testing"
)

// The bounds of the scripting channel exist twice and only twice: in the frame
// that runs a map's script (static/script-host.js) and in the page that talks to
// it (client/src/bounds.ts). The frame can not import the page's copy — it is
// sandboxed to `allow-scripts` alone, so its origin is opaque and an import would
// be a second artifact to go stale — and that is why its copy stays.
//
// The page's copy used to be three copies, in scripthost.ts, mapstate.ts and
// events.ts, and this test scraped all three to prove they agreed. A test that
// reads source text to compare a value with itself is a sign the source should
// not repeat itself: those three import one file now, so what is left is the
// comparison that still has two ends. That is what is asserted below.
//
// It is the shape world_art_test.go uses for the atlas geometry: the bytes on
// disk are the contract, and a copy that disagrees is a failed build and not a
// review note.
func TestFrameBoundsAreThePageBounds(t *testing.T) {
	read := func(path string) string {
		t.Helper()
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		return string(raw)
	}

	// Each case is one bound as both ends write it. The frame's expression is the
	// one that must not drift; the page's is the single declaration in bounds.ts
	// (or zones.ts for the zone fields, which the loader owns).
	cases := []struct {
		name  string
		frame string
		page  string
	}{
		{"state key alphabet", `const STATE_KEY = (?:\()?(/[^;\n]+)(?:\))?;`, `export const STATE_KEY = (/[^;\n]+);`},
		{"state string cap", `const STATE_TEXT_MAX = ([0-9e.+]+);`, `export const STATE_TEXT_MAX = ([0-9e.+]+);`},
		{"state number cap", `const STATE_NUM_MAX = ([0-9e.+]+);`, `export const STATE_NUM_MAX = ([0-9e.+]+);`},
		{"state key count", `const STATE_MAX = ([0-9e.+]+);`, `export const KEYS_MAX = ([0-9e.+]+);`},
		{"event name alphabet", `const EVENT_NAME = (/[^;\n]+);`, `export const EVENT_NAME = (/[^;\n]+);`},
		{"event payload cap", `const EVENT_MAX = ([0-9e.+]+);`, `export const EVENT_DATA_MAX = ([0-9e.+]+);`},
		{"zone id alphabet", `const ZONE_ID = (/[^;\n]+);`, `export const ZONE_ID = (/[^;\n]+);`},
		{"zone name cap", `const ZONE_NAME_MAX = ([0-9e.+]+);`, `export const ZONE_NAME_MAX = ([0-9e.+]+);`},
	}
	frame := read("static/script-host.js")
	page := read("client/src/bounds.ts")
	zones := read("client/src/zones.ts")

	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			src := page
			if c.name == "zone id alphabet" || c.name == "zone name cap" {
				// The loader owns the zone fields: a zone id names a hash fragment
				// of the room before it names a script handler.
				src = zones
			}
			f := regexp.MustCompile(c.frame).FindStringSubmatch(frame)
			if f == nil {
				t.Fatalf("static/script-host.js no longer states %s", c.name)
			}
			p := regexp.MustCompile(c.page).FindStringSubmatch(src)
			if p == nil {
				t.Fatalf("the page no longer states %s", c.name)
			}
			if f[1] != p[1] {
				t.Fatalf("%s drifted: the frame says %s, the page says %s", c.name, f[1], p[1])
			}
		})
	}

	// A chat line's two fields are a table in the frame rather than two names, so
	// they are read as one shape. They are the page's CHAT_NAME_MAX and
	// CHAT_TEXT_MAX: a line the room log would cut is a line a script is handed.
	chat := []struct {
		field string
		bound string
	}{
		{"name", `export const CHAT_NAME_MAX = ([0-9e.+]+);`},
		{"text", `export const CHAT_TEXT_MAX = ([0-9e.+]+);`},
	}
	table := regexp.MustCompile(`const BOUNDS = \{ name: ([0-9e.+]+), text: ([0-9e.+]+) \};`)
	f := table.FindStringSubmatch(frame)
	if f == nil {
		t.Fatal("static/script-host.js no longer states the chat bounds as one table")
	}
	for i, c := range chat {
		p := regexp.MustCompile(c.bound).FindStringSubmatch(page)
		if p == nil {
			t.Fatalf("client/src/bounds.ts no longer states the chat %s cap", c.field)
		}
		if f[i+1] != p[1] {
			t.Fatalf("the chat %s cap drifted: the frame says %s, the page says %s", c.field, f[i+1], p[1])
		}
	}

	// The two halves of the bridge have to be published, or a ported map gets a
	// TypeError in its own console and no clue why.
	for _, member := range []string{"state: {", "player: {", "loadVariable:", "saveVariable:", "onVariableChange:"} {
		if !regexp.MustCompile(regexp.QuoteMeta(member)).MatchString(frame) {
			t.Fatalf("static/script-host.js no longer publishes %q", member)
		}
	}

	// A per-player write must never be sealed: pvSet is the one place it lands,
	// and it takes no peer. The guard is the absence of sealedSend in that arm,
	// which a future edit could add by accident.
	src := read("client/src/mapstate.ts")
	pv := regexp.MustCompile(`(?s)export function pvSet\(.*?\n}`).FindString(src)
	if pv == "" {
		t.Fatal("client/src/mapstate.ts no longer has pvSet")
	}
	if regexp.MustCompile(`sealedSend`).MatchString(pv) {
		t.Fatal("pvSet seals a frame: a per-player variable must never cross a pair")
	}

	// And the counter is a number, never coerced: a string that looks like one
	// would let a carelessly built frame order against a real write.
	stIn := regexp.MustCompile(`(?s)export function stIn\(.*?\n}`).FindString(src)
	if stIn == "" {
		t.Fatal("client/src/mapstate.ts no longer has stIn")
	}
	if !regexp.MustCompile(`typeof c !== 'number'`).MatchString(stIn) {
		t.Fatal("stIn no longer checks the counter's type: Number() coercion would accept \"3\"")
	}
}
