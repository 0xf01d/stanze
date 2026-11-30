package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"strings"
	"sync"
	"time"
)

var errRoomUnavailable = errors.New("room unavailable")

// roomHeadroom is the fraction of maxRooms at which a new room is refused. A
// room that already exists keeps admitting: a call in progress never loses a
// guest to a cap, while the map can no longer be filled by an empty knock. The
// last twenty percent stays a working margin for calls that are already up.
var roomHeadroom = struct{ num, den int }{8, 10}

// roomShare is how many rooms one client address may hold open at once. The
// headroom caps the map; without this, one address holding a few dozen sockets
// reaches it alone and the headroom is a handful of sources away. Four is more
// than one person's tabs and far less than the map. It counts rooms a client
// made, so a guest joining somebody else's room never spends it.
const roomShare = 4

// roomIdleTimeout is how long a room may stay open with no sign of life from
// its guests before it is dropped and its peers are disconnected. Every frame a
// guest sends counts, and so does every keepalive the socket answers: the
// server pings every 25 s and the browser's pong touches the room, so a call
// that is up but carries no application frame—which is every call once the
// sealed channels are open—still proves itself well inside this window. What
// this catches is a room whose sockets are gone without a close frame. It is a
// variable so a test can shorten it.
var roomIdleTimeout = 5 * time.Minute

// roomSweepEvery is how often the sweep looks for idle rooms. Sweeping on a
// timer rather than at join time keeps the cost off the join path.
const roomSweepEvery = 30 * time.Second

// roomNameMax is the longest accepted room name. Custom names are allowed on
// purpose (a room can be named after a topic), so a name is only checked for
// shape and never treated as a secret.
const roomNameMax = 64

// validRoomName reports whether a custom room name is acceptable. Lowercase
// letters, digits, dot, dash and underscore keep the name safe inside a URL
// fragment and inside a log line.
func validRoomName(id string) bool {
	if len(id) == 0 || len(id) > roomNameMax {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-' || c == '_' {
			continue
		}
		return false
	}
	return true
}

// roomModeWorld and roomModeCall are the two modes a room can have, and every
// room has exactly one. A world room draws a walkable map and pairs by
// proximity; a call room draws a grid of tiles and pairs with everyone. The
// mode is a property of the room and not of the visitor: it is written once, by
// the join that makes the room, and every later join is told what it is.
//
// It is not content. It is one word from a two-word allowlist, chosen by the
// guest who made the room, and the relay learns nothing from it that the map
// files under /world/ do not already publish.
const (
	roomModeWorld   = "world"
	roomModeCall    = "call"
	roomModeDefault = roomModeWorld
)

// validRoomMode reports whether a value off the wire names a mode. The
// allowlist is matched and never repaired: "World", " world", "grid", "map"
// and a number are all not a mode, and the join that carried one is refused
// with the same `unavailable` every other bad join gets. Repairing it would let
// a client that spells a mode wrong land in a room of the other kind and call
// that the room's answer.
func validRoomMode(m string) bool {
	return m == roomModeWorld || m == roomModeCall
}

// modeOrDefault is the mode a room is made with: the word the making join
// asked for, or the default when it asked for nothing. It never repairs a
// value: validRoomMode has already refused anything that is neither word by the
// time a room is made with this.
func modeOrDefault(asked string) string {
	if asked == "" {
		return roomModeDefault
	}
	return asked
}

// modeOf reads a room's mode under the hub lock. The mode never changes, so a
// caller could read the field, but the room pointer is nil for a peer that is in
// no room and one lock here keeps that check in one place.
func (h *Hub) modeOf(room *Room) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if room == nil {
		return ""
	}
	return room.mode
}

// kindCap is how many room ids remember what kind they were made as. A room is
// dropped the moment it empties, so without a memory a call room becomes a world
// on the next visit; the memory has to be bounded all the same, or a server
// named by passers-by grows a map of every id it ever saw. It is the room cap
// many times over, because this is a much smaller record than a room and the
// point is to outlive the rooms, not to match their lifetime.
const kindCap = 4096

