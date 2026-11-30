# Race hunt 4 — media devices, effects, tracks

Commit `a3141a5`. Read-only; nothing in the tree was modified. Scratch in
`/tmp/opencode/race4/` (`probe*.mjs`).

All findings below were **proved** by driving the real modules through
`client/tools/pair-harness.mjs` with the browser globals stubbed, then forcing a
specific interleaving with hand-resolved promises. Each probe is named. Nothing
here is inferred from reading alone.

The shared root of F1 and F2: **a decision about the live track is read before
an `await`, and the continuation never re-reads it.** `adoptCam`/`adoptMic`
write `state.camTrack`/`state.micTrack` unconditionally after they resume, so the
last promise to settle wins, regardless of what the guest or the host decided
while it was in flight.

---

## F1 — `switchDevice` puts a camera back on the sender after `disableCam` turned it off

**`client/src/audio/devices.ts:265-266`** (`const wasOn = state.cam; await adoptCam(track)`),
**`:803`** (`state.camTrack = track`), against **`:989-1004`** (`disableCam`).

`switchDevice` reads `wasOn` *before* the permission prompt and the comment at
`:267` says a switch "never changes the on and off choice of the call" — but that
guard only covers the case where the camera was **already** off. It does not
cover a `disableCam` that lands *during* the switch.

Interleaving (click the camera picker, then the camera button):

1. `onDevicePicked('video', 'dev-2')` → `switchDevice` → `await adoptCam`.
2. `await askKind` parks on `getUserMedia` (the browser shows the device prompt).
3. Guest presses the camera button → `disableCam()`: `state.cam = false`,
   `state.camTrack = null`, `lookStop()`, the old track is stopped,
   `paintSelfCam(false)`.
4. The prompt resolves. `adoptCam` resumes at `:803` and writes
   `state.camTrack = <new track>`; `:809-821` adds it to `state.outStream` and
   `publishTrack(track)` → `attach` → `replaceTrack`.
5. `:831` stops the *old* track (already stopped). Nothing stops the new one.

Trigger: the device picker dropdown in the toolbar/join card, then the camera
button before the OS/browser device prompt is answered.

Observed (probe 6, check **R**, with a routed pair so `attach` is not gated):

```
replaceTrack journal: [{"kind":"video","track":null,"ready":null},
                       {"kind":"video","track":"second-cam","ready":"live"}]
out=second-cam:live   cam=false   sender=second-cam:live
```

The journal is the whole story: `disableCam` handed the sender `null`, and the
in-flight `adoptCam` handed it `second-cam` afterwards.

What a user/peer observes: the camera tile is dark and the button reads off, but
the camera light is on and **the peer receives live video**. Probe 5 check **G3**
adds a second half: the next press of the camera button reuses that orphan with
`newPrompts=0` — no permission prompt, so the guest gets no second chance to
notice.

Severity: **high** (privacy — video the user believes is off reaches every peer
in earshot).

Proof: probe6.mjs **R**; probe5.mjs **G2**, **G3**. Browser-side reproduction
would be: open the device picker, choose a second camera, press the camera button
before answering the prompt, then read `chrome://webrtc-internals` for a live
outbound video track.

---

## F2 — a mute or deafen that lands during the permission prompt is undone

**`client/src/audio/devices.ts:873-874`** (`if (!state.micTrack && !(await openInput('audio'))) return; state.mic = true;`)
and **`:980-981`** (`enableCam`), against **`:891-900`** (`disableMic`) and
**`:989-1004`** (`disableCam`).

`enableMic`/`enableCam` test `state.micTrack`/`state.camTrack` *before* the
`await`, then set `state.mic = true`, `state.micGain.gain.value = 1` and
`micTrack.enabled = true` unconditionally after it.

Interleaving, microphone (this is the one with a hostile trigger):

1. Guest clicks the mic button → `enableMic()` → `openInput('audio')` →
   `getUserMedia` parks.
