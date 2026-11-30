# AGGREGATE — sixteen reports at `a3141a5`, one decision document

Inputs: eight race hunts (`race{1..8}/report.md`) and eight quality sweeps
(`q{1..8}/report.md`), all against `a3141a5`. Prior context:
`UNFUCK-PLAN.md` (the agreed plan, written against `014fb37`),
`code-flow.md` (the system reference — not restated here), `sweep-triage.md`
(64 earlier rows, 16 of them wrong about consequence), `phase0-baseline.md`
(the gate), `e2e-ownership.md` (the 33-suite browser run).

**Triage status.** The two confirming agents have not written
`quality-triage.md`, `quality-triage-2.md` or `race-triage.md` yet; only the
earlier `sweep-triage.md` exists. This document rests on the sixteen raw
reports, with `a3141a5` spot-read to check line anchors and to adjudicate the
places they disagree; where a claim is load-bearing for the order, what I
checked is named. Re-read §3 and §4 against the triage when it lands.

Convention: a row in §2 is a *defect or a priced debt item*, not a non-finding;
each report's "checked and clean" and "ruled out" lists go to §4 and §6. Where
two reports touch one site, the row names both and §3 decides.

---

## 1. The state of the project

The tree works as a call room and as a two-page sealed room, and not as a map. `phase0-baseline.md` records a green gate at `1ecba22`
(go vet, `go test`, `-race` + no-skip, artifacts, readme, tsc, eslint,
prettier, 100/100 node suites, build, selftest 47/47, smoke 1/1); since then
`a3141a5` has added one small client fix, so the mechanical gates are not in
doubt. What the sixteen reports add is that the gates are green because the
tests do not look: three crashes in the sealed handshake, two of them
permanent pair deaths, live in code that 100 passing suites call; four media
paths hand a peer video, audio or a screen capture the user believes is off;
and a guest standing next to another is not drawn, because the position
stream is forgotten by the *sweep* rather than by the part move that
`8f3353e` fixed. On the server, one unlocked read of `Peer.room` is a real
data race that CI's `-race` leg does not reach only because no test drives it.
Verified-clean is narrower than "gated": the handshake's happy path, the claim
counters, the position tables under normal flow and the `/world/` guard are
sound. Unverified — not verified-good — remain incoming video decode, the
3-way sealed mesh, transcription, Firefox interop, and every browser suite
that failed on a test bug. §5 therefore puts the *measuring instruments*
first: the 147 s suite is 101 s of four production timers idling, and eight
browser suites fail on their own defects, so no red→green claim can be trusted
until both are fixed.

---

## 2. The table

117 rows. Severity: high / med / low / trivial. Size: S (<20 lines, one site),
M (a module or a coordinated pair), L (a file move or a new module). Status is
the reporting agent's own: **proven** = driven by a probe or test, **inferred**
= read off the lines with no execution, **unproven** = stated only. Line
anchors were spot-checked at `a3141a5`; deviations are called out in §3.

### P2P — sealed handshake, pairing, gate

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| P01 | P2P | after one lost frame or a device reset the pair never re-handshakes; "the link starts again" and never does | `handshake.ts:136` + `:268` | proven | high | S | race1 #1 |
| P02 | P2P | two admin leaves in one turn fork the role list; an admin the room agreed on disappears; the page can no longer onboard a cold joiner | `gate.ts:332` → `:350`, `:256` | proven | high | M | race1 #2 |
| P03 | P2P | a peer that reloads mid-handshake leaves the pair holding the old rendezvous's keys; every later frame fails the proof | `handshake.ts:533` → `:539` | proven | high | S | race1 #3 |
| P04 | P2P | a duplicated `hello` is answered twice; two key sets, two `ok`s, one transcript kept | `handshake.ts:1004` | proven | med | S | race1 #4 |
| P05 | P2P | change the passphrase then walk through a door: room B is proved with room A's word and the room refuses a correct passphrase | `gate.ts:1306`/`:1313` vs `room.ts:261` | proven | high | S | race1 #5 |
| P06 | P2P | a flush that hits a gap pushes old-generation frames into the restarted pair; `gapResets` climbs to the refusal | `handshake.ts:685-687` | proven | med | S | race1 #6 |
| P07 | P2P | a queued offer is applied to the *new* connection after a restart; media never comes up | `handshake.ts:268` vs `peers.ts:291`, `:357` | proven | med | S | race8 C |
| P08 | P2P | a leftover `enc` after `peer-left` recreates a keyless ghost; the room count reads N+1 until the next churn | `signaling.ts:312` → `:330` | proven | med | M | race8 E |
| P09 | P2P | a frame on a dropped data channel still reaches `fileOnFrame` (no state yet; latent) | `files.ts:1039-1054` | proven | low | S | race8 D |
| P10 | P2P | a replaced socket's queued `joined` rewrites `state.self`; every pair re-keys against a dead id and seals stop opening | `signaling.ts:151` vs `:113`, `room.ts:400` | proven | high | S | race8 B |
| P11 | P2P | dead duplicate guard (L139 returns on every branch) | `handshake.ts:143` | proven | trivial | S | q2 #1 |
| P12 | P2P | the kick-removal tail is written twice and `pc.close(); pc=null` four times; both are one-owner helpers | `gate.ts:927-934`, `:957-964`; `handshake.ts:204,229,246,308` | inferred | low | S | q2 #2-3 |
| P13 | P2P | 136 code lines of DOM painting live in the protocol module; 8 upward imports exist only for it; gate pin 835 vs 705 | `gate.ts:1119-1285` | inferred | med | L | q2 #4 |
| P14 | P2P | `sendSealedChat` reads the box, clears it and seals in one body; three upward imports ride on it | `gate.ts:1133-1142` | inferred | low | S | q2 #5 |
| P15 | P2P | `keyVerify` is `botVerify`'s body; the doc-comment claims a check the body does not make | `gate.ts:165-182` | inferred | low | S | q2 #6 |
| P16 | P2P | two senses of "proven" open-coded side by side, undocumented | `gate.ts:224-230` | inferred | low | S | q2 #7 |
| P17 | P2P | `exports-test` passes on names in *comments*; four exports have no importer | `gate.ts:189,202,215`; `sealed.ts:448` | inferred | low | S | q2 #12 |
| P18 | P2P | `stepOneAdmins` hand-rolls `eligible()`; three spellings of "may be handed a control frame" | `gate.ts:361-373` | inferred | low | S | q2 #13 |
| P19 | P2P | a 40-line comment about `state/sealed.ts` lives in `gate.ts` and is pinned there by a test that reads this file by path | `gate.ts:1078-1117` | proven | trivial | S | q2 #9 |
| P20 | P2P | 42-line prose restating three one-line predicates | `sealed.ts:126-167` | inferred | trivial | S | q2 #10 |

### ROOM — lifecycle and navigation

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| R01 | ROOM | leave (door/kick) while the join is loading: the lobby page ends with the call timer running and the speaking interval polling tiles that do not exist, and the left room's socket opens | `room.ts:316-317` after awaits at `:260`/`:279`; `:513`/`:497` | proven | med | S | race2 #1 |
| R02 | ROOM | every failed dial backs off 500 ms again; a minute of downtime is ~120 dials per tab | `signaling.ts:51-58` vs `cancelReconnect:61-65` | proven | med | S | race2 #2 |
| R03 | ROOM | after a leave, a queued `joined` writes `state.self`, `waiting`, the seat and the visited note into a page that has left | `signaling.ts:151` vs `:162-163`; `room.ts:397-406` | proven | med | S | race2 #3 |
| R04 | ROOM | a `joined` from room A lands during B's join: B renders A's app and `worldEnter` is released by the wrong room's answer | `roommode.ts:118-122` | proven | med | S | race2 #4 |
| R05 | ROOM | room B's root becomes room A's fingerprint; B's real maker cannot seed the claim chain | `room.ts:277-278` vs `gate.ts:141-143` | proven | med-high | S | race2 #5 |
| R06 | ROOM | a refused second submit still overwrites the in-flight join's start cell and passphrase | `room.ts:191,198` vs `:201`; `boot.ts:608-648` | unproven | low-med | S | race2 #6 |

