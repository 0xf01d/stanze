package main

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
