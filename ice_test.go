package main

import (
	"testing"
	"time"
)

// The relay quota is the only thing that stops one credential from parking the
// whole UDP port range in the embedded TURN relay, so its accounting has to be
// exact in both directions. These tests pin the three behaviours the review
// asked for: the count moves when an allocation opens and closes and never when
// a request is made or refused, a credential whose last allocation closed is
// forgotten at once, and what bounds the map is idle time rather than a size at
// which the whole map was wiped and every credential got a fresh allowance.

// open books n allocations for key the way the TURN lifecycle would, through
// the created callback.
func open(q *allocQuota, key string, n int) {
	for i := 0; i < n; i++ {
		q.created(key)
	}
}

// A request spends nothing. The quota is consulted before an allocation exists,
// so a request refused further down the TURN code (a stale credential, a port
// out of range, a full relay range) must leave the count exactly where it was,
// or a client locks itself out by retrying.
func TestQuotaRequestSpendsNothing(t *testing.T) {
	q := newAllocQuota(2, time.Minute)

	for i := 0; i < 100; i++ {
		if !q.allow("cred") {
			t.Fatalf("ask %d on a credential holding no allocations was refused", i)
		}
	}
	if got := q.live("cred"); got != 0 {
		t.Fatalf("asks that were never granted moved the count: live = %d, want 0", got)
	}
	if got := len(q.seen); got != 0 {
		t.Fatalf("asks that were never granted left %d entries in the map, want 0", got)
	}

	// The same holds at the ceiling: a refused request is refused for free, so
	// the count is still the ceiling and one close still frees exactly one
	// slot.
	open(q, "cred", 2)
	for i := 0; i < 100; i++ {
		if q.allow("cred") {
			t.Fatal("an allocation past the ceiling of two was allowed")
		}
	}
	if got := q.live("cred"); got != 2 {
		t.Fatalf("refused asks moved the count: live = %d, want 2", got)
	}
	q.deleted("cred")
	if !q.allow("cred") {
		t.Fatal("one close did not free a slot for a credential at its ceiling")
	}
}

// The count follows the allocation lifecycle. It is the events that move it,
// not the handler that answers, so after two opens the credential is at its
// ceiling and after one close it is one below it.
func TestQuotaCountsOnAllocationLifecycle(t *testing.T) {
	q := newAllocQuota(2, time.Minute)

	open(q, "cred", 1)
	if got := q.live("cred"); got != 1 {
		t.Fatalf("live after one open = %d, want 1", got)
	}
	if !q.allow("cred") {
		t.Fatal("the second allocation under a ceiling of two was refused")
	}
	open(q, "cred", 1)
	if got := q.live("cred"); got != 2 {
		t.Fatalf("live after two opens = %d, want 2", got)
	}
	if q.allow("cred") {
		t.Fatal("a third allocation under a ceiling of two was allowed")
	}

	// Another credential has its own count, so one guest at its ceiling does
	// not refuse anybody else.
	if !q.allow("other") {
		t.Fatal("one credential's ceiling refused another")
	}

	q.deleted("cred")
	if got := q.live("cred"); got != 1 {
		t.Fatalf("live after one close = %d, want 1", got)
	}
	if !q.allow("cred") {
		t.Fatal("a credential below its ceiling was still refused")
	}
}

// The entry goes when the last allocation closes. A credential that reconnects
// asks with a fresh username anyway, but a delete that never removed the entry
// would turn every finished relay into a permanent count: the map would only
// grow, and a client that opened and closed its pairs in one session would be
// at its ceiling for good.
func TestQuotaForgetsTheEntryWhenTheLastAllocationCloses(t *testing.T) {
	q := newAllocQuota(1, time.Minute)
	open(q, "cred", 1)
	if q.allow("cred") {
		t.Fatal("a second allocation under a ceiling of one was allowed")
	}

	q.deleted("cred")
	if got := q.live("cred"); got != 0 {
		t.Fatalf("live after the close = %d, want 0", got)
	}
	if _, ok := q.seen["cred"]; ok {
		t.Fatal("the entry outlived the last allocation it counted")
	}
	if !q.allow("cred") {
		t.Fatal("a credential whose last allocation closed was still at its ceiling")
	}

	// A delete with nothing behind it is a caller's bug: it must not take a
	// count below zero and must not make an entry that a request would then
	// have to climb out of.
	q.deleted("cred")
	q.deleted("never-opened")
	if got := q.live("cred"); got != 0 {
		t.Fatalf("an unmatched close moved the count: live = %d, want 0", got)
	}
	if _, ok := q.seen["never-opened"]; ok {
		t.Fatal("a close made an entry for a credential that never opened one")
	}
	if !q.allow("never-opened") {
		t.Fatal("a credential with no entry was refused")
	}
}

