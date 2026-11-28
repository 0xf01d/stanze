package main

import (
	"net"
	"strconv"
	"strings"
	"testing"
)

// No STUN URL and no third-party default: the relay is on out of the box, and
// it is the STUN endpoint, so a browser never talks to anyone but us.
func TestTurnOnByDefault(t *testing.T) {
	cfg, err := loadConfig([]string{})
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.turnEnabled() {
		t.Fatal("turn is off by default")
	}
	if !cfg.TurnSecretAuto || !cfg.TurnIPAuto {
		t.Fatalf("not auto: secret %v address %v", cfg.TurnSecretAuto, cfg.TurnIPAuto)
	}
	want := "stun:" + cfg.TurnPublicIP + ":" + strconv.Itoa(cfg.TurnPort)
	if len(cfg.StunURLs) != 1 || cfg.StunURLs[0] != want {
		t.Fatalf("stun urls = %v, want %s", cfg.StunURLs, want)
	}
	if strings.Contains(cfg.TurnSecret, "google") || len(cfg.TurnSecret) < 32 {
		t.Fatalf("bad generated secret %q", cfg.TurnSecret)
	}
	ice, err := iceServersFor(cfg, randomUserTag())
	if err != nil || len(ice) != 2 || ice[1].Username == "" {
		t.Fatalf("ice list = %v (%v)", ice, err)
	}
}

func TestTurnOff(t *testing.T) {
	cfg, err := loadConfig([]string{"-turn=false"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.turnEnabled() || len(cfg.StunURLs) != 0 {
		t.Fatalf("turn off but enabled=%v stun=%v", cfg.turnEnabled(), cfg.StunURLs)
	}
}

func TestTurnExplicitWins(t *testing.T) {
	cfg, err := loadConfig([]string{"-turn-secret", "s", "-turn-public-ip", "2001:db8::1", "-turn-port", "3479"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.TurnSecretAuto || cfg.TurnIPAuto {
		t.Fatal("explicit values marked as auto")
	}
	if len(cfg.StunURLs) != 1 || cfg.StunURLs[0] != "stun:[2001:db8::1]:3479" {
		t.Fatalf("stun urls = %v", cfg.StunURLs)
	}
}

// A port of 0 asks for a free one. Binding first and writing the port back
// keeps one source of truth: the joined frame then names the socket the relay
// listens on, never :0, which a browser refuses as an ICE server.
func TestTurnPortZeroTakesBoundPort(t *testing.T) {
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := boundPort(conn)
	conn.Close()
	if port <= 0 {
		t.Fatal("the bound socket named no port")
	}

	cfg, err := loadConfig([]string{"-turn-secret", "s", "-turn-public-ip", "203.0.113.7", "-turn-port", "0"})
	if err != nil {
		t.Fatal(err)
	}
	if len(cfg.StunURLs) != 0 {
		t.Fatalf("stun urls before the bind = %v, want none", cfg.StunURLs)
	}

	setTurnPort(cfg, port)

	want := "stun:203.0.113.7:" + strconv.Itoa(port)
	if len(cfg.StunURLs) != 1 || cfg.StunURLs[0] != want {
		t.Fatalf("stun urls = %v, want %s", cfg.StunURLs, want)
	}
	ice, err := iceServersFor(cfg, randomUserTag())
	if err != nil {
		t.Fatal(err)
	}
	var urls []string
	for _, s := range ice {
		urls = append(urls, s.URLs...)
	}
	if len(urls) != 2 {
		t.Fatalf("ice urls = %v", urls)
	}
	for _, u := range urls {
		if strings.HasSuffix(u, ":0") || strings.Contains(u, ":0?") {
			t.Fatalf("ice url names no port: %s", u)
		}
	}
	if ice[1].URLs[0] != "turn:203.0.113.7:"+strconv.Itoa(port)+"?transport=udp" {
		t.Fatalf("turn urls = %v", ice[1].URLs)
	}
}

// The port is only known once the socket is bound. Until then the list holds
// nothing the browser would reject, and an explicit STUN list is left alone.
func TestTurnPortUnbound(t *testing.T) {
	cfg, err := loadConfig([]string{"-turn-secret", "s", "-turn-public-ip", "203.0.113.7", "-turn-port", "0"})
	if err != nil {
		t.Fatal(err)
	}
	ice, err := iceServersFor(cfg, randomUserTag())
	if err != nil {
		t.Fatal(err)
	}
	if len(ice) != 0 {
		t.Fatalf("ice list before the bind = %v, want none", ice)
	}

	cfg, err = loadConfig([]string{"-turn-secret", "s", "-turn-public-ip", "203.0.113.7", "-turn-port", "0", "-stun", "stun:stun.example:3478"})
	if err != nil {
		t.Fatal(err)
	}
	setTurnPort(cfg, 49000)
	if len(cfg.StunURLs) != 1 || cfg.StunURLs[0] != "stun:stun.example:3478" {
		t.Fatalf("explicit stun replaced: %v", cfg.StunURLs)
	}
}

// The embedded STUN URL is the relay, and a port of 0 asks the kernel for a
// free one: the range is what the allocation manager narrows to uint16, so a
// bound outside the port space wraps into a range nobody asked for, and a
// listening port inside the range puts allocations on the socket the server
// answers on. Every value below is one an operator can type.
func TestTurnPortsMustBeARealRange(t *testing.T) {
	for _, tc := range []struct {
		name string
		args []string
		want string
	}{
		{"a minimum port below the first one",
			[]string{"-turn-min-port", "0"},
			"-turn-min-port must be between 1 and 65535"},
		{"a maximum port past the last one",
			[]string{"-turn-max-port", "70000"},
			"-turn-max-port must be between 1 and 65535"},
		{"a maximum equal to the minimum",
			[]string{"-turn-min-port", "49300", "-turn-max-port", "49300"},
			"-turn-max-port must be greater than -turn-min-port"},
		{"a maximum below the minimum",
			[]string{"-turn-min-port", "49300", "-turn-max-port", "49200"},
			"-turn-max-port must be greater than -turn-min-port"},
		// The default range is 49200-49300, and 49250 is inside it. The
		// secret and the address are given so the relay is wanted by this
		// config alone, whatever the host's routing table says.
		{"a listening port inside the default range",
			[]string{"-turn-secret", "s", "-turn-public-ip", "203.0.113.7", "-turn-port", "49250"},
			"-turn-port 49250 is inside the relay range 49200-49300"},
		{"a tcp port inside the default range",
			[]string{"-turn-secret", "s", "-turn-public-ip", "203.0.113.7", "-turn-tcp-port", "49250"},
			"-turn-tcp-port 49250 is inside the relay range 49200-49300"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := loadConfig(tc.args)
			if err == nil {
				t.Fatalf("loadConfig(%v) accepted the ports", tc.args)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want %q", err, tc.want)
			}
		})
	}
}

// With the relay off there is no port to advertise, so no embedded URL either.
func TestTurnDisabledNoICE(t *testing.T) {
	cfg, err := loadConfig([]string{"-turn=false", "-turn-port", "0"})
	if err != nil {
		t.Fatal(err)
	}
	if cfg.turnEnabled() {
		t.Fatal("turn enabled with the relay off")
	}
	ice, err := iceServersFor(cfg, randomUserTag())
	if err != nil || len(ice) != 0 {
		t.Fatalf("ice list = %v (%v), want none", ice, err)
	}
	if len(cfg.StunURLs) != 0 {
		t.Fatalf("stun urls = %v, want none", cfg.StunURLs)
	}
}
