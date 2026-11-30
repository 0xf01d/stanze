# Plan: a tree that works, and stays working

Written after ten cursory sweeps (`sweep{1..10}/report.md`), a verification pass
over all 64 of their rows (`sweep-triage.md`), a full browser run of 33 suites
(`e2e-ownership.md`), and three independent reviews. Every item below carries
its evidence; nothing here rests on an agent's say-so.

## Where the tree is

`main` = `014fb37`. Five branches are unmerged:

| Branch | Tip | Commits | State |
|---|---|---|---|
| `audit/world-door-map` | `630cc14` | 3 | gates green; the user's map-door design |
| `audit/residual-sec` | `161e17e` | 8 | gates green; one untracked test file (see below) |
| `audit/effects-hidden` | `833f3f2` | 10 | code fix + node gate green; browser suite 1 honest red |
| `e2e/wa-features` | `37afc18` | 4 | move + runner + 12 passing suites; 21 failures classified |
| `audit/perf2-sealed-frames` | `eb5f95c` | 3 | regressions unfixed; hold |

Six `stanze` servers are still listening from agent runs. They are part of the
load that has been flaking the browser gates all day and must be killed before
any gate is believed (`ss -ltnp | grep ':8[01][0-9][0-9]'`).

## What the evidence actually says

The sweeps produced 64 rows: **46 true, 16 true-but-wrong-consequence, 1 false,
1 already fixed**. The interesting number is the 16 — those are the rows that
would have caused damage if acted on as written. The triage quotes the code that
disproves each one.

The browser run is the sharper instrument. 12 of 33 suites pass, and the split is
not "the box is broken": every pass is a logic or two-page suite, and every
environmental red waits for a **decoded remote video frame**. What failed on
substance is five suites, and one defect explains four of them.

### The one defect that matters most

**A guest a footstep away is not drawn and not heard.**

- `world`: `a guest beside another is in the conversation ["far"]`
- `pos-rate`: the watcher saw `0` places and `0` moves
- `presence-box`: the second name never appears on the line
- `follow`: intermittent miss of the followed guest
- sweep 3 #1 (verified): the probe showed a guest 192 px away labelled
  `in conference`, never drawn, and after the forget **4005 of 4005** subsequent
  frames dropped.

Mechanism, in three places:
- `roomworld.ts:1518` — `posForget(id)` runs for every peer not in `points`
- `herePoints()` — and `points` excludes other-map guests **by design**
- `positions.ts:259` — `posForget` clears the pair's sequence tables, so the next
  frame fails `posFresh` and the stream restarts from `n=0`

So a part move is not a local map change: it wipes the position stream of
everyone left behind, and coming back means resynchronising from scratch. That is
the "two people in one room, one is invisible" report, in code.

This is the same area `audit/world-door-map` reworks. It should be fixed there,
with the assertion no test has today: **a peer with a matching part is `drawn()`
and heard.**

### The other four REAL defects (browser-proven)

2. **The stage has no track to a listener already in earshot** — `megaphone`:
   `the stage side puts a track on the listener pair ["none"]`; bob's presence
   line says `hearing: alice [podium]` with inbound packets flat at 76 for 6 s.
   `roomworld.ts:1174-1175` calls `setVoiceReach` before `route`; the pair is
   never pulled. No sweep found this.
3. **The guest who made the room is not its admin** — `floor`:
   `the guest that made the room is its admin [false]`, so the admin menu offers
   no floor row and the floor text is written on the `#visitors` head. `gate`'s
   maker *does* get the root, so the two paths disagree.
4. **`resetDevice` writes no revocation when the label does not match** — sweep 7
   #2, verified reachable with **no rename at all**: a fresh page (reconnect or
   reload) has `pinLabel: ''`, `pinHeld(room, '', fp)` finds nothing, zero
   revocation rows are written, and `OLD KEY AFTER RESET READS: known`. The
   alarm never fires, which is the one thing the pin store exists to do.
5. **`budgetKey` reads `p.room` unlocked** — sweep 2 #2; the race detector fires
   at `signaling.go:828` while `hub.leave`/`sweepIdle` write it under `h.mu`.

### Branch-conflicts, not bugs

`door` and `follow`'s parts case fail on `main` because they encode the
`world-door-map` behaviour: `main` parses the office door as `part:"office"`,
the branch parses `room:"office"`. Both were predicted verbatim by
`code-flow.md` #4 before the run. They must not be counted as failures of `main`.

### Test bugs that make suites decoration

