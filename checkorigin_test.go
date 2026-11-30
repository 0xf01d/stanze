package main

import (
	"io"
	"log/slog"
	"net/http/httptest"
	"testing"
)

// TestCheckOrigin pins the upgrade's Origin check. A page on another site must
// not open the guest's socket, so every origin that is not this Host or the
// deployment's -allowed-origin must be refused. Disable the refusal and this
// test fails.

func newOriginServer(t *testing.T, allowed string) *server {
	t.Helper()
	cfg := &Config{MaxPeers: 8, MaxRooms: 50, MaxMsgBytes: 1 << 18, AllowedOrigin: allowed}
	return newServer(cfg, newHub(cfg), slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func wantOrigin(t *testing.T, srv *server, origin, host string) bool {
	t.Helper()
	r := httptest.NewRequest("GET", "/ws", nil)
	r.Host = host
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	return srv.checkOrigin(r)
}

func TestCheckOrigin(t *testing.T) {
	srv := newOriginServer(t, "")
	proxy := newOriginServer(t, "https://stanze.example")

	for _, tc := range []struct {
		name         string
		srv          *server
		origin, host string
		want         bool
	}{
		{"no origin is not a browser", srv, "", "relay.example", true},
		{"same origin", srv, "https://relay.example", "relay.example", true},
		{"same origin, case folded", srv, "https://Relay.Example", "relay.example", true},
		{"same origin with its default port", srv, "https://relay.example:443", "relay.example", true},
		{"same origin http on 80", srv, "http://relay.example:80", "relay.example", true},
		{"a trailing slash is not refused", srv, "https://relay.example/", "relay.example", true},
		{"another site", srv, "https://evil.example", "relay.example", false},
		{"another port", srv, "https://relay.example:8443", "relay.example", false},
		{"a default port on the other scheme is a port", srv, "http://relay.example:443", "relay.example", false},
		{"a path is not an origin a page has", srv, "https://relay.example/x", "relay.example", false},
		{"a query is refused", srv, "https://relay.example?x=1", "relay.example", false},
		{"a fragment is refused", srv, "https://relay.example#x", "relay.example", false},
		{"credentials are refused", srv, "https://a:b@relay.example", "relay.example", false},
		{"null is refused", srv, "null", "relay.example", false},
		{"a file origin is refused", srv, "file://relay.example", "relay.example", false},
		{"an unparsable origin is refused", srv, "https://[::1", "relay.example", false},
		{"the allowed origin passes a proxy host", proxy, "https://stanze.example", "127.0.0.1:8080", true},
		{"the allowed origin is compared whole", proxy, "https://stanze.example/", "relay.example", false},
		{"the allowed origin does not open another site", proxy, "https://evil.example", "relay.example", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := wantOrigin(t, tc.srv, tc.origin, tc.host); got != tc.want {
				t.Fatalf("checkOrigin(%q, host %q) = %v, want %v", tc.origin, tc.host, got, tc.want)
			}
		})
	}
}
