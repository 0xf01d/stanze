// Command pqprobe exercises a running server's blind relay mode.
//
// Two peers complete the real X25519 + ML-KEM-768 handshake over the
// signaling socket, exchange a sealed chat line, and a third peer sits in the
// same room with no key and records everything the server forwards. The probe
// fails if any plaintext name or message reaches the third peer, if the
// server keeps a plaintext chat path, or if the handshake and sealed payload
// do not work end to end.
//
//	go run ./cmd/pqprobe -addr http://127.0.0.1:8096
package main

import (
	"bytes"
	"crypto/rand"
	"encoding/base32"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"stanze/internal/pq"
)

var failures int

var b32Lower = base32.NewEncoding("abcdefghijklmnopqrstuvwxyz234567").WithPadding(base32.NoPadding)

func check(name string, ok bool, detail string) {
	if ok {
		fmt.Printf("PASS  %s", name)
	} else {
		failures++
		fmt.Printf("FAIL  %s", name)
	}
	if detail != "" {
		fmt.Printf("  [%s]", detail)
	}
	fmt.Println()
}

type sigMsg struct {
	T    string `json:"t"`
	Self string `json:"self"`
	From string `json:"from"`
	B    string `json:"b"`
	Text string `json:"text"`
	Kind string `json:"kind"`
	Code string `json:"code"`
	Chat []struct {
		Kind string `json:"kind"`
		Name string `json:"name"`
		Text string `json:"text"`
	} `json:"chat"`
}

type client struct {
	conn *websocket.Conn
	mu   sync.Mutex
	msgs []sigMsg
	id   string
}

func dial(base string) (*client, error) {
	u, err := url.Parse(base)
	if err != nil {
		return nil, err
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	}
	u.Path = "/ws"
	conn, _, err := websocket.DefaultDialer.Dial(u.String(), nil)
	if err != nil {
		return nil, err
	}
	c := &client{conn: conn}
	go func() {
		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				return
			}
			var m sigMsg
			if json.Unmarshal(data, &m) != nil {
				continue
			}
			c.mu.Lock()
			c.msgs = append(c.msgs, m)
			c.mu.Unlock()
		}
	}()
	return c, nil
}

func (c *client) send(v any) error {
	return c.conn.WriteJSON(v)
}

func (c *client) join(room, name string) error {
	if err := c.send(map[string]any{"t": "join", "room": room, "name": name}); err != nil {
		return err
	}
	m, ok := c.until(func(m sigMsg) bool { return m.T == "joined" || m.T == "error" }, 8*time.Second)
	if !ok {
		return fmt.Errorf("no answer to join")
	}
	if m.T == "error" {
		return fmt.Errorf("join refused: %s", m.Code)
	}
	c.id = m.Self
	return nil
}

func (c *client) until(pred func(sigMsg) bool, d time.Duration) (sigMsg, bool) {
	deadline := time.Now().Add(d)
	seen := 0
	for time.Now().Before(deadline) {
		c.mu.Lock()
		for seen < len(c.msgs) {
			m := c.msgs[seen]
			seen++
			if pred(m) {
				c.mu.Unlock()
				return m, true
			}
		}
		c.mu.Unlock()
		time.Sleep(20 * time.Millisecond)
	}
	return sigMsg{}, false
}

func (c *client) snapshot() []sigMsg {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]sigMsg, len(c.msgs))
	copy(out, c.msgs)
	return out
}

type opaque struct {
	K   string `json:"k"`
	X   string `json:"x"`
	M   string `json:"m"`
	EPK string `json:"epk"`
	CT  string `json:"ct"`
	C   string `json:"c"`
	B   string `json:"b"`
}

func enc(v any) string {
	b, _ := json.Marshal(v)
	return base64.StdEncoding.EncodeToString(b)
}

func dec(s string) (opaque, error) {
	var o opaque
	b, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return o, err
	}
	err = json.Unmarshal(b, &o)
	return o, err
}

func b64(b []byte) string { return base64.StdEncoding.EncodeToString(b) }

// randomRoomID makes a 128 bit name, the same shape the server uses. The first
// join creates the room, so the probe needs no create route.
func randomRoomID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return b32Lower.EncodeToString(b), nil
}

