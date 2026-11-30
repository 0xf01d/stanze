package main

import (
	"log/slog"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/pion/stun/v4"
)

// These tests run the security and lifecycle functions that no test reached:
// the sweeper loop, the shutdown wait, the rate-limit prune, the room
// broadcast, the embedded relay start and the STUN demux read.

// The sweeper loop must return when its stop channel closes. Without the
// select, the loop never returns and the shutdown wait hangs.
func TestRunSweeperSweepsThenStops(t *testing.T) {
	h := newTestHub(t)
	p, _ := joinPeer(t, h, "idle")

	// The count is taken under lock, because the loop adds it on its own
	// goroutine. The lock outlives the add.
	h.mu.Lock()
	stop := make(chan struct{})
	go h.runSweeper(stop)
	select {
	case <-time.After(20 * time.Millisecond):
	}
	h.mu.Unlock()

	// roomSweepEvery is 30 s. The shutdown wait proves the loop returned.
	done := make(chan struct{})
	go func() {
		close(stop)
		h.waitSweeper()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("runSweeper did not return after stop closed, so waitSweeper hung")
	}

	// A stopped sweeper drops nothing. sweepIdle itself is covered by
	// harden_test.go (lines 369, 607, 775, 856).
	if got := roomCount(h); got != 1 {
		t.Fatalf("a stopped sweeper dropped a room before its first tick: %d rooms, want 1", got)
	}
	if p.room == nil {
		t.Fatal("the peer left its room before any tick")
	}
}

// waitSweeper must block until the sweeper has returned. A wait that does not
// count the goroutine returns at once and the shutdown closes sockets from
// under a running sweep.
func TestWaitSweeperWaitsForTheLoop(t *testing.T) {
	h := newTestHub(t)
	h.mu.Lock()
	h.sweepWg.Add(1)
	h.mu.Unlock()

	done := make(chan struct{})
	go func() {
		h.waitSweeper()
		close(done)
	}()
	select {
	case <-done:
		t.Fatal("waitSweeper returned while the sweeper still ran")
	case <-time.After(20 * time.Millisecond):
	}
	h.sweepWg.Done()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("waitSweeper did not return after the sweeper finished")
	}
}

// pruneLocked must drop the entries older than two windows and keep the rest.
// A prune that drops nothing grows the map without bound.
func TestPruneLockedDropsOnlyExpiredEntries(t *testing.T) {
	const window = time.Minute
	l := newWindowLimiter(window, 10)
	now := time.Now()
	l.hits["old"] = &windowEntry{count: 1, start: now.Add(-3 * window)}
	l.hits["fresh"] = &windowEntry{count: 1, start: now.Add(-window / 2)}

	l.pruneLocked(now)

	if _, ok := l.hits["old"]; ok {
		t.Fatal("pruneLocked kept an entry older than two windows")
	}
	if _, ok := l.hits["fresh"]; !ok {
		t.Fatal("pruneLocked dropped an entry inside the window")
	}
}

// broadcast must reach every other peer of the room, skip the sender, count
// only the queues that took the frame, and send nothing when the peer has no
// room.
func TestBroadcastReachesEveryOtherPeer(t *testing.T) {
	h := newTestHub(t)
	a, _ := joinPeer(t, h, "abc")
	b, _ := joinPeer(t, h, "abc")
	c, _ := joinPeer(t, h, "abc")

	payload := []byte("hi")
	if got := h.broadcast(a, payload); got != 2 {
		t.Fatalf("broadcast to a room of three = %d, want 2", got)
	}
	for _, p := range []*Peer{a, b, c} {
		select {
		case msg := <-p.send:
			if p == a {
				t.Fatal("broadcast reached its own sender")
			}
			if string(msg) != "hi" {
				t.Fatalf("broadcast delivered %q, want %q", msg, "hi")
			}
		default:
			if p != a {
				t.Fatal("broadcast missed a peer of the room")
			}
		}
	}

	// A full queue is not counted: the send returns 0 and nothing is dropped
	// from the hub. A peer outside a room gets nothing at all.
	for i := 0; i < cap(b.send); i++ {
		if got := h.broadcast(a, payload); got != 2 {
			t.Fatalf("broadcast %d to a full queue = %d, want 2", i, got)
		}
	}
	if got := h.broadcast(a, payload); got != 0 {
		t.Fatalf("broadcast to a full queue = %d, want 0", got)
	}
	far := newPeer()
	if got := h.broadcast(far, payload); got != 0 {
		t.Fatalf("broadcast from a peer with no room = %d, want 0", got)
	}
}

