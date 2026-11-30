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
// WA.ui is held to the same shape WA.nav is (nav_bounds_test.go): the numbers and
// the id alphabet exist twice, once in the frame that runs a map's script
// (static/script-host.js) and once in the page that talks to it
// (client/src/bounds.ts), because the frame is sandboxed to `allow-scripts` alone
// and can not import the page's module: a text cap the frame cuts at 500 and the
// page cuts at 400 is a message that arrives at the page already shorter than the
// map wrote and shorter again after it, with nothing erroring on either side.
func TestUiBoundsDoNotDrift(t *testing.T) {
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

	// Each case is one bound as both ends write it. The frame's declaration has no
	// `export`, the page's does, so the two patterns differ only in that word. The
	// page writes its thousands with `_` and the frame does not, so the two
	// spellings are compared as numbers rather than as text.
	numbers := []string{"UI_TEXT_MAX", "UI_LABEL_MAX", "UI_BUTTONS_MAX", "UI_PANELS_MAX", "UI_ROWS_MAX"}
	for _, name := range numbers {
		name := name
		t.Run(name, func(t *testing.T) {
			f := regexp.MustCompile(`const ` + name + ` = ([0-9e._+]+);`).FindStringSubmatch(frame)
			if f == nil {
				t.Fatalf("static/script-host.js no longer states %s", name)
			}
			p := regexp.MustCompile(`export const ` + name + ` = ([0-9e._+]+);`).FindStringSubmatch(page)
			if p == nil {
				t.Fatalf("client/src/bounds.ts no longer states %s", name)
			}
			plain := func(n string) string { return strings.ReplaceAll(n, "_", "") }
			if plain(f[1]) != plain(p[1]) {
				t.Fatalf("%s drifted: the frame says %s, the page says %s", name, f[1], p[1])
			}
		})
	}

	// The id alphabet is a regexp on each end, spelled `const NAME = /.../;` with
	// the page's `export` in front. A character the frame accepts and the page
	// refuses is an id a map can register and never remove.
	t.Run("id alphabet", func(t *testing.T) {
		f := regexp.MustCompile(`const UI_ID = (/[^\n]+/);`).FindStringSubmatch(frame)
		if f == nil {
			t.Fatal("static/script-host.js no longer states the UI id alphabet")
		}
		p := regexp.MustCompile(`(?:export )?const UI_ID = (/[^\n]+/);`).FindStringSubmatch(page)
		if p == nil {
			t.Fatal("client/src/bounds.ts no longer states the UI id alphabet")
		}
		if f[1] != p[1] {
			t.Fatalf("the UI id alphabet drifted: the frame says %s, the page says %s", f[1], p[1])
		}
	})
}

// The bridge has to publish the two members this tree implements, and the message
// kind each one posts, or a ported map gets a TypeError in its own console and no
// clue why — which is the fault #9 exists to remove. A rename on one side is a
// call that disappears in silence, so both names are pinned here.
func TestBridgePublishesUiMembers(t *testing.T) {
	raw, err := os.ReadFile("static/script-host.js")
	if err != nil {
		t.Fatalf("read the bridge: %v", err)
	}
	src := string(raw)

	for _, member := range []string{"ui: {", "openPopup", "closePopup", "registerMenuCommand"} {
		if !strings.Contains(src, member) {
			t.Fatalf("static/script-host.js does not publish %q", member)
		}
	}
	// The kinds the frame posts and the one it reads back. `pick` is the click the
	// page sends; the other three are the frame's own requests.
	for _, kind := range []string{"k: 'pop'", "k: 'unpop'", "k: 'menu'", "k: 'unmenu'"} {
		if !strings.Contains(src, kind) {
			t.Fatalf("static/script-host.js no longer posts %s", kind)
		}
	}
	if !strings.Contains(src, "msg.k === 'pick'") {
		t.Fatal("static/script-host.js does not dispatch the 'pick' message kind")
	}

	// The refused members are published, not absent: a ported map that calls one
	// keeps running and its author gets a reason. A member that silently vanished
	// from this list is a TypeError in a map that used to work here.
	for _, refused := range []string{"displayActionMessage", "openModal", "website"} {
		if !strings.Contains(src, refused) {
			t.Fatalf("static/script-host.js no longer refuses %q in writing", refused)
		}
	}
}

// The page's end has to read every kind the frame posts, or a request goes
// nowhere: the same check zone_script_test.go makes for a boundary. The four arms
// are pinned by name because they are the wire, not internals.
func TestHostReadsTheUiKinds(t *testing.T) {
	src := clientSrc(t, "scripthost.ts")
	for _, arm := range []string{"pop(data) {", "unpop(data) {", "menu(data) {", "unmenu(data) {"} {
		if !strings.Contains(src, arm) {
			t.Fatalf("client/src/scripthost.ts no longer reads %q: the message would go nowhere", arm)
		}
	}
	// The one message the page posts back into the frame.
	if !strings.Contains(src, "win.postMessage({ k: 'pick', id: at, b: which }, '*')") {
		t.Fatal("client/src/scripthost.ts no longer posts the 'pick' message the frame reads")
	}
}

// The one link a box may carry goes through the same allowlist a tab does, and
// this is the proof it is the same function and not a second one written beside
// it: the page's box is bounded by `navUrl` from `bounds.ts`, imported. A second
// regexp in uiapi.ts would be a rule that could drift looser than the one that
// opens windows.
func TestUiBoxUsesTheOneUrlAllowlist(t *testing.T) {
	src := clientSrc(t, "uiapi.ts")
	if !strings.Contains(src, "navUrl(link)") {
		t.Fatal("client/src/uiapi.ts no longer checks a box's link with navUrl")
	}
	// No scheme test of its own, and no HTTP/HOST pattern anywhere in the file.
	if regexp.MustCompile(`\^https?`).MatchString(src) {
		t.Fatal("client/src/uiapi.ts writes its own scheme allowlist; it must import navUrl")
	}
}