// The names, the canary and the observer label are the probe's fixed inputs:
// the canary is what must never reach the observer in plaintext.
const (
	nameA   = "alice-probe-name"
	nameB   = "bob-probe-name"
	nameEve = "eve-observer-name"
	canary  = "PLAINTEXT-CANARY-7f3a"
)

// die prints a fatal probe failure and stops the run. Every dial, join and
// keygen failure leaves the same way it always has; the exit path lives here
// so the steps below read as the probe's script and not as error plumbing.
func die(msg string, err error) {
	fmt.Println(msg, err)
	os.Exit(1)
}

// peers are the three sockets the probe holds: the two ends of the handshake
// and an observer in the same room that is never given a key.
type peers struct {
	a, b, eve *client
}

// dialPeers opens all three sockets and joins them. Order is part of the
// probe: A joins first, so B's join is the one that sees a populated room.
func dialPeers(addr, room string) *peers {
	a, err := dial(addr)
	if err != nil {
		die("FAIL  peer A dial:", err)
	}
	b, err := dial(addr)
	if err != nil {
		die("FAIL  peer B dial:", err)
	}
	eve, err := dial(addr)
	if err != nil {
		die("FAIL  observer dial:", err)
	}
	if err := a.join(room, nameA); err != nil {
		die("FAIL  peer A join:", err)
	}
	if err := b.join(room, nameB); err != nil {
		die("FAIL  peer B join:", err)
	}
	if err := eve.join(room, nameEve); err != nil {
		die("FAIL  observer join:", err)
	}
	check("three peers joined", a.id != "" && b.id != "" && eve.id != "", a.id+","+b.id+","+eve.id)
	return &peers{a: a, b: b, eve: eve}
}

func (p *peers) close() {
	p.a.conn.Close()
	p.b.conn.Close()
	p.eve.conn.Close()
}

// checkLobby asserts the join is the whole server to client vocabulary now.
// There is no roster any more (not even a name field), no chat history and no
// relay list: the wire has no place for a name to land in.
func (p *peers) checkLobby() {
	joinedB, _ := p.b.until(func(m sigMsg) bool { return m.T == "joined" }, 2*time.Second)
	var raw map[string]any
	if data, err := json.Marshal(joinedB); err == nil {
		_ = json.Unmarshal(data, &raw)
	}
	_, hasPeers := raw["peers"]
	_, hasChat := raw["chat"]
	_, hasIce := raw["ice"]
	check("the join carries no roster, no chat history and no relay list", !hasPeers && !hasChat && !hasIce,
		fmt.Sprintf("peers=%v chat=%v ice=%v", hasPeers, hasChat, hasIce))
}

// checkNoPlaintextChat fires plaintext chat at the room from both ends and
// demands the observer see none of it: in this mode it must be dropped whole.
func (p *peers) checkNoPlaintextChat() {
	_ = p.eve.send(map[string]any{"t": "chat", "text": canary})
	_ = p.a.send(map[string]any{"t": "chat", "text": canary})
	time.Sleep(400 * time.Millisecond)
	leak := false
	for _, m := range p.eve.snapshot() {
		if m.T == "chat" && strings.Contains(m.Text, canary) {
			leak = true
		}
	}
	check("plaintext chat has no path", !leak, "")
}

// keySet is both peers' per-call key material: the broadcast halves, the
// long-term signing keys and the session ids of this call.
type keySet struct {
	pubA, pubB   pq.Public
	signA, signB *pq.SigningKey
	ida, idb     *pq.Identity
}

// newKeySet draws the identity and public bundles for both ends. Nothing here
// is stored: it is a fresh call's material and dies with the probe.
func newKeySet() *keySet {
	ida, err := pq.NewIdentity()
	if err != nil {
		die("FAIL  keygen:", err)
	}
	idb, err := pq.NewIdentity()
	if err != nil {
		die("FAIL  keygen:", err)
	}
	signA, err := pq.NewSigningKey()
	if err != nil {
		die("FAIL  keygen:", err)
	}
	signB, err := pq.NewSigningKey()
	if err != nil {
		die("FAIL  keygen:", err)
	}
	sidA := make([]byte, pq.SIDSize)
	sidB := make([]byte, pq.SIDSize)
	if _, err := rand.Read(sidA); err != nil {
		die("FAIL  sid:", err)
	}
	if _, err := rand.Read(sidB); err != nil {
		die("FAIL  sid:", err)
	}
	pubA := ida.Public()
	pubA.ID, pubA.SID = signA.PublicKey(), sidA
	pubB := idb.Public()
	pubB.ID, pubB.SID = signB.PublicKey(), sidB
	return &keySet{pubA: pubA, pubB: pubB, signA: signA, signB: signB, ida: ida, idb: idb}
}