// rememberKindLocked records the kind a room was made as. The newest id is at
// the end of `kindOrder`, and the oldest is dropped with the map entry when the
// bound is reached, so a long-lived server costs one small entry per room id and
// not an unbounded map.
func (h *Hub) rememberKindLocked(roomID, mode string) {
	if h.kinds == nil {
		h.kinds = make(map[string]string)
	}
	if _, seen := h.kinds[roomID]; !seen {
		h.kindOrder = append(h.kindOrder, roomID)
	}
	h.kinds[roomID] = mode
	for len(h.kindOrder) > kindCap {
		oldest := h.kindOrder[0]
		h.kindOrder = h.kindOrder[1:]
		// An id that was re-remembered still has a later slot in the order, so
		// the entry is only dropped when the order's oldest is the one it holds.
		if _, still := h.kinds[oldest]; still {
			delete(h.kinds, oldest)
		}
	}
}

// kindForLocked is the mode a room is made with. The join that makes a room
// decides it, and a join of a room that has gone is a *new* room with no memory
// of its own; a page that has been in a room sends no kind at all (issue #160),
// so the id's remembered kind is the only thing that can keep a call a call
// across a room emptying out. A join that names a mode still wins over the
// memory: that is the guest who made the room, making it again.
func (h *Hub) kindForLocked(roomID, asked string) string {
	if asked != "" {
		return modeOrDefault(asked)
	}
	if h.kinds == nil {
		return modeOrDefault(asked)
	}
	if mode, ok := h.kinds[roomID]; ok && validRoomMode(mode) {
		return mode
	}
	return modeOrDefault(asked)
}

