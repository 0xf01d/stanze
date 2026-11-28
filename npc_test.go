package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The three files a figure crosses, and none of them is a Go file: a map script
// asks with WA.room.addNpc, the bridge posts it, the bundled page draws it. That
// makes the feature one that can ship stale — the bundle is generated and the
// fixture is a static file — and a stale bundle is what shipped in #99. So the
// shipped artifacts are read here, the way world_art_test.go reads the map's art.
//
// The Go test can not prove a figure is drawn on a canvas; it proves the three
// halves are in the files the server serves, which is the part that goes missing.

func mustRead(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return string(b)
}

// The bridge publishes addNpc, and the message it posts is the one the host
// reads: a kind of `npc` carrying an id, a name and a place.
func TestScriptBridgePublishesAddNpc(t *testing.T) {
	js := mustRead(t, "static/script-host.js")
	call := regexp.MustCompile(`addNpc:\s*\(([^)]*)\)\s*=>[^}]*k:\s*'npc'`)
	if !call.MatchString(js) {
		t.Fatalf("static/script-host.js no longer publishes WA.room.addNpc posting k: 'npc'")
	}
	for _, field := range []string{"id:", "name:", "x:", "y:"} {
		if !strings.Contains(js, field) {
			t.Errorf("the npc message no longer carries %s", field)
		}
	}
}

// The bundled page carries the figures: the namespace they are drawn under and
// the ceiling on them. A missing one means static/app.js was not regenerated
// after client/src changed, which is the fault the last bundle shipped with.
// static/app.js is generated and gitignored, so a tree without it skips: the
// check is worth having after ./build.sh artifacts and worth nothing before it.
func TestBundleCarriesNpcFigures(t *testing.T) {
	needArtifact(t, "static/app.js")
	bundle := mustRead(t, "static/app.js")
	for _, needle := range []string{"npc:", "npcs", "figures"} {
		if !strings.Contains(bundle, needle) {
			t.Errorf("static/app.js does not carry %q: the bundle is stale, run npm --prefix client run build", needle)
		}
	}
	// The ceiling is one number on both sides of the channel: eight. It is
	// declared once in client/src/bounds.ts, and both the host that records a
	// request and the draw that places it import it rather than keeping a copy
	// that could drift. The frame's own `NPC_MAX` is not this one: a frame is
	// capped by its host, and static/script-host.js does not name a figure cap.
	bounds := mustRead(t, "client/src/bounds.ts")
	if !regexp.MustCompile(`NPC_MAX\s*=\s*8\b`).MatchString(bounds) {
		t.Error("client/src/bounds.ts no longer caps a script's figures at 8")
	}
	// The two strings a figure carries are bounded with it, in the same place,
	// because they cross the same channel: an id and a name sized differently on
	// either side is one figure the host keeps and the draw refuses.
	for _, name := range []string{"NPC_ID_MAX", "NPC_NAME_MAX"} {
		if !regexp.MustCompile(`\b` + name + `\s*=\s*\d`).MatchString(bounds) {
			t.Errorf("client/src/bounds.ts no longer declares %s", name)
		}
	}
	for _, module := range []string{"client/src/scripthost.ts", "client/src/npcs.ts"} {
		if !strings.Contains(mustRead(t, module), "NPC_MAX") {
			t.Errorf("%s does not name NPC_MAX: the cap is read from bounds.ts", module)
		}
	}
	// And a module that names it has to import it, never declare it: a second
	// `const NPC_MAX = 8` is the copy this test used to have to prove agreed.
	for _, module := range []string{"client/src/scripthost.ts", "client/src/npcs.ts"} {
		if regexp.MustCompile(`(?m)^(export )?const NPC_MAX\s*=`).MatchString(mustRead(t, module)) {
			t.Errorf("%s declares its own NPC_MAX instead of importing the one in bounds.ts", module)
		}
	}
	// The id slug and the name clean are the invariant this test exists for, and
	// they are one piece of code: `npcSlug` and `npcCleanName` live in bounds.ts
	// and the two modules that normalise a figure import them. A module that
	// declares its own is the second copy that used to be verified by a comment
	// saying the copies matched — and they did not.
	if !regexp.MustCompile(`(?m)^export function npcSlug\(`).MatchString(bounds) {
		t.Error("client/src/bounds.ts no longer declares npcSlug: the one id rule has no home")
	}
	if !regexp.MustCompile(`(?m)^export function npcCleanName\(`).MatchString(bounds) {
		t.Error("client/src/bounds.ts no longer declares npcCleanName: the one name rule has no home")
	}
	for _, module := range []string{"client/src/scripthost.ts", "client/src/npcs.ts"} {
		src := mustRead(t, module)
		for _, rule := range []string{"npcSlug", "npcCleanName"} {
			if !strings.Contains(src, rule) {
				t.Errorf("%s does not use %s: the rule is imported from bounds.ts", module, rule)
			}
			if regexp.MustCompile(`(?m)^(export )?(function|const) ` + rule + `\b`).MatchString(src) {
				t.Errorf("%s declares its own %s instead of importing the one in bounds.ts", module, rule)
			}
		}
	}
	// The frame can not import any of it, so its copy stays — and so the drift is
	// possible in exactly one place. What closes it is client/tools/npc-test.mjs:
	// it runs the shipped frame and the shipped page against one another and
	// asserts the same input arrives as the same figure. This checks that test is
	// still pointed at the shipped file, so the pin can not go quiet with a move.
	npcTest := mustRead(t, "client/tools/npc-test.mjs")
	if !strings.Contains(npcTest, "static/script-host.js") {
		t.Error("client/tools/npc-test.mjs no longer runs static/script-host.js: the frame's copy is unpinned")
	}
	if !strings.Contains(npcTest, "addNpc") {
		t.Error("client/tools/npc-test.mjs no longer asks the frame for a figure through addNpc")
	}
}

// The fixture map's script exercises the feature, including the case that must
// be bounded: a place past the far corner. A fixture that only asks for a figure
// inside the map would leave the clamp unread.
func TestFixtureScriptAsksForBoundedFigures(t *testing.T) {
	js := mustRead(t, "static/world/maps/fixture-script.js")
	asked := regexp.MustCompile(`WA\.room\.addNpc\(`).FindAllString(js, -1)
	if len(asked) < 3 {
		t.Fatalf("the scripted fixture asks for %d figures, want at least 3", len(asked))
	}
	if !strings.Contains(js, "99999") {
		t.Error("the fixture no longer asks for a place past the map, so the clamp is unexercised")
	}
	// The map the fixture belongs to must name the script, or the fixture is a
	// file nothing loads.
	tmj := mustRead(t, "static/world/maps/scripted.tmj")
	if !strings.Contains(tmj, "fixture-script.js") {
		t.Error("scripted.tmj no longer names fixture-script.js, so the fixture never runs")
	}
}