### WORLD — map, loop, parts

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| W01 | WORLD | two part moves in one turn: the loser reports `landed = true` on an aborted load, writes `partFrom` from the wrong map, and emits a stale-guard frame; a guest can be bounced straight back | `roomworld.ts:1024-1045`, `:892-915`; `roomapi.ts:115`, `navapi.ts:242` | unproven | med | S | race3 #1 |
| W02 | WORLD | a failed part load restores `''` instead of `baseOn`; with a concurrent leave the page is left blank with no note | `roomworld.ts:1031-1036` | unproven | med | S | race3 #2 |
| W03 | WORLD | out-and-back inside a used door's 3 s window: the door will not fire until a third crossing | `roomworld.ts:944-953`, `:972-976` | unproven | low | S | race3 #3 |
| W04 | WORLD | `step()` alone (test hook) draws an NPC from a one-frame-stale place set; not reachable on the page path | `roomworld.ts:1597-1643` vs `:1491-1588` | unproven | trivial | S | race3 #4 |
| W05 | WORLD | `paintRowParts` runs twice per tick; N peers of `rowOf`/`acrossWord` wasted | `roomworld.ts:1354` vs `:1392` | proven | low | S | q3 #1 |
| W06 | WORLD | five `worldStats` fields are written and read nowhere: `zones` (two joined strings per tick), `recv`, `doors`, `lastDoor`, `lastSentAt` | `roomworld.ts:1188,1424,911,954,912,956,977,841` | proven | low | S | q3 #2-6 |
| W07 | WORLD | the tick hit-tests each zone point twice (`2+2N` for `1+N`) | `roomworld.ts:1198`, `:1224`, `:877` | inferred | low | M | q3 #7 |
| W08 | WORLD | `asideFrom` recomputes the same cell thousands of times per landing; legibility, not perf | `part.ts:331-355` | inferred | low | S | q3 #8 |
| W09 | WORLD | `landingAt`'s doc block sits above `asideFrom`; `landingAt` has none | `part.ts:301-330`, `:404` | proven | trivial | S | q3 #9 |
| W10 | WORLD | comment names `loadRoom` above `worldEnter`; `worldToggle` tombstone paragraph with no referent | `roomworld.ts:385`, `:768-771` | proven | trivial | S | q3 #10-11 |
| W11 | WORLD | 7 page-lifetime lets torn down by 7 separate `= null` lines; 11 clock lets reset in two places that must agree | `roomworld.ts:96-113`, `:155-177` | inferred | low | M | q3 #12-13 |
| W12 | WORLD | `syncNpcs` allocates a full avatar key array per tick to filter by prefix | `roomworld.ts:1635-1640` | inferred | low | S | q3, fn table |

### POS — positions and presence

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| S01 | POS | one refused frame (illegal/replay/held) freezes that peer's avatar for the rest of the call; counters call it `open` | `positions.ts:529-537`, `:642-650` | proven | high | S | race5 #1 |
| S02 | POS | every guest admitted from the waiting room is invisible on every page, for ever; only a new session id cures it | `positions.ts:561` vs `:441`; `gate.ts:739` | proven | high | S | race5 #2 |
| S03 | POS | a speaker who steps off the stage keeps the route and loses the mic until a real routing edge ("my mic randomly died") | `presence.ts:358-375` vs `roomworld.ts:1386` | proven | high | M | race5 #3 |
| S04 | POS | a base-map peer with no `p` is drawn at its old pixel on the new part for one tick | `roomworld.ts:1026-1031`, `:718-719` | unproven | med | S | race5 #4 |
| S05 | POS | the presence line names the guest that just left until the next tick or route | `peers.ts:385` vs `:394` | inferred | low | S | race5 #5 |
| S06 | POS | a guest on another *part* is still `posForget`ed by the avatar sweep: `seqIn`/`seqOut` go, next frame fails `posFresh` | `roomworld.ts:1581-1583` + `positions.ts:270` | proven | high | S | race5 (negative), e2e-ownership #1, UNFUCK-PLAN Phase 1 |

### MEDIA — devices, effects, screen

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| M01 | MEDIA | pick a camera then press the camera button: the tile is dark, the button reads off, and the peer receives live video | `devices.ts:265-266`, `:803` vs `:989-1004` | proven | high | S | race4 F1 |
| M02 | MEDIA | a host's mute (or deafen/audience/away) that lands during the permission prompt is undone; the guest's voice returns | `devices.ts:873-874`, `:980-981` vs `:891-900` | proven | high | S | race4 F2 |
| M03 | MEDIA | double-click share: two captures, the earlier is unreferenced; "stop share" leaves the screen captured for the tab's life | `screen.ts:144-197`, `:155`, `:161` | proven | high | S | race4 F3 |
| M04 | MEDIA | share picker answered after leave: capture with no call, no toolbar to stop it | `screen.ts:155-161` vs `room.ts:407-414` | proven | med-high | S | race4 F4 |
| M05 | MEDIA | two effect clicks on a cold pipeline build two workers and canvases; the loser's clock burns a tick per frame forever | `look.ts:229`, `:300`, `:2536-2565` | proven | med | S | race4 F5 |
| M06 | MEDIA | untick freeze during the still: peers keep receiving the still while the UI says live | `look.ts:2421-2438` vs `:2440-2455` | proven | med | S | race4 F6 |
| M07 | MEDIA | the two device pickers disagree for a stored id with no label, a divergence the comment says cannot happen; `admitPeer` carries two identical `attach` loops | `devices.ts:80-113` vs `:159-173`; `host.ts:230,247` | inferred | low | S | q4 #1,6 |
| M08 | MEDIA | the mic graph is built three times; a future edit updates one path and not the others | `devices.ts:611-638`, `:1008-1020` | inferred | low | M | q4 #2 |
| M09 | MEDIA | one pipeline's 46 fields over three homes; 4 fields are string-keyed and invisible to `tsc` | `look.ts:277-299`, `:1352` | inferred | med | L | q4 #3 |
| M10 | MEDIA | six copies of "make scratch canvas once" (one string-keyed), and five hand-rolled clamp/source-rect blocks that clamp differently | `look.ts:1082,1173,1268,1369,1409,1584`; `:1050-1141` etc. | inferred | low | M | q4 #4-5 |
| M11 | MEDIA | four "silent false" paths: a failed cap reads as success, a failed screen cap vanishes, enumeration fails with no trace, the one `replaceTrack` rejection is dropped | `media.ts:132,154,179`; `screen.ts:112`; `devices.ts:140,535` | inferred | low | S | q4 A3 |
| M12 | MEDIA | `'1280x720@30'` and the 1280x720 fallback spelled 2-9 times across 2 files; quality labels hand-synced | `media.ts:23,63`; `screen.ts:31`; `devices.ts:149-155`; `look.ts:248-273`; `backdrop.ts:271` | proven | low | S | q4 #8-9, D5 |

### ID — identity, pins, bans

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| I01 | ID | an explicit "pin this device again" is silently reverted on reload; the alarm returns and the pin reads `rollback` | `identity.ts:588-592`, `:833-836` | proven | high | S | race6 #1 |
| I02 | ID | a rename's delete, retried on a stale handle, lands after its put; the pin is gone from the store and reads `new` on reload | `identity.ts:872-875`, `:200-205` | proven | high | M | race6 #2 |
| I03 | ID | a second tab's re-pin is deleted by the first tab's sweep, which evicts by key from a stale copy | `identity.ts:640-647`, `:796-799` | proven | med | M | race6 #3 |
| I04 | ID | an over-cap pin store stays over the cap for ever; the promised bound is not enforced on disk | `identity.ts:557-599` | proven | low | S | race6 #4 |
| I05 | ID | `banLoad`'s `clear()` wipes a ban written during its read (mechanical only; no live trigger today) | `bans.ts:111`, `:78` | unproven | low | S | race6 #5 |
| I06 | ID | two tabs disagree on one key's label until a reload; no data loss | `identity.ts:921` vs `:875` | proven | low | S | race6 #6 |

