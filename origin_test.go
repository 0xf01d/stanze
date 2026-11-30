package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

// What an operator may write into -allowed-origin, and which Origin a websocket
// upgrade may carry. The blue report's F1 and F6: -allowed-origin was
// documented as an optional extra, never validated, and compared as a whole
// string, so a trailing slash or a wildcard-shaped value read like an allowance
// and refused every real page (or accepted one that was not this deployment's).

// TestValidateAllowedOriginShapes pins every shape of -allowed-origin. The
// accepted ones are the forms a browser sends as Origin: scheme, host, and
// nothing else. Anything else is refused with the flag's name, so an operator
// who typed a wildcard, a path or a trailing slash reads which flag to fix.
func TestValidateAllowedOriginShapes(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value string
		want  string // "" means accepted
	}{
		{"empty is same host only", "", ""},
		{"https origin", "https://stanze.example", ""},
		{"http origin with a port", "http://127.0.0.1:8095", ""},
		{"https origin on a non-default port", "https://stanze.example:8443", ""},
		{"the wildcard", "https://*", "-allowed-origin must name one scheme, host and port"},
		{"a bare wildcard", "*", "-allowed-origin must name one scheme, host and port"},
		{"a scheme wildcard", "*://stanze.example", "-allowed-origin must name one scheme, host and port"},
		{"no scheme", "stanze.example", "-allowed-origin must include the scheme"},
		{"a websocket scheme", "wss://stanze.example", "-allowed-origin must be http or https"},
		{"a file scheme", "file:///etc/passwd", "-allowed-origin must be http or https"},
		{"no host", "https://", "-allowed-origin must name a host"},
		{"a path", "https://stanze.example/app", "-allowed-origin must not carry a path or a query"},
		{"a trailing slash", "https://stanze.example/", "-allowed-origin must not carry a path or a query"},
		{"a query", "https://stanze.example?x=1", "-allowed-origin must not carry a path or a query"},
		{"a fragment", "https://stanze.example#x", "-allowed-origin must not carry a path or a query"},
		{"user information", "https://user:pw@stanze.example", "-allowed-origin must not carry credentials"},
		{"two origins", "https://a.example,https://b.example", "-allowed-origin must name one scheme, host and port"},
		{"surrounding spaces", " https://stanze.example ", "-allowed-origin must name one scheme, host and port"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig()
			// The shape is the subject here. The flag is set with the proxy the
			// pairing rule asks for, which has a test of its own; the empty row
			// is neither, and is accepted.
			cfg.BehindProxy = tc.value != ""
			cfg.AllowedOrigin = tc.value
			err := cfg.validate()
			if tc.want == "" {
				if err != nil {
					t.Fatalf("validate refused %q: %v", tc.value, err)
				}
				return
			}
			if err == nil {
				t.Fatalf("validate accepted -allowed-origin %q", tc.value)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want it to name %q", err, tc.want)
			}
		})
	}
}

// TestValidateOriginNeedsTheProxy is the pairing rule: an allowed origin is the
// deployment's public name, which only a TLS proxy can be serving, and behind a
// proxy an empty origin would leave the Origin check to a Host the proxy may
// rewrite. Each flag refuses to start without the other, with a sentence that
// names both.
func TestValidateOriginNeedsTheProxy(t *testing.T) {
	for _, tc := range []struct {
		name   string
		proxy  bool
		origin string
		want   string
	}{
		{"an origin without a proxy", false, "https://stanze.example",
			"-allowed-origin needs -behind-proxy"},
		{"an origin with a proxy", true, "https://stanze.example", ""},
		{"a proxy without an origin", true, "", "-behind-proxy needs -allowed-origin"},
		{"neither", false, "", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig()
			cfg.BehindProxy = tc.proxy
			cfg.AllowedOrigin = tc.origin
			err := cfg.validate()
			if tc.want == "" {
				if err != nil {
					t.Fatalf("validate refused proxy=%v origin=%q: %v", tc.proxy, tc.origin, err)
				}
				return
			}
			if err == nil {
				t.Fatalf("validate accepted proxy=%v origin=%q", tc.proxy, tc.origin)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want it to name %q", err, tc.want)
			}
		})
	}
}

// TestCheckOrigin is the F1(c)/F6 table: every Origin a browser or a tool can
// put on a websocket upgrade, against the two settings the server may run with.
//
// An empty Origin stays allowed. It is not a browser: every browser sends one
// on a websocket, and the tools and bin/selftest in this tree send none. The
// CSRF surface this check exists for is a page, and a page always names itself,
// so the empty case neither widens nor narrows what a page may do.
func TestCheckOrigin(t *testing.T) {
	for _, tc := range []struct {
		name    string
		host    string
		origin  string
		allowed string // -allowed-origin, at most one host
		want    bool
	}{
		{"no origin at all (a tool, not a browser)", "stanze.example", "", "", true},
		{"no origin with an allowed origin set", "stanze.example", "", "https://other.example", true},
		{"same host", "stanze.example", "https://stanze.example", "", true},
		{"same host with a port", "stanze.example:8095", "http://stanze.example:8095", "", true},
		{"host case mismatch", "Stanze.Example", "https://STANZE.example", "", true},
		{"the https default port is spelled out", "stanze.example", "https://stanze.example:443", "", true},
		{"port mismatch", "stanze.example:8095", "https://stanze.example", "", false},
		{"different host", "stanze.example", "https://evil.example", "", false},
		{"sibling subdomain", "stanze.example", "https://a.stanze.example", "", false},
		{"origin with a trailing slash", "other.example", "https://other.example/", "", true},
		{"origin with a page path", "other.example", "https://other.example/app", "", false},
		{"another scheme for the same host", "other.example", "ftp://other.example", "", false},
		{"null origin", "stanze.example", "null", "", false},
		{"null origin with an allowed origin", "stanze.example", "null", "https://other.example", false},
		{"allowed origin", "stanze.example", "https://other.example", "https://other.example", true},
		{"allowed origin, case mismatch", "stanze.example", "https://Other.Example", "https://other.example", true},
		{"allowed origin with the wrong port", "stanze.example", "https://other.example:8443", "https://other.example", false},
		{"allowed origin, scheme mismatch", "stanze.example", "http://other.example", "https://other.example", false},
		{"allowed origin, trailing slash on the header", "stanze.example", "https://other.example/", "https://other.example", false},
		{"allowed origin, page path on the header", "stanze.example", "https://other.example/app", "https://other.example", false},
		{"allowed origin, host match does not need it", "other.example", "https://other.example", "https://third.example", true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig()
			cfg.AllowedOrigin = tc.allowed
			s := newServer(cfg, newHub(cfg), nil)
			r := httptest.NewRequest("GET", "/ws", nil)
			r.Host = tc.host
			if tc.origin != "" {
				r.Header.Set("Origin", tc.origin)
			}
			if got := s.checkOrigin(r); got != tc.want {
				t.Fatalf("checkOrigin(host %q, origin %q, allowed %q) = %v, want %v",
					tc.host, tc.origin, tc.allowed, got, tc.want)
			}
		})
	}
}
