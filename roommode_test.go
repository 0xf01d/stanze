package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// The mode of a room is decided once, by the join that makes it, and every join
// after that is told the room's answer. This is the whole point of the issue: two
// people in one room can no longer look at two different apps, because the app is
// a property of the room and not a preference in one browser.
func TestRoomModeIsWrittenOnceByTheMakingJoin(t *testing.T) {
	h := newTestHub(t)

	made, err := h.joinMode("studio", newPeer(), "", roomModeCall)
	if err != nil {
		t.Fatalf("join with a mode: %v", err)
	}
	if made.mode != roomModeCall {
		t.Fatalf("a room asked for as a call is %q", made.mode)
	}

	// A second join asks for the other mode and is seated anyway. The room was
	// decided; the guest does not get a vote.
	second, err := h.joinMode("studio", newPeer(), "", roomModeWorld)
	if err != nil {
		t.Fatalf("second join: %v", err)
	}
	if second.mode != roomModeCall {
		t.Fatalf("a later join changed the room to %q", second.mode)
	}
	if second != made {
		t.Fatal("a second join made a second room")
	}

	// No mode at all is the default, which is world.
	plain, err := h.joinMode("office", newPeer(), "", "")
	if err != nil {
		t.Fatalf("join with no mode: %v", err)
	}
	if plain.mode != roomModeDefault {
		t.Fatalf("a room made with no mode is %q, want the default", plain.mode)
	}
	if roomModeDefault != roomModeWorld {
		t.Fatalf("the default mode is %q, want the world", roomModeDefault)
	}
}

// A mode that is not one of the two words is a refused join and never a repaired
// one. Repairing it would let a client that spells the mode wrong land in a room
// of the other kind and call the result the room's answer.
func TestRoomModeIsMatchedAndNeverRepaired(t *testing.T) {
	for _, bad := range []string{"World", "CALL", " world", "world ", "grid", "map", "world,call", "0", "1", "worlds"} {
		h := newTestHub(t)
		if _, err := h.joinMode("strict", newPeer(), "", bad); err == nil {
			t.Errorf("mode %q was accepted", bad)
		}
		if got := roomCount(h); got != 0 {
			t.Errorf("mode %q left %d rooms behind", bad, got)
		}
	}
	for _, good := range []string{roomModeWorld, roomModeCall} {
		h := newTestHub(t)
		if _, err := h.joinMode("strict", newPeer(), "", good); err != nil {
			t.Errorf("mode %q was refused: %v", good, err)
		}
	}
}

// The `joined` frame carries the room's mode, and it carries the room's and not
// the guest's: the second join asks for `world` into a `call` room and is told
// `call`. It is the one clear field about a room that is not about the guests.
func TestJoinedFrameCarriesTheRoomsMode(t *testing.T) {
	cfg := &Config{MaxPeers: 8, MaxRooms: 50, MaxMsgBytes: 1 << 18}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
	ts := httptest.NewServer(srv.handleWSHandler())
	defer ts.Close()
	url := "ws" + strings.TrimPrefix(ts.URL, "http")

	dial := func(room, mode string) map[string]any {
		t.Helper()
		conn, _, err := websocket.DefaultDialer.Dial(url, nil)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		t.Cleanup(func() { conn.Close() })
		c := newWireClient(t, conn)
		c.send(map[string]any{"t": "join", "room": room, "mode": mode})
		m, ok := c.next("joined", 3*time.Second)
		if !ok {
			t.Fatal("no joined message")
		}
		return m
	}

	first := dial("mode-test", roomModeCall)
	if first["mode"] != roomModeCall {
		t.Fatalf("the making join was told %v, want %q", first["mode"], roomModeCall)
	}
	// The second guest asks for the world and is told the room is a call.
	second := dial("mode-test", roomModeWorld)
	if second["mode"] != roomModeCall {
		t.Fatalf("a later join was told %v, want the room's %q", second["mode"], roomModeCall)
	}
	// A room made with no mode field is a world, and says so.
	plain := dial("mode-plain", "")
	if plain["mode"] != roomModeWorld {
		t.Fatalf("a room made with no mode was told %v, want %q", plain["mode"], roomModeWorld)
	}

	// A mode off the allowlist is a refused join: the same `unavailable` a
	// malformed id gets, so a wrong word and a full room stay indistinguishable.
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	c := newWireClient(t, conn)
	c.send(map[string]any{"t": "join", "room": "mode-bad", "mode": "World"})
	m, ok := c.next("error", 3*time.Second)
	if !ok || m["code"] != "unavailable" {
		t.Fatalf("a bad mode got %v, want error unavailable", m)
	}
}