// newPeerID mints an id for a peer.
func newPeerID() (string, error) {
	b := make([]byte, 6)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// freePeerID mints an id that this room does not already hold. Six bytes make a
// collision rare, and a retry is cheaper than a longer id.
func (r *Room) freePeerID() (string, error) {
	for i := 0; i < 4; i++ {
		id, err := newPeerID()
		if err != nil {
			return "", err
		}
		if r.peers[id] == nil {
			return id, nil
		}
	}
	return "", errRoomUnavailable
}

// seat is one place in a room's admission record: a peer id and whether the
// room has let it in. The two sets the admission rule speaks of are two
// readings of this one slice, so the held set and the admitted set can never
// disagree about the order, and no peer is in both.
type seat struct {
	id       string
	admitted bool
}

// Room lives only in memory and is dropped with its last peer. It holds no
// room secret: the passphrase stays in the browser and becomes a SPAKE2
// scalar there, so the server has nothing to compare and nothing to leak. It
// holds no role list and no waiting flag either: both are sealed commits that
// travel between the guests, and the server can neither read nor forge one.
//
// What it does hold is the admission record: who was let in, in join order, and
// which page may let the next one in. That decision used to be a race between
// whichever members happened to send an admit, with the server dropping the
// frame; it is the server's now, and the record is the audit of it.
type Room struct {
	id    string
	peers map[string]*Peer
	// seats is every peer of this room in join order. A seat is held while the
	// room's door is shut against it, and an admitted seat stays admitted for
	// as long as that page is in the room: nothing below ever un-admits a page
	// except the switch of the page holding the door.
	seats []*seat
	// open is whether the door stands open, which is where every room starts.
	// A room with the waiting room off has nothing to hold anybody for, and
	// this server never sees the sealed switch that turns it on: the page that
	// holds the door says so, in the clear, because it is this record it is
	// moving. Open is the state of that command's last word, so a page that
	// rejoins finds the room as it left it.
	open bool
	// admitRight is the id of the page that may admit: the room's first
	// joiner, and, once that page leaves, the oldest page still inside. The
	// right is the only thing that orders two admits, so it never follows a
	// frame from a page that does not hold it.
	admitRight string
	// mode is what this room is, for as long as it lives: a world (the default,
	// a walkable map) or a call (a grid, no map). It is written once by the join
	// that made the room and never changed, so two guests of one room always
	// agree about which app they are looking at. A later join that asks for the
	// other mode is told the room's mode, not given a second one.
	mode string
	// owner is the client address that made this room, so the share it spent
	// goes back when the room dies. It is bookkeeping, never a log field.
	owner string
	// lastSeen is when this room last carried a frame. It is written under
	// the hub lock, from any peer of the room, and read by the sweep.
	lastSeen time.Time
	// started is when the room was made, so a room whose peers never send a
	// frame still ages out.
	started time.Time
}

type Hub struct {
	mu    sync.Mutex
	rooms map[string]*Room
	// kinds remembers what kind a room was made as, by room id, after the room
	// itself has gone. A room is dropped the moment its last peer leaves, and
	// its mode is written once, by the join that made it — so without this the
	// next join of the same id makes a *new* room, sends no mode (a page that has
	// been in a room asks for no kind, issue #160), and gets the default. A room
	// made as a call came back as a world on every return visit: the one bug that
	// stayed invisible while the empty room still happened to be in memory.
	//
	// It is a cache of a decision the room made, so it never overrides a room
	// that is in the map, and it is bounded and old entries go first, the same
	// way the rooms themselves are bounded.
	kinds     map[string]string
	kindOrder []string
	// made counts the rooms each client address holds open. It is the same
	// key as the per address socket cap, and it goes down where a room goes,
	// so an address that lets its rooms die can make new ones again.
	made      map[string]int
	maxPeers  int
	maxRooms  int
	lastWarn  time.Time // when the headroom warning last reached the log
	warnEvery time.Duration
	log       func(roomCount, cap int) // nil in tests; the server installs one
	// sweepWg counts the sweeper goroutine, so a shutdown waits for it before
	// it closes the sockets.
	sweepWg sync.WaitGroup
}

// waitSweeper blocks until a stopped sweeper has returned.
func (h *Hub) waitSweeper() { h.sweepWg.Wait() }

func newHub(cfg *Config) *Hub {
	now := time.Now()
	return &Hub{
		rooms:     make(map[string]*Room),
		kinds:     make(map[string]string),
		made:      make(map[string]int),
		maxPeers:  cfg.MaxPeers,
		maxRooms:  cfg.MaxRooms,
		warnEvery: time.Minute,
		lastWarn:  now.Add(-time.Minute),
	}
}

// roomLimit is the number of rooms above which a new room is refused. It is
// rounded up, because a fraction of a room would refuse the second one on a
// tiny limit as surely as it refuses the third.
func (h *Hub) roomLimit() int {
	products := h.maxRooms * roomHeadroom.num
	return (products + roomHeadroom.den - 1) / roomHeadroom.den
}

// join attaches a peer to a room. A room that does not exist yet is created by
// the first join, on behalf of the address that peer came from. The passphrase
// is not a server matter: a wrong one fails the sealed handshake between the
// guests and costs them one attempt, while this function only sees a room id,
// so a malformed id, a full room and an address at its share still fail with
// the same error and nothing else is distinguishable.
func (h *Hub) join(roomID string, p *Peer) (*Room, error) {
	return h.joinFrom(roomID, p, "")
}

// joinFrom is join with the client address the room is made on behalf of. An
// empty owner spends no share, so a caller that has no address to give still
// joins: a tool, a benchmark, and the hub's own tests do. The socket handler
// always has one. No mode is asked for, so a room made here is a world, which
// is the default.
func (h *Hub) joinFrom(roomID string, p *Peer, owner string) (*Room, error) {
	return h.joinMode(roomID, p, owner, "")
}

// joinMode is the join that carries a mode, and it is the only one the socket
// handler calls. An empty mode is the default; a mode that is not one of the two
// words is refused with the same `unavailable` a malformed id gets, because a
// repaired mode would be this server choosing for the room.
//
// owner's share (roomShare) is a fairness rule and not an access rule: it
// refuses the fifth NEW room from one address, and a room that already exists
// keeps seating that address, because the passphrase is the room's only secret
// and a guest already inside must never lose a seat to a cap. Behind a trusted
// proxy (signaling.go clientAddr) the owner is the guest, and without one it is
// the proxy, which is the F1 failure mode this comment must not hide.
//
// The mode is read only where the room is made. A join that arrives at a room
// already in the map is seated whatever its mode field said: the room's mode was
// decided once, by whoever made it, and a second guest cannot change it by
// asking. What that guest is told is the room's own mode, off the `joined`
// frame, so two people in one room never see two different apps.
func (h *Hub) joinMode(roomID string, p *Peer, owner, mode string) (*Room, error) {
	roomID = strings.ToLower(strings.TrimSpace(roomID))
	if !validRoomName(roomID) {
		return nil, errRoomUnavailable
	}
	if mode != "" && !validRoomMode(mode) {
		return nil, errRoomUnavailable
	}

	h.mu.Lock()
	defer h.mu.Unlock()

	room, ok := h.rooms[roomID]
	created := false
	if !ok {
		// A new room costs a slot; an existing one only costs a seat. The
		// headroom keeps a flood of one-socket rooms from evicting the calls
		// that are already inside the cap, and the share keeps one address
		// from being the whole flood.
		if len(h.rooms) >= h.roomLimit() {
			h.warnLocked()
			return nil, errRoomUnavailable
		}
		if owner != "" && h.made[owner] >= roomShare {
			return nil, errRoomUnavailable
		}
		now := time.Now()
		room = &Room{
			id:       roomID,
			peers:    make(map[string]*Peer),
			mode:     h.kindForLocked(roomID, mode),
			owner:    owner,
			open:     true,
			lastSeen: now,
			started:  now,
		}
		h.rooms[roomID] = room
		h.rememberKindLocked(roomID, room.mode)
		if owner != "" {
			h.made[owner]++
		}
		created = true
	}
	// Full rooms fail exactly like malformed ids. An unset cap is an empty
	// room: no seat fits, and the join fails rather than trivially passing.
	if len(room.peers) >= h.maxPeers {
		if created {
			h.dropLocked(room)
		}
		return nil, errRoomUnavailable
	}
	if p.id == "" {
		id, err := room.freePeerID()
		if err != nil {
			// A room made by this call and left empty is not a room.
			if created {
				h.dropLocked(room)
			}
			return nil, errRoomUnavailable
		}
		p.id = id
	}
	room.peers[p.id] = p
	// The seat is the admission record, in join order. A room whose door stands
	// open seats a page inside it; a room whose door is shut seats it held,
	// until the page holding the right lets it in. The first page to sit in a
	// room takes the right, because a room must have a door-keeper from its
	// first join and the first joiner is the page the client calls the host.
	seatLocked(room, p.id)
	room.lastSeen = time.Now()
	p.room = room
	// A peer that relaid in another room names that one only until it is
	// seated again: the relay account is the room's, so a guest carried
	// through a door has to spend the new room's tokens, not the old one's.
	p.leaveRoom = ""
	return room, nil
}

// warnLocked logs that the headroom threshold was reached. The line names a
// count and a cap and nothing else: no room id, no address, no peer.
func (h *Hub) warnLocked() {
	if h.log == nil {
		return
	}
	now := time.Now()
	if now.Sub(h.lastWarn) < h.warnEvery {
		return
	}
	h.lastWarn = now
	h.log(len(h.rooms), h.roomLimit())
}

// dropLocked removes a room from the map and gives its creator's share back.
// Every place that takes a room goes through here, so the count cannot drift
// away from the map it counts. It names nothing: a room is only ever dropped
// for its own reasons, and no refusal above says why.
func (h *Hub) dropLocked(room *Room) {
	if h.rooms[room.id] != room {
		return
	}
	delete(h.rooms, room.id)
	if room.owner == "" {
		return
	}
	if n := h.made[room.owner]; n > 1 {
		h.made[room.owner] = n - 1
	} else {
		delete(h.made, room.owner)
	}
}

// touch records that a room carried a frame, so the sweep does not take a
// quiet-but-live call. It is called from the read path, so it does not take the
// hub lock for a room that has nothing to update.
func (h *Hub) touch(room *Room) {
	if room == nil {
		return
	}
	h.mu.Lock()
	room.lastSeen = time.Now()
	h.mu.Unlock()
}

// sweepIdle drops every room that has carried no frame for roomIdleTimeout and
// closes its peers, which tells the guests and frees their sockets. It returns
// the number of rooms dropped. A room that leaves one bad connection behind
// cannot hold a slot for good this way.
func (h *Hub) sweepIdle(now time.Time) int {
	// stale is a snapshot of the peers of every dropped room, taken under the
	// lock. The live map cannot be walked after the unlock: a leave on another
	// goroutine deletes from it, and reading it there is a race the race
	// detector reports as a map read during a write.
	var stale [][]*Peer
	h.mu.Lock()
	for _, room := range h.rooms {
		if now.Sub(room.lastSeen) < roomIdleTimeout {
			continue
		}
		// The share of the address that made this room goes back with it, so
		// an abandoned room cannot hold one client's allowance for good.
		h.dropLocked(room)
		gone := make([]*Peer, 0, len(room.peers))
		for _, p := range room.peers {
			p.room = nil
			gone = append(gone, p)
			// The peer last relaid in this room, so the relay account it
			// marked is this room's: a swept peer has to name it to take its
			// own loss mark out of it on close, as a peer that left does.
			p.leaveRoom = room.id
		}
		stale = append(stale, gone)
	}
	h.mu.Unlock()
	// Close outside the lock: a close runs the onClose hook, which leaves the
	// hub again.
	for _, gone := range stale {
		for _, p := range gone {
			p.close()
		}
	}
	return len(stale)
}

// startSweeper counts the sweeper and starts it, so waitSweeper cannot see a
// wait of zero beside a loop that has not counted itself yet. The Add is on the
// caller's goroutine, before the go statement, as WaitGroup requires.
func (h *Hub) startSweeper(stop <-chan struct{}) {
	h.sweepWg.Add(1)
	go h.runSweeper(stop)
}

// runSweeper sweeps until stop is closed. The caller counts it: startSweeper.
func (h *Hub) runSweeper(stop <-chan struct{}) {
	defer h.sweepWg.Done()
	t := time.NewTicker(roomSweepEvery)
	defer t.Stop()
	for {
		select {
		case <-stop:
			return
		case now := <-t.C:
			h.sweepIdle(now)
		}
	}
}

// leave removes the peer from its room and returns that room, or nil when the
// peer held the last place in it, so the caller can address the rest of it.
func (h *Hub) leave(p *Peer) *Room {
	h.mu.Lock()
	defer h.mu.Unlock()
	room := p.room
	if room == nil {
		return nil
	}
	delete(room.peers, p.id)
	// The seat goes with the socket, and the door moves if it was this page
	// holding it. A room that is emptied is dropped, so its record goes too.
	dropSeatLocked(room, p.id)
	if len(room.peers) == 0 {
		// The last peer takes the room with it, and a later join starts
		// from nothing. The share the room spent goes back with it.
		h.dropLocked(room)
		p.leaveRoom = room.id
		p.room = nil
		return nil
	}
	p.leaveRoom = room.id
	p.room = nil
	return room
}

// roomOf reads the room of a peer under the hub lock.
func (h *Hub) roomOf(p *Peer) *Room {
	h.mu.Lock()
	defer h.mu.Unlock()
	return p.room
}

// budgetKey is the room the peer relayed in, or its own id while it has none.
// leaveRoom is set as the peer leaves, so a closing peer that already dropped
// its room still names the right bucket.
func (h *Hub) budgetKey(p *Peer) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if p.leaveRoom != "" {
		return "room:" + p.leaveRoom
	}
	if p.room != nil {
		return "room:" + p.room.id
	}
	return "peer:" + p.id
}

