package main

import (
	"encoding/json"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

const (
	wsWriteTimeout = 10 * time.Second

	// encMax is the longest opaque blob the relay carries, as it arrives in the
	// frame's JSON body (the two quotes included). A frame over it is refused
	// with an error code instead of being dropped in silence.
	encMax = 96<<10 + 2
)

// wsReadTimeout is how long a joined socket may stay silent before it is cut.
// It moves forward on every frame the peer sends and on every ping or pong it
// answers, so the deadline measures traffic and not one kind of traffic.
const wsReadTimeout = 90 * time.Second

// joinTimeout is how long a socket may hold a slot without joining a room. It
// is the budget of the whole join, so a control frame from a socket that has
// not joined must not buy it more time.
const joinTimeout = 10 * time.Second

// Per IP limits. A join window alone leaves a joined socket holding a slot for
// free, so the sockets themselves are capped per address as well. The numbers
// are generous for one person with a few tabs and tight against a loop that
// opens thousands of sockets from one host.
const (
	liveSocketsPerAddr = 24
)

// lostFrameBudget bounds how long a sender may keep spending its own relay
// budget after its last frame reached nobody: past this it is the sender that
// goes, not the guest it cannot reach. It is a variable so a test can shorten
// it.
var lostFrameBudget = 60 * time.Second

// roomBudget is how much a room may make this server relay. A frame and a byte
// count are kept per room and refilled with a token bucket, so a screen share
// fits and a flood does not.
var roomBudget = struct {
	perSecond float64
	bytes     float64
	burst     float64
}{
	perSecond: 600,      // relayed frames per second, room wide
	bytes:     24 << 20, // relayed bytes per second, room wide
	burst:     1200,     // instant frames, for a burst of candidates or a share start
}

type server struct {
	cfg      *Config
	hub      *Hub
	log      *slog.Logger
	upgrader websocket.Upgrader

	joins   *windowLimiter
	sockets *liveSockets
	// socketCap is the number of live sockets every address holds together.
	// It is a field, not a constant, because it is the room map's size: a full
	// room in every room is the most the rooms can hold, and a test that wants
	// to reach it sets it low rather than opening two hundred.
	socketCap int
	// warnMu guards the two fields below: when the total's refusal last
	// reached the log, and how often it may. A flood of refusals must not fill
	// the log, so it is one count-and-cap line a minute, as the room headroom
	// warning is (Hub.warnLocked). warnEvery is a field so a test can reach the
	// second line without waiting a minute.
	warnMu    sync.Mutex
	lastWarn  time.Time
	warnEvery time.Duration

	// readTimeout and joinTimeout are the liveness budgets of this server. They
	// are fields rather than package constants so a test can run the real read
	// loop on a budget it can wait out: the production values are wsReadTimeout
	// and joinTimeout, and a test that needs 90 seconds to prove a point does
	// not get written. They are read on the read goroutine of every socket and
	// never written after newServer, so a test sets them once, before it dials.
	readTimeout time.Duration
	joinTimeout time.Duration

	// proxyNets is -trusted-proxy-cidr, parsed once. A request whose RemoteAddr
	// is inside it may have its X-Forwarded-For believed; any other request's
	// header is the client's own words (see clientAddr). It is built here and
	// read-only after, so handleWS needs no lock for it.
	proxyNets []*net.IPNet

	// mint is the relay credential, minted for one named pair of a connection.
	mint turnMinter

	budgetMu sync.Mutex
	// budgets is keyed by room id, not by peer: the bucket is the room's, so a
	// guest with parts of two rooms cannot spend it twice. A peer that is not
	// in a room yet spends the peer key. The loss mark inside is per sender
	// id, so a room shares its tokens without sharing its marks.
	budgets map[string]*relayBudget

	// closeMu guards live, the sockets that are still open, so a shutdown can
	// close every one of them.
	closeMu sync.Mutex
	live    map[*Peer]struct{}
}

// turnMinter hands one connection a relay credential. It is a function so a
// test can see who was minted for and how often.
type turnMinter func(tag string) []iceServer

// relayBudget is the frame and byte account of one room. Rooms are short
// lived, so the account lives with the peer list and is dropped with it.
type relayBudget struct {
	tokens float64
	bytes  float64
	last   time.Time
	// lost is per sender, not per room: a frame that reached nobody says
	// something about the sender and about the receiver that could not keep
	// up, never about the other senders sharing the room. Each entry is the
	// time that sender's frame first reached nobody, and a frame of the same
	// sender that gets through clears its own entry.
	lost map[string]time.Time
}

func newServer(cfg *Config, hub *Hub, log *slog.Logger) *server {
	// A full room in every room is the most the rooms can hold, so it is also
	// the most every address may hold together.
	socketCap := cfg.MaxRooms * cfg.MaxPeers
	s := &server{
		cfg:       cfg,
		hub:       hub,
		log:       log,
		joins:     newWindowLimiter(time.Minute, 60),
		socketCap: socketCap,
		sockets:   newLiveSocketsTotal(liveSocketsPerAddr, socketCap),
		warnEvery: time.Minute,
		lastWarn:  time.Now().Add(-time.Minute),

		readTimeout: wsReadTimeout,
		joinTimeout: joinTimeout,
		proxyNets:   parseProxyNets(cfg.TrustedProxyCIDR),
		mint: func(tag string) []iceServer {
			ice, err := iceServersFor(cfg, tag)
			if err != nil {
				log.Error("could not mint relay credentials", "err", err)
			}
			return ice
		},
		budgets: make(map[string]*relayBudget),
		live:    make(map[*Peer]struct{}),
	}
	s.upgrader = websocket.Upgrader{
		ReadBufferSize:   4096,
		WriteBufferSize:  8192,
		HandshakeTimeout: 10 * time.Second,
		CheckOrigin:      s.checkOrigin,
	}
	return s
}

// handleWSHandler is the websocket route as an http.Handler.
func (s *server) handleWSHandler() http.Handler { return http.HandlerFunc(s.handleWS) }

// checkOrigin is the websocket upgrade's Origin check: the one defence a
// browser's socket has against another site opening it on the guest's behalf.
//
// An empty Origin is allowed. It is not a browser: every browser sends one on
// a websocket, and the tools and bin/selftest in this tree send none. The CSRF
// surface this check exists for is a page, and a page always names itself.
//
// A named Origin must be this Host (the listener's own, or the one the proxy
// passes through) or, when one is configured, the deployment's own
// -allowed-origin. The comparison is host and port and case-insensitive:
// https://x:8443 is a different origin from https://x, and a `null` or another
// scheme is not an origin a page has at all. A path on the header is refused:
// a browser sends none, so one is a tool that is not this page. A trailing
// slash is the one spelling that is not refused, because a presence check is
// still a good origin and refusing it turns a broken URL into "cannot
// connect"; -allowed-origin, which is compared whole, still refuses it, as
// config.validate does for the flag itself. config.validate has already
// refused an allowed origin that is not scheme://host[:port], so two spellings
// of one origin cannot both be accepted here.
func (s *server) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		// Non-browser clients (tests, tooling, bin/selftest) send no Origin.
		return true
	}
	if strings.EqualFold(origin, s.cfg.AllowedOrigin) && s.cfg.AllowedOrigin != "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	// A named Origin is a page, and a page is http or https: a `null` Origin
	// (a sandboxed frame, a data: document) parses with no host and must not
	// pass by matching an empty one. A browser sends scheme, host and port and
	// nothing else, so a path or a trailing slash is not an Origin a page has
	// and is refused rather than compared as if it were one.
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return false
	}
	// The browser spells the origin without a default port (https on 443, http
	// on 80); Go keeps the Host's port. Comparing the same accent is not a new
	// allowance: only a port the scheme means by itself is dropped.
	if port := u.Port(); (u.Scheme == "https" && port == "443") || (u.Scheme == "http" && port == "80") {
		u.Host = u.Hostname()
	}
	return strings.EqualFold(u.Host, r.Host)
}

