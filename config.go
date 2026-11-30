package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds everything that can be set from the command line or the
// environment. Flags win over environment variables.
type Config struct {
	Listen         string
	Debug          bool
	StunURLs       []string
	stunExplicit   bool // an operator gave the STUN list; never replace it
	Turn           bool
	TurnPublicIP   string
	TurnIPAuto     bool
	TurnPort       int
	TurnTCPPort    int
	TurnRealm      string
	TurnSecret     string
	TurnSecretAuto bool
	TurnTTL        time.Duration
	TurnURLs       []string
	TurnMinPort    int
	TurnMaxPort    int
	MaxPeers       int
	MaxRooms       int
	MaxMsgBytes    int64
	BehindProxy    bool
	// TrustedProxyCIDR is the comma separated list of masks that may speak for
	// a client through X-Forwarded-For, and nothing else may. -behind-proxy
	// without it trusts nobody's header, so the door keys on the proxy's own
	// address and the per-address caps collapse to one bucket: the two flags
	// are refused apart for that reason (requireProxyOrigin).
	TrustedProxyCIDR string
	StaticDir        string
	VoskDir          string
	OmniDir          string
	AllowedOrigin    string
}

func envStr(key, def string) string {
	if v, ok := os.LookupEnv(key); ok {
		return v
	}
	return def
}

func envInt(key string, def int) int {
	if v, ok := os.LookupEnv(key); ok {
		if n, err := strconv.Atoi(strings.TrimSpace(v)); err == nil {
			return n
		}
	}
	return def
}

func envDur(key string, def time.Duration) time.Duration {
	if v, ok := os.LookupEnv(key); ok {
		if d, err := time.ParseDuration(strings.TrimSpace(v)); err == nil {
			return d
		}
	}
	return def
}

func splitList(s string) []string {
	var out []string
	for _, part := range strings.Split(s, ",") {
		if p := strings.TrimSpace(part); p != "" {
			out = append(out, p)
		}
	}
	return out
}

type stringList struct {
	values *[]string
}

func (s stringList) String() string {
	if s.values == nil {
		return ""
	}
	return strings.Join(*s.values, ",")
}
func (s stringList) Set(v string) error {
	for _, p := range splitList(v) {
		*s.values = append(*s.values, p)
	}
	return nil
}