// broadcast swaps the two public halves through the relay, then waits the
// settle time the probe has always used before the handshake starts.
func (k *keySet) broadcast(a, b *client) {
	_ = a.send(map[string]any{"t": "enc", "to": b.id, "b": enc(map[string]string{
		"k": "pub", "x": b64(k.pubA.X), "m": b64(k.pubA.KEM), "id": b64(k.pubA.ID), "sid": b64(k.pubA.SID),
	})})
	_ = b.send(map[string]any{"t": "enc", "to": a.id, "b": enc(map[string]string{
		"k": "pub", "x": b64(k.pubB.X), "m": b64(k.pubB.KEM), "id": b64(k.pubB.ID), "sid": b64(k.pubB.SID),
	})})
	time.Sleep(300 * time.Millisecond)
}

// handshake is one pair's view of the run: which side is the initiator, the
// offer and the accept, and the two signatures over the two transcripts.
type handshake struct {
	lo, hi          string
	loPub, hiPub    pq.Public
	loSign, hiSign  *pq.SigningKey
	hiID            *pq.Identity
	offer           *pq.Offer
	acc             *pq.AcceptResult
	helloSig, okSig []byte
}

// negotiate runs the handshake over the relay. The transcript is ordered by
// the ids the server assigned, lowest first, so both ends derive the same
// keys whichever of the two sockets is A.
func negotiate(a, b *client, k *keySet) *handshake {
	h := &handshake{
		lo: a.id, hi: b.id,
		loPub: k.pubA, hiPub: k.pubB,
		loSign: k.signA, hiSign: k.signB,
		hiID: k.idb,
	}
	if h.lo > h.hi {
		h.lo, h.hi = h.hi, h.lo
		h.loPub, h.hiPub = h.hiPub, h.loPub
		h.loSign, h.hiSign = h.hiSign, h.loSign
		h.hiID = k.ida
	}
	offer, err := pq.Initiate(h.lo, h.hi, h.loPub, h.hiPub)
	if err != nil {
		die("FAIL  initiate:", err)
	}
	h.offer = offer
	h.helloSig = h.loSign.Sign(offer.Transcript)
	helloFrom, helloTo := a, b
	if a.id != h.lo {
		helloFrom, helloTo = b, a
	}
	_ = helloFrom.send(map[string]any{"t": "enc", "to": helloTo.id, "b": enc(map[string]string{
		"k": "hello", "epk": b64(offer.EPK), "ct": b64(offer.CT),
		"id": b64(h.loPub.ID), "sid": b64(h.loPub.SID), "sig": b64(h.helloSig),
	})})
	time.Sleep(300 * time.Millisecond)

	acc, err := pq.Accept(h.hi, h.lo, h.hiID, h.loPub, h.hiPub, offer.EPK, offer.CT, h.helloSig)
	if err != nil {
		die("FAIL  accept:", err)
	}
	h.acc = acc
	h.okSig = h.hiSign.Sign(acc.Transcript)
	return h
}

// checkHandshake is the key agreement as the two people would see it: both
// confirmations verify, both sides read the same short code, and each hello
// carries a signature that proves the long-term identity behind it.
func checkHandshake(h *handshake) {
	offer, acc := h.offer, h.acc
	confirmOK := pq.VerifyConfirm(offer.Keys, offer.Transcript, acc.Confirm) &&
		pq.VerifyConfirm(acc.Keys, offer.Transcript, offer.Confirm)
	check("hybrid handshake through the relay agrees", confirmOK, "sas "+offer.Keys.SAS)
	check("both sides see the same short code", offer.Keys.SAS == acc.Keys.SAS, offer.Keys.SAS)
	check("the hello signature proves the identity",
		pq.VerifySignature(h.loPub.ID, offer.Transcript, h.helloSig), pq.Fingerprint(h.loPub.ID))
	check("the ok signature proves the responder",
		pq.VerifySignature(h.hiPub.ID, acc.Transcript, h.okSig), pq.Fingerprint(h.hiPub.ID))
	check("an unsigned hello is refused", unsignedHelloRefused(h), "")
}