2. A host sends the sealed `mute` command → `handshake.ts:1229`
   `disableMic(false)` → `state.mic = false`, `micGain.gain.value = 0`. (Same
   path: `setDeaf(true)`, `setMicPlace(true)` for an audience zone,
   `setAway(true)` for a tab hide — all four use `disableMic`.)
3. The prompt resolves → `enableMic` resumes at `:874` and sets
   `state.mic = true` and `micGain.gain.value = 1`.

Observed (probe 3, check **A**): `state.mic=true (host asked for off) gain=1`.
Checks **E** and **F** show the plain button variant for both devices.
Checks **M-ish** / **G** show the same for `disableCam` (see F1).

Trigger: any of the four `disableMic` callers landing during a `getUserMedia`
prompt. The host-mute one is the sharpest — the guest never touched a button.

What a peer observes: the guest's voice returns, and the guest's own tile shows
the mic as on, after the host was told it was muted. The host has no way to tell.

Severity: **high** (privacy — a host moderation action is silently reversed).

Proof: probe3.mjs **A**, **E**, **F**. Note this is the *hardest* one to hit in a
browser because the prompt is short; it needs a slow device or a second prompt
stacked behind the first. The interleaving is deterministic once the prompt is
held open, which the probe does.

---

## F3 — a double-click on share builds two captures, and the orphan survives `stopShare`

**`client/src/audio/screen.ts:144-197`** (`startShare` has no "already sharing"
guard and no request token), specifically **`:155`** `await getDisplayMedia` and
**`:161`** `state.screen = display`.

There is no `if (state.screen) return;` at the top and nothing that discards a
result whose request is no longer current. Each call overwrites
`own.screenSource`, `state.screen` and `state.screenTile`.

Interleaving (double-click `share-btn`, `boot.ts:1134-1135`, which reads
`state.screen` — still null on both clicks):

1. Click 1 → `startShare` → `getDisplayMedia` #1 opens a picker.
2. Click 2 → `startShare` → `getDisplayMedia` #2 opens a second picker
   (`state.screen` is still null, so the branch takes `startShare` again).
3. Both resolve. The later one wins `state.screen`; the earlier stream is
   dropped on the floor — it is in no state field, so nothing can stop it.

Observed (probe 7, check **S**):

```
S prompts asked   = 2
S state.screen    = share-2
S share-1 track   = live          after Promise.all
S after stopShare: share-1=live  share-2=ended
S -> orphaned capture still live: share-1
```

What a user/peer observes: the guest clicks "stop share", the tile disappears and
the button reads "share screen", but **the screen is still being captured** and
that capture is never stopped for the rest of the tab's life. The orphaned
`MediaStream` is unreferenced by any page state, so even `leave()`
(`room.ts:407-414`, which only stops `state.screen`) cannot reach it.

Severity: **high** (privacy — an unrecoverable screen capture that the UI says is
off).

Proof: probe7.mjs **S**. In a browser this is two clicks on the share button; the
second picker is visible, which is why it is easy to hit.

---

## F4 — a share whose picker resolves after `leave()` attaches to nothing and keeps capturing

**`client/src/audio/screen.ts:155-161`** against **`client/src/room/room.ts:407-414`**.

`leave()` stops `state.screen` **if it is set**. A share that is still awaiting
`getDisplayMedia` has `state.screen === null`, so `leave()` stops nothing; the
picker then resolves into a page with no call.

Interleaving:

1. Guest clicks share → `getDisplayMedia` parks on the picker.
2. Guest clicks leave → `leave('')`: `stopTracks(state.screen)` is a no-op
   because `state.screen` is null; `state.room = ''`, `state.outStream = null`,
   `state.peers.clear()`.
3. The picker resolves → `state.screen = display`
   (`screen.ts:161`), `replaceScreenTrack(video)` iterates zero peers, a screen
   tile is built on a stage that `leave()` just emptied, `sendState()` fires.