// parseProxyNets parses -trusted-proxy-cidr into the form the door reads. A
// value that does not parse was already refused by config.validate; the empty
// result here is "trust nobody's header", which is the safe reading.
func parseProxyNets(list string) []*net.IPNet {
	var out []*net.IPNet
	for _, part := range strings.Split(list, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if _, n, err := net.ParseCIDR(part); err == nil {
			out = append(out, n)
		}
	}
	return out
}

// clientAddr is the key of the per address limits, and it is believed only as
// far as the socket proves it. X-Forwarded-For is read when, and only when, the
// request's own RemoteAddr is a trusted proxy (-trusted-proxy-cidr); any other
// socket's header is whatever the client typed and is ignored, so a guest
// cannot hand itself a fresh rate limit by writing a new address per join.
//
// From a trusted proxy the right end of the header is the address the proxy
// itself saw: it appends to the header, so every entry to its left is whatever
// the client sent. Taking the left end would be the same forgery one hop in.
// With no usable entry the proxy's own address is the key, which is the worst
// case for throttling and never a bypass for it.
func clientAddr(r *http.Request, trusted []*net.IPNet) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	if !trustedProxy(host, trusted) {
		return host
	}
	xff := r.Header.Get("X-Forwarded-For")
	parts := strings.Split(xff, ",")
	for i := len(parts) - 1; i >= 0; i-- {
		if ip := strings.TrimSpace(parts[i]); ip != "" {
			return ip
		}
	}
	return host
}