func loadConfig(args []string) (*Config, error) {
	cfg := &Config{}

	stun := splitList(envStr("STUN_URLS", ""))
	turnURLs := splitList(envStr("TURN_URLS", ""))
	var stunFlags []string

	fs := flag.NewFlagSet("stanze", flag.ContinueOnError)
	fs.StringVar(&cfg.Listen, "listen", envStr("LISTEN", ":8095"), "address to listen on for HTTP (put a TLS proxy in front for production)")
	fs.BoolVar(&cfg.Debug, "debug", envStr("DEBUG", "") != "", "verbose logging (never logs room ids)")
	fs.Var(stringList{&stunFlags}, "stun", "STUN URL handed to browsers (repeatable, comma separated; env STUN_URLS)")
	fs.BoolVar(&cfg.Turn, "turn", envStr("TURN", "1") != "0", "run the embedded relay and STUN (default on; env TURN=0 disables)")
	fs.StringVar(&cfg.TurnPublicIP, "turn-public-ip", envStr("TURN_PUBLIC_IP", ""), "public IP advertised to clients for the embedded TURN relay; empty takes the outbound address")
	fs.IntVar(&cfg.TurnPort, "turn-port", envInt("TURN_PORT", 3478), "UDP port for the embedded TURN server (0 = a free port at start)")
	fs.IntVar(&cfg.TurnTCPPort, "turn-tcp-port", envInt("TURN_TCP_PORT", 0), "optional TCP port for TURN (0 = off)")
	fs.StringVar(&cfg.TurnRealm, "turn-realm", envStr("TURN_REALM", "stanze"), "TURN realm")
	fs.StringVar(&cfg.TurnSecret, "turn-secret", envStr("TURN_SECRET", ""), "shared secret for ephemeral TURN credentials (env TURN_SECRET); empty makes a random one at each start")
	fs.DurationVar(&cfg.TurnTTL, "turn-ttl", envDur("TURN_TTL", 10*time.Minute), "lifetime of issued TURN credentials")
	fs.Var(stringList{&turnURLs}, "turn-url", "extra TURN URL to advertise, e.g. turns:example.com:5349?transport=tcp (repeatable; env TURN_URLS)")
	fs.IntVar(&cfg.TurnMinPort, "turn-min-port", envInt("TURN_MIN_PORT", 49200), "lowest relay port for TURN allocations")
	fs.IntVar(&cfg.TurnMaxPort, "turn-max-port", envInt("TURN_MAX_PORT", 49300), "highest relay port for TURN allocations")
	fs.IntVar(&cfg.MaxPeers, "max-peers", envInt("MAX_PEERS", 8), "maximum peers in one room")
	fs.IntVar(&cfg.MaxRooms, "max-rooms", envInt("MAX_ROOMS", 200), "maximum simultaneously existing rooms")
	fs.Int64Var(&cfg.MaxMsgBytes, "max-msg-bytes", int64(envInt("MAX_MSG_BYTES", 256*1024)), "maximum websocket message size in bytes")
	fs.BoolVar(&cfg.BehindProxy, "behind-proxy", envStr("BEHIND_PROXY", "") != "", "a TLS proxy fronts this server: X-Forwarded-For is believed only from -trusted-proxy-cidr, and -allowed-origin is required")
	fs.StringVar(&cfg.TrustedProxyCIDR, "trusted-proxy-cidr", envStr("TRUSTED_PROXY_CIDR", ""), "comma separated CIDRs whose X-Forwarded-For is believed (env TRUSTED_PROXY_CIDR); empty trusts none")
	fs.StringVar(&cfg.StaticDir, "static-dir", envStr("STATIC_DIR", ""), "serve the web client from this directory instead of the embedded copy")
	fs.StringVar(&cfg.VoskDir, "vosk-dir", envStr("VOSK_DIR", ""), "directory with vosk.js and model.tar.gz for the optional in-browser transcription (empty: the feature is not offered)")
	fs.StringVar(&cfg.OmniDir, "omni-dir", envStr("OMNI_DIR", ""), "directory with the sherpa-onnx wasm bundle and the Omnilingual ASR model for the optional multilingual transcription (empty: the feature is not offered)")
	fs.StringVar(&cfg.AllowedOrigin, "allowed-origin", envStr("ALLOWED_ORIGIN", ""), "the browser Origin this deployment is served on, e.g. https://stanze.example (required with -behind-proxy; without it, same host only)")

	if err := fs.Parse(args); err != nil {
		return nil, err
	}

	// A -stun flag replaces the environment default instead of appending to it.
	if len(stunFlags) > 0 {
		stun = stunFlags
	}
	cfg.StunURLs = stun
	cfg.stunExplicit = len(stun) > 0
	cfg.TurnURLs = turnURLs

	// The relay and its STUN are on unless asked off. A missing secret is
	// replaced by a random one per start, and a missing address by the local
	// address the routing table would use (no packet is sent to find it).
	if !cfg.Turn {
		cfg.TurnSecret, cfg.TurnPublicIP = "", ""
	} else {
		if cfg.TurnSecret == "" {
			b := make([]byte, 32)
			if _, err := rand.Read(b); err != nil {
				return nil, fmt.Errorf("turn secret: %w", err)
			}
			cfg.TurnSecret, cfg.TurnSecretAuto = hex.EncodeToString(b), true
		}
		if cfg.TurnPublicIP == "" {
			cfg.TurnPublicIP, cfg.TurnIPAuto = outboundIP(), true
		}
	}

	// With no explicit STUN, use the embedded relay as the STUN endpoint. The
	// TURN server also answers Binding requests, so no third party is contacted.
	cfg.setEmbeddedStun()

	if err := cfg.validate(); err != nil {
		return nil, err
	}
	return cfg, nil
}

// validate refuses a configuration the server could not honour. The checks run
// in the order listed and the first one to fail is the one reported: a later
// check never speaks for an earlier one, so an operator fixing a config sees
// the problems one at a time, in the order a reader of config.go meets them.
func (c *Config) validate() error {
	for _, check := range []func() error{
		c.requireServeAddr,
		c.requireRoomLimits,
		c.requireRelayRange,
		c.requireRelayListenPorts,
		c.requireCredentialTTL,
		c.requireTrustedProxyCIDR,
		c.requireServeOrigin,
		c.requireAllowedOrigin,
		c.requireProxyOrigin,
	} {
		if err := check(); err != nil {
			return err
		}
	}
	return nil
}

// requireServeAddr is the one thing there is no default for: a server with no
// address has nowhere to listen.
func (c *Config) requireServeAddr() error {
	if c.Listen == "" {
		return errors.New("-listen must not be empty")
	}
	return nil
}

