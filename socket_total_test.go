package main

import (
	"bytes"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// The total of live sockets. The per-address cap bounds one host; the blue
// report's F4 is that nothing bounds every host together, so a spread of
// addresses (a NAT egress, a /64, a botnet) could fill the room map and the
// descriptors while each address stayed inside its own budget. The total is
// that line, and it refuses with the same 429 as the per-address cap so a
// caller cannot tell how full the deployment is.

// TestLiveSocketsTotalCapUnits is the counter itself: the total refuses before
// any address's own budget does, a refusal charges neither counter, and a
// release is the one way down.
func TestLiveSocketsTotalCapUnits(t *testing.T) {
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

// TestGlobalSocketCapRefusesAtTheTotal runs the real handler with a total of two,
// an address cap far above it, and two different addresses: the first socket
// joins, the second is refused with 429, and the second address's socket is
// refused too, so the refusal follows the total and not the address.
func TestGlobalSocketCapRefusesAtTheTotal(t *testing.T) {
	srv, url := newTestServer(t, &Config{})
	srv.socketCap = 2
	srv.sockets = newLiveSocketsTotal(liveSocketsPerAddr, 2)

	first := dialWS(t, url)
	joinBare(t, first, "total-room")
	second := dialWS(t, url)
	joinBare(t, second, "total-room")
	if got := srv.sockets.count(""); got != 2 {
		t.Fatalf("total = %d after two joins, want 2", got)
	}

	third, resp, err := websocket.DefaultDialer.Dial(url, nil)
	if third != nil {
		third.Close()
	}
	if resp == nil || resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("a third socket under a total of two: response %v, error %v, want %d", resp, err, http.StatusTooManyRequests)
	}
	// The same answer the per-address cap gives, byte for byte: the caller
	// learns it may not connect and not which of the two ceilings refused it.
	if body, _ := io.ReadAll(resp.Body); strings.TrimSpace(string(body)) != "too many connections" {
		t.Fatalf("the refusal body = %q, want the per-address one", body)
	}

	// The refusal charged nothing.
	if got := srv.sockets.count(""); got != 2 {
		t.Fatalf("total = %d after a refusal, want the 2 it had", got)
	}
	// And a freed slot is the door again.
	first.Close()
	deadline := time.Now().Add(5 * time.Second)
	for srv.sockets.count("") != 1 {
		if time.Now().After(deadline) {
			t.Fatalf("after one socket closed the total is %d, want 1", srv.sockets.count(""))
		}
		time.Sleep(10 * time.Millisecond)
	}
	again := dialWS(t, url)
	joinBare(t, again, "total-room")
}

// TestGlobalSocketCapIsTheRoomMap pins the default total and its
// derivation: a full room in every room is the most the map can hold, so it is
// also the most sockets it can seat, and a total above it would only refuse
// rooms later than the room map already does.
func TestGlobalSocketCapIsTheRoomMap(t *testing.T) {
	cfg := &Config{MaxPeers: 8, MaxRooms: 200, MaxMsgBytes: 1 << 18}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
	if srv.socketCap != cfg.MaxRooms*cfg.MaxPeers {
		t.Fatalf("socketCap = %d, want maxRooms*maxPeers = %d", srv.socketCap, cfg.MaxRooms*cfg.MaxPeers)
	}
	if srv.sockets.all != srv.socketCap {
		t.Fatalf("the limiter's total = %d, want the server's cap %d", srv.sockets.all, srv.socketCap)
	}
	// With the maximum a config may ask for, the total stays below what a
	// default file-descriptor limit (1024) would refuse anyway: the room map
	// is the binding ceiling, and this records that it stays one.
	max := &Config{MaxPeers: 32, MaxRooms: 200}
	if got := max.MaxRooms * max.MaxPeers; got <= 1024 {
		t.Fatalf("the largest total a config allows is %d, at or below the soft fd limit; the room map is no longer the binding ceiling", got)
	}
}

// TestGlobalSocketCapLogsOnceAMinute is the operator's line: a refusal at the
// total is the whole deployment saying no, and it is logged once a minute as a
// count and a cap, never an address. A refusal at one address's own cap is not
// that line.
func TestGlobalSocketCapLogsOnceAMinute(t *testing.T) {
	var logMu sync.Mutex
	var logged bytes.Buffer
	cfg := &Config{MaxPeers: 8, MaxRooms: 2, MaxMsgBytes: 1 << 18}
	srv := newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(&logMuWriter{&logMu, &logged}, nil)))
	if srv.socketCap != 16 {
		t.Fatalf("socketCap = %d with two rooms of eight, want 16", srv.socketCap)
	}
	for i := 0; i < 16; i++ {
		if why := srv.sockets.acquire(fmt.Sprintf("203.0.113.%d", i+1)); why != socketGranted {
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
	if !strings.Contains(line, "global cap") || !strings.Contains(line, "live=16") || !strings.Contains(line, "cap=16") {
		t.Fatalf("no global cap warning; log was %q", line)
	}
	if strings.Contains(line, "198.51.100.7") {
		t.Fatalf("the warning names an address: %q", line)
	}
	logged.Reset()
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/ws", nil)
	req.RemoteAddr = "198.51.100.7:40001"
	srv.acceptSocket(rec, req, "198.51.100.7")
	if logged.Len() != 0 {
		t.Fatalf("a second refusal inside the minute logged %q", logged.String())
	}
}
