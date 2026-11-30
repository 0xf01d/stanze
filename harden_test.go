package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	neturl "net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// Every test here runs the real handler over a real socket: the limits hold
// because the read loop applies them, not because a helper says so.

func newTestServer(t *testing.T, cfg *Config) (*server, string) {
	t.Helper()
	if cfg.MaxPeers == 0 {
		cfg.MaxPeers = 8
	}
	if cfg.MaxRooms == 0 {
		cfg.MaxRooms = 50
	}
	if cfg.MaxMsgBytes == 0 {
		cfg.MaxMsgBytes = 1 << 18
	}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
	ts := httptest.NewServer(srv.handleWSHandler())
	t.Cleanup(ts.Close)
	return srv, "ws" + strings.TrimPrefix(ts.URL, "http")
}

// ---------------------------------------------------------------- M3, B3

// encBlob makes a valid JSON string body of exactly n bytes: the two quotes
// and n-2 characters, so a boundary can be hit to the byte.
func encBlob(n int) string {
	return `"` + strings.Repeat("A", n-2) + `"`
}

// The relay's size and shape rules answer the sender. A silent drop leaves the
// receiver's sequence counter one behind for the rest of the call, so every
// refusal has to be visible to the page that caused it.
func TestHandleEncBoundsAnswerTheSender(t *testing.T) {
	cases := []struct {
		name string
		b    string
		code string // "" means the frame is relayed
	}{
		{"non base64 JSON number", `12345`, "bad-frame"},
		{"non base64 JSON object", `{"a":1}`, "bad-frame"},
		{"non base64 JSON true", `true`, "bad-frame"},
		// A bare quote makes the frame invalid JSON, so it is refused as a
		// malformed frame before handleEnc ever sees the body.
		{"a bare quote is invalid JSON", `"`, "bad-message"},
		{"just under 96 KiB", encBlob(encMax - 1), ""},
		{"exactly 96 KiB", encBlob(encMax), ""},
		{"96 KiB plus one", encBlob(encMax + 1), "too-big"},
		// Anything past the socket read limit is refused by the connection
		// itself (gorilla closes it) rather than reaching this handler, so a
		// 256 KiB body is not a row here: it never gets this far.
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, url := newTestServer(t, &Config{})
			a, _ := wireJoin(t, url, "bound-room")
			b, _ := wireJoin(t, url, "bound-room")
			if _, ok := a.next("peer-joined", 2*time.Second); !ok {
				t.Fatal("the member was not told that a peer joined")
			}
			// The body is written as raw JSON so the exact byte count reaches
			// the handler: WriteJSON would quote the string again.
			if err := a.conn.WriteMessage(1, []byte(`{"t":"enc","to":"`+b.self+`","b":`+tc.b+`}`)); err != nil {
				t.Fatalf("send: %v", err)
			}
			if tc.code == "" {
				if m, ok := b.next("enc", 3*time.Second); !ok || m["from"] != a.self {
					t.Fatalf("a frame inside the bound was not relayed: %v", m)
				}
				return
			}
			m, ok := a.next("error", 3*time.Second)
			if !ok {
				t.Fatalf("no error frame came back for %s", tc.name)
			}
			if m["code"] != tc.code {
				t.Fatalf("code = %v, want %q", m["code"], tc.code)
			}
			// The blob never reaches the room.
			if m, ok := b.next("enc", 300*time.Millisecond); ok {
				t.Fatalf("a refused frame was relayed anyway: %v", m)
			}
		})
	}
}

// The error frame is the exact shape the client's handler reads, and it is
// additive: no other field appears.
func TestErrorFrameShape(t *testing.T) {
	s := &server{}
	p := newPeer()
	// enqueue never blocks (a full queue drops with a false), so nothing has
	// to drain the buffer: reading the frame straight out is enough.
	s.tooBig(p, "too-big")
	var m map[string]any
	if err := json.Unmarshal(<-p.send, &m); err != nil {
		t.Fatal(err)
	}
	if len(m) != 2 || m["t"] != "error" || m["code"] != "too-big" {
		t.Fatalf("error frame = %v", m)
	}
}

// shortLossWindow shortens the loss window for one test, so the mark can age
// without a real minute passing.
func shortLossWindow(t *testing.T) {
	t.Helper()
	old := lostFrameBudget
	lostFrameBudget = time.Nanosecond
	t.Cleanup(func() { lostFrameBudget = old })
	time.Sleep(time.Microsecond)
}

// joinRoom seats a peer in a room, so its relay budget is the room's.
func joinRoom(t *testing.T, srv *server, room, id string) *Peer {
	t.Helper()
	p := newPeer()
	p.id = id
	if _, err := srv.hub.join(room, p); err != nil {
		t.Fatalf("join %s: %v", id, err)
	}
	return p
}

// newRoomServer is a server whose hub accepts seats, so a test can join.
func newRoomServer() *server {
	cfg := &Config{MaxPeers: 8, MaxRooms: 8}
	return newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
}

// The room budget is paid for by the sender that overran it, not by the guest
// it could not reach. A slow receiver no longer takes the receiver down; a
// sender whose frames reach nobody for the whole loss window is the one
// closed, and only that one.
func TestRoomBudgetClosesTheFlooder(t *testing.T) {
	srv := newServer(&Config{}, newHub(&Config{}), slog.New(slog.NewTextHandler(io.Discard, nil)))
	p := newPeer()
	small := encBlob(64)
	// One frame opens the account, as a real relay would.
	if !srv.spend(p, len(small)) {
		t.Fatal("the first frame was refused")
	}
	srv.nothingReached(p)

	// With the window open the very next frame is refused.
	shortLossWindow(t)
	if srv.spend(p, len(small)) {
		t.Fatal("a sender that reached nobody for a window was still allowed to relay")
	}

	// A frame that gets through again clears the mark: a receiver that keeps
	// up must not punish its sender for one slow moment.
	fresh := newPeer()
	srv.spend(fresh, len(small))
	srv.nothingReached(fresh)
	time.Sleep(time.Microsecond)
	if srv.spend(fresh, len(small)) {
		t.Fatal("spend did not see the stale loss mark")
	}
	srv.delivered(fresh)
	if !srv.spend(fresh, len(small)) {
		t.Fatal("a delivered frame did not clear the loss mark")
	}
}

