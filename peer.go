package main

import (
	"encoding/json"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Peer is one websocket in one room. It never outlives its connection.
type Peer struct {
	id   string
	room *Room

	// leaveRoom is the id of the room this peer last relayed in. hub.leave
	// clears room, and the relay budget is the room's, so the id has to
	// outlive the pointer until the socket close finishes.
	leaveRoom string

	// iceMinted is set once this connection was handed a relay credential. One
	// join offers one credential, so a page cannot farm the relay.
	iceMinted bool

	// wmu serialises writes to the websocket. gorilla allows one concurrent
	// writer, and both the write loop and the read loop (terminal errors)
	// write on the same connection.
	wmu sync.Mutex

	send      chan []byte
	closeOnce sync.Once
	onClose   func()

	limit *tokenBucket
}

func newPeer() *Peer {
	return &Peer{
		send: make(chan []byte, 64),
		// Position frames never come through this socket: they ride the pair's
		// own data channel, so the walking cadence does not spend this budget.
		// What is left is signalling, chat and media state, which the bucket
		// below covers with room to spare.
		limit: newTokenBucket(120, 60),
	}
}

// enqueue queues a message without ever blocking the sender. A peer whose
// queue is full is a receiver that cannot keep up: rather than grow the queue,
// the frame is dropped for it. Closing it would disconnect the guest that is
// merely slow while the sender that flooded it keeps its place, which is who an
// overrun hurts; a peer that drops this long is closed when its socket timeout
// fires, because its queue never drains.
func (p *Peer) enqueue(msg []byte) bool {
	if p == nil {
		return false
	}
	select {
	case p.send <- msg:
		return true
	default:
		return false
	}
}

// write sends one text frame. It is the only place that calls WriteMessage.
func (p *Peer) write(conn *websocket.Conn, msg []byte) error {
	p.wmu.Lock()
	defer p.wmu.Unlock()
	conn.SetWriteDeadline(time.Now().Add(wsWriteTimeout))
	return conn.WriteMessage(websocket.TextMessage, msg)
}

// writeNow sends one message on the connection directly. It is used for
// terminal errors, where the queued writer might lose the message on close.
func (p *Peer) writeNow(conn *websocket.Conn, v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	_ = p.write(conn, b)
}

func (p *Peer) enqueueJSON(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	p.enqueue(b)
}

func (p *Peer) close() {
	p.closeOnce.Do(func() {
		if p.onClose != nil {
			p.onClose()
		}
	})
}

type peerInfo struct {
	ID string `json:"id"`
}

type iceServer struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// clientMsg is the whole client to server vocabulary: join, ice, enc, state,
// leave, ping. A description and a candidate are not part of it; they travel
// inside enc. An `ice` frame asks for a relay credential once a pair has proved
// itself, and names that pair in To. A `state` frame is an old client's clear
// toggle: it is accepted and dropped, because the toggles travel sealed now.
// There is no admin command either: the role, the waiting room, the kick and
// the mute are sealed notices between the guests, and the server can neither
// check nor forge one.
type clientMsg struct {
	T    string `json:"t"`
	Room string `json:"room,omitempty"`
	To   string `json:"to,omitempty"`

	// Mode is what the join asks the room to be: `world` or `call`, and nothing
	// else. It is read only on the join that makes a room, and only there; a
	// join to a room that already exists is seated without it, and is told the
	// room's own mode instead. An empty field is the default, which is world.
	// A value that is neither word is a refused join and not a repaired one.
	Mode string `json:"mode,omitempty"`

	// b is an opaque, already encrypted payload for another peer or for the
	// whole room. It stays raw JSON: the relay copies it without unquoting or
	// quoting it again, and the server never reads it.
	B json.RawMessage `json:"b,omitempty"`

	// Action and On are the two fields of the one clear room command this
	// server keeps: `hold`, which is the waiting room switch, and only from the
	// page that holds the room's admit right. `admit` needs neither, because it
	// names its guest in To. Both are read and never repaired: a value that is
	// not the word below is a refused frame.
	Action string `json:"action,omitempty"`
	On     bool   `json:"on,omitempty"`
}

// actionHold is the only Action this server acts on. The kick, the mute, the
// role and the passphrase stay sealed notices between the guests; the waiting
// room is the record this server keeps, so its switch has to reach it.
const actionHold = "hold"

// serverMsg is the whole server to client vocabulary: joined, ice,
// peer-joined, peer-left, enc, error, pong. There is no description field, so
// the server cannot send one, no toggle field, so it cannot echo a flag, no
// role or waiting field, so it cannot name a host or hold a guest at the door,
// and no roster field, so a one-line change cannot ship one either. The ice
// list rides its own frame and is only ever minted for a pair the page named.
//
// Mode is the one field that describes the room and not the guests: it is the
// word the room was made with, `world` or `call`, and it rides the `joined`
// frame so both guests of a room read the same answer. It names nothing about
// who is inside, and it is set from the room record and from nowhere else.
type serverMsg struct {
	T    string      `json:"t"`
	Self string      `json:"self,omitempty"`
	Peer *peerInfo   `json:"peer,omitempty"`
	From string      `json:"from,omitempty"`
	Code string      `json:"code,omitempty"`
	Mode string      `json:"mode,omitempty"`
	Ice  []iceServer `json:"ice,omitempty"`

	// Admit is the admission record, and it is the one thing this server says
	// about who is inside. It carries no name and no role: an id the guests
	// already hold from the knock, the page that holds the door, and the two
	// sets in join order. It goes to the whole room on every decision, so the
	// record every guest holds is this server's record.
	Admit *admitFrame `json:"admit,omitempty"`
}

// admitFrame is what the room is told about its own door: who may admit, and
// one seat and whether it is in. It names one page at a time on purpose. A
// frame carrying the whole room would be the roster this relay is built never
// to hand out, so the page that wants to know about itself reads `of` equal to
// its own id, and the members learn about a guest from the frame that concerns
// that guest.
type admitFrame struct {
	// Right is the id of the page that may admit. It is the room's first
	// joiner, and it moves only when that page leaves.
	Right string `json:"right,omitempty"`
	// Of is the guest this frame is about. A `joined` frame leaves it empty
	// because the frame is already that guest's own.
	Of string `json:"of,omitempty"`
	// In is whether Of may speak in the room. A held guest is still a pair and
	// still receives the sealed negotiation; what it does not get is room news.
	In bool `json:"in"`
}

// tokenBucket is a small per-connection message limiter.
type tokenBucket struct {
	mu     sync.Mutex
	tokens float64
	burst  float64
	rate   float64
	last   time.Time
}

func newTokenBucket(burst, perSecond float64) *tokenBucket {
	return &tokenBucket{tokens: burst, burst: burst, rate: perSecond, last: time.Now()}
}

func (b *tokenBucket) allow() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	now := time.Now()
	b.tokens += now.Sub(b.last).Seconds() * b.rate
	if b.tokens > b.burst {
		b.tokens = b.burst
	}
	b.last = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// windowLimiter counts events per key inside a fixed window. It is used to
// slow down connection attempts per client address.
type windowLimiter struct {
	mu        sync.Mutex
	window    time.Duration
	limit     int
	hits      map[string]*windowEntry
	lastSweep time.Time
}

type windowEntry struct {
	count int
	start time.Time
}

func newWindowLimiter(window time.Duration, limit int) *windowLimiter {
	return &windowLimiter{window: window, limit: limit, hits: make(map[string]*windowEntry)}
}

// pruneAt is the number of keys that triggers a sweep of stale entries. A
// sweep needs no timer of its own: a map that never grows never needs one.
const pruneAt = 1024

func (l *windowLimiter) allow(key string) bool {
	if l == nil {
		return true
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	if len(l.hits) >= pruneAt && now.Sub(l.lastSweep) > l.window {
		l.pruneLocked(now)
		l.lastSweep = now
	}
	e, ok := l.hits[key]
	if !ok || now.Sub(e.start) > l.window {
		l.hits[key] = &windowEntry{count: 1, start: now}
		return true
	}
	if e.count >= l.limit {
		return false
	}
	e.count++
	return true
}

func (l *windowLimiter) pruneLocked(now time.Time) {
	for k, e := range l.hits {
		if now.Sub(e.start) > 2*l.window {
			delete(l.hits, k)
		}
	}
}

// liveSockets caps the number of websockets one client address holds open at
// once, and the number every address holds together. The join window only
// counts the seconds around a join; a socket that is never closed holds a slot,
// a goroutine and a place in a room for free. The count goes back down when the
// connection closes, so the cap is a ceiling on what one host ties up, not a
// lifetime quota.
//
// The total is the second line: the per address cap bounds one host, and many
// hosts at once would still fill the rooms and the file descriptors. It is the
// room map's own ceiling, a full room in every room, so a distributed fill is
// refused at the door rather than after the sockets are held.
type liveSockets struct {
	mu    sync.Mutex
	max   int
	all   int
	byKey map[string]int
	total int
}

func newLiveSockets(max int) *liveSockets {
	return newLiveSocketsTotal(max, 0)
}

// newLiveSocketsTotal is the cap of one address with a ceiling on every address
// together. A ceiling of zero or less is no ceiling, which is what a caller with
// no server (a test, a tool) gets.
func newLiveSocketsTotal(max, all int) *liveSockets {
	return &liveSockets{max: max, all: all, byKey: make(map[string]int)}
}

// socketRefusal is why acquire said no. It is a small enum, not an error
// string, because the door is on the path of every connection and a refusal is
// not exceptional.
type socketRefusal int

const (
	socketGranted socketRefusal = iota
	// socketAtAddress is one host past liveSocketsPerAddr: its own business.
	socketAtAddress
	// socketAtTotal is every host together past the room map's ceiling: the
	// whole deployment saying no, which is the operator's business.
	socketAtTotal
)

// acquire reserves one socket for key. It says why when it does not: the
// address is at its own cap, or every address together is at the total.
func (l *liveSockets) acquire(key string) socketRefusal {
	if l == nil {
		return socketGranted
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	// The total is tested first: when both bind, the ceiling is the larger
	// fact and the one an operator has to act on.
	if l.all > 0 && l.total >= l.all {
		return socketAtTotal
	}
	if l.byKey[key] >= l.max {
		return socketAtAddress
	}
	l.byKey[key]++
	l.total++
	return socketGranted
}

// release returns one slot. A release without a matching acquire is a bug and
// is ignored rather than allowed to make the count drift below zero.
func (l *liveSockets) release(key string) {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if n := l.byKey[key]; n > 1 {
		l.byKey[key] = n - 1
		l.total--
	} else if n == 1 {
		delete(l.byKey, key)
		l.total--
	}
}

// count is the number of live sockets for one key, or for every key when key is
// empty. The server reads it to tell a refusal at the total from a refusal of
// one address; the tests read it to prove both go back down.
func (l *liveSockets) count(key string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	if key == "" {
		return l.total
	}
	return l.byKey[key]
}

func (p *Peer) writeLoop(conn *websocket.Conn, done <-chan struct{}) {
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-done:
			return
		case msg := <-p.send:
			if err := p.write(conn, msg); err != nil {
				p.close()
				return
			}
		case <-ping.C:
			if err := conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)); err != nil {
				p.close()
				return
			}
		}
	}
}