// requireRoomLimits bounds what one room and one frame may cost this process.
// The floor of 2 is a room, and the ceiling of 32 is where a full mesh stops
// being cheaper than a relay; the message bound is what the socket read limit
// and the relay both assume.
func (c *Config) requireRoomLimits() error {
	if c.MaxPeers < 2 {
		return fmt.Errorf("-max-peers must be at least 2 (got %d)", c.MaxPeers)
	}
	if c.MaxPeers > 32 {
		return fmt.Errorf("-max-peers above 32 makes the mesh pointless, refusing %d", c.MaxPeers)
	}
	if c.MaxRooms < 1 {
		return errors.New("-max-rooms must be positive")
	}
	if c.MaxMsgBytes < 4096 || c.MaxMsgBytes > 8*1024*1024 {
		return fmt.Errorf("-max-msg-bytes must be between 4096 and 8388608 (got %d)", c.MaxMsgBytes)
	}
	return nil
}

// requireRelayRange makes the relay range a real one: the allocation manager
// narrows the two bounds to uint16, so a value outside a port would wrap into a
// range nobody asked for.
func (c *Config) requireRelayRange() error {
	if c.TurnMinPort < 1 || c.TurnMinPort > 65535 {
		return fmt.Errorf("-turn-min-port must be between 1 and 65535 (got %d)", c.TurnMinPort)
	}
	if c.TurnMaxPort < 1 || c.TurnMaxPort > 65535 {
		return fmt.Errorf("-turn-max-port must be between 1 and 65535 (got %d)", c.TurnMaxPort)
	}
	if c.TurnMaxPort <= c.TurnMinPort {
		return errors.New("-turn-max-port must be greater than -turn-min-port")
	}
	return nil
}

// requireRelayListenPorts checks the ports the relay itself listens on: 0 asks
// the kernel for a free one, anything else must be a port, and a listening port
// inside the relay range would collide with allocations on the same host.
func (c *Config) requireRelayListenPorts() error {
	if c.TurnPort < 0 || c.TurnPort > 65535 {
		return fmt.Errorf("-turn-port must be between 0 and 65535 (got %d)", c.TurnPort)
	}
	if c.TurnTCPPort < 0 || c.TurnTCPPort > 65535 {
		return fmt.Errorf("-turn-tcp-port must be between 0 and 65535 (got %d)", c.TurnTCPPort)
	}
	if !c.turnWanted() {
		return nil
	}
	if c.insideRelayRange(c.TurnPort) {
		return fmt.Errorf("-turn-port %d is inside the relay range %d-%d", c.TurnPort, c.TurnMinPort, c.TurnMaxPort)
	}
	if c.insideRelayRange(c.TurnTCPPort) {
		return fmt.Errorf("-turn-tcp-port %d is inside the relay range %d-%d", c.TurnTCPPort, c.TurnMinPort, c.TurnMaxPort)
	}
	return nil
}

// insideRelayRange reports whether a listening port would be handed out as a
// relay allocation. A port of 0 is a request for a free one, never a collision.
func (c *Config) insideRelayRange(port int) bool {
	return port > 0 && port >= c.TurnMinPort && port <= c.TurnMaxPort
}

// requireCredentialTTL keeps a minted credential short lived: no lifetime is a
// lifetime of zero, and past an hour the relay is a standing account rather
// than a credential for one call.
func (c *Config) requireCredentialTTL() error {
	if c.TurnTTL <= 0 {
		return fmt.Errorf("-turn-ttl must be positive (got %s)", c.TurnTTL)
	}
	if c.TurnTTL > time.Hour {
		return fmt.Errorf("-turn-ttl above an hour makes the relay a lasting credential, refusing %s", c.TurnTTL)
	}
	return nil
}

// requireTrustedProxyCIDR refuses a -trusted-proxy-cidr that names no usable
// mask. A bare address is the mistake to expect (it looks like a CIDR), and an
// ignored value would key every guest on the proxy's own address, which is the
// availability loss -behind-proxy exists to avoid.
func (c *Config) requireTrustedProxyCIDR() error {
	for _, part := range strings.Split(c.TrustedProxyCIDR, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			if c.TrustedProxyCIDR != "" {
				return fmt.Errorf("-trusted-proxy-cidr must be a CIDR, got an empty entry in %q", c.TrustedProxyCIDR)
			}
			continue
		}
		if _, _, err := net.ParseCIDR(part); err != nil {
			return fmt.Errorf("-trusted-proxy-cidr must be a CIDR (an address and a /prefix), got %q", part)
		}
	}
	return nil
}