// trustedProxy reports whether an address is one whose header the server may
// believe. An empty list trusts nobody, which is the limb every server without
// -trusted-proxy-cidr runs on.
func trustedProxy(host string, trusted []*net.IPNet) bool {
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	for _, n := range trusted {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *server) handleWS(w http.ResponseWriter, r *http.Request) {
	addr := clientAddr(r, s.proxyNets)
	conn, ok := s.acceptSocket(w, r, addr)
	if !ok {
		return
	}
	p, done := s.newSocket(conn, addr)
	defer p.close()
	go p.writeLoop(conn, done)
	// One panic in a per-peer goroutine used to take every room with it.
	defer s.recoverSocket()

	s.remember(p)
	// joined says the socket has a room, so its deadline is the traffic budget
	// and not the join budget. The handlers below run on the read goroutine, the
	// same one that sets this, so it needs no lock.
	var joined bool
	rearm := s.keeper(conn, &joined)
	conn.SetReadDeadline(time.Now().Add(s.joinTimeout))
	s.answerControlFrames(conn, p, rearm)

	for {
		data, ok := s.readFrame(conn, rearm, done)
		if !ok {
			return
		}
		if !s.routeFrame(conn, p, data, addr, &joined) {
			return
		}
	}
}

// acceptSocket takes the socket slot and hands back the connection. Every
// refusal on the way is the same 429: the caller learns it may not connect, not
// which of the three limits it hit. addr is the key handleWS read, and the only
// one: the per address cap, the refusal and the release have to agree on it, so
// it is passed in rather than worked out again here.
func (s *server) acceptSocket(w http.ResponseWriter, r *http.Request, addr string) (*websocket.Conn, bool) {
	if !s.joins.allow(addr) {
		http.Error(w, "too many connections", http.StatusTooManyRequests)
		return nil, false
	}
	if why := s.sockets.acquire(addr); why != socketGranted {
		// A refusal at the total is an operator's business: it is the whole
		// deployment saying no, not one guest knocking too often. It is a count
		// and a cap, never an address. A refusal of one address says nothing
		// the operator can act on, and a spread of hosts refusing at its own
		// cap would be one line a connection, so only the total is logged, and
		// at most once a minute as the room headroom warning is.
		if why == socketAtTotal {
			s.warnSocketCap()
		}
		http.Error(w, "too many connections", http.StatusTooManyRequests)
		return nil, false
	}
	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		s.sockets.release(addr)
		return nil, false
	}
	conn.SetReadLimit(s.cfg.MaxMsgBytes)
	return conn, true
}

// warnSocketCap logs a refusal at the total, at most once a warnEvery. The
// count is read here, after the refusal, so the live count and the cap in the
// line are the two numbers that made the decision (the total is a ceiling, so
// live is at most cap). Nothing in it is an address: the line is the
// deployment's, not a guest's.
func (s *server) warnSocketCap() {
	if s.log == nil {
		return
	}
	now := time.Now()
	s.warnMu.Lock()
	if now.Sub(s.lastWarn) < s.warnEvery {
		s.warnMu.Unlock()
		return
	}
	s.lastWarn = now
	s.warnMu.Unlock()
	s.log.Warn("sockets at the global cap, refusing a connection",
		"live", s.sockets.count(""), "cap", s.socketCap)
}

// newSocket makes the peer for the connection and wires its close, so the slot
// and the room record are given back however the read loop ends. done is shut
// once, by whichever goroutine closes the peer first.
func (s *server) newSocket(conn *websocket.Conn, addr string) (*Peer, chan struct{}) {
	p := newPeer()
	done := make(chan struct{})
	var once sync.Once
	p.onClose = func() {
		once.Do(func() {
			s.socketClosed(p, conn, addr, done)
		})
	}
	return p, done
}

// socketClosed is the whole of a peer going away: the slot, the live list, the
// room, the relay account, and the notice to whoever is left.
func (s *server) socketClosed(p *Peer, conn *websocket.Conn, addr string, done chan struct{}) {
	close(done)
	conn.Close()
	s.sockets.release(addr)
	s.forgetLive(p)
	// The peer is out of the room, so the notice reaches the rest of
	// it. An empty room is already gone and hears nothing.
	room := s.hub.leave(p)
	// The relay account is settled after the leave: it is the leave
	// that says whether the room is still there.
	s.forget(p, room == nil)
	if room != nil {
		s.hub.broadcastTo(room, mustJSON(serverMsg{T: "peer-left", From: p.id}))
		s.log.Debug("peer left")
	}
}

// recoverSocket keeps one failing socket from taking the process with it. It is
// deferred on the read goroutine, which is where a frame is decoded.
func (s *server) recoverSocket() {
	if r := recover(); r != nil {
		s.log.Error("panic in the socket handler", "err", r, "stack", string(debug.Stack()))
	}
}