### SCRIPT — the worky bridge and its sinks

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| X01 | SCRIPT | a peer event during map-script import is counted as delivered and dropped; the map logic never runs, silently | `scripthost.ts:935-948`; `roomworld.ts:592` | proven | high | S | race7 #1 |
| X02 | SCRIPT | `WA.event.emit('ping','hello')` passes the frame and is dropped by the page: a live map's string payload vanishes | `script-host.js:212-221` vs `scripthost.ts:286-308` | inferred | med | S | q6 #5 |
| X03 | SCRIPT | `sayChatMessage(42)` is drawn by the frame and dropped by the page | `script-host.js:752` vs `scripthost.ts:622-630` | inferred | med | S | q6 #6 |
| X04 | SCRIPT | a zone name with U+202E survives the frame and is stripped by the page | `script-host.js:316-319` vs `scripthost.ts:1076-1078` | inferred | low | S | q6 #7 |
| X05 | SCRIPT | `addNpc('a','b',NaN,NaN)` is forwarded then dropped | `script-host.js:765-772` vs `scripthost.ts:852-855` | inferred | low | S | q6 #8 |
| X06 | SCRIPT | the `/world/` path guard is 17 lines written twice, word for word, with no test naming either copy | `scripthost.ts:1194-1210`; `script-host.js:1067-1085` | inferred | med | S | q6 #1 |
| X07 | SCRIPT | a third spelling of the start-area regex can drift and refuse a door the loader accepts | `part.ts:80` vs `zones.ts:92` | inferred | low | S | q6 #2 |
| X08 | SCRIPT | `ROOM_RE` copied into `part.ts` behind a comment that is false about `config.ts` | `part.ts:58` vs `config.ts:6` | inferred | low | S | q6 #3 |
| X09 | SCRIPT | `BUBBLE` and `DEFAULT_PROXIMITY` are one 96 under two names | `proximity.ts:45` vs `zones.ts:58` | inferred | low | S | q6 #4 |
| X10 | SCRIPT | eleven copies of the rate-gate block | `navapi.ts:150,242,273`; `roomapi.ts:115,172`; `playerapi.ts:144`; `mapstate.ts:144,215,242`; `events.ts:83,113` | inferred | low | M | q6 #11 |
| X11 | SCRIPT | `mapStateStats` is the one counter no reset clears; reads the previous room's count after a leave | `mapstate.ts:69`, `:274-280` | proven | low | S | q6 #10 |
| X12 | SCRIPT | three read beacons (`first`, `roomLoads`, `roomPaints`) with caps, copies, and no reader anywhere | `scripthost.ts:160,180,184` | proven | low | S | q6 #9 |

### UI — panels, painters, markup

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| U01 | UI | `paintFloor` writes "floor: X" into the *visitors* heading; on a guest it stays there | `floor.ts:221`; `index.html:419`, `:424` | proven | high | S | q5 #1 |
| U02 | UI | `pagePaint` detaches and re-attaches every panel iframe on each repaint: the board the guest was reading reloads | `sidepanel.ts:215` | proven | high | S | race7 #2 |
| U03 | UI | walking N part doors stacks N click listeners on the one close button | `sidepanel.ts:329-336`; `roomworld.ts:507` | proven | med | S | race7 #4 |
| U04 | UI | an in-flight stats round repaints the panel after leave; the next join can inherit stale peer rows | `stats.ts:843-906` vs `room.ts:501-503` | proven | med | S | race7 #3 |
| U05 | UI | `updateButtons` writes 16 nodes/attrs unconditionally (18 call sites); `paintFloor` writes its head every call | `flags.ts:122-143`; `floor.ts:224` | inferred | low | S | q5 #2,4 |
| U06 | UI | the hand queue is rebuilt for every sealed state frame from every peer | `flags.ts:84-108`; `gate.ts:1049` | inferred | low | S | q5 #3 |
| U07 | UI | `updateStats` re-parents every kept row once a second, defeating its own `keptRows` | `stats.ts:900` | inferred | med | M | q5 #5 |
| U08 | UI | the hand queue and the visitors list build the same row shape twice, by hand | `flags.ts:91-108` vs `host.ts:402-415` | inferred | low | S | q5 #6 |
| U09 | UI | 2-5 `getElementById` per paint in `floor`/`whisper`; 3 per 5 Hz tick in `presence` | `floor.ts:226,228`; `whisper.ts:92-110`; `presence.ts:562-564` | inferred | low | S | q5 #7 |
| U10 | UI | an admin's `lower` listener is keyed to a row a rebuild throws away; a role flip keeps a stale closure | `flags.ts:104` | inferred | low | S | q5 #9 |
| U11 | UI | `#path` exists twice; the advanced copy is dead, so picking `relay` there changes nothing | `index.html:71`, `:93` | proven | low | S | q5 #10 |
| U12 | UI | `paintWaiting` writes a `waiting-banner` that is not in the markup; the waiting notice never draws | `host.ts:191`; `dom.ts:116` | proven | med | S | q5 #11 |
| U13 | UI | `.hq-floor` is toggled and asserted by e2e but has no CSS rule; "answered" is never visible | `floor.ts:234`; `style.css` (absent) | proven | low | S | q5 #12 |

### GO — the server

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| G01 | GO | unlocked read of `Peer.room`/`leaveRoom` in `budgetKey`: a real data race and a hard `-race` CI failure once any test drives it | `signaling.go:906-914`; `hub.go:474,479,527,528` | proven | high | S | race8 A |

### WIRING — state bag and seams

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| N01 | WIRING | toggling the noise filter or its engine never tells the room: the `up.audio.sendState` slot is declared and never assigned | `hooks.ts:26`; `audio.ts:364,551,567,574` | proven | high | S | q1 #1 |
| N02 | WIRING | seven `up.*` slots declared, assigned and read by nobody; two import lists carry them | `hooks.ts:34-35,86-87`; `wire.ts:60-64,86,87` | proven | low | S | q1 #2 |
| N03 | WIRING | `state.insideFps` is write-only; its comment promises a fast path that was never written | `state.ts:60`; `handshake.ts:426`; `host.ts:242`; `room.ts:467` | proven | low | S | q1 #3 |
| N04 | WIRING | three dead names on `globalThis` (`enableMic`, `disableMic`, `leave`) no test reads | `boot.ts:1223-1231` | proven | trivial | S | q1 #4 |
| N05 | WIRING | `state.status` is written by `presence` and decoded by two modules; no owner | `state.ts:59` | inferred | low | S | q1 #5 |
| N06 | WIRING | `state.banned` is a field the only owner (`bans.ts`) does not own | `state.ts:93` | inferred | low | S | q1 #6 |
| N07 | WIRING | `state.iceAsked` has three writers and one rule (`legalPeerId`) | `state.ts:30` | inferred | low | S | q1 #7 |
| N08 | WIRING | `state.waiting` has 4 writers across 3 layers and 21 readers; the seat decision is not the only writer | `state.ts:41`; `gate.ts:759`; `signaling.ts:229`; `host.ts:220`; `room.ts:463` | inferred | med | M | q1 #8 |
| N09 | WIRING | `boot.ts` is 1232 lines of which 294 and 45 of 58 imports exist only for the browser harness | `boot.ts:143,155-448` | proven | med | L | q1 #9 |
| N10 | WIRING | the `up.audio` seam points both ways; the name does not match the callee | `hooks.ts:25-29` | inferred | trivial | S | q1 #10 |

