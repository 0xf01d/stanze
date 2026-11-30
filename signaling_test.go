package main

import (
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// The per address limits hang off clientAddr, so the header order decides who
// gets a fresh window. A proxy appends the address it saw, which makes every
// entry on the left the client's own words. The header is only read from a
// trusted proxy: the socket here is the loopback one TestClientAddrTrustsOnlyTheProxy
// also names, because that is who a test dials as.
func TestClientAddrTakesTheAddressTheProxySaw(t *testing.T) {
	proxy := parseProxyNets("10.0.0.1/32")
	for _, tc := range []struct {
		name   string
		remote string
		xff    string
		want   string
	}{
		{"single entry", "10.0.0.1:1234", "203.0.113.9", "203.0.113.9"},
		{"a forged left entry is ignored", "10.0.0.1:1234", "198.51.100.7, 203.0.113.9", "203.0.113.9"},
		{"two forged left entries", "10.0.0.1:1234", "192.0.2.1, 192.0.2.2, 203.0.113.9", "203.0.113.9"},
		{"trailing spaces", "10.0.0.1:1234", "192.0.2.1 ,  203.0.113.9 ", "203.0.113.9"},
		{"empty entries are skipped", "10.0.0.1:1234", "192.0.2.1, , ", "192.0.2.1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/ws", nil)
			r.RemoteAddr = tc.remote
			r.Header.Set("X-Forwarded-For", tc.xff)
			if got := clientAddr(r, proxy); got != tc.want {
				t.Fatalf("clientAddr = %q, want %q", got, tc.want)
			}
		})
	}
}

// Without a trusted proxy the header is not read at all, whoever sent it.
func TestClientAddrWithoutAProxy(t *testing.T) {
	r := httptest.NewRequest("GET", "/ws", nil)
	r.RemoteAddr = "10.0.0.1:1234"
	r.Header.Set("X-Forwarded-For", "203.0.113.9")
	if got := clientAddr(r, nil); got != "10.0.0.1" {
		t.Fatalf("clientAddr = %q, want the socket address", got)
	}
}

// A room that a leave on another goroutine has already dropped must answer
// with an empty list, not panic on a nil room.
func TestHubHelpersSurviveAGoneRoom(t *testing.T) {
	h := newHub(&Config{MaxPeers: 8, MaxRooms: 4})
	if got := h.peersOf(nil, ""); len(got) != 0 {
		t.Fatalf("peersOf(nil) = %v", got)
	}
	if got := h.peerOf(nil, "abcdef123456"); got != nil {
		t.Fatalf("peerOf(nil) = %v", got)
	}
	h.broadcastTo(nil, mustJSON(serverMsg{T: "peer-left"}))
}

// A relayed blob is spliced into the frame, not marshalled again, so the
// escaping has to survive the trip: the frame is still one JSON object and the
// payload still reads as the same string on the other side.
func TestEncFrameKeepsThePayloadAndItsEscapes(t *testing.T) {
	for _, blob := range []string{
		`"AAAA"`,
		`"a\"b\\c"`,
		`"tab\there"`,
		`"\u00e8 na\u00efve"`,
	} {
		frame := encFrame("abcdef123456", []byte(blob))
		var out serverMsg
		if err := json.Unmarshal(frame, &out); err != nil {
			t.Fatalf("frame for %s is not one object: %v", blob, err)
		}
		if out.T != "enc" || out.From != "abcdef123456" {
			t.Fatalf("frame for %s lost its header: %+v", blob, out)
		}
		var want string
		if err := json.Unmarshal([]byte(blob), &want); err != nil {
			t.Fatalf("test blob %s is not a string: %v", blob, err)
		}
		var got map[string]string
		if err := json.Unmarshal(frame, &got); err != nil {
			t.Fatalf("frame for %s is not a plain object: %v", blob, err)
		}
		if got["b"] != want {
			t.Fatalf("payload changed: got %q want %q", got["b"], want)
		}
	}
}

// ---------------------------------------------------------------- R7

// deadlinedServer is a test server whose liveness budgets the test can wait
// out. It sets the fields before any socket exists and never writes them again,
// so the read goroutine of every connection reads one value: the production
// rule at a test's speed, without the 90 seconds.
func deadlinedServer(t *testing.T, read, join time.Duration) (*server, string) {
	t.Helper()
	srv, url := newTestServer(t, &Config{})
	srv.readTimeout = read
	srv.joinTimeout = join
	return srv, url
}

// dialWS opens one bare socket against a fresh test server, so a test can drive
// the control frames by hand instead of through wireClient.
func dialWS(t *testing.T, url string) *websocket.Conn {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(url, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

// joinBare joins a room on conn without starting a reader goroutine: the test
// itself is the only reader of this socket, so a later close is observed by one
// goroutine and not by two racing each other for the same frame.
func joinBare(t *testing.T, conn *websocket.Conn, room string) {
	t.Helper()
	if err := conn.WriteJSON(map[string]any{"t": "join", "room": room}); err != nil {
		t.Fatalf("join: %v", err)
	}
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		_, data, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("no joined message: %v", err)
		}
		var m map[string]any
		if json.Unmarshal(data, &m) == nil && m["t"] == "joined" {
			conn.SetReadDeadline(time.Time{})
			return
		}
	}
}