// Filling the map is not a reset. The tree used to wipe the whole map once it
// passed ten thousand entries, which handed every credential a fresh allowance
// at the same instant: a credential at its ceiling only had to wait for
// strangers to fill the map, then ask again. The map is filled here with real
// allocations, which is what a busy relay holds, and a credential at its
// ceiling is still at it afterwards: only idle time may forget an entry, never
// the size of the map.
func TestQuotaFillDoesNotResetTheAllowance(t *testing.T) {
	q := newAllocQuota(2, time.Hour)
	open(q, "at-cap", 2)

	for i := 0; i < 10001; i++ {
		open(q, "guest-"+string(rune('a'+i%26))+string(rune('a'+(i/26)%26))+string(rune('a'+i/676)), 1)
	}
	if got := len(q.seen); got < 10001 {
		t.Fatalf("the map holds %d entries, too few to reach the old size limit", got)
	}
	if q.allow("at-cap") {
		t.Fatal("a credential at its ceiling got a fresh allowance when the map filled")
	}
	if got := q.live("at-cap"); got != 2 {
		t.Fatalf("the count of a credential at its ceiling changed: live = %d, want 2", got)
	}
	// An empty entry is not enough either: asking is free and forgets nothing,
	// so a flood of them cannot move a live count.
	for i := 0; i < 12000; i++ {
		q.allow("minted-" + string(rune('a'+i%26)) + string(rune('a'+(i/26)%26)))
	}
	if q.allow("at-cap") {
		t.Fatal("a flood of requests gave a credential at its ceiling a fresh allowance")
	}
	if got := q.live("at-cap"); got != 2 {
		t.Fatalf("a flood of requests changed a live count: live = %d, want 2", got)
	}
}

// What bounds the map is idle time. An empty entry left behind by a relay whose
// close never arrived is dropped once it has been idle, and only then: an entry
// that still holds allocations is never dropped however old it is, because
// forgetting it would hand that credential back its whole allowance while its
// relays are still running.
func TestQuotaSweepDropsOnlyIdleEmptyEntries(t *testing.T) {
	const idle = time.Minute
	q := newAllocQuota(2, idle)

	// An entry the lifecycle left behind: nothing holds it, and it has not
	// moved for long enough to be worth dropping.
	q.seen["abandoned"] = &allocEntry{last: time.Now().Add(-3 * idle)}
	// And one that is holding allocations and has not moved either.
	open(q, "busy", 2)
	q.seen["busy"].last = time.Now().Add(-3 * idle)

	// The sweep is only worth running once the map has some entries in it, so
	// the map is brought past that point the way a busy relay would: strangers
	// that opened and closed.
	for i := 0; i < 300; i++ {
		key := "gone-" + string(rune('a'+i%26)) + string(rune('a'+i/26))
		q.seen[key] = &allocEntry{last: time.Now().Add(-3 * idle)}
	}
	q.swept = time.Now().Add(-2 * idle)
	q.sweepLocked(time.Now())

	if _, ok := q.seen["abandoned"]; ok {
		t.Fatal("the sweep kept an empty entry that had been idle")
	}
	if _, ok := q.seen["busy"]; !ok {
		t.Fatal("the sweep dropped an entry that still holds allocations")
	}
	if got := q.live("busy"); got != 2 {
		t.Fatalf("the sweep changed a live count: live = %d, want 2", got)
	}
	if q.allow("busy") {
		t.Fatal("a credential at its ceiling was allowed another allocation after the sweep")
	}
	for key := range q.seen {
		if key != "busy" {
			t.Fatalf("the sweep left %q, which holds nothing", key)
		}
	}

	// A second sweep inside the idle window does nothing, so the walk never
	// lands twice on one request.
	before := len(q.seen)
	q.sweepLocked(time.Now())
	if got := len(q.seen); got != before {
		t.Fatalf("a second sweep inside the window changed the map: %d then %d", before, got)
	}
}

// An entry inside the idle window is kept even at zero: a client that closes a
// relay and opens the next one at once is still inside its own session, and the
// sweep is not a reason to forget it.
func TestQuotaSweepKeepsWhatIsFresh(t *testing.T) {
	const idle = time.Minute
	q := newAllocQuota(2, idle)
	q.seen["fresh"] = &allocEntry{last: time.Now().Add(-time.Second)}
	for i := 0; i < 300; i++ {
		key := "gone-" + string(rune('a'+i%26)) + string(rune('a'+i/26))
		q.seen[key] = &allocEntry{last: time.Now().Add(-3 * idle)}
	}
	q.swept = time.Now().Add(-2 * idle)
	q.sweepLocked(time.Now())

	if _, ok := q.seen["fresh"]; !ok {
		t.Fatal("the sweep dropped an entry that had just moved")
	}
}

// The ceiling of a running relay is one below the room cap: a guest holds at
// most one relay per pair it can have, and the config refuses a room of fewer
// than two, so the count never falls to zero.
func TestRelayGrantsCeilingFollowsTheRoomCap(t *testing.T) {
	for _, tc := range []struct {
		maxPeers int
		want     int
	}{
		{0, 1},
		{1, 1},
		{2, 1},
		{8, 7},
		{32, 31},
	} {
		if got := newRelayGrants(tc.maxPeers).max; got != tc.want {
			t.Fatalf("maxPeers %d gives a ceiling of %d, want %d", tc.maxPeers, got, tc.want)
		}
	}
}
