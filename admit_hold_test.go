package main

import (
	"testing"
	"time"
)

// The switch and the admit are the two clear commands that fan out to the room,
// and what #190 charges them for is the fan-out. So these count frames: one
// decision costs one frame per moved seat per peer and not one frame per seat
// per peer per seat, a page without the door costs none at all, and the room's
// relay budget pays for what does go out. A test that only watched the last
// frame of a decision would pass against the old code, because the last copy of
// a per seat broadcast looks exactly like the one copy this server sends now.

// quietClient is one socket on the wire with nothing of the join left in it. It
// is the room tests' own client, drained, so a count here is a count of what one
// command wrote and not of what the join wrote before it.
func quietClient(t *testing.T, url, room string) *wireClient {
	t.Helper()
	c, m := wireJoin(t, url, room)
	if seat := toAdmit(m); seat == nil {
		t.Fatal("the join frame carries no seat")
	}
	settle(c)
	return c
}

// framesOver is how many frames one client was written in the next window, and
// what they were. It reads until the window closes rather than until a type it
// expected: the frame count is the point, so nothing is skipped.
func framesOver(c *wireClient, wait time.Duration) []map[string]any {
	deadline := time.After(wait)
	var out []map[string]any
	for {
		select {
		case m, ok := <-c.msgs:
			if !ok {
				return out
			}
			out = append(out, m)
		case <-deadline:
			return out
		}
	}
}

// seated is how many seats the room holds, so an expect line can say what it
// meant by the room rather than by a constant.
func seated(srv *server, room string) int {
	r := roomInMap(srv.hub, room)
	if r == nil {
		return 0
	}
	srv.hub.mu.Lock()
	defer srv.hub.mu.Unlock()
	return len(r.seats)
}

// A switch in a room of N seats and M peers writes M frames per seat that the
// switch moved, and no frame for a seat that did not: shutting a door over an
// all-inside room announces the one seat the door hangs on, opening it lets
// every held seat in for one frame each, and a switch that leaves the door where
// it already was writes nothing at all. The count is a count of frames written
// and not of time, so a slow socket cannot make this pass.
//
// This is the finding itself. Before this, handleHold looped the seats and called
// broadcastTo inside the loop, so a nine guest room paid eighty one frames for
// one click; now the same click pays nine per moved seat.
func TestASwitchWritesOneFramePerMovedSeatPerPeer(t *testing.T) {
	const roomID = "fanout-room"
	const guests = 8
	srv, url := admitServer(t)

	host := quietClient(t, url, roomID)
	peers := make([]*wireClient, 0, guests)
	for i := 0; i < guests; i++ {
		peers = append(peers, quietClient(t, url, roomID))
	}
	all := append([]*wireClient{host}, peers...)
	for _, c := range all {
		settle(c)
	}
	if got := seated(srv, roomID); got != guests+1 {
		t.Fatalf("seats = %d, want %d", got, guests+1)
	}

	// The door shuts: no admission moves, because every guest in the room is
	// already inside it, and the seat the door hangs on is announced. A door
	// that shuts without saying so is the finding: a page that never reads the
	// shut keeps its switch open and creates the next knocker inside.
	host.send(holdRequest(true))
	time.Sleep(120 * time.Millisecond)
	for i, c := range all {
		frames := framesOver(c, 60*time.Millisecond)
		if len(frames) != 1 {
			t.Fatalf("peer %d was written %d frames for a shut door over an all-inside room, want 1", i, len(frames))
		}
		seat := toAdmit(frames[0])
		if seat == nil || seat.Of != host.self {
			t.Fatalf("peer %d read %v, want the seat the door hangs on (%s)", i, frames[0], host.self)
		}
	}

	// Two guests knock at the shut door: they are held, and opening the door
	// moves exactly their two seats.
	for i := 0; i < 2; i++ {
		all = append(all, quietClient(t, url, roomID))
	}
	for _, c := range all {
		settle(c)
	}
	if got := seated(srv, roomID); got != guests+3 {
		t.Fatalf("seats = %d, want %d", got, guests+3)
	}

	// The door opens: two seats moved, every peer reads both, and nobody is
	// written a third frame. The old code wrote two frames per seat per peer.
	host.send(holdRequest(false))
	time.Sleep(150 * time.Millisecond)
	for i, c := range all {
		frames := framesOver(c, 80*time.Millisecond)
		if len(frames) != 2 {
			t.Fatalf("peer %d was written %d frames on an opened door, want 2", i, len(frames))
		}
		// Each frame names one seat and that seat moved: a frame is a decision
		// about a guest, not a roster and not a repeat.
		seen := map[string]bool{}
		for _, m := range frames {
			seat := toAdmit(m)
			if seat == nil || seat.Of == "" {
				t.Fatalf("peer %d read a frame that names no seat: %v", i, m)
			}
			if seen[seat.Of] {
				t.Fatalf("peer %d read seat %s twice", i, seat.Of)
			}
			seen[seat.Of] = true
			if !seat.In {
				t.Fatalf("peer %d was told %s is outside after the door opened", i, seat.Of)
			}
		}
	}
}