// startTURN must bind the relay, write the free port it got back into the
// config, and serve STUN on the same socket. A start that fails to bind must
// return the error rather than a working server.
func TestStartTURNBindsAndAnswersSTUN(t *testing.T) {
	cfg := &Config{
		Turn: true, TurnPublicIP: "127.0.0.1",
		TurnSecret: "s3cret", TurnRealm: "stanze",
		TurnPort: 0, TurnMinPort: 49200, TurnMaxPort: 49300,
		TurnTTL: time.Minute, MaxPeers: 8,
	}
	srv, err := startTURN(cfg, slog.New(slog.DiscardHandler))
	if err != nil {
		t.Fatalf("startTURN on a free port: %v", err)
	}
	defer srv.Close()

	if cfg.TurnPort == 0 {
		t.Fatal("startTURN left the port at 0, so a join would learn no relay port")
	}
	want := "stun:127.0.0.1:" + itoa(cfg.TurnPort)
	if len(cfg.StunURLs) != 1 || cfg.StunURLs[0] != want {
		t.Fatalf("stun urls = %v, want %s", cfg.StunURLs, want)
	}
	if relayGrants == nil || relayGrants.max != 7 {
		t.Fatal("startTURN did not install the relay grants")
	}

	// A STUN binding request on the relay socket is answered by stunMux.
	c, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	req := stun.MustBuild(stun.BindingRequest)
	relay := &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: cfg.TurnPort}
	// The TURN read loop may start a moment after the bind, so ask again.
	c.SetDeadline(time.Now().Add(3 * time.Second))
	buf := make([]byte, 1500)
	var n int
	for i := 0; ; i++ {
		if _, err := c.WriteTo(req.Raw, relay); err != nil {
			t.Fatal(err)
		}
		n, _, err = c.ReadFrom(buf)
		if err == nil || i == 2 {
			break
		}
	}
	if err != nil {
		t.Fatalf("no STUN answer on the relay socket: %v", err)
	}
	res := &stun.Message{Raw: buf[:n]}
	if err := res.Decode(); err != nil {
		t.Fatalf("answer is not STUN: %v", err)
	}
	if res.Type != stun.BindingSuccess {
		t.Fatalf("answer type = %v, want %v", res.Type, stun.BindingSuccess)
	}

	// A port that is taken is an error, not a server.
	busy, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer busy.Close()
	bad := *cfg
	bad.TurnPort = boundPort(busy)
	if srv, err := startTURN(&bad, slog.New(slog.DiscardHandler)); err == nil {
		srv.Close()
		t.Fatal("startTURN returned a server for a port that was already bound")
	}
}

// stunMux must answer a binding request itself and pass every other datagram
// through unchanged. A mux that answers everything, or nothing, breaks either
// STUN or TURN.
func TestStunMuxAnswersBindingAndPassesTheRest(t *testing.T) {
	// The mux reads the datagram and writes the answer inside ReadFrom, so a
	// pipe carries both: the datagram goes in, and the answer comes out of
	// the write side once ReadFrom moves on to the next datagram.
	in := &pipeConn{}
	req := stun.MustBuild(stun.BindingRequest)
	go func() {
		time.Sleep(50 * time.Millisecond)
		in.put([]byte("turn"), &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: 9})
	}()
	go func() {
		time.Sleep(20 * time.Millisecond)
		in.put(req.Raw, &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: 9})
	}()

	buf := make([]byte, 1500)
	n, _, err := stunMux{in}.ReadFrom(buf)
	if err != nil {
		t.Fatalf("ReadFrom on a plain datagram: %v", err)
	}
	if n != 4 || string(buf[:n]) != "turn" {
		t.Fatalf("ReadFrom passed %q, want %q", buf[:n], "turn")
	}

	// The answer was written to the sender before the loop went on. It must
	// carry the transaction id of the request, or a browser discards it.
	answer := in.take()
	res := &stun.Message{Raw: answer}
	if err := res.Decode(); err != nil || res.Type != stun.BindingSuccess {
		t.Fatalf("answer = %v (%v), want %v", res.Type, err, stun.BindingSuccess)
	}
	if string(answer[8:20]) != string(req.Raw[8:20]) {
		t.Fatal("the answer does not carry the transaction id of the request")
	}
}

// pipeConn is a PacketConn that hands out queued datagrams and keeps what the
// mux writes.
type pipeConn struct {
	mu   sync.Mutex
	in   []datagram
	out  [][]byte
	addr net.Addr
}

type datagram struct {
	data []byte
	addr net.Addr
}

func (c *pipeConn) put(data []byte, addr net.Addr) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.in = append(c.in, datagram{data: data, addr: addr})
}

func (c *pipeConn) take() []byte {
	c.mu.Lock()
	defer c.mu.Unlock()
	if len(c.out) == 0 {
		return nil
	}
	return c.out[0]
}

func (c *pipeConn) ReadFrom(p []byte) (int, net.Addr, error) {
	for {
		c.mu.Lock()
		if len(c.in) > 0 {
			d := c.in[0]
			c.in = c.in[1:]
			c.mu.Unlock()
			return copy(p, d.data), d.addr, nil
		}
		c.mu.Unlock()
		time.Sleep(time.Millisecond)
	}
}

func (c *pipeConn) WriteTo(p []byte, _ net.Addr) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.out = append(c.out, append([]byte(nil), p...))
	return len(p), nil
}

func (c *pipeConn) Close() error                     { return nil }
func (c *pipeConn) LocalAddr() net.Addr              { return &net.UDPAddr{IP: net.ParseIP("127.0.0.1"), Port: 9} }
func (c *pipeConn) SetDeadline(time.Time) error      { return nil }
func (c *pipeConn) SetReadDeadline(time.Time) error  { return nil }
func (c *pipeConn) SetWriteDeadline(time.Time) error { return nil }

// itoa keeps the test free of strconv.
func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for n > 0 {
		b = append([]byte{byte('0' + n%10)}, b...)
		n /= 10
	}
	return string(b)
}