// keeper moves the read deadline forward on a sign of life. Before the join the
// deadline is the join budget, fixed at connect and never moved here: a control
// frame from a socket that has not joined would otherwise hand it a fresh
// wsReadTimeout, and a peer that only pings would hold a socket slot for as
// long as it liked without ever knocking.
func (s *server) keeper(conn *websocket.Conn, joined *bool) func() error {
	return func() error {
		if !*joined {
			return nil
		}
		return conn.SetReadDeadline(time.Now().Add(s.readTimeout))
	}
}

// answerControlFrames installs the ping and pong handlers. Every frame the
// client sends, and every ping it answers, says the socket is alive: the
// deadline is pushed forward each time. A ping is answered here rather than by
// the default handler, because the default one does not touch the deadline and
// a quiet tab would otherwise be cut.
//
// A control frame also says the guest is still in the room, so it touches the
// room exactly as a message does. A call carries no application frame once it
// is up: positions, chat and the media signalling all ride the sealed channels
// of each pair, and the only WebSocket traffic left is the keepalive the server
// sends and the browser answers. Without this touch a room where everybody is
// talking and nobody types is swept as idle. A peer that holds no room yet, or
// no longer holds one, touches nothing.
func (s *server) answerControlFrames(conn *websocket.Conn, p *Peer, rearm func() error) {
	conn.SetPingHandler(s.answerPing(conn, p, rearm))
	conn.SetPongHandler(s.answerPong(p, rearm))
}

func (s *server) answerPing(conn *websocket.Conn, p *Peer, rearm func() error) func(string) error {
	return func(appData string) error {
		if err := rearm(); err != nil {
			return err
		}
		s.hub.touch(s.hub.roomOf(p))
		return conn.WriteControl(websocket.PongMessage, []byte(appData), time.Now().Add(wsWriteTimeout))
	}
}

func (s *server) answerPong(p *Peer, rearm func() error) func(string) error {
	return func(string) error {
		if err := rearm(); err != nil {
			return err
		}
		s.hub.touch(s.hub.roomOf(p))
		return nil
	}
}

// readFrame waits for one frame and says whether the socket is still usable. A
// message that arrived at all proves the socket is alive: a silent socket that
// only holds a slot dies at the deadline instead. A kick closes the socket from
// another goroutine, so a frame already read must not act on a peer that has
// left the room.
func (s *server) readFrame(conn *websocket.Conn, rearm func() error, done <-chan struct{}) ([]byte, bool) {
	_, data, err := conn.ReadMessage()
	if err != nil {
		return nil, false
	}
	if err := rearm(); err != nil {
		return nil, false
	}
	select {
	case <-done:
		return nil, false
	default:
	}
	return data, true
}

// routeFrame sends one frame of a live socket where it belongs, and reports
// whether the socket stays open. A frame is first checked against the peer's own
// rate, then counted against the room it is in: any frame of a live peer is the
// room being used, whether or not it is a ping, because the idle sweep only
// ever takes a room nobody touches.
func (s *server) routeFrame(conn *websocket.Conn, p *Peer, data []byte, addr string, joined *bool) bool {
	if !p.limit.allow() {
		s.log.Debug("peer exceeded message rate")
		return false
	}
	room := s.hub.roomOf(p)
	s.hub.touch(room)
	var m clientMsg
	if err := json.Unmarshal(data, &m); err != nil {
		p.writeNow(conn, serverMsg{T: "error", Code: "bad-message"})
		return true
	}
	if room == nil {
		return s.joinFirst(conn, p, m, addr, joined)
	}
	if sent, ok := s.handleIce(p, conn, m); sent || !ok {
		return ok
	}
	return s.routeRoomFrame(conn, p, m)
}

// joinFirst is the whole vocabulary of a socket with no room: a join, and
// nothing else. Any other frame closes it, because a peer that asks for
// something before it knocked is not a page this server wrote.
func (s *server) joinFirst(conn *websocket.Conn, p *Peer, m clientMsg, addr string, joined *bool) bool {
	if m.T != "join" {
		p.writeNow(conn, serverMsg{T: "error", Code: "unavailable"})
		return false
	}
	if !s.handleJoin(p, conn, m, addr) {
		return false
	}
	// From here the deadline is the traffic budget. handleJoin armed
	// it once; every frame and every control answer moves it on.
	*joined = true
	return true
}

