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
// The bounds WA.nav and WA.controls are held to exist twice and only twice: in
// the frame that runs a map's script (static/script-host.js) and in the page that
// talks to it (client/src/bounds.ts, and client/src/config.ts for the room id).
// The frame is sandboxed to `allow-scripts` alone, so its origin is opaque and it
// can not import the page's module; that is why its copy stays.
//
// The same shape zone_script_test.go uses for the zone alphabet: a link scheme
// the frame accepts and the page refuses (or the other way round) is a call that
// vanishes on one side of the trip with nothing erroring, which is exactly the
// fault a reviewer can not see in a diff.
func TestNavBoundsDoNotDrift(t *testing.T) {
	read := func(path string) string {
		t.Helper()
		raw, err := os.ReadFile(path)
		if err != nil {
			t.Fatalf("%s: %v", path, err)
		}
		return string(raw)
	}

	frame := read("static/script-host.js")
	page := clientSrc(t, "bounds.ts")
	config := clientSrc(t, "config.ts")

	// Each case is one bound as both ends write it. The frame's declaration has no
	// `export`, the page's does, so the two patterns differ only in that word.
	type bound struct {
		name  string
		frame string
		page  string
	}
	var cases []bound

	// The bounds both ends apply. The rate windows and the total hold cap are the
	// page's policy alone — the frame has no clock and no count — so they are not
	// compared here; what a script is refused for is the URL, the scheme, the room
	// alphabet and the hold's band, and those four are what can drift into a call
	// that vanishes.
	numbers := []string{
		"NAV_URL_MAX",
		"CONTROLS_HOLD_MS_MIN",
		"CONTROLS_HOLD_MS_MAX",
		"CONTROLS_HOLD_MS_DEFAULT",
	}
	for _, name := range numbers {
		cases = append(cases, bound{
			name,
			`const ` + name + ` = ([0-9e._+]+);`,
			`(?:export )?const ` + name + ` = ([0-9e._+]+);`,
		})
	}
	// The two regexps: a link's schemes and the room id's alphabet. Both are
	// spelled `const NAME = /.../;` on each end, with a flag the frame does not
	// need and the page's checker does.
	cases = append(cases,
		bound{
			"link schemes",
			`const NAV_SCHEMES = (/[^\n]+/i);`,
			`(?:export )?const NAV_SCHEMES = (/[^\n]+/i);`,
		},
		bound{
			"room id alphabet",
			`const NAV_ROOM = (/[^\n]+/);`,
			`(?:export )?const ROOM_RE = (/[^\n]+/);`,
		},
	)

	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			src := page
			if c.name == "room id alphabet" {
				// The room id names a hash fragment of the room before it names a
				// script call, so the loader owns it and `config.ts` declares it.
				src = config
			}
			f := regexp.MustCompile(c.frame).FindStringSubmatch(frame)
			if f == nil {
				t.Fatalf("static/script-host.js no longer states %s", c.name)
			}
			p := regexp.MustCompile(c.page).FindStringSubmatch(src)
			if p == nil {
				t.Fatalf("the page no longer states %s", c.name)
			}
			// The page writes its thousands with `_` and the frame does not, so the
			// two spellings are compared as numbers rather than as text: 30_000 and
			// 30000 are one bound, and the test is about the bound.
			plain := func(n string) string { return strings.ReplaceAll(n, "_", "") }
			if plain(f[1]) != plain(p[1]) {
				t.Fatalf("%s drifted: the frame says %s, the page says %s", c.name, f[1], p[1])
			}
		})
	}
}

// The bridge has to publish both halves, or a ported map gets a TypeError in its
// own console and no clue why — which is the fault #10 exists to remove. The two
// members this tree implements are pinned by name, and so is the message kind
// each one posts: a rename in the frame with no rename in the host is a call that
// disappears in silence.
func TestBridgePublishesNavAndControls(t *testing.T) {
	raw, err := os.ReadFile("static/script-host.js")
	if err != nil {
		t.Fatalf("read the bridge: %v", err)
	}
	src := string(raw)

	for _, member := range []string{"nav: {", "controls: {", "openTab:", "goToRoom:", "disablePlayerControls:", "restorePlayerControls:"} {
		if !strings.Contains(src, member) {
			t.Fatalf("static/script-host.js does not publish %q", member)
		}
	}
	for _, kind := range []string{"k: 'tab'", "k: 'room'", "k: 'hold'", "k: 'pri'"} {
		if !strings.Contains(src, kind) {
			t.Fatalf("static/script-host.js no longer posts %s", kind)
		}
	}

	page := clientSrc(t, "scripthost.ts")
	// `pri` is the one arm that takes no field: the message is the whole of a
	// restore, so it is pinned as the bare name it is.
	for _, arm := range []string{"tab(data) {", "room(data) {", "hold(data) {", "pri() {"} {
		if !strings.Contains(page, arm) {
			t.Fatalf("client/src/scripthost.ts no longer reads %q: the message would go nowhere", arm)
		}
	}
}

// WA.nav.openTab must never open a window outside a click. The page side is where
// that is true or false, so the test reads it: `window.open` may appear exactly
// once, in `openUrl`, and `openUrl` may be called from exactly one place,
// `openArmed`. A second call site would be a path from a script to a popup that
// no guest chose.
func TestOnlyAClickOpensATab(t *testing.T) {
	src := clientSrc(t, "navapi.ts")

	opens := regexp.MustCompile(`\.call\(window, url, '_blank', features\)`).FindAllString(src, -1)
	if len(opens) != 1 {
		t.Fatalf("client/src/navapi.ts calls window.open %d times: it must be exactly once, inside openUrl", len(opens))
	}
	if !strings.Contains(src, "function openUrl(") {
		t.Fatal("client/src/navapi.ts no longer has openUrl: the one call to window.open is not where the comment says")
	}
	// openUrl is called from openArmed and nowhere else. Both names are counted
	// as calls, so a second path has to be argued for rather than added.
	calls := regexp.MustCompile(`openUrl\(`).FindAllString(src, -1)
	if len(calls) != 2 {
		// One declaration and one call site.
		t.Fatalf("client/src/navapi.ts calls openUrl %d times: it must be declared once and called once", len(calls))
	}
	// And the one click handler is in the page that paints the button.
	if !strings.Contains(clientSrc(t, "roomworld.ts"), "openArmed();") {
		t.Fatal("client/src/roomworld.ts no longer calls openArmed from the link's click handler")
	}
}