// An admit is the same walk with one seat moved: the guest it is about is named
// once to every peer of the room, and a second admit for a guest that is already
// in moves no cell and is met with the same silence a cheap hold gets — the
// record already says what the frame would say.
func TestAnAdmitWritesOneFramePerPeerForTheGuestItNames(t *testing.T) {
	const roomID = "admit-count-room"
	srv, url := admitServer(t)

	host := quietClient(t, url, roomID)
	guest := quietClient(t, url, roomID)
	third := quietClient(t, url, roomID)
	all := []*wireClient{host, guest, third}
	for _, c := range all {
		settle(c)
	}
	host.send(holdRequest(true))
	for _, c := range all {
		settle(c)
	}

	// Three peers, one moved seat: three frames, one per peer each.
	host.send(map[string]any{"t": "admit", "to": third.self})
	time.Sleep(120 * time.Millisecond)
	for i, c := range all {
		frames := framesOver(c, 80*time.Millisecond)
		if len(frames) != 1 {
			t.Fatalf("peer %d was written %d frames for one admit, want 1", i, len(frames))
		}
		seat := toAdmit(frames[0])
		if seat == nil || seat.Of != third.self || !seat.In {
			t.Fatalf("peer %d read %v, want the seat of %s inside", i, frames[0], third.self)
		}
	}
	if !srv.hub.Admitted(roomInMap(srv.hub, roomID), third.self) {
		t.Fatal("the guest was not admitted")
	}

	// The same admit again: the seat is already in, so the only news is that
	// seat, one frame per peer — the record is echoed to the asker and no other
	// seat is re-announced. This is the shape the old code had for one guest,
	// kept for the repeat so a dropped answer can be asked for again.
	host.send(map[string]any{"t": "admit", "to": third.self})
	time.Sleep(120 * time.Millisecond)
	for i, c := range all {
		frames := framesOver(c, 80*time.Millisecond)
		if len(frames) != 1 {
			t.Fatalf("peer %d was written %d frames for a repeated admit, want 1", i, len(frames))
		}
		if seat := toAdmit(frames[0]); seat == nil || seat.Of != third.self || !seat.In {
			t.Fatalf("peer %d read %v, want the seat of %s still in", i, frames[0], third.self)
		}
	}
}