### DOCS — comments and in-tree documentation

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| D01 | DOCS | a comment names `hearsAudience`, a function that exists nowhere; the real one is `inAudience` | `zones.ts:50` vs `megaphone.ts:182` | proven | high | S | q7 #1 |
| D02 | DOCS | `NAV_CONTROLS.md` says `WA.nav.openTab` is absent; it ships, and the same file lists three shipped features under "what is left to build" | `docs/NAV_CONTROLS.md:17`, `:139-151`; `script-host.js:928,933,966`; `navapi.ts:144,232,253` | proven | high | S | q7 #2-3 |
| D03 | DOCS | `WA_UI_INVENTORY.md` names a table `HANDLERS` that never existed and paths one directory stale | `docs/WA_UI_INVENTORY.md:10-11`; `scripthost.ts:877` | proven | high | S | q7 #4 |
| D04 | DOCS | a 24-line "before issue #226" history block sits above the two-shape table that is the rule | `identity.ts:39-62` | proven | high | S | q7 #5 |
| D05 | DOCS | an 8-line "this was not always so" block repeats the rule stated above it | `pinlist.ts:9-16` | proven | high | S | q7 #6 |
| D06 | DOCS | 8 of 10 spot-checked line numbers in `NAV_CONTROLS.md` are wrong; `WA`/`HANDLERS` lines and pre-move `client/src/x.ts` paths are stale in ~30 Go messages | `docs/NAV_CONTROLS.md:6-11`; `script-host.js:746,1057`; `mapstate_bounds_test.go:109` etc. | proven | low | M | q7 #7-8,13 |
| D07 | DOCS | CSP `frame-src` line, menu/world/boot/`BACKDROP.md`/`ARTIFACT_INTEGRITY.md` line numbers wrong (9 cites) | `main.go:728`; `csp_test.go:23`; `look.ts:317`; `devices.ts:535`; `build.sh:161` | proven | low | S | q7 #9-10,14-15 |
| D08 | DOCS | the live bound is `NAV_ROOM`/`navRoom`, not `config.ts ROOM_RE`; `zones.ts`/`bounds.ts` cited from the wrong directory | `docs/NAV_CONTROLS.md:18,146`; `script-host.js:65`; `nav_bounds_test.go:10` | proven | low | S | q7 #11-12,16,18 |
| D09 | DOCS | the door/part rule is told 6×, the route/earshot rule 5× (4 stale after the HEAD fix), the pin rule 5×, the space-bar refusal 5× | `roomworld.ts:394,928`; `part.ts:15,122`; `presence.ts:328`; `proximity.ts:179,189`; `pinlist.ts:5,21,86`; `uiapi.ts:31` | proven | low | M | q7 dup, q3, q7 #23 |
| D10 | DOCS | `gate.ts:165-168`'s doc promises a fingerprint check its body does not make | `gate.ts:165-168` | proven | low | S | q2 #6 |
| D11 | DOCS | `docs/E2E.md:8` cites "29 checks" no suite totals; unverifiable | `docs/E2E.md:8` | unproven | trivial | S | q7 #19 |

### TESTS — the instruments

| id | area | symptom a user sees | code | status | sev | size | source |
|---|---|---|---|---|---|---|---|
| T01 | TESTS | four suites idle on *production* timers: 100.9 s of the 147 s suite is one 30 s `DERIVE_MS` ×2, one 20 s frame window, one 20 s arm timer | `roomkey.ts:45`; `signaling.ts:83`; `files.ts:859`; `badframe-test.mjs:97`; `dispatch-gate`/`claim-push` | proven | med | S | q8 #1-4 |
| T02 | TESTS | two checks assert nothing: a tautology (`x === x`) and a literal `true` | `pan-test.mjs:443`; `status-test.mjs:184` | proven | med | S | q8 #9-10 |
| T03 | TESTS | a check name overclaims its neighbour's assertion; N padded frames collapse to one unnamed `all` bool | `pan-test.mjs:431`; `pad-ladder-test.mjs:292` | proven | low | S | q8 #11-12 |
| T04 | TESTS | 25-line `fakeNode` is byte-identical in 3 files; 13 files total (1087 lines) | `client/tools/pin-reload-test.mjs:1`, `pin-scope-test.mjs:1`, `identity-reload-test.mjs:1` | proven | low | S | q8 #5-6 |
| T05 | TESTS | 48 inline esbuild sites (12 blocks byte-identical); 38 `check(` definitions in 4 spellings; two runners re-implement spawn/tail/kill | `client/tools/run-tests.mjs:1`; `tools/e2e/run-all.js:1` | proven | low | L | q8 #7-8,15 |
| T06 | TESTS | four near-identical Go bounds readers; `findClientSrc` walks all of `client/src` per call | `mapstate/nav/ui/room_bounds_test.go`; `client_src_test.go:31` | proven | low | M | q8 #13-14 |
| T07 | TESTS | the browser suite is 12/33 and 8 reds are the suites' own bugs, so 8 features have no gate at all | `e2e-ownership.md:1` (12/33 table) | proven | high | M | e2e-ownership |
| T08 | TESTS | `tabeffects`' decoded-frame case is unproven on a loaded box and is recorded as such, not skipped | `docs/E2E.md:1`; `client/tools/look-hold-test.mjs` | proven | low | S | phase0 |

---

## 3. The clusters

### 3.1 Await between deciding and applying — 17 instances

**Shape.** A function reads the state that decides the outcome, `await`s
something (a prompt, a worker, a signature, a fetch, an IndexedDB round trip),
then writes the result without re-reading. The write is unconditional, so the
last continuation to settle wins, not the last decision.

Instances, all read at `a3141a5`:

| # | site | what is decided before, applied after |
|---|---|---|
| 1 | `gate.ts:332` → `:350` (`adoptClaim` at `:256`) | the claim counter `n` and admin list; two concurrent claims both adopt at `n=1` |
| 2 | `handshake.ts:533` → `:539` | the generation's keys/transcript; a `pub` during the sign restarts the pair |
| 3 | `handshake.ts:1306` → `:1313` | the room a derivation belongs to; `enterRoom`/`leave` never bump `wGen` |
| 4 | `room.ts:316-317` after `:260`/`:279` | whether this page still wants the join; `leave` cleared the room |
| 5 | `roommode.ts:118-122` (from a late `joined`) | which room's app this is |
| 6 | `room.ts:277-278` (`setRoot` after `roomRoot`) | which room the root belongs to |
| 7 | `signaling.ts:151` (handler after `leave`/replace) | that the socket is still this page's |
| 8 | `devices.ts:265-266` + `:803` | `wasOn`; `disableCam` during the prompt |
| 9 | `devices.ts:873-874`, `:980-981` | `state.micTrack`/`camTrack`; a mute/deafen during the prompt |
| 10 | `screen.ts:155-161` | one share; no request token, so two picks both land |
| 11 | `screen.ts:155` vs `room.ts:407-414` | that a call exists; the picker outlives `leave` |
| 12 | `look.ts:229` vs `:300` | that a pipeline is being built; `lookPipe` is assigned after the await |
| 13 | `look.ts:2421-2438` vs `:2440-2455` | the freeze switch; `state.freeze` is assigned after the still |
| 14 | `stats.ts:843-906` | that the panel belongs to this room; the round outlives `leave` |
| 15 | `handshake.ts:685-687` | the queue's generation; the loop keeps replaying after a restart empties it |
| 16 | `identity.ts:872-875` + `:200-205` | the order of delete-then-put; a retry on a new transaction inverts it |
| 17 | `roomworld.ts:1024-1045` | that a part load is still the current one; `landed` is `true` on a stale-generation return |

