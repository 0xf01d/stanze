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
// The bounds `WA.room.load` and `WA.room.setTiles` are held to exist twice and
// only twice: in the frame that runs a map's script (static/script-host.js) and
// in the page that talks to it (client/src/bounds.ts). The frame is sandboxed to
// `allow-scripts` alone, so its origin is opaque and it can not import the page's
// module; that is why its copy stays.
//
// The shape is nav_bounds_test.go's and ui_bounds_test.go's, for the same reason:
// a cap the frame enforces and the page does not (or the other way round) is a
// call that vanishes on one side of the trip with nothing erroring, which is
// exactly the fault a reviewer can not see in a diff.
func TestRoomBoundsDoNotDrift(t *testing.T) {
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

	// Each case is one bound as both ends write it. The frame's declaration has
	// no `export`, the page's does, so the two patterns differ only in that word.
	// The rates and the record caps are the page's policy alone — the frame has
	// no clock and keeps no record — so they are not compared here; what a script
	// is refused for is the cap, the tile id ceiling and the layer alphabet, and
	// those three are what can drift into a call that vanishes.
	type bound struct {
		name  string
		frame string
		page  string
	}
	var cases []bound

	for _, name := range []string{"ROOM_LOAD_MAX", "ROOM_TILES_MAX", "ROOM_GID_MAX"} {
		cases = append(cases, bound{
			name,
			`const ` + name + ` = ([0-9a-fx_]+);`,
			`(?:export )?const ` + name + ` = ([0-9a-fx_]+);`,
		})
	}
	// The layer alphabet, spelled `const NAME = /.../;` on each end.
	cases = append(cases, bound{
		"layer alphabet",
		`const ROOM_LAYER = (/[^\n]+/);`,
		`(?:export )?const ROOM_LAYER = (/[^\n]+/);`,
	})

	for _, c := range cases {
		c := c
		t.Run(c.name, func(t *testing.T) {
			f := regexp.MustCompile(c.frame).FindStringSubmatch(frame)
			if f == nil {
				t.Fatalf("static/script-host.js no longer states %s", c.name)
			}
			p := regexp.MustCompile(c.page).FindStringSubmatch(page)
			if p == nil {
				t.Fatalf("the page no longer states %s", c.name)
			}
			// The page writes its thousands with `_` and the frame does not, and
			// the tile ceiling is written as hex on both ends: compared as text
			// after the one normalisation a number needs.
			plain := func(n string) string {
				return strings.ReplaceAll(strings.ToLower(n), "_", "")
			}
			fv, pv := plain(f[1]), plain(p[1])
			// 0x1fffffff is 536870911: one value, two spellings.
			hex := map[string]string{"0x1fffffff": "536870911"}
			if v, ok := hex[fv]; ok {
				fv = v
			}
			if v, ok := hex[pv]; ok {
				pv = v
			}
			if fv != pv {
				t.Fatalf("%s drifted: the frame says %s, the page says %s", c.name, f[1], p[1])
			}
		})
	}
}

// The bridge has to publish the two members this tree adds under `WA.room`, or a
// ported map gets a TypeError in its own console and no clue why. The names are
// pinned by name, and so is the message kind each one posts: a rename in the
// frame with no rename in the host is a call that disappears in silence.
//
// The third member this issue names, `onEnterZone`/`onLeaveZone`, is pinned by
// zone_script_test.go, where it already was: its delivery was true before the
// two members above existed.
func TestBridgePublishesRoomLoadAndSetTiles(t *testing.T) {
	raw, err := os.ReadFile("static/script-host.js")
	if err != nil {
		t.Fatalf("read the bridge: %v", err)
	}
	src := string(raw)

	for _, member := range []string{"load: roomLoad", "setTiles: roomTiles"} {
		if !strings.Contains(src, member) {
			t.Fatalf("static/script-host.js does not publish WA.room.%s", member)
		}
	}
	for _, kind := range []string{"k: 'rdl'", "k: 'rtl'"} {
		if !strings.Contains(src, kind) {
			t.Fatalf("static/script-host.js no longer posts %s", kind)
		}
	}

	page := clientSrc(t, "scripthost.ts")
	for _, arm := range []string{"rdl(data) {", "rtl(data) {"} {
		if !strings.Contains(page, arm) {
			t.Fatalf("client/src/scripthost.ts no longer reads %q: the message would go nowhere", arm)
		}
	}
}

// `WA.room.load` must never be a second router. The door's rule is
// `worky/part.ts` `doorTarget`, and the page half is `roomapi.ts`: the text a
// script wrote is handed to `enter` unchanged, so the only place a string becomes
// a room or a part is the one a map's own `exitUrl` already goes through.
//
// This reads the page half as text because the property is a shape and not a
// value: `loadRoom` may not call `URL`, may not read `location`, and may not
// write `location.hash`. A second router is exactly a fourth call that does.
func TestLoadHasNoRouterOfItsOwn(t *testing.T) {
	src := clientSrc(t, "roomapi.ts")
	for _, forbidden := range []string{"new URL(", "location.href", "location.hash", "decodeURIComponent"} {
		if strings.Contains(src, forbidden) {
			t.Fatalf("client/src/roomapi.ts contains %q: WA.room.load must use the door's rule and no second router", forbidden)
		}
	}
	// And the door is what it hands the text to: one call, by name.
	if !strings.Contains(src, "enter(text)") {
		t.Fatal("client/src/roomapi.ts no longer hands the bounded text to the door")
	}
}