// routeRoomFrame is the vocabulary of a socket that holds a room. Everything
// that used to travel as a clear command is gone, so most arms here are named
// no-ops: they are the record of what is accepted and dropped, and of why.
func (s *server) routeRoomFrame(conn *websocket.Conn, p *Peer, m clientMsg) bool {
	switch m.T {
	case "offer", "answer", "ice":
		// A description and a candidate belong inside the pair channel:
		// this server carries the sealed blob and never a codec or an
		// address. A client that is old enough to send one is told to
		// reload, and the peer hears nothing.
		p.writeNow(conn, serverMsg{T: "error", Code: "sealed-only"})
	case "state":
		// The microphone, camera, deafen, share and hand flags travel
		// sealed, one copy per pair, so the server keeps none of them and
		// relays none of them. A frame from a client that still sends a
		// clear toggle is dropped: the room state belongs to the guests.
	case "enc":
		// Opaque end-to-end payload: forwarded verbatim, never stored.
		return s.handleEnc(p, m)
	case "mod":
		// The role, the kick and the mute are sealed notices between the
		// guests now, and a clear command is dropped: this server has no
		// way to check a role and no role to check. The waiting room is
		// the one room decision it does keep, and it keeps it because the
		// guests cannot be trusted to: see admit below and hub.admit.
	case "admit":
		// The admission decision is the server's. The frame names the guest
		// to let in, the room's record says whether this page may let
		// anybody in, and the answer goes to the whole room, so every guest
		// reads one record and not one per member that pressed a button.
		s.handleAdmit(p, m)
	case "hold":
		// The waiting room switch, from the page that holds the door. It is
		// the one clear command with a meaning here, because it moves the
		// record that is the server's to keep: going on holds every guest
		// but the holder, and going off lets the whole room in. A frame from
		// a page that does not hold the door changes nothing.
		s.handleHold(p, m)
	case "leave":
		return false
	case "ping":
		p.enqueueJSON(serverMsg{T: "pong"})
	}
	return true
}

// tooBig tells the sender that a frame did not go out. The receiver's
// sequence counter never saw it, so a drop in silence would leave that pair out
// of step for the rest of the call; a code the sender can act on is the
// difference between one lost frame and a dead pair.
func (s *server) tooBig(p *Peer, code string) {
	p.enqueueJSON(serverMsg{T: "error", Code: code})
}

// handleIce answers a relay request. A credential is a portable UDP relay, so
// it is minted only for a pair this connection names: the frame is
// {"t":"ice","to":<peer>}, sent by the page once that pair has proved itself.
//
// The handshake is sealed and handleEnc forwards it without decoding it, so
// "the pair proved itself" is not a fact this server can read; what it can read
// is the frame. Three checks, all of them this server's own knowledge:
//
//   - the name must be a live member of this room, and not the sender, so a
//     credential is never minted for a pair that cannot exist;
//   - one connection mints once (p.iceMinted), so one join buys one credential
//     however many pairs it has;
//   - a frame that names nobody — an empty `to` or `*` — is refused with
//     `sealed-only`, the answer an old page gets for every frame this server
//     stopped speaking. The wildcard ask used to mint a portable relay for a
//     socket in an empty room that had sent one frame and nothing else (#223).
//
// It returns sent=true when the frame was an ice request (and ok=false when the
// connection must be dropped).
func (s *server) handleIce(p *Peer, conn *websocket.Conn, m clientMsg) (sent, ok bool) {
	if m.T != "ice" {
		return false, true
	}
	switch {
	case !s.cfg.turnEnabled():
		p.writeNow(conn, serverMsg{T: "error", Code: "relay-off"})
	case p.iceMinted:
		p.writeNow(conn, serverMsg{T: "error", Code: "relay-exhausted"})
	case m.To == "" || m.To == "*":
		// No name, no pair. Only a page from before this rule asks this way,
		// and the reload that fixes it is what `sealed-only` already says.
		p.writeNow(conn, serverMsg{T: "error", Code: "sealed-only"})
	default:
		// The target must be another member of the same room: a credential is
		// never minted for a pair that cannot exist.
		room := s.hub.roomOf(p)
		if room == nil || m.To == p.id || s.hub.peerOf(room, m.To) == nil {
			p.writeNow(conn, serverMsg{T: "error", Code: "unavailable"})
		} else {
			s.mintFor(p, conn)
		}
	}
	return true, true
}

// mintFor sends the relay list to one connection, once.
func (s *server) mintFor(p *Peer, conn *websocket.Conn) {
	if p.iceMinted {
		return
	}
	ice := s.mint(randomUserTag())
	if len(ice) == 0 {
		// The mark is only spent on a credential that was actually handed out:
		// setting it first locked a peer out of the relay for the life of its
		// socket whenever one mint failed, with relay-exhausted as the only
		// answer to every later ask.
		p.writeNow(conn, serverMsg{T: "error", Code: "relay-off"})
		return
	}
	p.iceMinted = true
	p.writeNow(conn, serverMsg{T: "ice", Ice: ice})
}

