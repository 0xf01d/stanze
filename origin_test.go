package main

import (
	"net"
	"net/http/httptest"
	"strings"
	"testing"
)

// The trusted proxy of -behind-proxy. The F1 report's point was that
// X-Forwarded-For was believed from every socket once the flag was set, so any
// client could hand itself a fresh per-address budget by writing a different
// address on each join, and a forgotten flag collapsed every guest onto the
// proxy's one key. The fix is a list of proxies whose header is believed.

// TestValidateTrustedProxyCIDR is the third flag of the F1 fix: only a socket
// whose RemoteAddr is inside it may have its X-Forwarded-For believed. It is a
// list of CIDRs so a proxy fleet or a loopback v4 mask can be named, and a
// value that is not a CIDR is refused at start rather than ignored at the door
// (an ignored value would silently fall back to the proxy's own address for
// every guest, which is the F1 availability bug).
func TestValidateTrustedProxyCIDR(t *testing.T) {
	for _, tc := range []struct {
		name  string
		value string
		want  string
	}{
		{"empty trusts nothing", "", ""},
		{"a v4 mask", "127.0.0.1/32", ""},
		{"two masks", "127.0.0.1/32, ::1/128", ""},
		{"a bare address is not a mask", "127.0.0.1", "-trusted-proxy-cidr must be a CIDR"},
		{"a host name is not a mask", "proxy.internal/32", "-trusted-proxy-cidr must be a CIDR"},
		{"a bad width", "10.0.0.0/33", "-trusted-proxy-cidr must be a CIDR"},
		{"a space inside the list", "127.0.0.1/32, ,", "-trusted-proxy-cidr must be a CIDR"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig()
			cfg.TrustedProxyCIDR = tc.value
			err := validateTrusted(tc.value)
			if tc.want == "" {
				if err != nil {
					t.Fatalf("validate refused %q: %v", tc.value, err)
				}
				return
			}
			if err == nil {
				t.Fatalf("validate accepted -trusted-proxy-cidr %q", tc.value)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want it to name %q", err, tc.want)
			}
		})
	}
}

// TestClientAddrTrustsOnlyTheProxy drives clientAddr through the three cases the
// F1 remediation names: a header from an address that is not a trusted proxy is
// the client's own words and is ignored; a header from a trusted proxy is read
// from the rightmost hop, because that is the address the proxy itself saw and
// appended; and with no trusted mask at all the header is never read.
func TestClientAddrTrustsOnlyTheProxy(t *testing.T) {
	trusted := mustProxyNets(t, "127.0.0.1/32, ::1/128")
	for _, tc := range []struct {
		name   string
		remote string
		xff    string
		nets   []*net.IPNet
		want   string
	}{
		{"untrusted remote, header ignored", "203.0.113.9:1234", "198.51.100.7", trusted, "203.0.113.9"},
		{"untrusted remote, forged left hop", "203.0.113.9:1234", "1.2.3.4, 198.51.100.7", trusted, "203.0.113.9"},
		{"trusted v4 remote, rightmost hop", "127.0.0.1:1234", "1.2.3.4, 198.51.100.7", trusted, "198.51.100.7"},
		{"trusted v6 remote", "[::1]:1234", "198.51.100.7", trusted, "198.51.100.7"},
		{"trusted remote, no header", "127.0.0.1:1234", "", trusted, "127.0.0.1"},
		{"no mask at all reads nothing", "127.0.0.1:1234", "198.51.100.7", nil, "127.0.0.1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/ws", nil)
			r.RemoteAddr = tc.remote
			if tc.xff != "" {
				r.Header.Set("X-Forwarded-For", tc.xff)
			}
			if got := clientAddr(r, tc.nets); got != tc.want {
				t.Fatalf("clientAddr = %q, want %q", got, tc.want)
			}
		})
	}
}

// validateTrusted is the one rule of the CIDR flag, in isolation, so a table row
// reads as the flag and not as a whole Config.
func validateTrusted(value string) error {
	c := &Config{TrustedProxyCIDR: value}
	return c.requireTrustedProxyCIDR()
}

// mustProxyNets is parseProxyNets, the production parser, with a bad value fatal
// to the test instead of returned.
func mustProxyNets(t *testing.T, list string) []*net.IPNet {
	t.Helper()
	var out []*net.IPNet
	for _, part := range strings.Split(list, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		_, n, err := net.ParseCIDR(part)
		if err != nil {
			t.Fatalf("ParseCIDR(%q): %v", part, err)
		}
		out = append(out, n)
	}
	return out
}