// The shut door reaches the room, and the cheap hold is still cheap. A shut
// announces the seat the door hangs on, once per peer, so every page inside
// reads that the door it can no longer pass has shut — that is the finding: a
// page that never reads the shut keeps its switch open, and `heldOutside` seeds
// the next knocker inside on that stale switch. A switch that leaves the door
// where it already was writes nothing at all, so a page cannot make the room pay
// for the switch once a second by repeating it.
func TestAShutDoorIsAnnouncedAndARepeatIsSilent(t *testing.T) {
	const roomID = "cheap-hold-room"
	srv, url := admitServer(t)

	host := quietClient(t, url, roomID)
	guest := quietClient(t, url, roomID)
	all := []*wireClient{host, guest}
	for _, c := range all {
		settle(c)
	}

	// The door shuts over a room whose seats are all inside. No admission moves
	// — a guest admitted once stays admitted — and the room is told anyway: the
	// seat the door hangs on, one frame per peer, and no other.
	host.send(holdRequest(true))
	time.Sleep(120 * time.Millisecond)
	for i, c := range all {
		frames := framesOver(c, 60*time.Millisecond)
		if len(frames) != 1 {
			t.Fatalf("peer %d was written %d frames for a shut door, want 1", i, len(frames))
		}
		seat := toAdmit(frames[0])
		if seat == nil || seat.Of != host.self || !seat.In {
			t.Fatalf("peer %d read %v, want the seat of the door keeper (%s) still inside", i, frames[0], host.self)
		}
	}
	room := roomInMap(srv.hub, roomID)
	if room == nil {
		t.Fatal("the room went")
	}
	if len(srv.hub.Held(room)) != 0 {
		t.Fatal("the shut door held a guest that was already inside")
	}
	if srv.hub.AdmittedIDs(room) == nil || len(srv.hub.AdmittedIDs(room)) != len(all) {
		t.Fatalf("the shut door moved an admission: %v", srv.hub.AdmittedIDs(room))
	}

	// And again, and again: a held door shut again is still shut, and each of
	// these has nowhere to go.
	host.send(holdRequest(true))
	host.send(holdRequest(true))
	time.Sleep(120 * time.Millisecond)
	for i, c := range all {
		if got := len(framesOver(c, 60*time.Millisecond)); got != 0 {
			t.Fatalf("peer %d was written %d frames for a switch that moved no seat, want 0", i, got)
		}
	}

	// A guest knocking at the shut door is held, and is announced held before
	// the knock: a page that builds the pair off the knock alone has nothing to
	// read the door from. A second open then moves its seat.
	late, _ := wireJoin(t, url, roomID)
	for _, c := range append(all, late) {
		settle(c)
	}
	if len(srv.hub.Held(room)) != 1 {
		t.Fatalf("held = %v, want just the guest that knocked", srv.hub.Held(room))
	}
	host.send(holdRequest(false))
	time.Sleep(120 * time.Millisecond)
	for _, c := range append(all, late) {
		if got := len(framesOver(c, 80*time.Millisecond)); got != 1 {
			t.Fatalf("a peer was written %d frames for the seat that was let in, want 1", got)
		}
	}
	if !srv.hub.Admitted(room, late.self) {
		t.Fatal("the guest that knocked was not let in")
	}

	// The door is open now, so opening it again moves nothing and says nothing.
	host.send(holdRequest(false))
	time.Sleep(120 * time.Millisecond)
	for i, c := range append(all, late) {
		if got := len(framesOver(c, 60*time.Millisecond)); got != 0 {
			t.Fatalf("peer %d was written %d frames for an open door reopened, want 0", i, got)
		}
	}
}