**One correct fix covers:** a re-check after every await of the exact token the
decision used — `state.leaving` and the room id (`room.ts:316`), `own.wGen`
and the room (`gate.ts:1313`), `peer.gen` (`handshake.ts:539`), a request token
(`screen.ts`), `state.lookPipe === p` (`look.ts`), the panel generation
(`stats.ts`). This is `UNFUCK-PLAN.md` Phase 4, and the sixteen raise its
instance count from 4 to 17: one rule, seventeen assertions, because the token
differs at each site.

**Still separate:** #16 is write ordering in IndexedDB, not a re-check (§3.5);
#15 is a loop that must stop; #17's root cause is `worldEnter` answering
`resolved` on a stale generation (`roomworld.ts:418`), so the fix is there.

### 3.2 Symmetric state fixed in one direction — 14 instances

**Shape.** A pair of opposites (on/off, attach/detach, forget/refuse,
clear/restore) where only one direction is implemented, or a reset that covers
a hand-picked subset of the fields it must cover. Grouped by the fix, with
every site:

| group | sites | the missing half |
|---|---|---|
| **the pair's fields** | `handshake.ts:268` (×2) | `sealedRestart` resets ~16 fields but not `sentId` (P01) and not `desc`/`pending` (P07) |
| **the socket and channel handlers** | `signaling.ts:113-124`, `room.ts:397-406`, `files.ts:1039-1054` | `onclose` nulled, `onmessage` left — on the replace path, the leave path and the data channel (R03, P10, P09) |
| **the peer's existence** | `signaling.ts:312` → `:330` | `dropPeer` forgets the id, `ensurePeer` recreates it one frame later (P08) |
| **the wire slot** | `hooks.ts:26` + `wire.ts` | `sendState` is the one slot declared and never assigned (N01) |
| **the route** | `presence.ts:358-375` vs `roomworld.ts:1386` | `setVoiceReach` detaches; `route` restores only on a routing edge, so the detach has no attach (S03) |
| **the position tables** | `positions.ts:529-537`, `:561` vs `:441`, `roomworld.ts:1581-1583` | a refuse returns before recording while the sender spent the counter (S01); a held page spends, an inside page refuses, and neither owns the transition (S02); `posForgetPlaces` keeps the stream but the sweep still calls `posForget` (S06) |
| **the devices** | `devices.ts:265-270`, `:873-874`; `look.ts:2440-2455` | `wasOn` guards "was already off" only (M01); enable re-asserts on and nothing re-asserts the off that landed during the prompt (M02); freeze-off runs while freeze-on is pending (M06) |

**One fix covers:** for the first four groups, one `resetPair(peer)` and one
`onmessage = null` beside every `onclose = null`; for the route, one rule
stated once ("the route owns the track; `voiceReach` may only add"); for the
tables, one `posForget` caller (the room's leave) and a recorded counter on
refusal; for the devices, §3.1's re-check *plus* the missing opposite call —
two changes, because the second is a missing write, not a stale read.

**Still separate:** P08 is a server-ordering problem as much as a client one
(`signaling.go:401` broadcasts `peer-left` from the closing goroutine); a
client tombstone is a mitigation.

### 3.3 A cache, guard or lock covering the lookup but not the work — 12 instances

**Shape.** The thing meant to serialise or memoise is checked before the
expensive step and never re-validated, or written on one side of a boundary and
not the other.

| # | site | the guard covers | …but not |
|---|---|---|---|
| 1 | `handshake.ts:1004` | `!peer.keys` at the check | keys installed only after `await sign` (P04) |
| 2 | `look.ts:229` | `state.lookPipe` at entry | it is assigned at `:300` (M05) |
| 3 | `screen.ts:144` | nothing — no guard, no token | a second capture (M03) |
| 4 | `identity.ts:640-647` | the eviction decision from `own.pins` | the row on disk may be newer (I03) |
| 5 | `identity.ts:588-592` | the in-memory map | the store keeps the old bare-`fp` key (I01) |
| 6 | `identity.ts:557-599` | the cap on write | the cap on read; `loadPins` never sweeps (I04) |
| 7 | `bans.ts:111` | the read | a write that landed during it (I05) |
| 8 | `signaling.go:906-914` | nothing; writers hold `h.mu` | that `budgetKey`'s readers do not (G01) |
| 9 | `navapi.ts:181-195` | the offer, cleared before the staleness test | a click that races a fresh arm |
| 10 | `sidepanel.ts:329-336` | nothing; `paintNav` next door has `navWired` | a second mount (U03) |
| 11 | `signaling.ts:61-65` | the timer is cancelled | the ladder, which the same call resets (R02) |
| 12 | `roomworld.ts:718` + `:1444` | the places before the load | frames keep arriving and are accepted into the empty table (S04) |

**One fix covers:** nothing mechanically — this is one *review question* ("is
the thing you checked still true when you use it?"), with a different token per
site. The honest grouping is a checklist item plus the four that are one line
each (3, 8, 10, 11). Do not pretend it is one refactor. 1-2 are §3.1
instances; 4-7 are §3.5.

### 3.4 The two ends of the script bridge validate differently — 8 instances

**Shape.** `static/script-host.js` (the untrusted frame) bounds a value one
way; `client/src/worky/scripthost.ts` (the page) another. In all four message
kinds the page is stricter, so nothing is a bypass — each is a script's legal
call vanishing in silence, the fault class these bounds exist to surface.

| # | kind | frame (`script-host.js`) | page (`scripthost.ts`) |
|---|---|---|---|
| 1 | `emit` | accepts any string ≤ 1024, no parse (`:212-221`) | requires `JSON.parse` to succeed (`:286-308`) |
| 2 | `say` | `String(text ?? '')` (`:752`) | requires `typeof === 'string'` (`:622-630`) |
| 3 | `zone` name | strips C0+DEL (`:316-319`) | strips `/\p{C}/gu` (`:1076-1078`) |
| 4 | `npc` | `Number(x)` with no finite test (`:765-772`) | rejects non-finite (`:852-855`) |
| 5 | `/world/` path | 17-line guard (`:1067-1085`) | the same 17 lines (`:1194-1210`) |
| 6 | start-area id | `ZONE_ID` (`zones.ts:92`) | `START_RE`, a third spelling (`part.ts:80`) |
| 7 | room id | `config.ts:6 ROOM_RE` | copied into `part.ts:58` behind a false comment |
| 8 | bubble | `DEFAULT_PROXIMITY` (`zones.ts:58`) | `BUBBLE` (`proximity.ts:45`) |

**One fix covers:** 1-4 are one decision each (§7 Q1) plus one test per kind
asserting "a value the frame accepts is one the page adopts", in
`zone_script_test.go`'s shape; 5 is not a dedup — the copy is the security
property ("a frame is reachable on its own") and must stay, so it needs the Go
test that pins both texts; 6-8 are three one-line imports. `part.ts`'s copies
are in a module `part-test.mjs` already bundles, so those imports are free.

### 3.5 The identity store's read-modify-write across a migration — 6 instances

**Shape.** A store re-keyed by a migration is read into memory under the *new*
key and never rewritten or deleted under the old one; and every writer reads in
one place and writes in another across an async boundary (`idbRequest` retries
by opening a *new* transaction, `identity.ts:200-205`).

| # | site | the lost write |
|---|---|---|
| 1 | `identity.ts:588-592` + `:833-836` | the pre-`e215e90` bare-`fp` `revoked` row is re-keyed in memory on every load; a take-back deletes only the new key (I01) |
| 2 | `identity.ts:872-875` | `renamePin`'s delete retried on a stale handle lands after the put (I02) |
| 3 | `identity.ts:640-647` | `sweepPins` deletes by key, not by the `(last,serial)` it decided on (I03) |
| 4 | `identity.ts:557-599` | `loadPins` reads 40 rows at a 32 cap and writes nothing back (I04) |
| 5 | `identity.ts:921` vs `:875` | two labels for one key, last put wins, the loser's page keeps its own (I06) |
| 6 | `bans.ts:104-121` | `banLoad` clears and refills, dropping a write that landed during the read (I05) |

**One fix covers:** one write path per record shape. `loadPins` becomes the
migration's *last* step — `idbPut` under `roomFpKey`, `idbDelete` under the old
key, then `sweepPins()` — the way `moveLegacy` already does a put, read-back and
conditional delete (`identity.ts:624-634`). A retried delete must carry the
record it meant, not just the key: a compare-and-delete on `(last,serial)`, or
the retry ordered *before* the put by making `pinWrite` await `pinForget`. That
covers 1-4 and 6; **5 is cosmetic** and settles on the next load.

**Still separate:** `UNFUCK-PLAN.md` #4 (`resetDevice` writes no revocation
when the label is empty) is the same store, a different writer, and is *not* in
the sixteen — §5 item 9.

### 3.6 Dead weight — the inventory

| group | items | evidence |
|---|---|---|
| unread `worldStats` fields | `recv`, `zones`, `doors`, `lastDoor`, `lastSentAt` (5), plus `frames`, which `stats()` shadows with `view.frames` | `roomworld.ts:188-200`; grep finds writers only (W06) |
| unread `up.*` slots | `devices.attach/paintSelfCam/lookRestart/lookStop/lookTrack`, `host.wireAdmit/wireDots` (7) | `hooks.ts:34-35,86-87`; `wire.ts:60-64,86,87` (N02) |
| unassigned slot | `audio.sendState` — assigned by nobody, called 4× (a defect, not dead weight) | `hooks.ts:26`; `audio.ts:364,551,567,574` (N01) |
| unread exports | `gate.ts` `botSign`/`botVerify`/`isRootOwner`, `sealed.ts` `sealBatchShared`; `exports-test` passes on comment text | `gate.ts:189,202,215`; `sealed.ts:448` (P17) |
| unread beacons | `first()`, `roomLoads`, `roomPaints` + two caps | `scripthost.ts:160,180,184` (X12) |
| write-only state | `state.insideFps`; 3 `globalThis` names; `mapStateStats`' reset gap | `state.ts:60`; `boot.ts:1223-1231`; `mapstate.ts:69` (N03, N04, X11) |
| dead markup and CSS | second `<select id="path">`; `#waiting-banner` (referenced, absent); `.hq-floor` (applied, no rule); `#room-label` legacy rule | `index.html:93`; `host.ts:191`; `floor.ts:234` (U11-U13) |
| dead in-file duplication | 6× scratch canvas, 5× src-rect, 4× pc-close, 2× kick tail, 11× rate gate, 38× `check(`, 13× `fakeNode`, 48× esbuild prelude | q2 #2-3, q4 #4-5, q6 #11, q8 #5-8 |

The table names 38 items in eight groups, of which **16** are "a field a
reader would believe is asserted, wired or exported, and is not" (5 stats
fields + 7 slots + 4 exports; the beacons and write-only state make 23 with
`audio.sendState` counted once). This is the plan's Phase 3 item and the
cheapest work here: every deletion has a grep behind it and no test depends on
it. The exception is `state.waiting` (N08), 21 readers.