// The loss mark belongs to the sender, not to the room: one pair whose
// receiver cannot keep up must not silence the other senders that share the
// room's tokens.
func TestOneStuckSenderDoesNotRefuseTheRoom(t *testing.T) {
	srv := newRoomServer()
	slow := joinRoom(t, srv, "shared-room", "slow")
	other := joinRoom(t, srv, "shared-room", "other")
	small := encBlob(64)

	if !srv.spend(slow, len(small)) || !srv.spend(other, len(small)) {
		t.Fatal("the first frames of a fresh room were refused")
	}
	// Only one of the two senders stops reaching anybody.
	srv.nothingReached(slow)
	shortLossWindow(t)

	if srv.spend(slow, len(small)) {
		t.Fatal("a sender that reached nobody for a window was still allowed to relay")
	}
	// The other sender keeps its place in the room, on the same tokens.
	for i := 0; i < 8; i++ {
		if !srv.spend(other, len(small)) {
			t.Fatal("one stuck sender refused another sender in the same room")
		}
	}
	// A frame that reaches somebody again clears only its own sender.
	srv.delivered(slow)
	if !srv.spend(slow, len(small)) {
		t.Fatal("a delivered frame did not clear the sender's own loss mark")
	}
	// And clearing it did not clear anybody else's: the other sender's mark
	// is still its own.
	srv.nothingReached(other)
	time.Sleep(time.Microsecond)
	if srv.spend(other, len(small)) {
		t.Fatal("another sender's delivered frame cleared this sender's mark")
	}
}

// A sender that joins after the mark was set starts clean: the mark names a
// peer, and a peer that was not there when the frames went nowhere has none.
func TestFreshPeerInAStuckRoomStartsClean(t *testing.T) {
	srv := newRoomServer()
	slow := joinRoom(t, srv, "shared-room", "slow")
	small := encBlob(64)

	srv.spend(slow, len(small))
	srv.nothingReached(slow)
	shortLossWindow(t)
	if srv.spend(slow, len(small)) {
		t.Fatal("the marked sender was still allowed to relay")
	}

	late := joinRoom(t, srv, "shared-room", "late")
	if !srv.spend(late, len(small)) {
		t.Fatal("a peer that joined after the mark was born was refused with it")
	}
	// A peer that leaves and comes back to the same room is a new sender too:
	// its old mark went with its socket.
	gone := joinRoom(t, srv, "shared-room", "gone")
	srv.spend(gone, len(small))
	srv.nothingReached(gone)
	if room := srv.hub.leave(gone); room == nil {
		// The room still holds the other two, so leave answers with it.
		t.Fatal("leave did not return the room")
	} else {
		srv.forget(gone, false)
	}
	if !srv.spend(gone, len(small)) {
		t.Fatal("a peer that left kept its loss mark in the room")
	}
}

// A guest that leaves takes its own mark with it and nothing else: the room's
// tokens are the room's, so one departure must not hand the room a fresh
// allowance.
func TestLeavingPeerLeavesTheRoomsTokens(t *testing.T) {
	srv := newRoomServer()
	spender := joinRoom(t, srv, "shared-room", "spender")
	guest := joinRoom(t, srv, "shared-room", "guest")
	if !srv.spend(spender, 64) {
		t.Fatal("the first frame was refused")
	}
	bucket := srv.budgets["room:shared-room"]
	tokens := bucket.tokens

	if room := srv.hub.leave(guest); room == nil {
		t.Fatal("leave did not return the room")
	} else {
		srv.forget(guest, false)
	}
	if got := srv.budgets["room:shared-room"]; got != bucket || got.tokens != tokens {
		t.Fatal("a guest leaving changed the room's budget")
	}
	if len(srv.budgets) != 1 {
		t.Fatalf("budgets = %d entries, want only the room's", len(srv.budgets))
	}
}

// A peer that never joined a room owns its bucket, so the bucket goes with the
// connection instead of being kept for a peer id that is gone.
func TestPeerWithoutRoomForgetsItsBucket(t *testing.T) {
	srv := newRoomServer()
	p := newPeer()
	if !srv.spend(p, 64) {
		t.Fatal("the first frame was refused")
	}
	srv.nothingReached(p)
	srv.forget(p, srv.hub.leave(p) == nil)
	if len(srv.budgets) != 0 {
		t.Fatalf("budgets = %v, want none", srv.budgets)
	}
}

// A peer seated in a new room spends that room's tokens, not the ones of the
// room it left: budgetKey names the last room for a peer between leave and
// close, and a join has to take that name back.
func TestPeerSeatedAgainSpendsTheNewRoomsTokens(t *testing.T) {
	srv := newRoomServer()
	mover := joinRoom(t, srv, "first-room", "mover")
	stay := joinRoom(t, srv, "first-room", "stay")
	size := 64
	for srv.spend(mover, size) {
		// Drain the first room.
	}
	srv.hub.leave(mover)

	moved := joinRoom(t, srv, "second-room", "mover")
	if moved.leaveRoom != "" {
		t.Fatalf("a seated peer still names %q", moved.leaveRoom)
	}
	if !srv.spend(moved, size) {
		t.Fatal("a peer seated in a fresh room was refused")
	}
	// The frame was charged to the new room, not to the one it left.
	if srv.budgets["room:second-room"] == nil {
		t.Fatal("a peer seated in a new room was charged to the old one")
	}
	if len(srv.budgets) != 2 {
		t.Fatalf("budgets = %v, want one per room", srv.budgets)
	}
	// The old room is still drained, and its guest still pays for it.
	if srv.spend(stay, size) {
		t.Fatal("the room that was drained was refilled by a peer moving out")
	}
}

