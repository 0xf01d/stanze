package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// The page names its own assets, and the server only serves the names it knows:
// assetNames() for a file at the root, folderNames() (plus the drawings) for a
// folder. Those two lists are hand written and the page is hand written, so a
// reference can outlive the route or a route can be dropped while the page still
// asks for it. /brand.js was in exactly that state: served, referenced by
// static/index.html, and asserted by no test in the tree that ships.
//
// A live-server check can not catch this from a unit test, so the page and the
// route tables are compared here instead: every same-origin URL static/index.html
// names must be one the server would answer.

var refRE = regexp.MustCompile(`(?:src|href)="(/[^"]*)"`)

// sameOriginPath trims the query and the fragment: the route ignores both, so a
// cache buster is not a different file.
func sameOriginPath(ref string) (string, bool) {
	if !strings.HasPrefix(ref, "/") || strings.HasPrefix(ref, "//") {
		return "", false
	}
	if i := strings.IndexAny(ref, "?#"); i >= 0 {
		ref = ref[:i]
	}
	ref = strings.TrimPrefix(ref, "/")
	if ref == "" {
		return "", false // the page itself, served by the "/" route
	}
	return ref, true
}

// servedName says whether a root-relative name is one the server answers: a
// listed asset, the worklet bundle it builds, or a file inside a served folder.
func servedName(name string) bool {
	for _, a := range assetNames() {
		if a == name {
			return true
		}
	}
	if name == workletBundle {
		return true
	}
	dir, _, ok := strings.Cut(name, "/")
	if !ok {
		return false
	}
	if dir == "openmoji" {
		return true
	}
	for _, d := range folderNames() {
		if d == dir {
			return true
		}
	}
	return false
}

func TestIndexReferencesOnlyServedNames(t *testing.T) {
	page, err := os.ReadFile("static/index.html")
	if err != nil {
		t.Fatalf("static/index.html: %v", err)
	}
	refs := refRE.FindAllStringSubmatch(string(page), -1)
	if len(refs) == 0 {
		t.Fatal("static/index.html names no local asset: the matcher is wrong, not the page")
	}
	seen := 0
	for _, m := range refs {
		name, ok := sameOriginPath(m[1])
		if !ok {
			continue
		}
		seen++
		if !servedName(name) {
			t.Errorf("static/index.html asks for /%s and no route serves it: add it to assetNames() or the folder it lives in", name)
		}
	}
	if seen == 0 {
		t.Fatal("no same-origin reference was checked")
	}
}

// The other direction, for the one file this was filed about: a name in
// assetNames() that the page loads as a script or a stylesheet must still be
// named by the page, so removing the reference is noticed too. Only the two that
// the page can not do without are pinned here.
func TestIndexNamesTheEntryScripts(t *testing.T) {
	page := mustRead(t, "static/index.html")
	for _, want := range []string{`src="/app.js`, `src="/brand.js"`, `href="/style.css`} {
		if !strings.Contains(page, want) {
			t.Errorf("static/index.html no longer carries %s", want)
		}
	}
}