Eight suites fail on their own defects, so their features have **no gate**:
`budget` (opens IndexedDB at v4, client is at v6), `identity` (in-suite reload
path), `hand` (asserts an admin that the room does not have), `mobile`
(flags a deliberate `left:-9999` focus-reveal), `maps` (control guest stands
inside the ellipse it tests), `sealed`/`pq-mesh` (a 26-char room-id regex for an
id that is now 29 groups, plus `joinPage` reading the room **before** the click,
so B joins `""`), `pq-file` (same regex; the third guest's frame unproven).

### What has no working gate on this box

Incoming video decode (`browser`, `join-race`, `deafen`), deafen of that
picture, freeze-to-late-joiner, Firefox interop, transcription (`omni`),
and the 3-way sealed mesh. These are **unverified**, not verified-good.

## The plan

Ordered so each phase makes the next one verifiable. No phase starts before the
previous one is green on a quiet box.

### Phase 0 — a baseline anyone can trust

1. Kill every stray server; record `uptime`.
2. Merge `audit/world-door-map` (`630cc14`) — the design decision, gates green.
3. Merge `audit/residual-sec` (`161e17e`) — but first decide the untracked
   `pos-burst-wasm-test.mjs`: commit it **and** add it to `test:list`, or delete
   it. As it stands, `suite-list-test.mjs` fails on it.
4. Merge `e2e/wa-features` (`37afc18`) for the **move, the runner and the 12
   passing suites**. Do not merge any failing suite as coverage; the report's
   verdict table is the record of which is which.
5. Close `effects-hidden` at `833f3f2`: the code fix and the node gate are
   red-on-old/green-on-new; the browser suite has one honest red (joiner's
   decoded frame, media timing) and must be recorded as unproven, not green.
6. One full gate on `main`, empty `uptime`, every server killed. **This is the
   baseline** — nothing has been judged against one since the session started.

### Phase 1 — the invisible neighbour (the worst user-visible defect)

Fix `posForget` to follow **peer membership**, not `points`, so a part move keeps
the sequence tables; and keep `samePlace` as the only draw/route filter. In the
same branch:
- add the missing assertion: a peer on the same map is `drawn()` **and** named
  on the presence line; a peer on another part is neither (this is the test gap
  both triage agents named, still open today);
- add the door/part case that reproduces "walk to the conference and back" and
  asserts the neighbour is drawn within one second of return.

Gate: the new test red on the pre-fix tree, green after; `world`, `pos-rate`,
`presence-box`, `follow` re-run.

### Phase 2 — the other four REAL defects

Small, independent, each with the proof its report already contains:
- megaphone: pull the track after `route`, not before (`roomworld.ts:1174`);
- floor/admin: the maker of a room must hold the admin the `gate` path grants;
- `resetDevice`: revoke the key the label held **or** the reopened old fp;
- `budgetKey`: snapshot the room under `h.mu`.

Each gets the assertion that fails today. No bundling.

### Phase 3 — make the tests mean something

- Fix the eight test bugs above, one commit each, each shown red→green.
- Delete or wire the silent skips the tests sweep found: a `*-test.mjs` that
  exits 0 without a `PASS` must fail the runner; match `skip:` case-insensitively.
- Delete `dead-code.json` (nothing reads it; 7 of 28 lines already wrong) or add
  the checker that makes it real. Do not leave it looking authoritative.
- Delete the two dead scripts (`batch-merge.sh`, `green_commit.sh`) — already
  done on the e2e branch.
- Re-run `e2e-all`; the target is that every remaining red is a **named,
  classified** failure, not a mystery.

### Phase 4 — the systemic discipline (one change, not five)

Every await between deciding and publishing gets a state re-check after it. The
sweeps found the same shape in `adoptCam`/`lookRestart`, `worldEnter`/`loadSheets`,
`movePart`/`partExists` and `disableCam`. Fix it as one rule with a test per
call site, after Phases 1–3, so the tree it lands on is verifiable.

### Phase 5 — debt, only if it blocks

`state.ts` ownership (12 modules write the call flags), `hub.go` admission split,
`main.go` seams, `boot.ts` wiring. These are real and measured in `refactor.md`
and `code-flow.md`, and they stay out until the tree is green and gated. Polishing
a tree we cannot verify is how this session got long.

## What is explicitly not planned

- No new features.
- No rewrite of the sealed protocol.
- `perf2-sealed-frames` stays unmerged until its review regressions are fixed;
  the state frame elimination it proved is not worth the regressions it carries.
- No new report files per round; this document is the brief, amended in place.