---

## 4. What is proven false, or not worth doing

From the reports' own retractions and "checked and clean" sections. One line
each; none should be re-opened.

1. `hereView` shared by `step`/`syncPeers` — every reader gets a copy or consumes it synchronously (`race3 #5`, `positions.ts:1441`).
2. `syncNpcs`/`syncAvatars` on two clocks — not reachable on the page path; only the hook's out-of-band `step()` (`race3 #4`).
3. `look.ts` module-level `let`s holding pipeline state — all 3 are page-wide by design (`q4 A3`).
4. `attach`/`replaceTrack` drift — one `replaceTrack`, one `liveTrack`, one rule at `devices.ts:524-531` (`q4 A1`).
5. `createMediaStreamSource` per frame — every call is per-track (`q4 A2`).
6. The "silent catch" class in `look.ts`/`devices.ts` — 20 of 30 are per-frame or already surfaced; 6 sites want a warn (`q4 A3`).
7. `MESH_HZ_MIN/MAX` duplication — already single-sourced in `config.ts` (`q4 D5`).
8. `.file-image`/`.file-video`, `.ui-box-*` dead CSS — built by string concatenation (`q5 #13-14`).
9. `innerHTML` in `client/src/ui/` — none (`q5 #15`).
10. `state.ts` as a 78-field bag — 73 fields, ~60 shared or read out-of-bundle (`q1 detail 3`).
11. Any in-file lift in `handshake.ts` for the pin — 829 code lines against a pin of 833 (`q2`).
12. `reachable`/`announceable`/`eligible` having a proof step — deliberately not (`sealed.ts:159-167`).
13. The `up.audio` seam being dead — two of three slots are live; only `sendState` is missing (N01 is the defect).
14. `mapstate` clearing on a part move — it does not, and that is correct (`q6 #13`; §7 Q3).
15. `door`/`follow`'s parts case failing on `main` — branch conflict predicted by `code-flow.md` §6.6 (`e2e-ownership` #28-29).
16. `maps`' ellipse, `mobile`'s off-screen, `budget`'s v4, `sealed`/`pq-mesh`'s 26-char id — all suite bugs (`e2e-ownership` #2,19,21-22,27).
17. `pan-test.mjs:431` — the same assertion as `:430` (`q8 #11`).
18. `worldStats.frames` as a separate fix — `stats()` shadows it; fold into the sweep (`q3`).
19. Merging `samePlace`/`acrossWord`/`awayPart` — they disagree today, and that is the "null means say nothing" rule (`q3`).
20. Merging the four scripting sinks — `uiSink` has no rig and must not gain one (`q6 #12`).
21. `setNoise` lost update, `passBudgetLoad` reset-before-await — no reachable second actor (`race4`, `race1` own notes).
22. `state.status`/`banned`/`iceAsked` moves as wins — one field each; only `banned` is free (`q1 detail 3`).
23. The Go `forget`/`spend` bucket leak and `filePump` across a restart — both probed, both closed (`race8` F/G).
24. Two-tab `prunePins` serial tie — needs two records sharing `last` at the eviction edge (`race6`).

## 5. The repair order

Each item: what, why now, size, the test that proves it, what it unblocks.
Instruments first; nothing starts until item 0 is green.

**0. The gate at `a3141a5`, servers killed.** The twelve rows of
`phase0-baseline.md` in its order. Three reports were written with six
`bin/stanze` listeners and a `k3s` cluster up (`UNFUCK-PLAN.md:20-22`); every
red below is judged against this run. S. Test: itself. Unblocks: all of §5.

**1. An honest test clock — T01-T03.** Export `BAD_FRAME_PROBE_MS`,
`FILE_ARM_MS`, `DERIVE_MS`; keep both sides of each window; turn the tautology
into a second read and the literal `true` into a `didNotThrow`. 147 s → ~47 s,
of which 100.9 s is four production timers idling. S each. Test: the same
assertions, faster. Unblocks: items 2-13's inner loop.

**2. The eight browser test bugs — T07.** `budget` v4→v6, `hand`'s non-existent
admin, `sealed`/`pq-*`'s 26-char regex and pre-click `joinPage`, `identity`'s
monkey patch, `mobile`'s skip-link, `maps`' control guest — fix or delete per
§7 Q8. Five REAL defects are only visible through these suites, and a real red
looks like a test red today. M total. Test: each suite green, or its remaining
red named. Unblocks: items 6, 7, 12's browser proof.

**3. `budgetKey` under the lock — G01.** A locked getter or a passed-down
snapshot (§7 Q7). The only defect a `-race` run with a sweeper fails today, and
CI gates on it (`build.yml:379-387`). S. Test: race8's two-goroutine
`spend`/`leave` probe, red before, green after. Unblocks: the `-race` leg.

**4. The pair reset, once — P01, P06-P10.** One `resetPair(peer)` clearing
`sentId`, `desc`, `pending`, `appPending`, `keys`, `gen`; `onmessage = null`
beside every `onclose = null`; a recently-left tombstone. Permanent pair deaths
and ghost peers, three reachable from one lost frame. M. Test: the race1/race8
probes, which fail on the pre-fix tree. Unblocks: items 5-6.

**5. The handshake's own awaits — P02, P03, P05, R05.** `issueClaim` re-checks
`auth.n` and the chain after `makeClaim`; `sealedSigned` checks `peer.gen`;
`wGen` becomes room-scoped; `setRoot` stamps the room. P05 is "the room refuses
a correct passphrase"; P02 drops an admin silently. M. Test:
`probeB`/`probeC`/`probeE` as node tests plus "`claimFor()` can announce step
1". Unblocks: believing any claim/root result in a mixed room.

**6. The invisible neighbour — S01, S02, S06 (+S04's guard).** `posForget`
follows peer membership, not `points`; the sweep at `roomworld.ts:1581-1583`
calls `posForgetPlaces` (`8f3353e` fixed `worldLeave(true)` and left this
caller); `applySeat` forgets on admission; a refusal records its counter. The
worst user-visible defect, three one-line changes. S. Test:
`world`/`pos-rate`/`presence-box` plus the missing assertion — a peer with a
matching part is `drawn()` and named. Unblocks: the REAL browser family.

**7. Voice reach both ways — S03.** Restore the attach `setVoiceReach` removed,
or gain-gate (§7 Q2): the HEAD commit fixed the order, this is the other
direction. M. Test: `megaphone-e2e` plus a node step-on/step-off asserting a
live sender both ends. Unblocks: Q2's ruling.

**8. The privacy six — M01-M06.** Re-read cam/mic/freeze after the await; a
request token in `startShare`; the picker checks a call exists. S each. Test:
race4's probes as node tests plus one browser case per device. Unblocks: nothing
— ship beside item 5, not after the refactors.

**9. The identity store, one write path — I01-I04, I06, plus `resetDevice`'s
missing revocation** (`UNFUCK-PLAN.md` #4). `loadPins` rewrites the re-keyed
rows then sweeps; a retried delete carries `(last,serial)` or is awaited before
the put; `resetDevice` revokes the label's key or the reopened old `fp`. Every
path here loses a user's security decision on reload. M. Test: race6's
`p1`/`p5`/`p6`/`p9` plus a reset with an empty label asserting a revocation row.
Unblocks: believing the pin list.

**10. Room lifecycle — R01-R04.** `enterRoom`'s tail re-checks
`state.leaving`/the room after the last await; `handle` drops frames while
leaving; `connectWS` stops resetting the ladder; `roommode` ignores a `joined`
for a room that is gone. The same rule as item 5, in the module owning "which
room am I in". M. Test: `probeG`/`probeD`/`probeE` plus a ladder assertion.
Unblocks: a door join under load being one state.

**11. The script bridge, one validator per kind — X02-X09.** §7 Q1 decides
`emit`/`say`; name/npc are mechanical; `/world/` gets its Go test, not a dedup
(§7 Q9). S+M. Test: one case per kind — a value the frame accepts is one the
page adopts. Unblocks: `map`/`wam` meaning something for scripted maps.

**12. Floor and panels — U01-U04, U11-U13.** Scope `.hq-head` to `#hand-queue`;
paint the panel by delta; a `wired` flag; a stats generation; add
`#waiting-banner` or delete the branch. `floor`'s admin failure needs the head
fix *and* §7 Q6. M. Test: `floor-e2e` with a non-host case, `sidepanel-test`
with a detach-modelling stub (it misses the reload today,
`sidepanel-test.mjs:101`), stats-after-leave. Unblocks: a trustworthy
`floor`/`hand`/`presence-box` trio.

**13. Dead weight, one pass — §3.6.** 16 fields/slots, 3 beacons, 4 exports, 3
dead markup ids, the docs pass D01-D11. Each is a grep and often a non-test, and
leaving them makes the next reader trust a counter nothing asserts. M. Test: the
gate + `suite-list-test` + `readme:check`. Unblocks: nothing functional.

**14. Structural debt, last or never — N09, M09, P13, N08.** `e2eApp`, the
typed `Pipeline`, `sealedpaint.ts`, `state.waiting`'s single writer. The only
items that move a measurement (gate pin 835→600, boot 1232→938); none fixes a
user-visible defect. Green tree or not at all.

## 6. What is verified clean

Do not re-walk these; each has a probe or a read behind it at `a3141a5`.

- Handshake happy path and pair counters: `seal-burst`, `dispatch-gate`,
  `seat-flag`, `wait-record`, `claim-chain`, `pass-clock`, `identity-bundle`
  pass; `applySeat`/`sealedOnWait`/`sealedOnGate` order synchronously by
  highest counter. `roomkey.ts` `settle` is idempotent; `sealedOnIdentity`
  validates `sid` before writing `peer.pub.id` (`race1`).
- `worldEnter`'s four awaits re-check `gen`/`leaving` immediately after
  (`roomworld.ts:404,418,420`); a stale `movePart` cannot install a map; the
  rAF never runs on a destroyed view; `follow` is stopped by `worldLeave`
  (`follow.ts:355-365`) (`race3`).
- `posForgetPlaces` keeps `seqIn`/`seqOut`; `1euro` 12/12, `move` 13/13.
  `posOnMessage`/`posSend` have no suspension point, so the counter cannot
  tear; `remotePoints()` is consumed synchronously; `paintPresence` copies
  before iterating; one frame increments one drop reason (`race5`).
- Two `enableMic` build one `AudioContext` (`devices.ts:1008-1010`); a stopped
  track never reaches a sender (`look.ts:2327`); `adoptCam` after `leave` does
  not resurrect a camera (`race4` L/N/P/Q).
- `paintNav` is guarded by `navWired`; `pickClick` validates against the
  current box list; `setTiles` draws synchronously; `startScript`'s `close()`
  removes the message listener (`race7`). `state.peers` is never mutated while
  iterated in this slice; `dropPeers` snapshots keys (`signaling.ts:45`).
- All 32 scripting bounds pins equal the code; `pinlist.ts:40-48` caps match
  `banlist.ts:34-35`; `claim/3` matches `claimchain.ts:182` and `gate.ts:94`;
  `ENC_MAX` matches `signaling.go:23` (`q7`, `q8`).
- `menu.ts:186-226` `wirePicks` is the model of compare-before-write;
  `stats.ts:768` `setText` is the pattern the rest should copy (`q5`).
- The phase-0 gate: go vet, `go test`, `-race` with no skip, artifacts, readme,
  tsc, eslint, prettier, 100/100 node, build, selftest 47/47, smoke 1/1.

## 7. Decisions only the user can make

**Q1. `emit`/`say`: is the frame or the page right?** (a) Frame strict — it
requires `JSON.parse` / `typeof string` before sending, so a bad payload is the
script's own console error. (b) Page lenient — accept raw text; the wire already
carries `d` as text and re-bounds it. **Recommend (a).** The page is the trust
boundary and is already the stricter end in all four kinds (q6 #5-8); loosening
it moves a script's mistake onto the wire, which the bounds exist to prevent.
Cost: a live `emit(name,'hello')` works by accident today and would need its
payload serialised — that call is already being dropped.

**Q2. Audio out of earshot: detach or gain-gate?** (a) Detach, as
`setRouted`/`setVoiceReach` do now — no renegotiation, but the detach has no
matching attach (S03). (b) Keep the sender and write the gain to 0 — a silent
stream on the wire, one rule, `applyGain` already exists. **Recommend (b) for
the earshot edge, (a) for a pair that leaves the room.** The RTP continuing is
the smaller cost than a bug that took two commits to half-fix; and (b) makes
S03's fix "delete `setVoiceReach`'s detach arm".

**Q3. `mapstate` on a part move: bug or intent?** (a) Bug — clear `WA.state`.
(b) Intent — a part is a map of one room and a `WA.state` table is the room's.
**Recommend (b), and it is already true:** `stReset` runs only when `!keep`
(`roomworld.ts:702-710`), `stSeed` re-seeds, and `roomworld.ts:640-646` states
the rule. The only defect is `mapStateStats`, which no reset clears even on a
real leave (X11). Add the part-move case to `mapstate-test` so intent is pinned.

**Q4. Is the door/part split final?** (a) A door names a part; a map that is a
whole room is a room change, and the door says which (what `630cc14` landed).
(b) One destination kind only. **Recommend (a).** `code-flow.md` §6.6 predicts
both spellings, `door`/`follow`'s failures are the two encodings disagreeing,
and the branch is merged. What is missing is a test: one fixture whose door
names a room, one that names a part, both landing where they say with
`partFrom` reflecting the door used (also W01's assertion).

**Q5. The pin-store migration: rewrite on load, or dual-read for ever?**
(a) Rewrite — `loadPins` puts the re-keyed row, deletes the old key, sweeps.
(b) Dual-read for ever. **Recommend (a):** (b) is what the tree does and it is
how a take-back reverts silently (I01); a migration that never completes is a
permanent second source of truth. `moveLegacy:624-634` models the safe path.

**Q6. The room's maker and the admin role.** (a) The maker is its admin, as
`gate` already grants for a rooted id. (b) Admin only by claim chain, so a
lobby-made room has none until claimed. **Recommend (a)** — `gate` proves the
maker holds the root on one path, so the paths disagree; that is an
inconsistency, not a design. If (b), both `floor` and `hand` must stop
asserting an admin the room cannot have.

**Q7. `budgetKey`: lock it or snapshot per frame?** (a) `h.budgetKeyOf(p)`
takes `h.mu`. (b) Snapshot `room`/`leaveRoom` once in `routeFrame`.
**Recommend (a)** — `hub.go:461-483` already documents the snapshot rule and
`budgetKey` was missed; a locked getter keeps it in one place at a lock the
frame path already takes.

**Q8. The eight red browser suites: fix or delete?** (a) Fix all.
(b) Delete the two whose premise is wrong (`maps`' control guest, `mobile`'s
skip-link) and fix the rest. **Recommend (b)** — those two assert what the
product deliberately does not do; the other six are real test bugs on features
that need the gate.

**Q9. The `/world/` guard's two copies.** (a) Keep both, pinned by a Go test
that extracts and compares the bodies. (b) Generate one from the other.
**Recommend (a)** — the copy is a security property and `zone_script_test.go`
proves the shape.

## 8. The numbers

| area | rows | proven | inferred | unproven |
|---|---|---|---|---|
| P2P | 20 | 12 | 8 | 0 |
| ROOM | 6 | 5 | 0 | 1 |
| WORLD | 12 | 4 | 4 | 4 |
| POS | 6 | 4 | 1 | 1 |
| MEDIA | 12 | 7 | 5 | 0 |
| ID | 6 | 5 | 0 | 1 |
| SCRIPT | 12 | 3 | 9 | 0 |
| UI | 13 | 7 | 6 | 0 |
| GO | 1 | 1 | 0 | 0 |
| WIRING | 10 | 5 | 5 | 0 |
| DOCS | 11 | 10 | 0 | 1 |
| TESTS | 8 | 8 | 0 | 0 |
| **total** | **117** | **71** | **38** | **8** |

By severity: high 25, med-high 2, med 27, low-med 1, low 53, trivial 9.

**How to read the unproven fraction.** 8 of 117 rows (6.8%) are the reporting
agent's own `UNPROVEN`; 38 more (32%) are *inferred* — read off the shipped
lines with no execution. They mean different things. An unproven row is a claim
the agent could not drive: four (W01-W04) are world-path control flow whose
interleaving is ordinary but unexecuted, one (R06) is half-proven, one (S04) is
narrowed in §3.3, two (I05, D11) are mechanics with no live trigger. An
inferred row is usually a priced refactor, where the risk is "is this worth
doing", not "is this true"; those carry line counts and test pins.

The defects that hurt sit in the proven column: all 25 high rows and 26 of 27
high + med-high rows are proven. The one exception is R05: its two writes are
proven by probe, the chain consequence is read off `gate.ts:321-331,462-466`
and not driven end to end. S06's line is inferred from the sweep but its
user-visible effect is browser-proven in `e2e-ownership.md` (`world`,
`pos-rate`, `presence-box`), which is why it is marked proven here — a
promotion the report itself supports, not one I invented. So the summary is not
"7% unverified" but "the defects that hurt are proven; the unverified third is
mostly the price list".

**The dedup.** The sixteen reports carry ~158 candidate rows (45 race, 113
quality); this table keeps 117. About 40 rows collapse because two or more
reports name one site — the seven `up.*` slots, the five `worldStats` fields,
the `onmessage` guard in race2/race8, the device-picker pair, the handshake
restarts, `/world/`. §3 names every instance inside its cluster, so nothing is
lost by merging. Nothing a report called proven was dropped for space.

**False and not-worth-it.** 24 lines in §4: 12 are the reports' own
retractions, 12 are "measured, then dropped". Against the sixteen reports'
candidate counts that is a ~16% withdrawal rate — the same as
`sweep-triage.md`'s 16/64. Nothing in §4 was promoted into §2 afterwards.

**Cross-report disagreements, and how §3/§4 decided:**

1. `race5`'s headline ("`posForgetPlaces` keeps the stream") vs
   `UNFUCK-PLAN.md` Phase 1 and `e2e-ownership.md` #1: both right at different
   sites — `worldLeave(true)` was fixed by `8f3353e`, the avatar sweep at
   `roomworld.ts:1581-1583` still calls `posForget`. Item 6 takes the sweep.
2. `race5 #4` vs `race3`'s clean list: late frames are filtered by
   `awayPart`/`samePlace`, so S04 narrows to a peer whose frame names **no**
   part; kept unproven.
3. `q2 #7`/`#13` ("use `proved()`") vs its own detail (too strict): a naming
   hazard, not a change (§4 #12).
4. `q3` on `worldStats.frames` vs its own "not worth doing": folded into the
   W06 row (the five unread fields), not a separate item.
5. `q5 #5` (`updateStats` re-parents rows) vs its risk note: U07 (the `updateStats` re-parent row) keeps size M.
6. `q7 #19` (`docs/E2E.md:8`): may describe a pre-merge tree — unproven.
7. `race8 B` and `race2 #3` are one missing `onmessage` guard: merged into P10,
   R03 the room-side instance, §3.1 #7 the mechanism.
8. `q1 #1` (`sendState` unassigned) is a defect, not dead weight — N01 keeps
   it; §4 #13 separates the seam from its one missing slot.

---

## Still open

- The two triage agents' verdicts (`quality-triage.md`, `quality-triage-2.md`,
  `race-triage.md`) did not exist when this was written, so §2's status column
  is each reporting agent's own and §4's retractions are the reports' own. If
  triage contradicts a row, §3's cluster membership and §5's ordering are the
  things to re-check first; the row identities are stable.
- Two of the 117 rows are low-confidence by construction and are marked so:
  R06 (half-proven, `race2 #6`) and R05 (writes proven, chain consequence
  read off `gate.ts:321-331,462-466`, not driven end to end).
- §5 items 8 and 9 depend on user decisions Q2 and Q5 respectively before they
  can be sized honestly; item 2 depends on Q8.