// peersOf returns a copy of the peer list of a room, excluding skip. A room that
// is already gone answers with nothing: a leave on another goroutine can clear
// the room of a peer while its own read loop is still on one message.
func (h *Hub) peersOf(room *Room, skip string) []*Peer {
	h.mu.Lock()
	defer h.mu.Unlock()
	if room == nil {
		return nil
	}
	out := make([]*Peer, 0, len(room.peers))
	for id, p := range room.peers {
		if id != skip {
			out = append(out, p)
		}
	}
	return out
}

// relay forwards a message to a peer in the same room. Lookups never leave the
// sender's room, so a peer id from another room is simply unknown. It reports
// whether the frame reached the queue of its target.
func (h *Hub) relay(p *Peer, to string, payload []byte) bool {
	h.mu.Lock()
	room := p.room
	var target *Peer
	if room != nil {
		if t, ok := room.peers[to]; ok && to != p.id {
			target = t
		}
	}
	h.mu.Unlock()
	if target == nil {
		return false
	}
	return target.enqueue(payload)
}

// peerOf looks one peer up inside a room.
func (h *Hub) peerOf(room *Room, id string) *Peer {
	h.mu.Lock()
	defer h.mu.Unlock()
	if room == nil {
		return nil
	}
	return room.peers[id]
}