// The last peer out takes the room's account with it, the same way the hub
// takes the room: a stream of short calls cannot leave an account behind for
// every room that ever relayed one frame.
func TestLastPeerOutDropsTheRoomsAccount(t *testing.T) {
	srv := newRoomServer()
	only := joinRoom(t, srv, "one-room", "only")
	if !srv.spend(only, 64) {
		t.Fatal("the first frame was refused")
	}
	srv.nothingReached(only)
	if room := srv.hub.leave(only); room != nil {
		t.Fatal("the last peer out kept the room alive")
	}
	srv.forget(only, srv.hub.leave(only) == nil)
	if len(srv.budgets) != 0 {
		t.Fatalf("budgets = %v, want none after the last peer out", srv.budgets)
	}
}

// A room the sweep took away takes its account with it: the last peer out
// settles it, so a burst of short lived rooms cannot leave one behind. The
// peers of that room are closed without ever having left, so the sweep names
// the room for them the way a leave does.
func TestSweptRoomDropsItsAccount(t *testing.T) {
	srv := newRoomServer()
	a := joinRoom(t, srv, "doomed", "a")
	b := joinRoom(t, srv, "doomed", "b")
	for _, p := range []*Peer{a, b} {
		if !srv.spend(p, 64) {
			t.Fatal("the first frame was refused")
		}
		srv.nothingReached(p)
	}
	if len(srv.budgets) != 1 {
		t.Fatalf("budgets = %d entries, want the room's one", len(srv.budgets))
	}

	// The sweep drops the room and clears the pointer of every peer in it.
	if n := srv.hub.sweepIdle(time.Now().Add(roomIdleTimeout + time.Second)); n != 1 {
		t.Fatalf("swept %d rooms, want 1", n)
	}
	for _, p := range []*Peer{a, b} {
		if p.leaveRoom != "doomed" {
			t.Fatalf("a swept peer names %q, want the room it was in", p.leaveRoom)
		}
		srv.forget(p, srv.hub.leave(p) == nil)
	}
	if len(srv.budgets) != 0 {
		t.Fatalf("budgets = %v after the sweep, want none", srv.budgets)
	}
}

// The relay budget belongs to the room, not to each peer: a caller with eight
// sockets does not get eight times the room's allowance.
func TestBudgetIsTheRoomsNotThePeers(t *testing.T) {
	cfg := &Config{MaxPeers: 8, MaxRooms: 8}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
	hub := srv.hub
	peers := make([]*Peer, 0, 8)
	for i := 0; i < 8; i++ {
		p := newPeer()
		p.id = "p" + string(rune('a'+i))
		if _, err := hub.join("budget-room", p); err != nil {
			t.Fatalf("join %d: %v", i, err)
		}
		peers = append(peers, p)
	}
	// Drain the whole room allowance through the first socket.
	size := 64
	spent := 0
	for srv.spend(peers[0], size) {
		spent++
		if spent > 10000 {
			t.Fatal("the room bucket never emptied")
		}
	}
	// A second guest of the same room shares that bucket, so it is empty too.
	if srv.spend(peers[1], size) {
		t.Fatal("a second peer of the same room had its own bucket")
	}
	// A peer of another room is unaffected.
	other := newPeer()
	other.id = "other"
	if _, err := hub.join("another-room", other); err != nil {
		t.Fatal(err)
	}
	if !srv.spend(other, size) {
		t.Fatal("one room's flood took another room's allowance")
	}
}

// A slow receiver is not closed by its sender's burst: the frame is dropped
// for it, so the guest that cannot keep up stays in the call.
func TestFullQueueDropsForTheReceiver(t *testing.T) {
	p := newPeer()
	for i := 0; i < cap(p.send); i++ {
		if !p.enqueue([]byte(`{}`)) {
			t.Fatalf("enqueue %d failed inside the queue", i)
		}
	}
	closed := false
	p.onClose = func() { closed = true }
	if p.enqueue([]byte(`{}`)) {
		t.Fatal("a full queue took one more frame")
	}
	if closed {
		t.Fatal("a full queue closed the receiver")
	}
}

// ---------------------------------------------------------------- M6