// A page that does not hold the door costs the room nothing: no seat, no frame,
// no budget. The refusal is the same silence it was (by design, so the asker
// learns nothing); the point of this test is the price, and the price of a
// refused command is that nothing is allocated and nothing is written.
func TestARefusedDecisionCostsNoFrameAndNoBudget(t *testing.T) {
	const roomID = "refused-room"
	srv, url := admitServer(t)

	host := quietClient(t, url, roomID)
	guest := quietClient(t, url, roomID)
	late := quietClient(t, url, roomID)
	for _, c := range []*wireClient{host, guest, late} {
		settle(c)
	}

	before := srv.budgetTokens(roomID)

	// An admit from a page without the right, an admit naming nobody, an admit
	// naming a page that is not in this room, and a switch from a page without
	// the right: four frames in, nothing out, nothing spent.
	guest.send(map[string]any{"t": "admit", "to": late.self})
	guest.send(map[string]any{"t": "admit", "to": ""})
	guest.send(map[string]any{"t": "admit", "to": "not-a-peer"})
	guest.send(holdRequest(true))
	time.Sleep(120 * time.Millisecond)
	for i, c := range []*wireClient{host, guest, late} {
		if got := len(framesOver(c, 60*time.Millisecond)); got != 0 {
			t.Fatalf("peer %d was written %d frames for a refused command, want 0", i, got)
		}
	}
	// Nothing was charged either: a page that cannot move the record cannot
	// spend the room's budget on frames that were never written.
	if after := srv.budgetTokens(roomID); after < before-0.5 {
		t.Fatalf("a refused command spent the room's tokens: %.2f -> %.2f", before, after)
	}
}

// An admit is charged to the room it fans out in, the same account a sealed blob
// is charged to, and the price is the frames it writes. An account that cannot
// pay withholds the news and not the decision: the record is the server's, and a
// token bucket does not move it.
func TestAnAdmitIsPaidForOutOfTheRoomBudget(t *testing.T) {
	const roomID = "priced-room"
	srv, url := admitServer(t)

	host := quietClient(t, url, roomID)
	guest := quietClient(t, url, roomID)
	settle(host)
	settle(guest)
	host.send(holdRequest(true))
	settle(host)
	settle(guest)

	late := quietClient(t, url, roomID)
	for _, c := range []*wireClient{host, guest, late} {
		settle(c)
	}
	// One seat moves (the late guest's), and the room has one frame left: three
	// peers want one frame each and the account cannot pay for them.
	srv.setTokens(roomID, 1)

	host.send(map[string]any{"t": "admit", "to": late.self})
	time.Sleep(120 * time.Millisecond)
	room := roomInMap(srv.hub, roomID)
	if room == nil {
		t.Fatal("the room went on a short budget")
	}
	if !srv.hub.Admitted(room, late.self) {
		t.Fatal("the record did not move because the budget was short")
	}
	for i, c := range []*wireClient{host, guest, late} {
		if got := len(framesOver(c, 60*time.Millisecond)); got != 0 {
			t.Fatalf("peer %d was written %d frames with no budget, want 0", i, got)
		}
	}

	// With the account filled again the same admit is answered, so the budget
	// withheld a frame and did not eat the decision.
	srv.setTokens(roomID, roomBudget.burst)
	host.send(map[string]any{"t": "admit", "to": late.self})
	time.Sleep(120 * time.Millisecond)
	if got := len(framesOver(late, 80*time.Millisecond)); got != 1 {
		t.Fatalf("the late guest was written %d frames once the budget was back, want 1", got)
	}
}

// budgetTokens reads what a room's account has left. It is a test's eye on the
// account and touches nothing: no refill, no charge, no mark. It is keyed by room
// id and not by peer, because a closing socket writes the peer's room fields and
// a test that read them would be the race it is looking for.
func (s *server) budgetTokens(roomID string) float64 {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	b := s.budgets["room:"+roomID]
	if b == nil {
		return roomBudget.burst
	}
	return b.tokens
}

// setTokens leaves n frames in a room's account, whatever it held. The refill
// clock starts at this call: the account refills at roomBudget.perSecond, so an
// account set a few milliseconds before the command it is meant to refuse
// without moving `last` would have refilled the cost in the meantime and the
// test would be measuring the clock and not the refusal.
func (s *server) setTokens(roomID string, n float64) {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	b := s.budgets["room:"+roomID]
	if b == nil {
		b = &relayBudget{tokens: roomBudget.burst, bytes: roomBudget.bytes, last: time.Now()}
		s.budgets["room:"+roomID] = b
	}
	b.tokens = n
	b.last = time.Now()
}