// broadcastTo sends one message to every peer in the room, the admin too.
func (h *Hub) broadcastTo(room *Room, payload []byte) {
	for _, p := range h.peersOf(room, "") {
		p.enqueue(payload)
	}
}

// broadcast sends one message to every other peer in the room. It reports how
// many peers took it.
func (h *Hub) broadcast(p *Peer, payload []byte) int {
	room := h.roomOf(p)
	if room == nil {
		return 0
	}
	n := 0
	for _, other := range h.peersOf(room, p.id) {
		if other.enqueue(payload) {
			n++
		}
	}
	return n
}

// ------------------------------------------------------------------- admitting
//
// The waiting room is the server's decision now. A page still cannot be trusted
// with it: any member of a proved pair can forge a sealed frame, and the frames
// the guests exchange carry no order at all, so a room whose admitted set is the
// union of whatever admits happened to arrive is a room with two answers. So the
// record lives here, next to the peer list, and it is written under one lock:
//
//   the door     a room starts open, because a room with no waiting room holds
//                nobody. The page that holds the right closes it, in the clear,
//                with `hold`; opening it lets every held seat in at once.
//   the right    one page may admit, and it is the room's first joiner: the
//                oldest seat, which is the same page the client calls the host.
//                The right moves only when its holder leaves, to the oldest page
//                still inside, so a room is never left with a door nobody holds.
//   the order    seats is the join order and is never reordered, so the held
//                set and the admitted set are two readings of one slice.
//   once         an admitted page stays admitted; a second admit for it changes
//                nothing and is answered with the record it already holds.
//   the audit    every decision produces exactly one frame to the room and one
//                log line, so the record the guests hold is this server's.

