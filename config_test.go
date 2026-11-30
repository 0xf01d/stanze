package main

import (
	"net"
	"strconv"
	"strings"
	"testing"
	"time"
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

// validConfig is the smallest configuration every check below accepts.
func validConfig() *Config {
	return &Config{
		Listen:       ":8095",
		MaxPeers:     8,
		MaxRooms:     200,
		MaxMsgBytes:  256 * 1024,
		Turn:         true,
		TurnSecret:   "s",
		TurnPublicIP: "203.0.113.7",
		TurnPort:     3478,
		TurnMinPort:  49200,
		TurnMaxPort:  49300,
		TurnTTL:      10 * time.Minute,
	}
}

// validate is the whole of what a config may not be, and each rule has one
// sentence to say. The table pins both: what is refused, the exact words, and —
// in the two multi-fault rows — that the earlier rule is the one that speaks.
// That last part is the behaviour a split of this function could silently
// change, because a reader could reorder the checks and see nothing.
func TestConfigValidateRefusesWhatItCannotHonour(t *testing.T) {
	for _, tc := range []struct {
		name string
		edit func(*Config)
		want string // empty means the config is accepted
	}{
		{"the valid one", func(*Config) {}, ""},
		{"no address at all", func(c *Config) { c.Listen = "" },
			"-listen must not be empty"},
		{"one peer is not a room", func(c *Config) { c.MaxPeers = 1 },
			"-max-peers must be at least 2"},
		{"more peers than a mesh pays for", func(c *Config) { c.MaxPeers = 33 },
			"-max-peers above 32"},
		{"no rooms", func(c *Config) { c.MaxRooms = 0 },
			"-max-rooms must be positive"},
		{"a frame too small to hold a payload", func(c *Config) { c.MaxMsgBytes = 4095 },
			"-max-msg-bytes must be between 4096 and 8388608"},
		{"a frame too large to buffer", func(c *Config) { c.MaxMsgBytes = 8*1024*1024 + 1 },
			"-max-msg-bytes must be between 4096 and 8388608"},
		{"a relay range that starts at port zero", func(c *Config) { c.TurnMinPort = 0 },
			"-turn-min-port must be between 1 and 65535"},
		{"a relay range past the last port", func(c *Config) { c.TurnMaxPort = 65536 },
			"-turn-max-port must be between 1 and 65535"},
		{"an empty relay range", func(c *Config) { c.TurnMaxPort = c.TurnMinPort },
			"-turn-max-port must be greater than -turn-min-port"},
		{"a listening port that is not one", func(c *Config) { c.TurnPort = -1 },
			"-turn-port must be between 0 and 65535"},
		{"a tcp listening port past the last one", func(c *Config) { c.TurnTCPPort = 65536 },
			"-turn-tcp-port must be between 0 and 65535"},
		{"the relay listening inside its own range", func(c *Config) { c.TurnPort = 49250 },
			"-turn-port 49250 is inside the relay range 49200-49300"},
		{"the tcp relay listening inside its own range", func(c *Config) { c.TurnTCPPort = 49250 },
			"-turn-tcp-port 49250 is inside the relay range 49200-49300"},
		{"a port of zero is the kernel's choice, not a collision", func(c *Config) { c.TurnPort = 0 }, ""},
		{"no lifetime on a credential", func(c *Config) { c.TurnTTL = 0 },
			"-turn-ttl must be positive"},
		{"a credential that outlives the call", func(c *Config) { c.TurnTTL = time.Hour + time.Second },
			"-turn-ttl above an hour"},
		// Two faults, and the first rule in the file is the one that answers.
		{"no address and no room either", func(c *Config) { c.Listen = ""; c.MaxRooms = 0 },
			"-listen must not be empty"},
		{"too many peers and a bad relay range", func(c *Config) { c.MaxPeers = 40; c.TurnMinPort = 0 },
			"-max-peers above 32"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig()
			tc.edit(cfg)
			err := cfg.validate()
			if tc.want == "" {
				if err != nil {
					t.Fatalf("validate refused a valid config: %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("validate accepted the config; want %q", tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want it to name %q", err, tc.want)
			}
		})
	}
}

// The allowed origin must be one origin: one scheme, one host, one port.
// A browser sends these three and nothing else. The check compares the whole
// string. So a path, a query or a trailing slash would refuse every real page.
// The tests set BehindProxy, because an allowed origin needs it.
func TestConfigRefusesAnAllowedOriginThatIsNotOneOrigin(t *testing.T) {
	for _, tc := range []struct {
		name   string
		origin string
		want   string // empty means the config is accepted
	}{
		{"a bare origin", "https://stanze.example", ""},
		{"an origin with a port", "https://stanze.example:8443", ""},
		{"plain http", "http://127.0.0.1:8095", ""},
		{"a trailing slash", "https://stanze.example/",
			"-allowed-origin must not carry a path or a query"},
		{"a path", "https://stanze.example/room",
			"-allowed-origin must not carry a path or a query"},
		{"a query", "https://stanze.example/?a=1",
			"-allowed-origin must not carry a path or a query"},
		{"a list of origins", "https://a.example,https://b.example",
			"-allowed-origin must name one scheme, host and port"},
		{"a space", "https://stanze.example ",
			"-allowed-origin must name one scheme, host and port"},
		{"a wildcard", "https://*.example",
			"-allowed-origin must name one scheme, host and port, not a wildcard"},
		{"no scheme", "stanze.example",
			"-allowed-origin must include the scheme"},
		{"a websocket scheme", "wss://stanze.example",
			"-allowed-origin must be http or https"},
		{"no host", "https://",
			"-allowed-origin must name a host"},
		{"credentials", "https://user:pw@stanze.example",
			"-allowed-origin must not carry credentials"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			cfg := validConfig()
			cfg.BehindProxy = true
			cfg.AllowedOrigin = tc.origin
			err := cfg.validate()
			if tc.want == "" {
				if err != nil {
					t.Fatalf("validate refused %q: %v", tc.origin, err)
				}
				return
			}
			if err == nil {
				t.Fatalf("validate accepted %q; want %q", tc.origin, tc.want)
			}
			if !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("error = %q, want it to name %q", err, tc.want)
			}
		})
	}
}

// The range check the listening ports share is only about ports it would hand
// out. A port of zero asks the kernel for one and is never an allocation, and a
// port outside the range is already the operator's answer.
func TestConfigInsideRelayRange(t *testing.T) {
	cfg := validConfig()
	for _, tc := range []struct {
		port int
		want bool
	}{
		{0, false},
		{49199, false},
		{49200, true},
		{49250, true},
		{49300, true},
		{49301, false},
	} {
		if got := cfg.insideRelayRange(tc.port); got != tc.want {
			t.Fatalf("insideRelayRange(%d) = %v, want %v", tc.port, got, tc.want)
		}
	}
}
