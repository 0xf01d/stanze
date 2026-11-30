package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// This file is a drift pin. It is not a bound guard. It compares the frame's
// copy of each bound with the page's copy, and it fails if the two differ. It
// does not compare a copy with an absolute value, so a change that widens both
// ends in one edit passes. That is correct for what this file does: it catches
// one end that moved alone.
//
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
func TestFrameBoundsDoNotDrift(t *testing.T) {
	read := func(path string) string {
		t.Helper()
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		return string(raw)
	}

	// Each case is one bound as both ends write it. The page's side accepts a
	// declaration with or without `export`: the export convention trims a name
	// nothing imports, and the rule the case pins is the value, not the visibility. The frame's expression is the
	// one that must not drift; the page's is the single declaration in bounds.ts
	// (or zones.ts for the zone fields, which the loader owns).
	cases := []struct {
		name  string
		frame string
		page  string
	}{
		{"state key alphabet", `const STATE_KEY = (?:\()?(/[^;\n]+)(?:\))?;`, `export const STATE_KEY = (/[^;\n]+);`},
		{"state string cap", `const STATE_TEXT_MAX = ([0-9e.+]+);`, `(?:export )?const STATE_TEXT_MAX = ([0-9e.+]+);`},
		{"state number cap", `const STATE_NUM_MAX = ([0-9e.+]+);`, `(?:export )?const STATE_NUM_MAX = ([0-9e.+]+);`},
		{"state key count", `const STATE_MAX = ([0-9e.+]+);`, `export const KEYS_MAX = ([0-9e.+]+);`},
		{"event name alphabet", `const EVENT_NAME = (/[^;\n]+);`, `export const EVENT_NAME = (/[^;\n]+);`},
		{"event payload cap", `const EVENT_MAX = ([0-9e.+]+);`, `export const EVENT_DATA_MAX = ([0-9e.+]+);`},
		{"zone id alphabet", `const ZONE_ID = (/[^;\n]+);`, `export const ZONE_ID = (/[^;\n]+);`},
		{"zone name cap", `const ZONE_NAME_MAX = ([0-9e.+]+);`, `export const ZONE_NAME_MAX = ([0-9e.+]+);`},
		// WA.player's bounds. A place a script may name, the speed band a move is
		// held to, and the sizes of the two lists it reads: every one of them is a
		// field a map's script chose, so the frame and the page have to agree or a
		// call that is legal on one side is dropped on the other.
		{"player place ceiling", `const PLAYER_POS_MAX = ([0-9e.+]+);`, `export const PLAYER_POS_MAX = ([0-9e.+]+);`},
		{"player speed floor", `const PLAYER_SPEED_MIN = ([0-9e.+]+);`, `export const PLAYER_SPEED_MIN = ([0-9e.+]+);`},
		{"player speed ceiling", `const PLAYER_SPEED_MAX = ([0-9e.+]+);`, `export const PLAYER_SPEED_MAX = ([0-9e.+]+);`},
		{"player listener count", `const PLAYER_HANDLERS = ([0-9e.+]+);`, `(?:export )?const PLAYER_HANDLERS = ([0-9e.+]+);`},
		{"player tag count", `const PLAYER_TAGS_MAX = ([0-9e.+]+);`, `export const PLAYER_TAGS_MAX = ([0-9e.+]+);`},
		{"player tag length", `const PLAYER_TAG_MAX = ([0-9e.+]+);`, `export const PLAYER_TAG_MAX = ([0-9e.+]+);`},
	}
	frame := read("static/script-host.js")
	page := clientSrc(t, "bounds.ts")
	zones := clientSrc(t, "zones.ts")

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

	// WA.player is four members and a place them where an author looks for them.
	// `moveTo` posting a kind the host does not read is a call that disappears in
	// silence, and `getPosition` reading a field the page never sends is a guest
	// who is always at 0,0, so both ends of the two names are pinned here: what
	// the frame publishes, what it posts, and what the page reads.
	for _, member := range []string{"getPosition:", "onPositionChange", "moveTo", "setProperty:", "getProperty:", "get tags()"} {
		if !regexp.MustCompile(regexp.QuoteMeta(member)).MatchString(frame) {
			t.Fatalf("static/script-host.js no longer publishes WA.player.%s", member)
		}
	}
	if !strings.Contains(frame, "k: 'mv'") {
		t.Fatal("static/script-host.js no longer posts the 'mv' move the host reads")
	}
	for _, kind := range []string{"msg.k === 'pos'", "msg.k === 'tags'"} {
		if !strings.Contains(frame, kind) {
			t.Fatalf("static/script-host.js does not dispatch %s", kind)
		}
	}
	host := clientSrc(t, "scripthost.ts")
	if !regexp.MustCompile(`(?m)^\s+mv\(data\)`).MatchString(host) {
		t.Fatal("client/src/scripthost.ts no longer reads the 'mv' message: a move would go nowhere")
	}
	// A move must be a goal on the walker and never an assignment: `playerapi.ts`
	// is the only place a place from a script may reach the walker, and it goes
	// through `Walker.moveTo`. An assignment there would be the teleport the wall
	// test in client/tools/player-api-test.mjs exists to refuse.
	api := clientSrc(t, "playerapi.ts")
	if !strings.Contains(api, "walker.moveTo(") {
		t.Fatal("client/src/playerapi.ts no longer routes a move through Walker.moveTo: it is not a walk any more")
	}
	if regexp.MustCompile(`walker\.(x|y)\s*=`).MatchString(api) {
		t.Fatal("client/src/playerapi.ts assigns a walker coordinate: a script could put a guest through a wall")
	}
	// And the walker itself must walk the goal through the collision grid rather
	// than write it, which is the other half of the same promise.
	world := clientSrc(t, "world.ts")
	if !regexp.MustCompile(`(?s)moveTo\(x: number, y: number, speed: number\).*?this\.goal = \{ x, y \}`).MatchString(world) {
		t.Fatal("client/src/world.ts Walker.moveTo no longer sets a goal: it has become a position write")
	}
	// `setProperty` is the same table as `WA.player.state` and not a second one:
	// one write path, one read path, in the frame's own file.
	for _, spelling := range []string{"setProperty: (key, value) => writePlayer(key, value)"} {
		if !strings.Contains(frame, spelling) {
			t.Fatalf("static/script-host.js no longer writes a property through the per-player table: %q", spelling)
		}
	}

	// A per-player write must never be sealed: pvSet is the one place it lands,
	// and it takes no peer. The guard is the absence of sealedSend in that arm,
	// which a future edit could add by accident.
	src := clientSrc(t, "mapstate.ts")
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