// seatOf returns the admission record of one id in a room, or nil.
func seatOf(room *Room, id string) *seat {
	for _, st := range room.seats {
		if st.id == id {
			return st
		}
	}
	return nil
}

// admitRightLocked recomputes who may admit after the seats changed. It is
// called with the hub lock held and from every path that seats a peer and every
// path that removes one, so the right is never stale.
func admitRightLocked(room *Room) {
	// The page that holds it keeps it while it is in the room, held or not.
	if seatOf(room, room.admitRight) != nil {
		return
	}
	room.admitRight = ""
	// The oldest page still inside, because a room that has somebody in it
	// needs no second opinion about its door. Only with nobody inside does the
	// right go to the oldest seat at all: a held room must never be one nobody
	// is allowed to open.
	for _, st := range room.seats {
		if st.admitted {
			room.admitRight = st.id
			return
		}
	}
	if len(room.seats) > 0 {
		room.admitRight = room.seats[0].id
	}
}

// seatLocked appends one peer to the record. The first peer to sit in a room
// takes the admit right with its seat.
func seatLocked(room *Room, id string) {
	if seatOf(room, id) != nil {
		return
	}
	room.seats = append(room.seats, &seat{id: id, admitted: room.open})
	if room.admitRight == "" {
		room.admitRight = id
	}
}

// dropSeatLocked removes one peer from the record and moves the right if it was
// the holder.
func dropSeatLocked(room *Room, id string) {
	for i, st := range room.seats {
		if st.id != id {
			continue
		}
		room.seats = append(room.seats[:i], room.seats[i+1:]...)
		break
	}
	admitRightLocked(room)
}

// Admitted reports whether the room has let one peer in. A peer that is not in
// the record was never seated, so it is not admitted.
func (h *Hub) Admitted(room *Room, id string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	if room == nil {
		return false
	}
	st := seatOf(room, id)
	return st != nil && st.admitted
}

// admitRightOf reports which page may admit in a room. It is the room's answer
// and it goes to the room, so every guest reads the same door-keeper.
func (h *Hub) admitRightOf(room *Room) string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if room == nil {
		return ""
	}
	return room.admitRight
}

// seatRecord is one room's admission record as one decision left it: the page
// that may admit, the peer of every seat in join order, whether each seat is in,
// and which seats this decision is announced about. It is copied once under the
// hub lock, so a decision costs the caller two locks — the record and the peer
// list, which arrive together — and lets it write one frame per seat that moved
// instead of one frame and two locks per seat.
//
// It never leaves the server: a seat is announced to the room by its own frame
// and the page that owns it, and a frame naming every seat at once would be the
// roster this relay is built never to hand out.
type seatRecord struct {
	right    string
	peers    []*Peer
	inside   []bool
	announce []bool
}

// seatRecordLocked copies the record. about names the one seat an admit frame
// is announced about, or is empty for a snapshot whose caller says itself which
// seats its decision moved. It is called with the hub lock held.
func seatRecordLocked(room *Room, about string) *seatRecord {
	rec := &seatRecord{
		right:    room.admitRight,
		peers:    make([]*Peer, 0, len(room.seats)),
		inside:   make([]bool, 0, len(room.seats)),
		announce: make([]bool, 0, len(room.seats)),
	}
	// The seat and the socket are added and dropped together, so a seat with no
	// peer is a room already on its way out: it is skipped and not dereferenced.
	for _, st := range room.seats {
		q := room.peers[st.id]
		if q == nil {
			continue
		}
		rec.peers = append(rec.peers, q)
		rec.inside = append(rec.inside, st.admitted)
		rec.announce = append(rec.announce, about != "" && st.id == about)
	}
	return rec
}