// requireServeOrigin refuses a -allowed-origin that is not one origin. The
// browser sends scheme, host and port and nothing else, and the check compares
// the whole string, so a path, a query or a trailing slash would refuse every
// real page while reading like it allowed one. The scheme is http or https
// because a browser's Origin is the page's scheme, never wss.
func (c *Config) requireServeOrigin() error {
	if c.AllowedOrigin == "" {
		return nil
	}
	if strings.TrimSpace(c.AllowedOrigin) != c.AllowedOrigin || strings.ContainsAny(c.AllowedOrigin, ", ") {
		return fmt.Errorf("-allowed-origin must name one scheme, host and port, got %q", c.AllowedOrigin)
	}
	if strings.Contains(c.AllowedOrigin, "*") {
		return fmt.Errorf("-allowed-origin must name one scheme, host and port, not a wildcard: %q", c.AllowedOrigin)
	}
	u, err := url.Parse(c.AllowedOrigin)
	if err != nil {
		return fmt.Errorf("-allowed-origin %q: %v", c.AllowedOrigin, err)
	}
	if u.Scheme == "" {
		return fmt.Errorf("-allowed-origin must include the scheme, e.g. https://stanze.example (got %q)", c.AllowedOrigin)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("-allowed-origin must be http or https, got %q", c.AllowedOrigin)
	}
	if u.Host == "" {
		return fmt.Errorf("-allowed-origin must name a host, got %q", c.AllowedOrigin)
	}
	if u.User != nil {
		return fmt.Errorf("-allowed-origin must not carry credentials, got %q", c.AllowedOrigin)
	}
	if u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return fmt.Errorf("-allowed-origin must not carry a path or a query, got %q (a browser's Origin has none)", c.AllowedOrigin)
	}
	return nil
}

// requireAllowedOrigin makes -behind-proxy name the origin it serves. Behind a
// TLS terminator the listener's own Host is an internal name, so a websocket
// Origin can only be matched against a configured one; an empty one leaves the
// check to a Host the proxy may rewrite, which is the F1 footgun.
func (c *Config) requireAllowedOrigin() error {
	if c.BehindProxy && c.AllowedOrigin == "" {
		return errors.New("-behind-proxy needs -allowed-origin: behind a proxy the page's Origin is the public name, not the listener's")
	}
	return nil
}

// requireProxyOrigin is the other half, and it is pinned by the F1 report: an
// allowed origin without -behind-proxy trusts X-Forwarded-For from nobody, so
// every guest keys on the proxy's address and the per-address caps become one
// global cap. An operator who names the public origin is deploying behind a
// proxy; saying so with the flag is the difference between that and an outage.
func (c *Config) requireProxyOrigin() error {
	if c.AllowedOrigin != "" && !c.BehindProxy {
		return errors.New("-allowed-origin needs -behind-proxy: without it the proxy's X-Forwarded-For is not believed and every guest shares one address")
	}
	return nil
}

func (c *Config) turnEnabled() bool {
	return c.TurnPublicIP != "" && c.TurnSecret != "" && c.TurnPort != 0
}

// turnWanted reports whether the relay should run. It differs from
// turnEnabled only before the socket is bound: a port of 0 is a request for a
// free one, and the relay has to run to learn it.
func (c *Config) turnWanted() bool {
	return c.TurnPublicIP != "" && c.TurnSecret != "" && c.TurnPort >= 0
}

// setEmbeddedStun fills the STUN list with the embedded relay, unless the
// operator gave one. It runs again after the relay socket is bound, because a
// port of 0 is only known then; a URL of the relay is never a broken one, since
// :0 would name no port at all.
func (c *Config) setEmbeddedStun() {
	if c.stunExplicit || !c.turnEnabled() {
		return
	}
	host := c.TurnPublicIP
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if host == "" || c.TurnPort <= 0 {
		return
	}
	c.StunURLs = []string{fmt.Sprintf("stun:%s:%d", host, c.TurnPort)}
}

func (c *Config) logLevel() slog.Level {
	if c.Debug {
		return slog.LevelDebug
	}
	return slog.LevelInfo
}

// outboundIP returns the local address the routing table would use for the
// default route. A UDP dial only asks the kernel to choose a source address,
// so no packet leaves the host and no third party is contacted.
func outboundIP() string {
	c, err := net.Dial("udp4", "192.0.2.1:9")
	if err != nil {
		return ""
	}
	defer c.Close()
	if ua, ok := c.LocalAddr().(*net.UDPAddr); ok && ua.IP != nil && !ua.IP.IsUnspecified() {
		return ua.IP.String()
	}
	return ""
}