// A relay credential is a portable UDP relay, so it is not part of the join and
// is minted once, for a pair the page names and this room holds.
func TestRelayMintedOnRequestOnlyOnce(t *testing.T) {
	cfg := &Config{Turn: true, TurnSecret: "s3cret", TurnPublicIP: "203.0.113.7",
		TurnPort: 3478, TurnMinPort: 49200, TurnMaxPort: 49300, TurnRealm: "stanze",
		TurnTTL: 10 * time.Minute}
	srv, url := newTestServer(t, cfg)
	mints := 0
	srv.mint = func(tag string) []iceServer {
		mints++
		return []iceServer{{URLs: []string{"turn:203.0.113.7:3478?transport=udp"}, Username: tag, Credential: "x"}}
	}

	a, joined := wireJoin(t, url, "relay-room")
	if _, ok := joined["ice"]; ok {
		t.Fatalf("the join still carries relay credentials: %v", joined)
	}

	// No name, no pair. The wildcard ask is the cheapest frame in the protocol
	// and it used to buy a portable relay with nothing behind it: a socket in
	// an empty room that sent this one frame was handed one (#223).
	a.send(map[string]any{"t": "ice"})
	if m, ok := a.next("error", 2*time.Second); !ok || m["code"] != "sealed-only" {
		t.Fatalf("an unnamed ask was answered: %v", m)
	}
	a.send(map[string]any{"t": "ice", "to": "*"})
	if m, ok := a.next("error", 2*time.Second); !ok || m["code"] != "sealed-only" {
		t.Fatalf("a wildcard ask was answered: %v", m)
	}
	if mints != 0 {
		t.Fatalf("a credential was minted for a frame that named no pair (%d)", mints)
	}

	b, _ := wireJoin(t, url, "relay-room")
	a.next("peer-joined", 2*time.Second)

	// A pair that is not in the room gets nothing.
	a.send(map[string]any{"t": "ice", "to": "aaaaaaaaaaaa"})
	if m, ok := a.next("error", 2*time.Second); !ok || m["code"] != "unavailable" {
		t.Fatalf("an unknown pair was answered: %v", m)
	}
	// Nor does naming itself.
	a.send(map[string]any{"t": "ice", "to": a.self})
	if m, ok := a.next("error", 2*time.Second); !ok || m["code"] != "unavailable" {
		t.Fatalf("a pair with itself was answered: %v", m)
	}
	if mints != 0 {
		t.Fatalf("a credential was minted for a pair that cannot exist (%d)", mints)
	}

	// A pair of this room, named by the frame: the ask the page sends once that
	// pair has proved itself, and the one answer this server may give.
	a.send(map[string]any{"t": "ice", "to": b.self})
	m, ok := a.next("ice", 2*time.Second)
	if !ok {
		t.Fatal("a named pair of this room was refused its relay")
	}
	if mints != 1 {
		t.Fatalf("mints = %d, want 1", mints)
	}
	var list []iceServer
	if err := json.Unmarshal(mustJSON(m["ice"]), &list); err != nil || len(list) == 0 || list[0].Username == "" {
		t.Fatalf("ice = %v (%v)", m["ice"], err)
	}

	// One join, one credential: a second ask is refused.
	a.send(map[string]any{"t": "ice", "to": b.self})
	if m, ok := a.next("error", 2*time.Second); !ok || m["code"] != "relay-exhausted" {
		t.Fatalf("a second credential was offered: %v", m)
	}
	if mints != 1 {
		t.Fatalf("mints = %d, want 1", mints)
	}
}

// A mint that fails must not spend the connection's one credential: the peer
// asks again and gets a real one. Setting the mark before the mint answered
// relay-exhausted to every later ask, for the life of the socket.
func TestRelayMintFailureDoesNotSpendTheCredential(t *testing.T) {
	cfg := &Config{Turn: true, TurnSecret: "s3cret", TurnPublicIP: "203.0.113.7",
		TurnPort: 3478, TurnMinPort: 49200, TurnMaxPort: 49300, TurnRealm: "stanze",
		TurnTTL: 10 * time.Minute}
	srv, url := newTestServer(t, cfg)
	fail := true
	srv.mint = func(tag string) []iceServer {
		if fail {
			return nil
		}
		return []iceServer{{URLs: []string{"turn:203.0.113.7:3478?transport=udp"}, Username: tag, Credential: "x"}}
	}

	a, _ := wireJoin(t, url, "mint-room")
	b, _ := wireJoin(t, url, "mint-room")
	a.next("peer-joined", 2*time.Second)

	// The first ask fails: the page is told there is no relay now, not that
	// its credential is spent.
	a.send(map[string]any{"t": "ice", "to": b.self})
	if m, ok := a.next("error", 2*time.Second); !ok || m["code"] != "relay-off" {
		t.Fatalf("a failed mint was not reported as relay-off: %v", m)
	}

	// The second ask, now that the mint works, is answered.
	fail = false
	a.send(map[string]any{"t": "ice", "to": b.self})
	if m, ok := a.next("ice", 2*time.Second); !ok || m["ice"] == nil {
		t.Fatalf("the connection never got its credential after a failed mint: %v", m)
	}
}

// ---------------------------------------------------------------- R6

// A room costs its creator a place in that address's small share. Four rooms
// are what one person needs; the fifth is refused the way a full map refuses,
// and the four that are up keep admitting.
func TestRoomAttributionCapsNewRoomsPerAddress(t *testing.T) {
	h := newHub(&Config{MaxRooms: 10, MaxPeers: 8})
	const addr = "203.0.113.9"
	rooms := []string{"own-a", "own-b", "own-c", "own-d"}
	for _, id := range rooms {
		if _, err := h.joinFrom(id, newPeer(), addr); err != nil {
			names := strings.Join(rooms, ",")
			t.Fatalf("room %q from one address (of %s): %v", id, names, err)
		}
	}
	if _, err := h.joinFrom("own-e", newPeer(), addr); !errors.Is(err, errRoomUnavailable) {
		t.Fatalf("a fifth room from one address: err = %v, want errRoomUnavailable", err)
	}
	// The four rooms are up and still take guests: the cap is on creation.
	for _, id := range rooms {
		if _, err := h.joinFrom(id, newPeer(), addr); err != nil {
			t.Fatalf("a join to the existing room %q was refused: %v", id, err)
		}
	}
	// The refusal is the address's, not the map's: another client still makes
	// its own room, and the map is well under its limit.
	if _, err := h.joinFrom("elsewhere", newPeer(), "198.51.100.4"); err != nil {
		t.Fatalf("another address was refused while the map was open: %v", err)
	}
	if got := roomCount(h); got != len(rooms)+1 {
		t.Fatalf("rooms = %d, want %d", got, len(rooms)+1)
	}
}

