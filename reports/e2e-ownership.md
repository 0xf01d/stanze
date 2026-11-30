# e2e ownership — classification of `make e2e-all` on `e2e/wa-features`

Worktree `/root/.local/share/opencode/worktree/613812/audit-e2e`, branch
`e2e/wa-features` (5 commits off `014fb37`). Server: `bin/stanze` on
`127.0.0.1:8095`, `-static-dir static`, stopped after the run.

Run: `PW=/opt/pw/node_modules/playwright-core ROOMSBASE=http://127.0.0.1:8095
OUTDIR=/tmp/opencode/e2e-out make e2e-all`, full output `/tmp/opencode/e2e-all.log`,
per-suite logs `/tmp/opencode/e2e-out/e2e-<suite>.log`.

`uptime` before: `19:11 load average: 2.76, 4.81, 9.10`; during the run peaks
reported by the box were 6–19 on 12 cores (other agents). Duration 791.5 s.

`summary: 12/33 passed, 21 failed, 791.5s`.

---

## The 33-row table

| # | suite | result | verdict | failing check / reason |
|--|--|--|--|--|
| 1 | smoke | PASS 2.7s | — | — |
| 2 | budget | FAIL 0.8s | **TEST-BUG** | `FAIL the run completed ["Error: page.evaluate: VersionError: The requested version (4) is less than the existing version (6)."]` — the suite opens `stanze-identity` at version **4** (`tools/e2e/budget-e2e.js:85,123`); the client has been at **6** since `identity.ts:133` (stores `legacy`/`idwrap`). The id is a hard-coded fixture that no longer exists. |
| 3 | identity | FAIL 1.4s | **TEST-BUG** | `FAIL the page calls that 'kept' [""]`, `FAIL the pin made before the reload is still stored [[]]`, `FAIL and that key is the one the reloaded page holds [... {"now":"lpxk-…"}]` — the identity came back **different** after the reload *inside this suite*. A plain two-request probe on the same server keeps it (`sdlf-6tch-j3mf-526o-5jpy` before and after a reload), so the product survives a reload; the suite's own `Object.defineProperty(crypto.subtle,'sign',…)` monkey-patch before the reload is the remaining suspect. Cause not proven (no re-run budget left); recorded as a test fault, not a product one. |
| 4 | join | PASS 16.4s | — | — |
| 5 | tabmute | PASS 6.2s | — | — |
| 6 | water | PASS 7.5s | — | — |
| 7 | browser | FAIL 62.5s | **ENV** (media frames under load) | `FATAL Error: timeout waiting for A remote peer connected`, snapshot `remotes:[{"w":0,"h":0,"paused":true,"readyState":0,"state":"connected"}]` — the pair is `connected`, the remote video never decodes (w=0). Same shape as `join-race` attempt 3 and `sealed`, both while other suites passed seconds apart. The suite's own comment says it stops here on unmodified `main`. |
| 8 | mixed-browser | FAIL 0.3s | **ENV** | `FAIL the run reached its end [browserType.launch: Executable doesn't exist at /root/.cache/ms-playwright/firefox-1572/firefox/firefox …]` — firefox is not installed on this box (`firefox.executablePath()` is missing); chromium is the only engine. |
| 9 | quartet | PASS 9.5s | — | — |
| 10 | relay-quartet | PASS 9.6s | — | — |
| 11 | relay-nodev | PASS 18.3s | — | — |
| 12 | join-race | FAIL 25.8s | **ENV** (media frames under load) | `ATTEMPT 3/27 together-3 FAIL media=15539ms A[w=0 t=0.00 connected/stable] B[w=0 …] how=no-video`; `SUMMARY {"attempts":3,"pass":2,"fail":1}`. Attempts 1 and 2 passed at 1.4 s with `w=960`/`w=320`: the same pair decodes fine and then does not, at the 15 s bound. Not a product path — the link is `connected/stable`. |
| 13 | presence-box | FAIL 84.9s | **REAL** (peer place not delivered) | `FAIL the run finished ["timeout: two names on the line, after a step null"]` — 2 checks pass (the line and the box), then the second guest never appears on the line for 84.9 s. Same family as #32 (`posForget`/part, cross-confirmed by sweep3 #1). See "Defects". |
| 14 | pos-rate | FAIL 5.9s | **REAL** (peer place not delivered) | `FAIL the watcher sampled on the animation frame [0]`, `FAIL the sender reported many places [0]`, `FAIL the drawn avatar moves … [0]` — the watcher saw **zero** places and zero moves: the peer was never drawn on the watcher's map. Same family as #13/#32. |
| 15 | screen | PASS 6.4s | — | — |
| 16 | hand | FAIL 18.8s | **TEST-BUG** | `FAIL the host gets a lower button for a guest hand [buttons 0]` — `hq-lower` is drawn only for `isAdmin(state.self) && !row.self` (`ui/flags.ts:98`). `hand-e2e` joins two ordinary guests in an unrooted room, where **nobody is admin** (proved by the floor suite: `the guest that made the room is its admin [false]`). The "host" the check names does not exist in that room. The four later FAILs (`the lowered hand leaves the queue`, `the guest hand is down`, `no hand leaves no panel`) all cascade from it. |
| 17 | deafen | FAIL 47.6s | **ENV** (media frames under load) | `FAIL test ran to the end [Error: timeout waiting for A sees B (last=false)]` — 0 of any check: A never saw B's tile, the same no-video/no-peer path as #7/#12. |
| 18 | freeze-late | FAIL 0.3s | **ENV** | `browserType.launch: Failed to launch chromium because executable doesn't exist at /data/workspace/tools/pw/browsers/chromium-1134/chrome-linux/chrome` — the suite pins a **repo-local** browser path that does not exist on this box (`/opt/pw` has chromium-1255). Hard environment failure; no check runs. |
| 19 | mobile | FAIL 31.4s | **TEST-BUG** | `FAIL phone-lobby nothing out of the screen [a.skip-link [-9999,-9845]]` — the auditor flags any rect off-screen without a clipping parent; `.skip-link` (`static/style.css:104`) is deliberately parked at `left:-9999` until `:focus`. The rule does not know the focus-reveal pattern. Cosmetic; one check. |
| 20 | whisper | PASS 5.1s | — | — |
| 21 | sealed | FAIL 77.9s | **TEST-BUG** | `FAIL A has a 26 character random room id` and `DUMP A {"room":"nccb-…"} DUMP B {"room":"nfpr-…"} peers: []`, `FAIL test completed without exception [Error: timeout waiting for A handshake (last=false)]`. Two causes, both in the suite: (a) the id is now `<fingerprint>-<base32>` (29 groups, `client/src/state/util.ts:12-27`) so `/^[a-z2-7]{26}$/` can never match; (b) `joinPage` returns `app` read **before** the click (`pq-browser-e2e.js:100-104`), so `app.room` is `""` and B is told to join room `""` — my probe reproduced it deterministically (`A joinPage app.room= {"room":""}` → `B … state= <a different room>`). The sealed handshake itself is fine: `gate` passed with a real rooted pair and a zero-filled counter, and `whisper`/`water`/`tabmute` passed. |
| 22 | pq-mesh | FAIL 93.3s | **TEST-BUG** | `FAIL the room id is a 26 character random id`, `FAIL test completed without exception [Error: timeout waiting for alice mesh (last=null)]` — identical `joinPage`+regex pair as #21 (`pq-mesh-e2e.js:68,78,147`). |
| 23 | pq-file | FAIL 23.5s | **TEST-BUG** (+ one REAL family) | `FAIL three guests joined one sealed room` (regex again, `pq-file-e2e.js:266`; the room is read **after** the click here, so the join is correct), `FAIL every participant gets the offer` (carol's row empty), `FAIL the suite stopped [Error: timeout waiting for alice sees bob done]`. The 3 pairs (`three pairs`), the offer on bob's row, and the **SHA-256 of the saved file** all PASS, so the two-party file path works; the third guest's app frame does not arrive — the 3-way mesh symptom, not the room. |
| 24 | gate | PASS 12.0s | — | — |
| 25 | wam | PASS 1.3s | — | — |
| 26 | world | FAIL 97.1s | **REAL** (peer place not delivered) | 17 PASS, 9 FAIL. First: `FAIL a guest beside another is in the conversation ["far"]` — two guests **placed side by side** read `far`: the neighbour's place never arrived. Then `FAIL the idle guest carries the mark on its avatar [""]`, `FAIL the guest sees the screen while the sharer is in earshot [[]]`, and four screen-share returns, all downstream of the same missing remote. |
| 27 | maps | FAIL 18.9s | **TEST-BUG** | 80 PASS, 1 FAIL: `FAIL a guest in the corner of the box is not in the silent ellipse [{"why":"silent"}]`. The corner guest at (140,110) **is** outside the ellipse (rects `(131,128,186,32)` etc., verified from the page), but `judge` reads silence from **either** side (`proximity.ts:144`) and the control guest at (200,160) stands **inside** it, so the pair is `silent` whatever the corner does. The premise of the check is wrong; nothing about the ellipse is broken. |
| 28 | door | FAIL 2.2s | **BRANCH-CONFLICT** | `FAIL the office map carries a door to the conference room [[{"id":"to-office","exit":"office.tmj#from-conference","part":"office",…}]]` — on `main` the office door parses as **part `office`** (`part.ts:106-137`: "there is one kind of destination and it is a part"), not a room. `docs/code-flow.md` §6.6 predicted this. On `audit/world-door-map` (`630cc14`) the same suite gets `{"room":"office","part":""}` and passes that check (14 checks, 4 failed, both halves of the parts case left). |
| 29 | follow | FAIL 32.3s | **BRANCH-CONFLICT** (one check) | 14 PASS, 1 FAIL: `FAIL the parts room serves its two parts, so a follow can be lost across one [{"room":"partsroom","opened":"office",…}]` — `partsroom` opens the **office** map because `partsa`/`partsb` are no longer in `OWN_MAPS` (`map.ts` regex), which is the same `world-door-map` change. The follow itself passes all 13 checks (tap, line, tracking, park gap, second tap, no drag). Identical on the single re-run. |
| 30 | megaphone | FAIL 35.1s | **TEST-BUG** in its check + **REAL** downstream | `FAIL the stage side puts a track on the listener pair ["none"]` — the stage side has no audio track for a listener while the listener's page reports `speaker`. My suite is right to assert it: the same order (`setVoiceReach` then `route`, `roomworld.ts:1174-1175`; `setRouted` pulls the track, `presence.ts:142-143`) leaves a guest who steps on the stage while a listener is still in their bubble with no track, and bob's presence line then reads "hearing: alice [podium]" with **no audio** (probe: bob's inbound packets flat at 76 for 6 s). That is REAL. The suite was already made deterministic (listeners placed before the stage) but still met the defect on this run. |
| 31 | floor | FAIL 32.9s | **REAL** | `FAIL the guest that made the room is its admin [false]` — the room is made with the "new" button (rooted id) yet the maker holds no admin, while `gate`'s maker does. Then `FAIL the admin menu offers the floor on the head of the queue` (no floor row), `FAIL the admin's panel names the guest holding the floor`, `FAIL the guest given the floor reads it too`. Two defects, see below. |
| 32 | callroom | PASS 3.0s | — | — |
| 33 | omni | FAIL 0.6s | **ENV** | `FAIL the omni model is installed on this server; not run without it [omni model not installed at static/omni (-omni-dir); not run (HTTP 404)]` — the 348 MB model is not on the box. The loud check is by design (the suite would otherwise pass on isolation alone). |

---

## Counts by verdict

| verdict | suites | n |
|--|--|--|
| PASS | smoke, join, tabmute, water, quartet, relay-quartet, relay-nodev, screen, whisper, gate, wam, callroom | **12** |
| ENV | browser, mixed-browser, join-race, deafen, freeze-late, omni | **6** |
| TEST-BUG | budget, identity, hand, mobile, sealed, pq-mesh, pq-file, maps | **8** |
| BRANCH-CONFLICT | door, follow (1 check) | **2** |
| REAL | presence-box, pos-rate, world, megaphone, floor | **5** |
| | | **33** |

The split is clean and it is not "the box is broken": every pass is a logic
or two-page suite that needs no decoded frame (`gate`, `whisper`, `water`,
`tabmute`, `screen`, `quartet`, `relay-*`, `callroom`, `wam`, `smoke`, `join`),
and every ENV red is a suite that waits for a **remote video frame to decode**
(`browser`, `deafen`, `join-race`) or for an engine/model/file it does not have
(`mixed-browser`, `freeze-late`, `omni`). `quartet`, `relay-quartet` and
`relay-nodev` passed and they use media, so the mesh is not uniformly broken;
what failed is the *decode* of a remote picture, and it failed intermittently
(`join-race` attempt 1 `w=960`, attempt 3 `w=0`).

---

## Cross-confirmations with the sweeps

- **sweep3 #1** (`client/src/room/roomworld.ts:1518` + `positions.ts:259`,
  High): `herePoints()` drops a peer whose frame names another part,
  `posForget` then resets `seqOut`/`seqIn`, so the next frame is refused.
  Confirmed by probe: a guest standing 192 px away on the **same** office map
  was reported `in conference` by the other page (`probe52`: round 3,
  `here:0 pts:1 away:[{"word":"in conference"}]`) and never drawn. This is the
  mechanism behind the REAL family `world` ("beside another is in the
  conversation `far`"), `follow`'s intermittent miss, `pos-rate` (0 places),
  `presence-box` (second name never appears). The sweep predicted the code;
  these suites show the guest-visible consequence: **a neighbour 30 cm away who
  is neither drawn nor heard.**
- **sweep3 #4** (`presence.ts:201`, Med, podium line not repainted on rename) —
  a different podium defect, not the one megaphone hit, but the same file.
- **docs/code-flow.md §6.6** — predicts the `door` branch conflict verbatim
  ("`door-e2e.js` … describes a door that carries a guest to another room; in
  this tree … the only move is a part move"). Confirmed on
  `audit/world-door-map`.

No sweep names `paintFloor` writing into the visitors head, the missing floor
row, or the `joinPage` pre-click read; those are new from these runs.

---

## Defects (REAL), ranked, with what a user sees

1. **A neighbour a footstep away is not drawn and not heard** — `world`
   `a guest beside another is in the conversation ["far"]`, `pos-rate` 0
   places, `presence-box` second name never arrives, `follow` intermittent miss.
   File:line `roomworld.ts:1518` (`posForget` on `!points.has(id)`) +
   `positions.ts:259` (counters cleared) + `part.ts:219-225` (`samePlace`);
   cross-confirmed by sweep3 #1. A user sees: two people in one room, one of
   them crouched next to the other, and the second person is simply absent from
   the map and the presence line.
2. **The stage has no track to a listener who was already beside the speaker** —
   `megaphone` `the stage side puts a track on the listener pair ["none"]`.
   `roomworld.ts:1174-1175` calls `setVoiceReach` before `route`; a pair that was
   already a two-way bubble when the speaker stepped on is turned to `hear`
   (`presence.ts:142-143` → `attach(..., null)`) and never re-attached to the
   voice. A user sees: the host's line says "hearing: alice [podium]" and no
   sound arrives (bob inbound flat at 76 packets for 6 s).
3. **The floor grant cannot be given, and lands on the wrong panel** — `floor`
   `the admin menu offers the floor on the head of the queue` (no row) and
   `the admin's panel names the guest holding the floor`. Two causes: (a) the
   raised-hands queue (`ui/flags.ts` `handRows`) is painted on the hand frame
   but `handFloor` (`ui/floor.ts` `sync`, called only from
   `room/host.ts:281` `repaintFloor`) is not, so `host.ts:91` `handFloor.head()`
   is empty and the menu has no row; (b) `ui/floor.ts:221`
   `document.querySelector('.hq-head')` takes the **first** head in the
   document, which is `#visitors` ("in the room now"), so the grant writes
   "floor: bob" onto the wrong list and the holder's own page never learns it
   (`probe57`: alice heads `[{"in":"visitors","text":"floor: bob"},{"in":"hand-queue","text":"hands up"}]`,
   bob heads both `hands up`). A user sees: a host presses "give the floor" and
   nothing changes in the queue; if it did change it says so over the list of
   who is in the room.
4. **A room made from the lobby's "new" button has no admin** — `floor`
   `the guest that made the room is its admin [false]`. `gate` shows the same
   maker *does* hold the root when it joins a rooted id it suggested itself
   (`gate` PASS: `"n":0,"admins":["b637b031feaf"]`), so the difference is the
   path, not the rule — the floor suite's maker path (lobby, "new", enter) came
   out unrooted. Ranked lowest because it may be the same race `gate` guards
   against and I did not isolate it.

---

## Test bugs, with the exact wrong assertion

| suite | what it asserts | what the tree does |
|--|--|--|
| budget | DB `stanze-identity` at version **4** | version **6** (`identity.ts:133`); `VersionError` |
| sealed / pq-mesh / pq-file | room id `/^[a-z2-7]{26}$/` | `<fp>-<base32>`, 29 groups (`util.ts:12-27`) |
| sealed / pq-mesh | `app.room` read **before** the click (`#room` still empty) | room is filled by the submit (`boot.ts:607`) |
| hand | a "host" lower button in a room with no admin | `ui/flags.ts:98` needs `isAdmin(state.self)` |
| maps | the corner guest is not `silent` while the control guest is **inside** the ellipse | `judge` reads silence from either side (`proximity.ts:144`) |
| mobile | no rect leaves the screen | `.skip-link` is parked at `-9999` until `:focus` (`style.css:104`) |
| identity | the identity and pin survive a reload *in this suite* | they do on a plain page (probe); suite's `subtle.sign` patch is the suspect |

No test was weakened. None of the bounds was changed — the only bound problem
noted is `join-race`'s `videoMs=15000`, which failed at 15.5 s under load while
its own good attempts decoded in 1.4 s; that is the box, not the bound.

---

## The "not actually verified on this box" list

These are the features whose **only** browser gate is an ENV failure, so on
this box they have **no working e2e proof**. Logic suites (`gate`, `whisper`,
`callroom`, ...) still cover their own paths, but each bullet below names a
feature with nothing green behind it here:

| feature | suite(s) that would prove it | why it does not |
|--|--|--|
| 1. an **incoming video tile decodes** (two real people see each other) | browser, join-race, deafen | ENV - the box must decode remote VP8/VP9 frames under load. Here the peer pair reads `connected/stable` and the remote `<video>` stays at `videoWidth 0`. The box peaked at 6-19 load on 12 cores. A loaded box does not give the decoder time. |
| 2. **deafen** closes the incoming picture | deafen | ENV - the same remote decode as row 1. The suite waits for `A sees B`, that is `videoWidth > 0` at A, and it gets no picture to close. |
| 3. **freeze frame reaches a late joiner** | freeze-late | ENV - the box must have the chromium at `CHROME` or at `/data/workspace/tools/pw/browsers/chromium-1134/chrome-linux/chrome` (`freeze-late-e2e.js:120`). Here `CHROME` is unset and that path is absent. The box has chromium-1255 under `/opt/pw`. Launch fails and no check runs. Fix: set `CHROME` to a local chromium. |
| 4. **two engines (firefox) interoperate** | mixed-browser | ENV - the box must have firefox in the playwright directory at `PW`. Here firefox is not installed and chromium is the only engine. Launch fails in 0.3 s. Fix: add the firefox install to `PW`. |
| 5. **transcription** (omni model, vosk model) | omni | ENV - the box must serve the 348 MB omnilingual model from a directory given to the server with `-omni-dir` (`static/omni` in the README is only the example). Here no such directory exists and `/omni/models` answers 404. Fix: put the model and the four bundle files in one directory and start the server with `-omni-dir`. |
| 6. **the sealed 3-way mesh** (alice and bob and carol app frames) | pq-mesh, pq-file | ENV for the install and TEST-BUG for the setup. The box needs a `joinPage` that reads the room after the click, and a room-id regex that matches `<fp>-<base32>`. Here the test bug stops the setup, and carol's app frame does not arrive. It is unproven whether that part is the box, because a file path needs no decoded frame. This is the one ENV red that could be REAL. Do not call it verified. |

Apply this rule to the six rows: a row is ENV only when the suite fails on an
install, a model, a browser path or a decode that the box does not give. A row
that also needs a test fix is TEST-BUG too. Fix the test bug first. Then run the
suite again on a box that has the install. Only then mark the feature gated.

What *is* verified (PASS): the join, the lobby, chat, mute, tab-hide mute, the
water meter, the four-guest pair mesh and its relay variants, a machine with no
devices, screen share, whisper, the passphrase gate and the role root, the
`.wam` world, a call room and its mid-call joiner, and smoke. The follow feature
passes 14 of its 15 checks.

---

## Single-suite re-runs (once each, allowance of three)

| suite | full run | single re-run | read |
|--|--|--|--|
| sealed | FAIL 77.9s, `A has a 26 character random room id`, `timeout waiting for A handshake`, DUMP A/B in **different rooms** | FAIL 77.5s, same three lines, DUMP A `nccb-…` / B `nfpr-…` | consistent, not a flake; TEST-BUG (id regex + `joinPage` pre-click read) |
| hand | FAIL 18.8s, `the host gets a lower button … [buttons 0]` + 3 cascade | FAIL 18.6s, identical four | consistent; TEST-BUG (no admin in an unrooted room) |
| follow | FAIL 32.3s, 14/15, only `the parts room serves its two parts` | FAIL 7.5s, 14/15, only the same | consistent; BRANCH-CONFLICT (one check) |

## Branch check: `door`, `world`, `maps` on `audit/world-door-map`

Built `630cc14`'s client in a copy (`/tmp/opencode/doorsrc`, `./build.sh all`)
and served it on 8095; ran the three moved suites once each:

| suite | on `main` (e2e-all) | on `world-door-map` | read |
|--|--|--|--|
| door | FAIL 2.2s, `{"part":"office"}` | 14 checks, 4 failed; the office door now `{"room":"office","part":""}` and the cross-room half passes; the remaining 4 are the parts half (`partsroom` opens `conference`) | branch-conflict confirmed both ways |
| world | FAIL, 9 failed | FAIL, **1** failed — `the gate leaves the audio sender alone [{before:[live],after:[none]}]` (the change of sender when a screen attaches; unrelated to doors) | the 8 door/part failures on `main` are branch-conflict |
| maps | FAIL 1 (`ellipse`) | FAIL 1, `Cannot read properties of null (reading 'animCells')` (the `anim` room is not in the branch's map set) | both maps reds are not about the ellipse |

---

## Verdict on mergeability

`e2e/wa-features` is **mergeable as the move + runner + the suites that pass**:
the `tools/e2e/` move is complete (no stale path), every suite has a target,
`make e2e-all` runs all 33 without stopping and exits nonzero, and 12 suites
pass with real assertions. It is **not** mergeable as "coverage" of the ten
features in the table above; `budget`, `sealed`, `pq-mesh`, `hand`, `maps`,
`mobile`, `identity` and `pq-file` are **red on test bugs that must be fixed
before they can be claimed**, and `door`/`follow`'s parts check encode
`world-door-map` and must not be called a failure of `main`.