// The mode is one word of two, and the two are the words the client reads. This
// pins them: a rename on one side is a room whose mode no page recognises.
func TestRoomModeWordsAreTheWireWords(t *testing.T) {
	raw, err := json.Marshal(clientMsg{T: "join", Room: "r", Mode: roomModeCall})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if !strings.Contains(string(raw), `"mode":"call"`) {
		t.Fatalf("the join does not carry the mode as `mode`: %s", raw)
	}
	raw, err = json.Marshal(serverMsg{T: "joined", Mode: roomModeWorld})
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if !strings.Contains(string(raw), `"mode":"world"`) {
		t.Fatalf("the joined frame does not carry the mode as `mode`: %s", raw)
	}
}

// A call room stays a call when it is emptied and joined again.
//
// A room is dropped the moment its last peer leaves (`Hub.leave`), so the next
// join is the join that MAKES the room. A page that has already been inside a
// room sends no mode at all (issue #160: the kind is the room's, not the
// guest's, so a returning guest asks for nothing), and a join that makes a room
// with no mode asked for is the default — a world. Every return visit to a call
// room therefore came back a walkable map, and the only reason it looked right
// on the first visit is that the room was still in the map.
func TestCallRoomKeepsItsKindWhenItEmpties(t *testing.T) {
	h := newTestHub(t)

	made, err := h.joinMode("studio", newPeer(), "", roomModeCall)
	if err != nil {
		t.Fatalf("join with a mode: %v", err)
	}
	if made.mode != roomModeCall {
		t.Fatalf("a room asked for as a call is %q", made.mode)
	}

	// The last peer leaves, which is what drops the room. No sweep, no timeout:
	// `Hub.leave` does this the moment the room is empty.
	h.mu.Lock()
	h.dropLocked(made)
	h.mu.Unlock()
	if _, still := h.rooms["studio"]; still {
		t.Fatal("the room was not dropped, so this is not the path under test")
	}

	// The return visit: the same page, which has been in this room and so asks
	// for no kind at all.
	again, err := h.joinMode("studio", newPeer(), "", "")
	if err != nil {
		t.Fatalf("return join: %v", err)
	}
	if again.mode != roomModeCall {
		t.Fatalf("a call room that emptied came back as %q, want %q", again.mode, roomModeCall)
	}

	// And the other way: a world that empties is still a world, and a room never
	// seen before is the default.
	w, err := h.joinMode("lobby", newPeer(), "", roomModeWorld)
	if err != nil {
		t.Fatalf("join world: %v", err)
	}
	h.mu.Lock()
	h.dropLocked(w)
	h.mu.Unlock()
	backWorld, err := h.joinMode("lobby", newPeer(), "", "")
	if err != nil {
		t.Fatalf("return to the world: %v", err)
	}
	if backWorld.mode != roomModeWorld {
		t.Fatalf("a world that emptied came back as %q", backWorld.mode)
	}
	fresh, err := h.joinMode("nobody-has-been-here", newPeer(), "", "")
	if err != nil {
		t.Fatalf("fresh join: %v", err)
	}
	if fresh.mode != roomModeDefault {
		t.Fatalf("a room nothing remembers is %q, want the default", fresh.mode)
	}
}

// A guest who names a kind still gets it. The memory of a room's kind is what a
// join that asks for nothing falls back to; it never overrules the join that is
// making the room with a kind of its own.
func TestARememberedKindDoesNotOverruleTheMakingJoin(t *testing.T) {
	h := newTestHub(t)
	made, err := h.joinMode("studio", newPeer(), "", roomModeCall)
	if err != nil {
		t.Fatalf("join call: %v", err)
	}
	h.mu.Lock()
	h.dropLocked(made)
	h.mu.Unlock()

	// A page that has never been here, naming a world.
	again, err := h.joinMode("studio", newPeer(), "", roomModeWorld)
	if err != nil {
		t.Fatalf("remake as world: %v", err)
	}
	if again.mode != roomModeWorld {
		t.Fatalf("a join that named a world was given %q", again.mode)
	}
}

// The memory of kinds is bounded: a server named by passers-by must not grow a
// map of every id it has ever seen.
func TestRememberedKindsAreBounded(t *testing.T) {
	h := newTestHub(t)
	h.mu.Lock()
	for i := 0; i < kindCap+16; i++ {
		h.rememberKindLocked(fmt.Sprintf("room-%d", i), roomModeCall)
	}
	size := len(h.kinds)
	order := len(h.kindOrder)
	h.mu.Unlock()
	if size > kindCap {
		t.Fatalf("the kind memory holds %d ids, over the cap of %d", size, kindCap)
	}
	if order > kindCap {
		t.Fatalf("the kind order holds %d ids, over the cap of %d", order, kindCap)
	}
	// The newest survive, which is the half that matters: the room a guest is
	// about to return to is the one they were just in.
	h.mu.Lock()
	_, newest := h.kinds[fmt.Sprintf("room-%d", kindCap+15)]
	_, oldest := h.kinds["room-0"]
	h.mu.Unlock()
	if !newest {
		t.Error("the newest room id was dropped")
	}
	if oldest {
		t.Error("the oldest room id was kept, so the bound did not drop anything")
	}
}