// A room that dies gives its creator's share back. The sweep is the way a room
// dies without its guests saying so, so a burst of abandoned rooms cannot hold
// one address's share for good.
func TestSweptRoomFreesTheAddressShare(t *testing.T) {
	old := roomIdleTimeout
	roomIdleTimeout = 20 * time.Millisecond
	t.Cleanup(func() { roomIdleTimeout = old })

	h := newHub(&Config{MaxRooms: 10, MaxPeers: 8})
	const addr = "203.0.113.9"
	for _, id := range []string{"gone-a", "gone-b", "gone-c", "gone-d"} {
		if _, err := h.joinFrom(id, newPeer(), addr); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := h.joinFrom("gone-e", newPeer(), addr); !errors.Is(err, errRoomUnavailable) {
		t.Fatalf("a fifth room from one address: err = %v, want errRoomUnavailable", err)
	}

	time.Sleep(30 * time.Millisecond)
	if n := h.sweepIdle(time.Now()); n != 4 {
		t.Fatalf("swept %d rooms, want 4", n)
	}
	if _, err := h.joinFrom("gone-e", newPeer(), addr); err != nil {
		t.Fatalf("a swept room kept its address share: %v", err)
	}
}

// Every refusal of a join reaches the wire the same way, whatever made the hub
// say no: one code, no other field, and the socket dropped. A per-address
// refusal is errRoomUnavailable, the same value a full room and a malformed id
// answer with, so it takes this branch and a page cannot tell them apart. The
// headroom is used here because it is the reachable refusal from one address.
func TestRoomRefusalAnswersTheWireWithUnavailable(t *testing.T) {
	_, url := newTestServer(t, &Config{MaxRooms: 1})
	wireJoin(t, url, "wire-a")

	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	c := newWireClient(t, conn)
	c.send(map[string]any{"t": "join", "room": "wire-b"})
	m, ok := c.next("error", 3*time.Second)
	if !ok {
		t.Fatal("a second room was made past a cap of one")
	}
	if m["code"] != "unavailable" {
		t.Fatalf("code = %v, want unavailable", m["code"])
	}
	if len(m) != 2 {
		t.Fatalf("the refusal carries more than its code: %v", m)
	}
	// The refused socket is closed, so nothing can be retried on it.
	if _, ok := c.next("", 2*time.Second); ok {
		t.Fatal("a refused join kept its socket")
	}
}

// A per-address refusal is the same error value a full map answers with, not a
// second error of its own: that is what keeps the two indistinguishable at the
// wire, where handleJoin only sees errRoomUnavailable.
func TestRoomShareRefusalIsTheSameUnavailableError(t *testing.T) {
	h := newHub(&Config{MaxRooms: 10, MaxPeers: 8})
	const addr = "203.0.113.9"
	for _, id := range []string{"same-a", "same-b", "same-c", "same-d"} {
		if _, err := h.joinFrom(id, newPeer(), addr); err != nil {
			t.Fatal(err)
		}
	}
	_, shareErr := h.joinFrom("same-e", newPeer(), addr)
	if shareErr != errRoomUnavailable {
		t.Fatalf("a share refusal = %v, want errRoomUnavailable itself", shareErr)
	}

	full := newHub(&Config{MaxRooms: 1, MaxPeers: 8})
	if _, err := full.join("one", newPeer()); err != nil {
		t.Fatal(err)
	}
	_, capErr := full.join("two", newPeer())
	if capErr != errRoomUnavailable {
		t.Fatalf("a cap refusal = %v, want errRoomUnavailable itself", capErr)
	}
	if !errors.Is(shareErr, capErr) {
		t.Fatal("the two refusals are different errors")
	}
}

// The room cap keeps a margin: a flood of one-socket rooms is refused before
// the map is full, and a call that is already up keeps admitting.
func TestRoomHeadroomRefusesNewRoomsNotJoins(t *testing.T) {
	warned := 0
	h := newHub(&Config{MaxRooms: 10, MaxPeers: 8})
	h.log = func(rooms, limit int) { warned++ }
	limit := h.roomLimit()
	if limit != 8 {
		t.Fatalf("roomLimit = %d, want 8 of 10", limit)
	}
	var first *Peer
	for i := 0; i < limit; i++ {
		p := newPeer()
		if _, err := h.join("r"+string(rune('a'+i)), p); err != nil {
			t.Fatalf("join %d under the limit: %v", i, err)
		}
		if first == nil {
			first = p
		}
	}
	if p := newPeer(); func() bool { _, err := h.join("new-room", p); return err == nil }() {
		t.Fatal("a new room was made past the headroom")
	}
	if warned == 0 {
		t.Fatal("reaching the threshold was not reported")
	}
	// The room that is up still admits.
	if _, err := h.join("ra", newPeer()); err != nil {
		t.Fatalf("a join to an existing room was refused: %v", err)
	}
	if got := roomCount(h); got != limit {
		t.Fatalf("rooms = %d, want %d", got, limit)
	}
	_ = first

	// A tiny cap still makes one room.
	one := newHub(&Config{MaxRooms: 1, MaxPeers: 8})
	if one.roomLimit() != 1 {
		t.Fatalf("roomLimit(1) = %d", one.roomLimit())
	}
}

// The warning names a count and a cap and nothing else. The hook only ever
// receives numbers, so a room id cannot reach it by construction; this pins the
// contract down.
func TestRoomHeadroomWarningCarriesCountsOnly(t *testing.T) {
	var got [][2]int
	h := newHub(&Config{MaxRooms: 2, MaxPeers: 8})
	h.log = func(rooms, limit int) { got = append(got, [2]int{rooms, limit}) }
	if _, err := h.join("secret-room-name", newPeer()); err != nil {
		t.Fatal(err)
	}
	if _, err := h.join("another-secret", newPeer()); err != nil {
		t.Fatal(err)
	}
	if _, err := h.join("third-secret", newPeer()); err == nil {
		t.Fatal("a third room was made past the headroom of two")
	}
	if len(got) != 1 || got[0] != [2]int{2, 2} {
		t.Fatalf("warning calls = %v", got)
	}
	// The same warning at the same moment is not repeated.
	if _, err := h.join("third-secret", newPeer()); err == nil {
		t.Fatal("a third room was made")
	}
	if len(got) != 1 {
		t.Fatalf("the warning repeated inside its window: %v", got)
	}
}

// ---------------------------------------------------------------- R7

// An idle room is dropped and its peers are closed, so a socket that never
// says anything cannot hold a room slot for good.
func TestSweepDropsIdleRooms(t *testing.T) {
	old := roomIdleTimeout
	roomIdleTimeout = 20 * time.Millisecond
	t.Cleanup(func() { roomIdleTimeout = old })

	h := newHub(&Config{MaxPeers: 8, MaxRooms: 50})
	closed := 0
	stale, err := h.join("gone", newPeer())
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range stale.peers {
		p.onClose = func() { closed++ }
	}
	live, err := h.join("live", newPeer())
	if err != nil {
		t.Fatal(err)
	}
	liveClosed := 0
	for _, p := range live.peers {
		p.onClose = func() { liveClosed++ }
	}
	// Time passes; the live room is used.
	time.Sleep(30 * time.Millisecond)
	h.touch(live)
	if n := h.sweepIdle(time.Now()); n != 1 {
		t.Fatalf("swept %d rooms, want 1", n)
	}
	if roomInMap(h, "gone") != nil {
		t.Fatal("the idle room survived the sweep")
	}
	if closed != 1 {
		t.Fatalf("closed %d peers of the idle room, want 1", closed)
	}
	if roomInMap(h, "live") == nil || liveClosed != 0 {
		t.Fatal("the live room was taken by the sweep")
	}
}

// A silent socket is cut at the deadline; a frame pushes it forward again.
func TestDeadlineIsPushedByEveryFrame(t *testing.T) {
	_, url := newTestServer(t, &Config{})
	a, _ := wireJoin(t, url, "deadline-room")
	// Past the join deadline, a frame still goes through: the join re-armed
	// it and the frame re-arms it in turn.
	time.Sleep(joinTimeout + 200*time.Millisecond)
	a.send(map[string]any{"t": "ping"})
	if _, ok := a.next("pong", 3*time.Second); !ok {
		t.Fatal("a frame after the join deadline was not served")
	}
}

// roomLastSeen reads when a room last carried a sign of life, under the hub
// lock, so a test can wait for a touch without racing the read path.
func roomLastSeen(h *Hub, id string) time.Time {
	h.mu.Lock()
	defer h.mu.Unlock()
	if r := h.rooms[id]; r != nil {
		return r.lastSeen
	}
	return time.Time{}
}

// waitTouched waits until a room's lastSeen moves past before, and fails the
// test if it does not within the budget.
func waitTouched(t *testing.T, h *Hub, id string, before time.Time) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for roomLastSeen(h, id).Equal(before) {
		if time.Now().After(deadline) {
			t.Fatalf("room %q was never touched", id)
		}
		time.Sleep(2 * time.Millisecond)
	}
}