// handleEnc forwards one opaque blob. A target id sends it to one peer in the
// same room, an empty target or "*" sends it to every other peer. Nothing is
// decoded, counted or kept, so the relay stays blind in both directions.
//
// It returns false when the room has spent its budget and the sender must be
// closed.
func (s *server) handleEnc(p *Peer, m clientMsg) bool {
	if s.hub.roomOf(p) == nil {
		return true
	}
	// The payload is a JSON string, the one type the client sends. Anything
	// else is not a frame of ours and never goes out. The empty string is not
	// a frame either.
	if len(m.B) < 2 || len(m.B) > encMax {
		s.tooBig(p, "too-big")
		return true
	}
	if m.B[0] != '"' || m.B[len(m.B)-1] != '"' {
		s.tooBig(p, "bad-frame")
		return true
	}
	if !s.spend(p, len(m.B)) {
		// The room is over budget and this sender's own last frame reached no
		// one: close the sender, not the guests it cannot reach.
		s.log.Debug("room over relay budget, closing the sender")
		return false
	}
	msg := encFrame(p.id, m.B)
	if m.To == "" || m.To == "*" {
		// A room with nobody else in it is a page waiting for guests, not a
		// slow receiver: only a frame that missed a peer that is there counts.
		if len(s.hub.peersOf(s.hub.roomOf(p), p.id)) == 0 {
			return true
		}
		if s.hub.broadcast(p, msg) == 0 {
			s.nothingReached(p)
		} else {
			s.delivered(p)
		}
		return true
	}
	if s.hub.relay(p, m.To, msg) {
		s.delivered(p)
	} else {
		s.nothingReached(p)
	}
	return true
}

// spend charges one frame to the room and reports whether it fits. Bytes get
// their own bucket so a flood of small frames and a flood of large ones both
// hit a wall. A sender whose frames have reached nobody for lostFrameBudget is
// refused too: by then it is the sender, not its receivers, that is the
// problem. The loss mark is the sender's own, so another sender in the same
// room keeps relaying on the room's tokens while one of them is refused.
func (s *server) spend(p *Peer, size int) bool {
	key := budgetKey(p)
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	b := s.budgets[key]
	if b == nil {
		b = &relayBudget{tokens: roomBudget.burst, bytes: roomBudget.bytes, last: time.Now()}
		s.budgets[key] = b
	}
	now := time.Now()
	dt := now.Sub(b.last).Seconds()
	b.last = now
	b.tokens = min(b.tokens+dt*roomBudget.perSecond, roomBudget.burst)
	b.bytes = min(b.bytes+dt*roomBudget.bytes, roomBudget.bytes)
	// A sender that reached nobody keeps its loss mark for as long as it keeps
	// failing; a frame that gets through again clears it. The mark belongs to
	// the sender, so only that sender is refused here.
	if since, ok := b.lost[p.id]; ok && now.Sub(since) > lostFrameBudget {
		return false
	}
	if b.tokens < 1 || b.bytes < float64(size) {
		return false
	}
	b.tokens--
	b.bytes -= float64(size)
	return true
}

// delivered clears the sender's loss mark: a sender whose frame got through
// again has receivers that keep up, whatever they did before. Nobody else's
// mark is touched, so a room with one slow pair does not put the others on
// probation.
func (s *server) delivered(p *Peer) {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	if b := s.budgets[budgetKey(p)]; b != nil {
		delete(b.lost, p.id)
	}
}

// nothingReached marks a frame that reached no queue. A sender that keeps
// sending while every frame goes nowhere is flooding a peer that cannot keep
// up, and it is the sender that goes once lostFrameBudget has passed.
func (s *server) nothingReached(p *Peer) {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	if b := s.budgets[budgetKey(p)]; b != nil && b.lost[p.id].IsZero() {
		if b.lost == nil {
			b.lost = make(map[string]time.Time)
		}
		b.lost[p.id] = time.Now()
	}
}

// handleAdmit is one admission decision, and the decision is the hub's. It
// reports whether the frame moved anything: false means the sender does not
// hold the room's admit right, or named nobody it may let in, and nothing at
// all happened — no seat, no frame to the room, no log line, and no budget
// spent, because the refusal is a nil record and no frame is ever built for it.
//
// A frame that is allowed produces one `admit` about the guest it is about, to
// every peer of the room, the refused page included, drawn from the record after
// the decision. One guest costs one frame per peer, and the room pays for them
// out of the same relay budget a sealed blob is paid out of: a decision costs a
// frame per peer, so the room's take is not free just because it is small.
func (s *server) handleAdmit(p *Peer, m clientMsg) bool {
	room := s.hub.roomOf(p)
	if room == nil {
		return false
	}
	rec := s.hub.admit(p, m.To)
	if rec == nil {
		return false
	}
	if n := s.fanCost(rec); n > 0 && !s.spendFan(p, n) {
		// The room has spent its budget: the decision stands — the record is
		// the server's and a token bucket does not move it — and the fan-out
		// that would announce it is the part that does not go out.
		return true
	}
	s.fanOut(rec, p.id)
	// The line names no id: the audit is the count of what the record says,
	// not who it says it about.
	s.log.Debug("a guest was let in", "in", rec.insideCount())
	return true
}

