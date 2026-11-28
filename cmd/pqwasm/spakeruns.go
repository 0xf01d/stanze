// The passphrase run table: the exchanges this module has in flight, the cap on
// them and the order they are evicted in, plus the three steps the page drives.
//
// Nothing here is a browser type, so this file builds and is tested for every
// target and the js entry points in main.go are only the JSON shell around it.
// That is deliberate: the review tree's cap was only ever exercised by hand in
// a browser, so nothing noticed when the start-order queue grew under it.
package main

import (
	"encoding/base64"
	"errors"
	"math/big"
	"slices"
	"sync"

	"stanze/internal/spake2"
)

// spakeRuns holds the exchanges in flight, so the scalar of a run stays in this
// module and never reaches the page. The page only sees an id. The map is a
// local resource, but a page that starts an exchange and never finishes it
// would still grow it for as long as the tab lives, so it is capped and the
// oldest run is evicted first. A run that is evicted fails its finish with "no
// such exchange" instead of being kept forever.
//
// The start-order queue the eviction walks is capped of its own. A drop leaves
// its id in the queue and only the front is trimmed, so a page that completes
// exchanges in a loop behind one older live run would grow the queue with
// nothing in it: a few bytes per exchange, held for the life of the tab, with
// no run behind them. Past spakeFifoMax the queue is rebuilt from the runs that
// are still live, which keeps the order they started in.
const (
	spakeRunsMax = 256
	spakeFifoMax = 4 * spakeRunsMax
)

var (
	spakeMu   sync.Mutex
	spakeSeq  int
	spakeRuns = map[int]*spake2.Side{}
	spakeFifo []int
)

// errNotAPoint is a peer message that is not a curve point. It says nothing
// about the passphrase, so it is answered without ending the pair.
var errNotAPoint = errors.New("not a point")

// spakeAdd takes a run into the table under a fresh id and answers that id. Ids
// rise and are never reused, so a page can not name a run of an earlier
// exchange by guessing a number.
func spakeAdd(side *spake2.Side) int {
	spakeMu.Lock()
	spakeSeq++
	id := spakeSeq
	spakeMu.Unlock()
	spakeKeep(id, side)
	return id
}

// spakeKeep adds one run and evicts the oldest while the map is over the cap.
// Entries whose run is gone are dropped from the front on the way.
func spakeKeep(id int, side *spake2.Side) {
	spakeMu.Lock()
	defer spakeMu.Unlock()
	spakeRuns[id] = side
	spakeFifo = append(spakeFifo, id)
	for len(spakeFifo) > 0 {
		if _, live := spakeRuns[spakeFifo[0]]; live {
			if len(spakeRuns) <= spakeRunsMax {
				break
			}
			delete(spakeRuns, spakeFifo[0])
		}
		spakeFifo = spakeFifo[1:]
	}
	if len(spakeFifo) > spakeFifoMax {
		spakeRebuild()
	}
}

// spakeRebuild rewrites the queue as the ids that are still live, oldest first.
// Ids are handed out in rising order and never reused, so sorting them is the
// order the runs started in. The caller holds the lock.
func spakeRebuild() {
	live := make([]int, 0, len(spakeRuns))
	for id := range spakeRuns {
		live = append(live, id)
	}
	slices.Sort(live)
	spakeFifo = live
}

// spakeLookup returns one run by id. The caller uses it outside the lock; the
// side refuses a second Finish or Verify on its own.
func spakeLookup(id int) (*spake2.Side, error) {
	spakeMu.Lock()
	defer spakeMu.Unlock()
	side, ok := spakeRuns[id]
	if !ok {
		return nil, errors.New("spake2: no such exchange")
	}
	return side, nil
}

// spakeDrop gives one run's slot back. It is called on every way out of the
// exchange that leaves nothing to check, so a run that is over never holds its
// scalar in the tab.
func spakeDrop(id int) {
	spakeMu.Lock()
	delete(spakeRuns, id)
	// The fifo entry stays: it names a run that is gone, and the next eviction
	// skips it, so the queue is trimmed from the front only. spakeKeep rebuilds
	// it from the live runs once the dead ids outnumber them.
	spakeMu.Unlock()
}

// spakeScalar reads the passphrase scalar the page hands over.
func spakeScalar(s string) (*big.Int, error) {
	raw, err := base64.StdEncoding.DecodeString(s)
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 || len(raw) > 32 {
		return nil, errors.New("spake2: bad scalar")
	}
	return new(big.Int).SetBytes(raw), nil
}

// spakeBegin starts one exchange and answers its id and the point to send.
func spakeBegin(w, role, a, b string) (int, string, error) {
	scalar, err := spakeScalar(w)
	if err != nil {
		return 0, "", err
	}
	idA, err := base64.StdEncoding.DecodeString(a)
	if err != nil {
		return 0, "", err
	}
	idB, err := base64.StdEncoding.DecodeString(b)
	if err != nil {
		return 0, "", err
	}
	side_ := spake2.A
	if role == "B" {
		side_ = spake2.B
	}
	side, err := spake2.Start(side_, scalar, idA, idB)
	if err != nil {
		return 0, "", err
	}
	id := spakeAdd(side)
	return id, base64.StdEncoding.EncodeToString(side.Message()), nil
}

// spakeFinishRun takes the peer's point and answers this side's key and
// confirmation. A message that does not decode, or is not a point, drops the
// run: it can never finish, and keeping it would only hold its slot. A message
// that is a point keeps it, because the peer's tag is still checked against
// this run.
func spakeFinishRun(id int, msg string) (ke, conf string, err error) {
	side, err := spakeLookup(id)
	if err != nil {
		return "", "", err
	}
	point, derr := base64.StdEncoding.DecodeString(msg)
	if derr != nil {
		spakeDrop(id)
		return "", "", derr
	}
	k, c, ferr := side.Finish(point)
	if ferr != nil {
		spakeDrop(id)
		return "", "", errNotAPoint
	}
	return base64.StdEncoding.EncodeToString(k), base64.StdEncoding.EncodeToString(c), nil
}

// spakeVerifyRun checks the peer's confirmation and drops the run, so one
// exchange can not be replayed against the module.
func spakeVerifyRun(id int, tag string) (bool, error) {
	side, err := spakeLookup(id)
	if err != nil {
		return false, err
	}
	raw, derr := base64.StdEncoding.DecodeString(tag)
	if derr != nil {
		return false, derr
	}
	ok := side.Verify(raw)
	spakeDrop(id)
	return ok, nil
}