Observed (probe 7, check **T**):

```
T at leave(): state.screen=null  -> leave stops nothing, the picker is still open
T after leave: state.screen=set room="" capture=live
```

Worse than F3 in one respect: the page is back in the lobby with
`state.leaving` still true, so the guest can no longer reach `stopShare` through
the toolbar (the button lives on the call bar), and `state.screen` is truthy
while no call exists. The capture runs until the tab closes.

Trigger: press share, then press leave (or open a door, which leaves) before
answering the picker. Also reached by the "This tab stopped sharing" case
resolving after a leave.

Severity: **medium-high** (privacy; capture with no call and no way to stop it
from the visible UI).

Proof: probe7.mjs **T**. The `leave()` teardown is copied verbatim from
`room.ts:407-414` in the probe, so this is a faithful reading of that function.

---

## F5 — two concurrent `lookRestart` build two pipelines; the loser's clock and canvas track are never stopped

**`client/src/video/look.ts:2536-2565`**, and the guard at **`:229`**
(`if (state.lookPipe) return;` inside `lookStart`, *before* two `await`s:
`video.play()` at `:240` and `lookPublish` at `:338`).

`lookStart` guards on `state.lookPipe`, but `state.lookPipe` is only assigned at
`:300`, after `await video.play()`. Two `lookRestart` calls that both see
`state.lookPipe === null` both pass the guard at `:2539` / `:2557` and both build
a canvas, a capture stream and a worker clock at `:339`.

Interleaving (`lookRestart` is called without `await` from `boot.ts:413/420/433`,
the menu rows, and `adoptCam:829`):

1. `lookRestart()` #1 → `lookStart` → `await video.play()` parks.
2. `lookRestart()` #2 (another effect row, or a camera switch) → `lookStart`,
   guard at `:229` still sees `state.lookPipe === null`, builds a second
   pipeline → assigns `state.lookPipe` at `:300`.
3. #1 resumes, assigns `state.lookPipe` at `:300` **over** #2's pipe. Pipeline
   #2 is now unreachable: nothing holds a reference to it, `lookStop` cannot
   find it, and its worker clock at `:339` keeps ticking `lookDraw` forever
   (the `state.lookPipe === p` check at `:348` then makes it a no-op that still
   burns a tick per frame).

Observed (probe 3, check **K**; probe 7, check **U**):

```
K clocks=2 liveClocks=2 canvasTracks=2 live=2 sendersCarry=1
U pipelines built  = 2 clocks, 2 canvas tracks
U after leave(): live clocks=2 live canvas tracks=2
U -> leave() terminates none of them: true
```

Note **U**: `leave()` (`room.ts`) nulls `state.lookPipe`/`state.lookOut` and
`state.outStream` but never calls `lookStop`, so even the *reachable* pipeline's
worker is leaked across a leave, and the orphan is unreachable by design.

What a peer observes: one sender gets one of the two drawings and never blinks,
so this is invisible on the wire. The cost is local: one extra 30 Hz worker, one
extra canvas, one extra captured track, per lost race, for the life of the tab.

Severity: **medium** (resource leak / battery, not a privacy break; the sender
tracks are handled correctly by `lookPublish`, which swaps all of them in one
act).

Proof: probe3.mjs **K**, probe7.mjs **U**. In a browser: click two effect rows
quickly on a cold pipeline (before the first has painted) and then
`performance.getEntriesByType` / a `Worker` count in devtools.

---

## F6 — turning freeze off during `freezeShot` turns the freeze back on

**`client/src/video/look.ts:2421-2438`** (`setFreeze(true)`), against
**`:2440-2455`**.

`setFreeze(true)` awaits `freezeShot()` at `:2429` (which itself awaits
`video.play()` and up to 20 × 25 ms at `:2366`), then sets `state.freeze = true`
and `own.freezeTrack` at `:2434-2435`. `setFreeze(false)` guards only on
`on === !!state.freeze`, which is still `false` while the still is being taken,
so the off path runs and returns `true`, and then the pending on completes and
re-latches.