// A call carries no application frame once it is up: the media, positions and
// chat ride the sealed channels of each pair, and the only WebSocket traffic
// left is the keepalive the server pings and the browser answers. That pong
// proves the guest is still in the room, so it has to keep the room from the
// sweep. A room that really carries nothing is still dropped by the same
// sweep, which is what keeps the timeout meaningful.
func TestKeepalivePongKeepsALiveCallFromTheSweep(t *testing.T) {
	old := roomIdleTimeout
	roomIdleTimeout = 150 * time.Millisecond
	t.Cleanup(func() { roomIdleTimeout = old })

	srv, url := newTestServer(t, &Config{})
	live, _ := wireJoin(t, url, "call-room")
	silent, _ := wireJoin(t, url, "silent-room")

	// Past the timeout with no frame of any kind: both rooms are stale now.
	time.Sleep(2 * roomIdleTimeout)
	before := roomLastSeen(srv.hub, "call-room")
	if time.Since(before) < roomIdleTimeout {
		t.Fatalf("the room aged %v, which is inside the timeout", time.Since(before))
	}

	// The browser answers the server's keepalive. Nothing else is sent.
	if err := live.conn.WriteControl(websocket.PongMessage, []byte("keepalive"), time.Now().Add(time.Second)); err != nil {
		t.Fatalf("pong: %v", err)
	}
	waitTouched(t, srv.hub, "call-room", before)

	// The sweep takes the room that said nothing and leaves the one that
	// answered its keepalive.
	if n := srv.hub.sweepIdle(time.Now()); n != 1 {
		t.Fatalf("swept %d rooms, want 1", n)
	}
	if roomInMap(srv.hub, "call-room") == nil {
		t.Fatal("a room whose only traffic was a pong was swept")
	}
	if roomInMap(srv.hub, "silent-room") != nil {
		t.Fatal("a room with no traffic at all survived the sweep")
	}
	// The guests of the swept room hear the socket close.
	if _, ok := silent.next("", 2*time.Second); ok {
		t.Fatal("the swept room's socket stayed open")
	}
}

// A client ping is answered and counts the same way: it says the guest is
// still there just as a pong does.
func TestClientPingAlsoTouchesTheRoom(t *testing.T) {
	srv, url := newTestServer(t, &Config{})
	a, _ := wireJoin(t, url, "ping-room")
	before := roomLastSeen(srv.hub, "ping-room")
	if err := a.conn.WriteControl(websocket.PingMessage, []byte("hello"), time.Now().Add(time.Second)); err != nil {
		t.Fatalf("ping: %v", err)
	}
	waitTouched(t, srv.hub, "ping-room", before)
}

// A keepalive from a socket that is not in a room yet touches nothing: no room
// appears, and the socket is still usable for the join that follows.
func TestKeepaliveBeforeJoinTouchesNothing(t *testing.T) {
	srv, url := newTestServer(t, &Config{})
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	c := newWireClient(t, conn)

	// Two keepalives from a peer with no room: a ping the server answers and a
	// pong nobody answers. Neither may make a room.
	if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)); err != nil {
		t.Fatalf("ping: %v", err)
	}
	if err := conn.WriteControl(websocket.PongMessage, nil, time.Now().Add(time.Second)); err != nil {
		t.Fatalf("pong: %v", err)
	}
	time.Sleep(50 * time.Millisecond)
	if got := roomCount(srv.hub); got != 0 {
		t.Fatalf("%d rooms were made by a keepalive from a peer with no room", got)
	}
	// The socket is untouched by the handlers: the join still goes through.
	c.send(map[string]any{"t": "join", "room": "after-keepalive"})
	if m, ok := c.next("joined", 3*time.Second); !ok || m["self"] == "" {
		t.Fatalf("the join after a keepalive failed: %v", m)
	}
	if roomCount(srv.hub) != 1 {
		t.Fatal("the join did not make its room")
	}
}

