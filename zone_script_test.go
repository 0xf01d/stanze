package main

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

// A zone id crosses from the loader into a map's script, and both ends hold it
// to an alphabet. The loader's is `ZONE_ID` in client/src/zones.ts; the frame's
// is `ZONE_ID` in static/script-host.js. They are two files because the frame
// is a document of its own and can not import the client, and they are the same
// regexp because an id that is legal in a map must not be dropped after the
// trip. This is the test that keeps them one value: change either and the other
// has to follow.

var zoneIDIn = regexp.MustCompile(`(?m)ZONE_ID\s*=\s*(/\^.*?\$/)`)

// zoneAlphabet reads ZONE_ID out of one end: a page module named by its bare
// file name, or the frame, which stays at its one path.
func zoneAlphabet(t *testing.T, name string) string {
	t.Helper()
	raw := ""
	if strings.HasSuffix(name, ".js") {
		raw = mustRead(t, name)
	} else {
		raw = clientSrc(t, name)
	}
	m := zoneIDIn.FindStringSubmatch(raw)
	if m == nil {
		t.Fatalf("%s no longer declares ZONE_ID", name)
	}
	return m[1]
}

func TestZoneAlphabetIsOneValue(t *testing.T) {
	loader := zoneAlphabet(t, "zones.ts")
	frame := zoneAlphabet(t, "static/script-host.js")
	if loader != frame {
		t.Fatalf("the zone alphabet drifted:\n  zones.ts        %s\n  script-host.js  %s", loader, frame)
	}
	// The alphabet the contract names, so the doc and the code agree too.
	if loader != `/^[a-z0-9-]{1,32}$/` {
		t.Fatalf("the zone alphabet is %s, docs/WORLD_CONTRACT.md names /^[a-z0-9-]{1,32}$/", loader)
	}
}

// The bridge publishes the two members this tree implements for zone
// boundaries, and a map script calls them by those names. A rename in the frame
// with no rename here is a map that silently stops hearing its zones, so the
// names are pinned where a Go test can see them.
func TestBridgePublishesTheZoneMembers(t *testing.T) {
	raw, err := os.ReadFile("static/script-host.js")
	if err != nil {
		t.Fatalf("read the bridge: %v", err)
	}
	src := string(raw)
	for _, member := range []string{"onEnterZone: zoneOn('enter')", "onLeaveZone: zoneOn('leave')"} {
		if !strings.Contains(src, member) {
			t.Fatalf("static/script-host.js does not publish WA.room.%s", member)
		}
	}
	// And the message kind the page posts, which the frame's one listener has to
	// name or the boundary is dropped in silence.
	if !strings.Contains(src, "msg.k === 'zone'") {
		t.Fatal("static/script-host.js does not dispatch the 'zone' message kind")
	}
}

// The page side has to keep the host's message shape and the frame's in step:
// a `side` the host can send and the frame can not read is a boundary that
// disappears. The host's two words are pinned here because they are a wire
// value, not an internal one.
func TestZoneSidesAreTheWireWords(t *testing.T) {
	src := clientSrc(t, "scripthost.ts")
	if !strings.Contains(src, "side === 'leave' ? 'leave' : side === 'enter' ? 'enter' : ''") {
		t.Fatal("client/src/scripthost.ts no longer accepts exactly the sides 'enter' and 'leave'")
	}
	if !strings.Contains(src, "{ k: 'zone', side: dir, id: zoneId, name: shown }") {
		t.Fatal("client/src/scripthost.ts no longer posts the 'zone' message the frame reads")
	}
}