// handleHold moves the waiting room, and only the page that holds the room's
// admit right may move it. Going on holds every guest but that page; going off
// lets the whole room in. A frame from anybody else changes nothing and is
// answered with nothing, exactly as a refused admit is, and costs nothing.
//
// The switch costs the room one frame per peer for every seat whose state this
// switch moved, over the peer list it was handed and not one peer lookup per
// seat: the same fan-out an admit uses, and the same relay budget. A switch that
// moved nothing — a door shut over a room that holds nobody, a door already open
// — is answered with nothing at all rather than with a frame per seat, so the
// cheap hold stays cheap.
func (s *server) handleHold(p *Peer, m clientMsg) bool {
	room := s.hub.roomOf(p)
	if room == nil || m.Action != actionHold {
		return false
	}
	rec := s.hub.hold(p, m.On)
	if rec == nil {
		return false
	}
	if n := s.fanCost(rec); n > 0 && !s.spendFan(p, n) {
		return true
	}
	s.fanOut(rec, p.id)
	// The line names a count and no id: the record itself is the audit, and the
	// log says only how much of the room the door is holding.
	s.log.Debug("the waiting room moved", "on", m.On, "held", len(rec.peers)-rec.insideCount())
	return true
}

// fanOut writes the decision the record left: for every seat it moved, one frame
// naming that seat, written once and handed to every peer of the room. The peer
// list is the one the decision was taken on, so a room of M peers costs M frames
// per moved seat and no second lookup, and a frame is serialised once per moved
// seat rather than once per (seat, peer) pair.
//
// A decision that moved no seat writes nothing at all: a room already where the
// command wants it is not told, so shutting a door that holds nobody and opening
// one that is already open cost the room nothing.
func (s *server) fanOut(rec *seatRecord, from string) {
	if rec == nil {
		return
	}
	for i := range rec.peers {
		if !rec.announce[i] {
			continue
		}
		msg := mustJSON(serverMsg{T: "admit", From: from, Admit: &admitFrame{
			Right: rec.right,
			Of:    rec.peers[i].id,
			In:    rec.inside[i],
		}})
		for _, to := range rec.peers {
			to.enqueue(msg)
		}
	}
}

// admitRecord builds the frame one guest reads. of names the guest the decision
// was about; an empty of is the join frame's own seat, which is the page the
// frame is going to.
func (s *server) admitRecord(room *Room, of string) *admitFrame {
	return &admitFrame{
		Right: s.hub.admitRightOf(room),
		Of:    of,
		In:    s.hub.Admitted(room, of),
	}
}

// spendFan charges one decision's fan-out to the room and reports whether it
// fits. It is spend with two differences that matter for a broadcast: the price
// is frames and not bytes — a frame the server wrote itself is one token, and its
// size was chosen by this server and not by the sender — and the per sender loss
// mark is not consulted, because a decision that reached nobody is a slow room
// and not a sender spending its own budget on a flood.
func (s *server) spendFan(p *Peer, n int) bool {
	key := budgetKey(p)
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	b := s.budgets[key]
	if b == nil {
		b = &relayBudget{tokens: roomBudget.burst, bytes: roomBudget.bytes, last: time.Now()}
		s.budgets[key] = b
	}
	now := time.Now()
	dt := now.Sub(b.last).Seconds()
	b.last = now
	b.tokens = min(b.tokens+dt*roomBudget.perSecond, roomBudget.burst)
	b.bytes = min(b.bytes+dt*roomBudget.bytes, roomBudget.bytes)
	if b.tokens < float64(n) {
		return false
	}
	b.tokens -= float64(n)
	return true
}

// fanCost is what one decision costs the room, in frames, before anything is
// written: one frame per peer for every seat the decision moved. It reads the
// record the decision already copied and allocates nothing, so a refused frame
// pays nothing and a cheap hold pays for the few seats it actually moved.
func (s *server) fanCost(rec *seatRecord) int {
	if rec == nil {
		return 0
	}
	seats := 0
	for _, on := range rec.announce {
		if on {
			seats++
		}
	}
	return seats * len(rec.peers)
}

// forget drops the per peer accounts of a connection that is gone.
// budgetKey is the room the peer relayed in, or its own id while it has none.
// leaveRoom is set as the peer leaves, so a closing peer that already dropped
// its room still names the right bucket.
func budgetKey(p *Peer) string {
	if p.leaveRoom != "" {
		return "room:" + p.leaveRoom
	}
	if p.room != nil {
		return "room:" + p.room.id
	}
	return "peer:" + p.id
}