// ---------------------------------------------------------------- A6

// The socket cap is per address and goes back down when a connection closes.
func TestLiveSocketsCapPerAddress(t *testing.T) {
	l := newLiveSockets(2)
	if l.acquire("1.2.3.4") != socketGranted || l.acquire("1.2.3.4") != socketGranted {
		t.Fatal("the first two sockets were refused")
	}
	if why := l.acquire("1.2.3.4"); why != socketAtAddress {
		t.Fatalf("a third socket: %v, want a refusal of the address", why)
	}
	if l.acquire("5.6.7.8") != socketGranted {
		t.Fatal("another address was refused its own budget")
	}
	l.release("1.2.3.4")
	if l.acquire("1.2.3.4") != socketGranted {
		t.Fatal("a released slot was not given back")
	}
	if got := l.count("1.2.3.4"); got != 2 {
		t.Fatalf("count = %d, want 2", got)
	}
	l.release("9.9.9.9") // no matching acquire: ignored, not negative
	if got := l.count(""); got != 3 {
		t.Fatalf("total = %d, want 3", got)
	}
}

// The per address cap bounds one host; the total bounds every host together, so
// a spread of addresses cannot fill the rooms and the descriptors. A refusal at
// the total gives the slot back to nobody, and a release is the one way down.
func TestLiveSocketsGlobalCap(t *testing.T) {
	l := newLiveSocketsTotal(2, 3)
	if l.acquire("1.1.1.1") != socketGranted || l.acquire("1.1.1.1") != socketGranted || l.acquire("2.2.2.2") != socketGranted {
		t.Fatal("the first three sockets, two addresses, were refused")
	}
	if why := l.acquire("3.3.3.3"); why != socketAtTotal {
		t.Fatalf("a fourth socket: %v, want a refusal at the total", why)
	}
	if got := l.count("3.3.3.3"); got != 0 {
		t.Fatalf("a refused address was charged %d sockets", got)
	}
	l.release("1.1.1.1")
	if l.acquire("3.3.3.3") != socketGranted {
		t.Fatal("the total did not go down with a release")
	}
	if got := l.count(""); got != 3 {
		t.Fatalf("total = %d, want 3", got)
	}
}

// The total is enforced at the door of a real server, and its refusal is the
// same 429 the per address cap answers with: a caller learns it may not
// connect, not how much of the map is left. The per address cap is raised out
// of the way so the total is the one that refuses.
func TestGlobalSocketCapRefusesTheDoor(t *testing.T) {
	srv, url := newTestServer(t, &Config{})
	srv.socketCap = 1
	srv.sockets = newLiveSocketsTotal(24, 1)

	conn := dialWS(t, url)
	joinBare(t, conn, "cap-room")
	addr := remoteAddr(t, url)
	if got := srv.sockets.count(""); got != 1 {
		t.Fatalf("total = %d after one join, want 1", got)
	}
	if got := srv.sockets.count(addr); got != 1 {
		t.Fatalf("the address holds %d sockets after one join, want 1", got)
	}

	// The address's own budget is far from spent (24), so the second socket is
	// inside it and only the total can refuse it.
	second, resp, err := websocket.DefaultDialer.Dial(url, nil)
	if second != nil {
		second.Close()
	}
	if resp == nil || resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("a second socket under a total of one: response %v, error %v, want %d", resp, err, http.StatusTooManyRequests)
	}

	// The refusal charged neither counter: before anything is closed, the
	// address holds its one socket and the total is its one socket. A leak of
	// the address's slot would show here as 2, and a leak of the total as 2
	// even though the address dropped back to 1 when the leak was released.
	if got := srv.sockets.count(addr); got != 1 {
		t.Fatalf("the address holds %d sockets after a refusal, want the 1 it had", got)
	}
	if got := srv.sockets.count(""); got != 1 {
		t.Fatalf("total = %d after a refusal, want the 1 it had", got)
	}

	// And closing the one socket it holds frees the door again: the freed
	// socket is the one the refusal did not take, so this dial has to be
	// accepted, not only attempted.
	conn.Close()
	deadline := time.Now().Add(5 * time.Second)
	for {
		total, held := srv.sockets.count(""), srv.sockets.count(addr)
		if total == 0 && held == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("after its only socket closed the server holds %d sockets, %d of them the address", total, held)
		}
		time.Sleep(10 * time.Millisecond)
	}
	again, resp, err := websocket.DefaultDialer.Dial(url, nil)
	t.Cleanup(func() {
		if again != nil {
			again.Close()
		}
	})
	if again == nil {
		t.Fatalf("the dial after the slot was freed: response %v, error %v, want an accepted socket", resp, err)
	}
	joinBare(t, again, "cap-room")
	// One join at a time holds one socket: the freed slot plus this dial is
	// exactly the one the refusal did not take. A refusal that charged the
	// total would show here as two, and the next join in an empty room would
	// then be refused by a socket that is not there.
	if got := srv.sockets.count(""); got != 1 {
		t.Fatalf("total = %d with one socket joined, want 1", got)
	}
}

// remoteAddr is the key the server uses for a dial on url: with no
// -behind-proxy and no X-Forwarded-For, clientAddr answers the host of the
// socket's own address, which is the test server's host (TestClientAddr* pins
// the proxy half of clientAddr itself).
func remoteAddr(t *testing.T, url string) string {
	t.Helper()
	u, err := neturl.Parse(url)
	if err != nil {
		t.Fatalf("parse %s: %v", url, err)
	}
	return u.Hostname()
}