Interleaving (the freeze checkbox, `boot.ts:822-825`, is a plain toggle):

1. Guest ticks freeze → `setFreeze(true)` → `freezeShot` → `await v.play()`
   (parks; on a slow first frame this is up to ~500 ms at `:2366`).
2. Guest unticks it → `setFreeze(false)`: `state.freeze` is still false so the
   `on === !!state.freeze` early-return at `:2423` does **not** fire; it runs the
   off path, clears the timer, `lookPublish(lookCamera())`, returns `true`.
   `boot.ts` then does not restore the checkbox because `ok` was true.
3. The still completes → `state.freeze = true`, `own.freezeTrack = track`,
   `lookPublish(track)`.

Observed (probe 5, check **I2**):

```
I2 midFreeze=false offReturned=true onReturned=true finalFreeze=true stillHeld=true
```

What a peer observes: the guest unticks freeze, sees the checkbox now unchecked
(`boot.ts` did not reset it), believes they are live, and **the peers keep
receiving the still frame**. The reverse of the usual freeze bug — the user
thinks they are live while the picture is frozen.

Severity: **medium** (a stale frame reaches peers while the UI says live; not a
raw-frame leak, since the still is what was already on the wire).

Proof: probe5.mjs **I2**. Reproducible in a browser by ticking and unticking
freeze within the camera's first-frame latency.

---

## Checked and found clean (stated so they are not re-hunted)

- **`AudioContext` created before an await, never closed on the losing path.**
  Two concurrent `enableMic` do **not** build two contexts: `buildAudio`
  (`devices.ts:1008-1010`) assigns `state.audioCtx` *before* its only await
  (`setNoise` at `:1016`), so the second `adoptMic` sees `state.audioCtx` set.
  Probe 4 check **L** measured `contexts=1`.
- **A stopped track sitting on a sender.** Probes 6 **P** and **Q** route a real
  pair (`presence.setRouted`) and run a camera switch under an effect and a
  freeze-then-switch. The sender ended up carrying `cam-Q2:live` /
  `canvas-4:live`; **no** stopped track reached a sender. `lookPublish` swaps
  every camera sender in one act (`look.ts:2327-2337`), which is why.
- **`adoptCam` resolving after `leave()` resurrecting a camera.** Probe 4
  **N**: `state.camTrack === null` after the await, because `leave()` sets it
  null and `adoptCam` does not re-add when `state.outStream` is null. (The
  *track* is stopped by `leave()`. This is the one place the "no re-check" family
  happens to be safe — by accident, not design.)
- **`setNoise` lost update** (`audio.ts:327-367`): the `await makeDenoiseNode`
  before the graph rewire does have no generation check, but both callers
  (`boot.ts:794-801`, `:806-812`) `await` it directly from a `change` handler and
  the engine row is disabled while `denoiseOn`, so I could not construct a
  reachable double-entry without a scripted page. **UNPROVEN** — listed only so a
  browser pass can try fast toggling of the noise switch with a cold worklet.

---

## Summary

| # | Site | Severity | Verified |
|---|------|----------|----------|
| F1 | `devices.ts:265-266,803` vs `989-1004` | high | yes (probe6 R) |
| F2 | `devices.ts:873-874,980-981` vs `891-900` | high | yes (probe3 A,E,F) |
| F3 | `screen.ts:144-197` (no guard/token) | high | yes (probe7 S) |
| F4 | `screen.ts:155-161` vs `room.ts:407-414` | medium-high | yes (probe7 T) |
| F5 | `look.ts:2536-2565,229` | medium | yes (probe3 K, probe7 U) |
| F6 | `look.ts:2421-2438` vs `2440-2455` | medium | yes (probe5 I2) |