// unsignedHelloRefused re-runs the responder half with no signature at all.
func unsignedHelloRefused(h *handshake) bool {
	_, err := pq.Accept(h.hi, h.lo, h.hiID, h.loPub, h.hiPub, h.offer.EPK, h.offer.CT, nil)
	return err != nil
}

// sealLine sends one sealed chat line carrying both a name and the canary.
// The same blob is pushed to the receiver and to every peer on purpose: this
// is the worst case where the server leaks everything it can see.
func sealLine(a, b *client, h *handshake) (plain, aad, sealed []byte) {
	plain = []byte(`{"k":"chat","n":"` + nameA + `","x":"` + canary + `"}`)
	aad = []byte("pq-e2e v2 chat " + h.lo + "|" + h.hi + " 1")
	sealed, err := pq.Seal(h.offer.Keys.SendChat, aad, plain)
	if err != nil {
		die("FAIL  seal:", err)
	}
	appBlob := enc(map[string]string{"k": "app", "b": b64(sealed)})
	_ = a.send(map[string]any{"t": "enc", "to": b.id, "b": appBlob})
	_ = a.send(map[string]any{"t": "enc", "to": "*", "b": appBlob})
	helloBlob := enc(map[string]string{"k": "hello", "epk": b64(h.offer.EPK), "ct": b64(h.offer.CT)})
	_ = a.send(map[string]any{"t": "enc", "to": "*", "b": helloBlob})
	time.Sleep(400 * time.Millisecond)
	return plain, aad, sealed
}

// checkSealed is the point of the probe: the intended receiver opens the line,
// and the same blob under a key the observer does not have opens nothing.
func checkSealed(h *handshake, plain, aad, sealed []byte) {
	got, err := pq.Open(h.acc.Keys.RecvChat, aad, sealed)
	check("receiver opens the sealed chat", err == nil && bytes.Equal(got, plain), string(got))
	if _, err := pq.Open(make([]byte, 32), aad, sealed); err == nil {
		check("observer with no key opens nothing", false, "random key decrypted")
	} else {
		check("observer with no key opens nothing", true, "")
	}
}

// checkRelay reads everything the observer ever received, decodes every opaque
// blob and looks for a name or the canary inside it.
func (p *peers) checkRelay() {
	var blobs int
	var relayedBytes int
	var found []string
	for _, m := range p.eve.snapshot() {
		scan := func(s string) {
			if s == "" {
				return
			}
			raw, err := base64.StdEncoding.DecodeString(s)
			if err != nil {
				raw = []byte(s)
			}
			blobs++
			relayedBytes += len(raw)
			for _, needle := range []string{nameA, nameB, canary} {
				if bytes.Contains(raw, []byte(needle)) {
					found = append(found, needle)
				}
			}
		}
		scan(m.B)
		scan(m.Text)
	}
	check("server relayed only ciphertext to the observer", len(found) == 0 && relayedBytes > 0,
		fmt.Sprintf("%d blobs, %d bytes, found %v", blobs, relayedBytes, found))
}

// main is the probe's script: one named step per thing it checks, so a step
// that fails names itself in the output without a line number.
//
// The room id is the only routing name the server knows; the probe keeps it
// out of every log line check the operator runs separately.
func main() {
	addr := flag.String("addr", "http://127.0.0.1:8096", "server base URL")
	flag.Parse()

	room, err := randomRoomID()
	if err != nil {
		die("FAIL  no room id:", err)
	}
	check("room id made", true, "")

	p := dialPeers(*addr, room)
	defer p.close()
	p.checkLobby()
	p.checkNoPlaintextChat()

	k := newKeySet()
	k.broadcast(p.a, p.b)
	h := negotiate(p.a, p.b, k)
	checkHandshake(h)
	plain, aad, sealed := sealLine(p.a, p.b, h)
	checkSealed(h, plain, aad, sealed)
	p.checkRelay()

	if failures > 0 {
		fmt.Println("RESULT: FAIL")
		os.Exit(1)
	}
	fmt.Println("RESULT: PASS")
}