// The refusal at the total reaches the log in the shape production runs it:
// the default room map (200 rooms, 8 peers: a total of 1600) and the per
// address cap of 24. The warning is the operator's only sign that the whole
// deployment is full, so it is asserted as a line, not as the 429 alone. Behind
// the proxy the address buckets are per client and cannot fill first, which is
// exactly the shape a test that only filled one address would miss.
func TestGlobalSocketCapWarnsInTheProductionShape(t *testing.T) {
	var logMu sync.Mutex
	var logged bytes.Buffer
	cfg := &Config{MaxPeers: 8, MaxRooms: 200, MaxMsgBytes: 1 << 18}
	// The address passed to acquire is the rightmost XFF entry behind the
	// proxy; the refusal comes from the handler, so the count is read here.
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(&logMuWriter{&logMu, &logged}, nil)))
	// Production: the room map's ceiling, and the per address cap left at 24.
	if srv.socketCap != 1600 {
		t.Fatalf("socketCap = %d with the default room map, want 1600", srv.socketCap)
	}
	if srv.sockets.max != 24 {
		t.Fatalf("per address cap = %d, want 24", srv.sockets.max)
	}

	// Fill the total the way a spread of hosts does: one socket each, so no
	// address is near its 24 and only the ceiling can refuse. The keys are
	// bare addresses, as clientAddr answers them.
	for i := 0; i < 1600; i++ {
		host := fmt.Sprintf("203.%d.%d.%d", i>>16&255, i>>8&255, i&255)
		if why := srv.sockets.acquire(host); why != socketGranted {
			t.Fatalf("socket %d of the total: %v", i, why)
		}
	}
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/ws", nil)
	req.RemoteAddr = "198.51.100.7:40000"
	srv.acceptSocket(rec, req, "198.51.100.7")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("a socket past the total: %d, want %d", rec.Code, http.StatusTooManyRequests)
	}
	line := logged.String()
	if !strings.Contains(line, "global cap") || !strings.Contains(line, "live=1600") || !strings.Contains(line, "cap=1600") {
		t.Fatalf("no global cap warning in the production shape; log was %q", line)
	}
	// The address it refused is not in the line.
	if strings.Contains(line, "198.51.100.7") {
		t.Fatalf("the warning names an address: %q", line)
	}

	// One line a minute, not one a connection: a flood of refusals adds none.
	logged.Reset()
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/ws", nil)
	req.RemoteAddr = "198.51.100.7:40001"
	srv.acceptSocket(rec, req, "198.51.100.7")
	if logged.Len() != 0 {
		t.Fatalf("a second refusal inside the minute logged %q", logged.String())
	}

	// A refusal at one address's own cap is not the operator's line, even
	// after the minute: the deployment is not full, one host is knocking.
	srv.sockets = newLiveSocketsTotal(24, 1600)
	for i := 0; i < 24; i++ {
		if why := srv.sockets.acquire("198.51.100.7"); why != socketGranted {
			t.Fatalf("socket %d of one address: %v", i, why)
		}
	}
	srv.warnMu.Lock()
	srv.lastWarn = time.Now().Add(-time.Minute)
	srv.warnMu.Unlock()
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/ws", nil)
	req.RemoteAddr = "198.51.100.7:40002"
	srv.acceptSocket(rec, req, "198.51.100.7")
	if rec.Code != http.StatusTooManyRequests {
		t.Fatalf("a 25th socket from one address: %d, want %d", rec.Code, http.StatusTooManyRequests)
	}
	if logged.Len() != 0 {
		t.Fatalf("a refusal at one address's cap logged %q", logged.String())
	}
}

// logMuWriter is a slog sink a test can read, guarded because the handler may
// log from more than one goroutine.
type logMuWriter struct {
	mu *sync.Mutex
	b  *bytes.Buffer
}

func (w *logMuWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.b.Write(p)
}

// ---------------------------------------------------------------- A8

// A shutdown closes every live socket with a close frame, so a tab learns the
// call is over instead of finding a dead connection later. The read loop is
// joined on its own exit signal, not on the reader goroutine: a goroutine that
// has not been scheduled yet would otherwise look like an open socket.
func TestCloseAllClosesLiveSockets(t *testing.T) {
	exited := make(chan string, 4)
	hcfg := &Config{MaxMsgBytes: 1 << 18, MaxPeers: 8, MaxRooms: 50}
	srv := newServer(hcfg, newHub(hcfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
	// The checkOrigin of a bare server refuses a dial that carries no Origin;
	// the test dials the way a same-origin page does.
	srv.upgrader.CheckOrigin = func(*http.Request) bool { return true }
	mux := http.NewServeMux()
	mux.HandleFunc("/ws", func(w http.ResponseWriter, r *http.Request) {
		who := r.URL.Query().Get("who")
		srv.handleWS(w, r)
		exited <- who
	})
	ts := httptest.NewServer(mux)
	defer ts.Close()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"

	for _, who := range []string{"a", "b"} {
		conn, _, err := websocket.DefaultDialer.Dial(url+"?who="+who, nil)
		if err != nil {
			t.Fatalf("dial %s: %v", who, err)
		}
		defer conn.Close()
		if err := conn.WriteJSON(map[string]any{"t": "join", "room": "shutdown-room"}); err != nil {
			t.Fatalf("join %s: %v", who, err)
		}
		if _, _, err := conn.ReadMessage(); err != nil {
			t.Fatalf("joined %s: %v", who, err)
		}
	}

	srv.closeAll()

	seen := map[string]bool{}
	for i := 0; i < 2; i++ {
		select {
		case who := <-exited:
			seen[who] = true
		case <-time.After(3 * time.Second):
			t.Fatalf("only %v left after closeAll", seen)
		}
	}
	srv.closeMu.Lock()
	n := len(srv.live)
	srv.closeMu.Unlock()
	if n != 0 {
		t.Fatalf("%d sockets are still listed as live", n)
	}
}
