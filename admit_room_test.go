package main

import (
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// The waiting room is the server's decision, and these are the things the
// decision has to be worth: one page holds the door, a frame from any other page
// is refused whole, the record is kept in join order, and an admitted guest
// stays admitted. They are driven through the real socket handler, because the
// frames are the contract: a test of hub.admit alone would pass with a server
// that never called it.

// admitServer is a server with the socket route up and the log thrown away.
func admitServer(t *testing.T) (*server, string) {
	t.Helper()
	cfg := &Config{MaxPeers: 16, MaxRooms: 50, MaxMsgBytes: 1 << 18}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
	ts := httptest.NewServer(srv.handleWSHandler())
	t.Cleanup(ts.Close)
	return srv, "ws" + strings.TrimPrefix(ts.URL, "http")
}

// toAdmit unwraps the record off a frame of any type: a join carries its own
// seat in the `admit` field, and a decision has a frame of its own.
func toAdmit(m map[string]any) *admitFrame {
	raw, _ := m["admit"].(map[string]any)
	if raw == nil {
		return nil
	}
	out := &admitFrame{}
	out.Right, _ = raw["right"].(string)
	out.Of, _ = raw["of"].(string)
	out.In, _ = raw["in"].(bool)
	return out
}

// admitOf reads the next admit frame one client is sent, or nil when none comes.
func admitOf(c *wireClient, wait time.Duration) *admitFrame {
	m, ok := c.next("admit", wait)
	if !ok {
		return nil
	}
	return toAdmit(m)
}

// settle reads and throws away every frame a client has queued, so the next read
// sees only what happens after this call. A switch answers the room one frame per
// seat, which a test would otherwise count as one decision.
func settle(c *wireClient) {
	time.Sleep(40 * time.Millisecond)
	for {
		select {
		case <-c.msgs:
		default:
			return
		}
	}
}

// holdRequest is the one clear room command left: the waiting room switch.
// seatIDs is a room's admitting (or held) set in join order, for the tests. A
// room's record is never handed to a caller by id, so it is read through the
// public Admitted answer per seat, in seat order, which is all the tests need.
// The seats are copied under the lock, because Admitted takes the lock itself.
func seatIDs(srv *server, room *Room, admitted bool) []string {
	srv.hub.mu.Lock()
	var seats []string
	if room != nil {
		seats = make([]string, 0, len(room.seats))
		for _, st := range room.seats {
			seats = append(seats, st.id)
		}
	}
	srv.hub.mu.Unlock()
	out := make([]string, 0, len(seats))
	for _, id := range seats {
		if srv.hub.Admitted(room, id) == admitted {
			out = append(out, id)
		}
	}
	return out
}

func holdRequest(on bool) map[string]any {
	return map[string]any{"t": "hold", "action": "hold", "on": on}
}

// The right is held by one page — the room's first joiner — and a frame from a
// page without it is dropped whole. That is the finding: before this, any member
// could admit and the server dropped the frame, so which guest got in depended on
// which member pressed first.
func TestOnePageHoldsTheDoorAndAnothersAdmitIsDropped(t *testing.T) {
	srv, url := admitServer(t)
	const roomID = "door-room"

	host, hostJoin := wireJoin(t, url, roomID)
	first := toAdmit(hostJoin)
	if first == nil {
		t.Fatal("the join frame carries no seat")
	}
	if first.Right != host.self {
		t.Fatalf("the first joiner does not hold the door: %+v", first)
	}
	if !first.In || first.Of != host.self {
		t.Fatalf("the first joiner was not seated inside: %+v", first)
	}

	member, _ := wireJoin(t, url, roomID)
	if _, ok := host.next("peer-joined", 2*time.Second); !ok {
		t.Fatal("the host was not told that a guest knocked")
	}

	// The before of the decision: the guests already in a room whose door shuts
	// stay in, because a guest admitted once stays admitted. Only the guests
	// that knock from now on are held.
	host.send(holdRequest(true))
	settle(host)
	settle(member)

	late, lateJoin := wireJoin(t, url, roomID)
	seat := toAdmit(lateJoin)
	if seat == nil {
		t.Fatal("the join frame carries no seat")
	}
	if seat.In {
		t.Fatalf("a join to a held room was seated inside it: %+v", seat)
	}
	if seat.Right != host.self {
		t.Fatalf("the held guest reads a different door-keeper: %+v", seat)
	}
	// A guest already in stays in when the door shuts: the record holds the
	// guest that knocked after it and nobody else.
	room := roomInMap(srv.hub, roomID)
	held := seatIDs(srv, room, false)
	if len(held) != 1 || held[0] != late.self {
		t.Fatalf("the held set = %v, want just the late guest", held)
	}
	if !srv.hub.Admitted(room, member.self) {
		t.Fatal("a guest that was already inside was held by the door shutting")
	}
	// The page that does not hold the door may not admit anybody: the frame is
	// refused, nothing moves, and nobody is told.
	settle(late)
	member.send(map[string]any{"t": "admit", "to": late.self})
	if m := admitOf(late, 300*time.Millisecond); m != nil {
		t.Fatalf("a peer without the right moved the record: %+v", m)
	}
	if srv.hub.Admitted(room, late.self) {
		t.Fatal("a dropped admit still admitted the guest")
	}

	// The page that holds it admits in one frame, and the room reads the record
	// the server holds: one frame about one guest, and that guest is in.
	host.send(map[string]any{"t": "admit", "to": late.self})
	m := admitOf(late, 2*time.Second)
	if m == nil {
		t.Fatal("the admit was not announced")
	}
	if m.Of != late.self || !m.In {
		t.Fatalf("the record does not say the guest is in: %+v", m)
	}
	if !srv.hub.Admitted(room, late.self) {
		t.Fatal("the server did not record the admission")
	}
}

// The held set and the admitted set are one slice read two ways, so both come
// out in join order and neither can reorder the other. A room admitted out of
// join order still lists its guests in the order they knocked.
func TestTheRecordKeepsJoinOrder(t *testing.T) {
	srv, url := admitServer(t)
	const roomID = "order-room"

	host, _ := wireJoin(t, url, roomID)
	first, _ := wireJoin(t, url, roomID)
	second, _ := wireJoin(t, url, roomID)
	third, _ := wireJoin(t, url, roomID)

	host.send(holdRequest(true))
	settle(host)

	// Admitted backwards, so the order below is the record's and not the order
	// the frames arrived in.
	for _, c := range []*wireClient{third, second, first} {
		settle(c)
		host.send(map[string]any{"t": "admit", "to": c.self})
		if m := admitOf(c, 2*time.Second); m == nil || !m.In {
			t.Fatalf("the admit of %s was not announced", c.self)
		}
	}

	room := roomInMap(srv.hub, roomID)
	want := []string{host.self, first.self, second.self, third.self}
	got := seatIDs(srv, room, true)
	if len(got) != len(want) {
		t.Fatalf("admitted = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("admitted = %v, want %v (join order)", got, want)
		}
	}
	// Nobody is in both sets at once.
	if held := seatIDs(srv, room, false); len(held) != 0 {
		t.Fatalf("held = %v after every seat was let in", held)
	}
}

// A guest admitted once stays admitted. A second admit for it changes nothing —
// the record is the same before and after — and the answer it gets says so.
func TestAnAdmittedGuestStaysAdmitted(t *testing.T) {
	const roomID = "once-room"
	srv, url := admitServer(t)

	host, _ := wireJoin(t, url, roomID)
	guest, _ := wireJoin(t, url, roomID)
	host.send(holdRequest(true))
	settle(host)
	settle(guest)
	host.send(map[string]any{"t": "admit", "to": guest.self})
	if m := admitOf(guest, 2*time.Second); m == nil || !m.In {
		t.Fatalf("the first admit did not let the guest in: %+v", m)
	}

	// The same admit again: answered with the record, and the record unmoved.
	room := roomInMap(srv.hub, roomID)
	before := seatIDs(srv, room, true)
	settle(guest)
	host.send(map[string]any{"t": "admit", "to": guest.self})
	m := admitOf(guest, 2*time.Second)
	if m == nil {
		t.Fatal("a second admit for an admitted guest was met with silence")
	}
	if !m.In || m.Of != guest.self {
		t.Fatalf("the second admit reported the guest as outside: %+v", m)
	}
	after := seatIDs(srv, room, true)
	if len(before) != len(after) || len(after) != 2 {
		t.Fatalf("the admitted set moved on a second admit: %v -> %v", before, after)
	}

	// Opening the door again is not a way to slip a guest out: the guest that
	// was let in is still in.
	host.send(holdRequest(false))
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && !srv.hub.Admitted(room, guest.self) {
		time.Sleep(10 * time.Millisecond)
	}
	if !srv.hub.Admitted(room, guest.self) {
		t.Fatal("opening the door did not leave the guest in")
	}
}

// The record is provenance: the door moves when its holder leaves, and it moves
// to a page that is still there. A room is never left with a door nobody holds,
// which is what would make the waiting room a way to shut a room for good.
func TestTheDoorMovesWhenItsHolderLeaves(t *testing.T) {
	const roomID = "move-room"
	srv, url := admitServer(t)

	host, _ := wireJoin(t, url, roomID)
	guest, _ := wireJoin(t, url, roomID)
	host.send(holdRequest(true))
	settle(host)

	host.conn.Close()
	// The leave is the close: the room is told, and the right moves.
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if room := roomInMap(srv.hub, roomID); room != nil && srv.hub.admitRightOf(room) != host.self {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	room := roomInMap(srv.hub, roomID)
	if room == nil {
		t.Fatal("the room went with its first joiner")
	}
	if right := srv.hub.admitRightOf(room); right != guest.self {
		t.Fatalf("the door is held by %q, want the one page still there", right)
	}
	// The new holder can let itself in, so a held room is never one nobody can
	// open.
	guest.send(map[string]any{"t": "admit", "to": guest.self})
	deadline = time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && !srv.hub.Admitted(room, guest.self) {
		time.Sleep(10 * time.Millisecond)
	}
	if !srv.hub.Admitted(room, guest.self) {
		t.Fatal("the door's new holder could not open its own room")
	}
}

// A frame that names nobody, or names a page that is not in this room, is
// refused: an admit is about a seat this room holds.
func TestAnAdmitNamingNobodyIsRefused(t *testing.T) {
	const roomID = "nobody-room"
	srv, url := admitServer(t)

	host, _ := wireJoin(t, url, roomID)
	// The guest knocks before the door shuts, so it is inside and the test can
	// tell a refused admit apart from a guest that was never in: the record has
	// to stay exactly as the switch left it.
	guest, _ := wireJoin(t, url, roomID)
	host.send(holdRequest(true))
	settle(host)
	settle(guest)
	late, _ := wireJoin(t, url, roomID)

	for _, to := range []string{"", "not-a-peer"} {
		host.send(map[string]any{"t": "admit", "to": to})
		if m := admitOf(late, 200*time.Millisecond); m != nil {
			t.Fatalf("an admit of %q produced a record: %+v", to, m)
		}
	}
	room := roomInMap(srv.hub, roomID)
	if held := seatIDs(srv, room, false); len(held) != 1 || held[0] != late.self {
		t.Fatalf("held = %v, want just the late guest", held)
	}
}