// insideCount is how many seats of the record are in the room. It is for the
// audit line: a count and never an id.
func (r *seatRecord) insideCount() int {
	n := 0
	for _, in := range r.inside {
		if in {
			n++
		}
	}
	return n
}

// admit is the whole admission decision: it reports whether the frame from peer
// p may admit target, and it applies the decision when it may. The answer is the
// server's, and the caller does nothing but send the news.
//
// A frame is refused when the sender does not hold the room's admit right, when
// it names nobody, when it names itself, or when the target is not in the room.
// A refused frame changes nothing: not a seat, not a right, not a log line, so
// the record cannot be moved by a page that is not allowed to move it. It
// allocates nothing either: a refusal is a nil record, and the caller builds no
// frame for it.
//
// A frame that is allowed returns the record it left, copied once under this
// lock, so the fan-out that follows costs the caller one lock for the whole
// decision and not one per seat.
func (h *Hub) admit(p *Peer, target string) *seatRecord {
	h.mu.Lock()
	defer h.mu.Unlock()
	room := p.room
	if room == nil || target == "" {
		return nil
	}
	if room.admitRight != p.id {
		return nil
	}
	st := seatOf(room, target)
	if st == nil {
		return nil
	}
	// A page may admit itself only while it holds the right and its own seat is
	// held. That is the last resort of a room nobody is left inside of: the door
	// is held by the oldest page, and that page can open it for the room rather
	// than being locked out by a record nobody else can move.
	if target == p.id && st.admitted {
		return nil
	}
	if st.admitted {
		// Once in, in: the frame is answered with the record it already holds,
		// so a page that asked twice reads the same seat and not a silence it
		// has to guess at. No cell moves, so nothing but this one seat is
		// announced.
		return seatRecordLocked(room, target)
	}
	st.admitted = true
	return seatRecordLocked(room, target)
}

// hold is the waiting room switch, and only the page holding the right may move
// it. Shutting the door holds the guests that arrive after it, and it changes no
// seat that is already in: a guest admitted once stays admitted, which is the
// rule the whole record exists to keep. Opening the door lets every held seat in.
// It returns nil when the caller may not move the switch, so a frame from a page
// without the door is answered with nothing and costs nothing. A caller that is
// allowed always gets the record back, even when the switch moved no seat: it is
// the caller that reads the marks and sends nothing, so the hub never has to
// decide whether a silence or an empty frame is the right answer.
//
// The record comes back copied once, the same as admit's, with each seat marked
// with whether this switch moved it. A switch does announce, because the door's
// state is a room fact and a seat is the only thing the guests read:
//
//	the open     every seat the door was holding, let in
//	the shut     the seat of the page that holds the door, which is the seat the
//	             door hangs on. No admission moves — a guest admitted once stays
//	             admitted — so the door keeper's own seat is the one the room is
//	             told about: one frame per peer, so a page inside reads that the
//	             door it can no longer pass has shut, and a page that never
//	             heard it is left holding a switch that is still off
//	no move      a switch that leaves the door where it already was moves no
//	             seat and writes no frame, so the cheap command is cheap and a
//	             repeat cannot be used to make the room pay per click
func (h *Hub) hold(p *Peer, on bool) *seatRecord {
	h.mu.Lock()
	defer h.mu.Unlock()
	room := p.room
	if room == nil || room.admitRight != p.id {
		return nil
	}
	wasOpen := room.open
	room.open = !on
	var moved map[string]struct{}
	switch {
	case wasOpen && !room.open:
		// The shut. Nothing is admitted and nothing is let out, so the one seat
		// this switch moved is the door keeper's, the seat the door is.
		moved = map[string]struct{}{room.admitRight: {}}
	case room.open:
		// The open: the seats the door was holding, read before they are let in,
		// in the one pass over the record.
		for _, st := range room.seats {
			if st.admitted {
				continue
			}
			if moved == nil {
				moved = make(map[string]struct{}, len(room.seats))
			}
			moved[st.id] = struct{}{}
			st.admitted = true
		}
	}
	admitRightLocked(room)
	rec := seatRecordLocked(room, "")
	for i, q := range rec.peers {
		_, rec.announce[i] = moved[q.id]
	}
	return rec
}