// forget settles the relay account of a connection that is gone. A peer takes
// its own loss marks out of every account it could have marked, and the account
// of a room goes when the room went: the last peer out drops it, the same way
// the hub drops the room. The tokens of a room that is still there are the
// room's, so a guest leaving does not hand it a fresh allowance.
//
// roomGone says the leave took the room with it, so its account has no peers
// left to pay for it.
func (s *server) forget(p *Peer, roomGone bool) {
	s.budgetMu.Lock()
	defer s.budgetMu.Unlock()
	if p.leaveRoom != "" && roomGone {
		delete(s.budgets, "room:"+p.leaveRoom)
	}
	for _, key := range []string{"peer:" + p.id, budgetKey(p)} {
		if b := s.budgets[key]; b != nil {
			delete(b.lost, p.id)
		}
	}
	// The peer key is nobody else's, and a closed peer has no room left to
	// share an account with, so it goes whatever else happened.
	delete(s.budgets, "peer:"+p.id)
}

// remember lists a live connection so a shutdown can close it.
func (s *server) remember(p *Peer) {
	s.closeMu.Lock()
	defer s.closeMu.Unlock()
	if s.live == nil {
		s.live = make(map[*Peer]struct{})
	}
	s.live[p] = struct{}{}
}

// forgetLive removes a closed connection from that list.
func (s *server) forgetLive(p *Peer) {
	s.closeMu.Lock()
	delete(s.live, p)
	s.closeMu.Unlock()
}

// closeAll closes every live socket. A shutting server hands the clients a
// close frame instead of letting their tabs notice a dead TCP connection on
// their own, and the hub stops holding rooms nobody can reach.
func (s *server) closeAll() {
	s.closeMu.Lock()
	peers := make([]*Peer, 0, len(s.live))
	for p := range s.live {
		peers = append(peers, p)
	}
	s.closeMu.Unlock()
	for _, p := range peers {
		p.close()
	}
}

// encFrame builds the relayed frame around a payload that is already JSON, so
// the blob is never decoded and encoded again on the way through. The sender
// id is hex, minted inside this process, so it needs no escaping.
func encFrame(from string, b json.RawMessage) []byte {
	const head = `{"t":"enc","from":"`
	out := make([]byte, 0, len(head)+len(from)+len(`","b":`)+len(b)+1)
	out = append(out, head...)
	out = append(out, from...)
	out = append(out, `","b":`...)
	out = append(out, b...)
	return append(out, '}')
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"t":"error","code":"internal"}`)
	}
	return b
}

// handleJoin resolves the room and announces the new peer. It returns false if
// the connection must be dropped.
//
// addr is the address the proxy saw, and it is what the per address share of
// new rooms is counted against: without it one client can create rooms until
// maxRooms is reached and lock everybody else out. The refusal is the same
// `unavailable` a full room returns, so the two are not distinguishable.
func (s *server) handleJoin(p *Peer, conn *websocket.Conn, m clientMsg, addr string) bool {
	room, err := s.hub.joinMode(m.Room, p, addr, m.Mode)
	if err != nil {
		// One answer for every failure: unknown room, malformed id, full
		// room, over the room cap. Nothing is distinguishable.
		p.writeNow(conn, serverMsg{T: "error", Code: "unavailable"})
		return false
	}

	existing := s.hub.peersOf(room, p.id)

	// Relay credentials are not part of the join. A credential is a portable
	// UDP relay, so it is minted only for a pair the page names, once that
	// pair is proved, and it stays valid for minutes, not hours.

	// The join names nobody: no roster, no role, no waiting flag. A guest that
	// holds the room id learns nothing here, and the members learn of it from
	// the one opaque id in the knock below. The one thing it does say is what
	// kind of room this is, which is the room's answer and not the guest's: the
	// mode was written when the room was made, and every joiner after that reads
	// it rather than choosing one.
	own := s.admitRecord(room, p.id)
	p.enqueueJSON(serverMsg{T: "joined", Self: p.id, Mode: s.hub.modeOf(room), Admit: own})

	// A guest that knocks at a shut door was seated held by the record, and the
	// room is told which seat the door is holding before it is told the guest
	// knocked. The seat is the only thing a page reads to know who is outside,
	// and a knock that arrived first would be born inside on every page whose
	// switch had not yet heard the door move: `heldOutside` asks the record,
	// and a record that has no seat for this id falls back to the switch. A
	// seat the door let in is not announced — the knock and the seat a page
	// builds for it already agree — so an open room pays nothing for this.
	if !own.In {
		held := mustJSON(serverMsg{T: "admit", From: p.id, Admit: own})
		for _, other := range existing {
			other.enqueue(held)
		}
	}

	knock := mustJSON(serverMsg{T: "peer-joined", Peer: &peerInfo{ID: p.id}})
	for _, other := range existing {
		other.enqueue(knock)
	}

	conn.SetReadDeadline(time.Now().Add(s.readTimeout))
	// No room id and no head count reach the log: the line says that something
	// joined, and nothing about which room or how large it is.
	s.log.Debug("peer joined")
	return true
}
