package main

import (
	"io"
	"log/slog"
	"testing"
)

// The room map's own ceilings, as one table: the global socket total (the F4
// fix that landed with the socket caps), the per-address socket cap, and the
// per-address share of NEW rooms. The share is counted on the address the door
// saw, so behind a trusted proxy it is per guest and without one it is per
// proxy; it is a fairness rule and never an ACL, because a room that exists
// keeps admitting and its passphrase is the only secret.
//
// The total is the F4 fix and landed on main with the socket caps; these two
// tests are the pin F4 also asked for, written against main first and passing
// there, so they cannot claim a fix they did not make: what they hold is that
// the ceiling cannot be removed or the share promoted to an ACL in silence.

// TestResourceCeilingsAreBounded pins the numbers the deployment runs on and
// the relation between them, so a change to one is a failure here and not a
// surprise in the room map. It reads them from the production constructors,
// not from copies.
func TestResourceCeilingsAreBounded(t *testing.T) {
	cfg := &Config{MaxPeers: 8, MaxRooms: 200, MaxMsgBytes: 1 << 18}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))

	if liveSocketsPerAddr != 24 {
		t.Fatalf("liveSocketsPerAddr = %d, want 24", liveSocketsPerAddr)
	}
	if srv.sockets.max != liveSocketsPerAddr {
		t.Fatalf("the per-address cap = %d, want liveSocketsPerAddr = %d", srv.sockets.max, liveSocketsPerAddr)
	}
	// A full room in every room is the most the map holds, and the total is
	// that, so the total and the room map cannot disagree about the ceiling.
	if srv.sockets.all <= 0 {
		t.Fatalf("the total = %d: a socket cap with no total lets every address fill the map", srv.sockets.all)
	}
	if srv.sockets.all != cfg.MaxRooms*cfg.MaxPeers {
		t.Fatalf("the total = %d, want maxRooms*maxPeers = %d", srv.sockets.all, cfg.MaxRooms*cfg.MaxPeers)
	}
	if roomShare != 4 {
		t.Fatalf("roomShare = %d, want 4", roomShare)
	}
	// The headroom is below the cap, so a guest already inside never loses a
	// seat to a flood of new rooms: that is the property the comment claims.
	if got := srv.hub.roomLimit(); got >= cfg.MaxRooms {
		t.Fatalf("roomLimit = %d, want strictly below maxRooms = %d", got, cfg.MaxRooms)
	}
}

// TestRoomShareIsNotAnACL is the second half of the F4 remediation: the share
// refuses a fifth NEW room from one address, but a room that already exists
// keeps admitting the same address, because the passphrase is the secret and
// the share is only a fairness rule on the map's size.
func TestRoomShareIsNotAnACL(t *testing.T) {
	h := newHub(&Config{MaxPeers: 8, MaxRooms: 200})
	const who = "203.0.113.9"
	var first *Room
	for i := 0; i < roomShare; i++ {
		room, err := h.joinMode("share-room-"+string(rune('a'+i)), newPeer(), who, "")
		if err != nil {
			t.Fatalf("room %d of the share: %v", i, err)
		}
		if i == 0 {
			first = room
		}
	}
	if _, err := h.joinMode("share-room-over", newPeer(), who, ""); err == nil {
		t.Fatal("a fifth new room from one address was admitted")
	}
	// The existing room still takes a guest from the same address.
	if _, err := h.joinMode(first.id, newPeer(), who, ""); err != nil {
		t.Fatalf("an existing room refused its own address: %v", err)
	}
	// And another address still makes its own rooms.
	if _, err := h.joinMode("share-room-other", newPeer(), "198.51.100.7", ""); err != nil {
		t.Fatalf("another address was refused its own share: %v", err)
	}
}