// closedWithin reports whether conn sees the socket close inside d. It is the
// only reader of conn, so the error it gets is the server's close and not a
// second goroutine stealing the frame.
func closedWithin(conn *websocket.Conn, d time.Duration) bool {
	done := make(chan struct{})
	go func() {
		defer close(done)
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				return
			}
		}
	}()
	select {
	case <-done:
		return true
	case <-time.After(d):
		return false
	}
}

// A socket that keeps sending frames is alive even if it never answers a ping
// and never sends a pong. The deadline is pushed by the read itself, so a peer
// whose pong path is blocked is not cut for that alone.
func TestFramesKeepAQuietSocketPastTheDeadline(t *testing.T) {
	const budget = 300 * time.Millisecond
	_, url := deadlinedServer(t, budget, time.Hour)

	conn := dialWS(t, url)
	c := newWireClient(t, conn)
	c.send(map[string]any{"t": "join", "room": "alive-by-frames"})
	if _, ok := c.next("joined", 3*time.Second); !ok {
		t.Fatal("no joined message")
	}

	// Three budgets of one frame every quarter budget, and not a single pong:
	// the socket has long outlived a deadline only a pong could move.
	start := time.Now()
	for time.Since(start) < 3*budget {
		c.send(map[string]any{"t": "ping"})
		if _, ok := c.next("pong", budget); !ok {
			t.Fatalf("a peer that kept sending was cut after %v, inside a %v deadline", time.Since(start), budget)
		}
		time.Sleep(budget / 4)
	}
}

// A socket that stops sending entirely is cut at the deadline: traffic is what
// buys a slot, and silence costs it. The measurement starts at the last frame,
// so the deadline that fires is the one that frame re-armed and not the join's.
func TestSilentSocketIsClosedAtTheDeadline(t *testing.T) {
	const budget = 400 * time.Millisecond
	_, url := deadlinedServer(t, budget, time.Hour)

	conn := dialWS(t, url)
	joinBare(t, conn, "goes-quiet")

	// Two budgets of traffic, so the join deadline has long passed and only a
	// re-arm on the read can hold the socket open this far.
	for i := 0; i < 8; i++ {
		if err := conn.WriteJSON(map[string]any{"t": "ping"}); err != nil {
			t.Fatalf("the socket was cut %v into %v of traffic: %v", time.Duration(i)*budget/4, 2*budget, err)
		}
		time.Sleep(budget / 4)
	}

	start := time.Now()
	if !closedWithin(conn, 4*budget) {
		t.Fatalf("a silent socket was still open %v into a %v deadline", time.Since(start), budget)
	}
	if elapsed := time.Since(start); elapsed < budget/2 {
		t.Fatalf("the silent socket closed %v after the last frame, well inside the %v deadline", elapsed, budget)
	}
}

// A socket that sends only pings is credited. The default ping handler answers
// the pong but touches no deadline, so this is the SetPingHandler arm: without
// it a peer that keeps itself alive with control frames is cut at wsReadTimeout
// while its traffic is on the wire.
func TestPingsAloneKeepTheDeadlineMoving(t *testing.T) {
	const budget = 300 * time.Millisecond
	_, url := deadlinedServer(t, budget, time.Hour)

	conn := dialWS(t, url)
	// This end answers nothing and reads nothing: the only traffic from it is
	// the ping itself, so nothing but the server's ping handler can move the
	// deadline.
	joinBare(t, conn, "alive-by-pings")

	start := time.Now()
	for time.Since(start) < 3*budget {
		if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)); err != nil {
			t.Fatalf("a peer that sent only pings was cut after %v, inside a %v deadline: %v", time.Since(start), budget, err)
		}
		time.Sleep(budget / 4)
	}
}

// A socket that answers the keepalive and sends nothing else is credited too.
// A pong is consumed inside ReadMessage and never comes back from it, so the
// read arm cannot see one: only the pong handler can move the deadline for the
// browser on a live call, whose socket carries no application frame at all.
func TestPongsAloneKeepTheDeadlineMoving(t *testing.T) {
	const budget = 300 * time.Millisecond
	_, url := deadlinedServer(t, budget, time.Hour)

	conn := dialWS(t, url)
	joinBare(t, conn, "alive-by-pongs")

	start := time.Now()
	for time.Since(start) < 3*budget {
		if err := conn.WriteControl(websocket.PongMessage, nil, time.Now().Add(time.Second)); err != nil {
			t.Fatalf("a peer that sent only pongs was cut after %v, inside a %v deadline: %v", time.Since(start), budget, err)
		}
		time.Sleep(budget / 4)
	}
}

// The join budget is the whole join. A socket that pings but never knocks must
// not hold a per-address slot for as long as it likes: the control handlers
// re-arm only once the socket has a room.
func TestPingingWithoutJoiningStillLosesItsSlot(t *testing.T) {
	const joinBudget = 300 * time.Millisecond
	srv, url := deadlinedServer(t, time.Hour, joinBudget)
	conn := dialWS(t, url)

	start := time.Now()
	for time.Since(start) < 2*joinBudget {
		if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(time.Second)); err != nil {
			break
		}
		time.Sleep(joinBudget / 8)
	}
	if !closedWithin(conn, 3*joinBudget) {
		t.Fatal("a pinging socket that never joined held its slot past the join budget")
	}
	// The slot went back: the server holds no socket for this connection any
	// more, which is what let the next peer from the address in.
	time.Sleep(50 * time.Millisecond)
	if got := srv.sockets.count(""); got != 0 {
		t.Fatalf("%d sockets are still held after a never-joined peer was cut", got)
	}
}
