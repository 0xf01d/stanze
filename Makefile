# Thin wrapper. Every target that builds something calls ./build.sh, which is
# the one copy of the build sequence: nothing here knows how a bundle, a wasm
# module or the archive is made.
#
# `make` is optional. `go build .` needs neither make nor this file, and neither
# does `./build.sh` — but an artifact is generated and gitignored, so a `go
# build .` in a tree that has never been through `make artifacts` links the
# placeholder and the binary prints one line asking for it. `make` is the path
# that always works, and that is the trade option C (#125) made.

GO ?= go
BIN ?= bin
# node's directory, for the targets that put it on the PATH for a tool.
NODEBIN ?= $(patsubst %/node,%,$(shell command -v node 2>/dev/null))
PW ?=
ROOMSBASE ?= http://127.0.0.1:8095

.PHONY: all build artifacts artifacts-check binaries stages client wasm fe pack selftest run test typecheck lint deps format readme readme-check vuln check verify gotest gorace clienttest clean \
	e2e smoke budget identity join tabmute tabeffects water browser mixed-browser quartet relay-quartet relay-nodev join-race \
	presence-box pos-rate screen hand deafen freeze-late mobile whisper sealed pq-mesh pq-file gate-e2e wam world maps door follow megaphone floor callroom omni e2e-all

# CHROME overrides the browser an e2e launches; PW is the playwright-core directory.
CHROME ?=

all: build

# The artifacts and the binaries, in one run: the normal build. It regenerates
# from source every time, because there is no committed copy to fall back on and
# a stale one is the exact fault this shape exists to prevent.
build:
	./build.sh all

# Regenerate the artifacts from source after a change to client/, cmd/pqwasm or
# tools/fewasm. Needs Node and a wasi-sdk clang. Nothing is committed: the
# artifacts are gitignored.
artifacts:
	./build.sh artifacts

# The same, one stage at a time.
stages: client wasm fe pack

binaries:
	./build.sh binaries

client:
	./build.sh client

wasm:
	./build.sh wasm

fe:
	./build.sh fe

pack:
	./build.sh pack

selftest:
	CGO_ENABLED=0 $(GO) build -trimpath -buildvcs=false -ldflags "-s -w" -o $(BIN)/selftest ./cmd/selftest

# Dev server with the relay enabled on loopback.
run: build
	TURN_SECRET=dev-secret TURN_PUBLIC_IP=127.0.0.1 $(BIN)/stanze -listen 127.0.0.1:8095

# Test a server that is already running on ADDR.
test: selftest
	$(BIN)/selftest -addr $${ADDR:-http://127.0.0.1:8095}

# The Go half of the suite, the way CI runs it: the race leg is separate because
# it needs cgo, and a race the plain run cannot see is the one that matters.
gotest:
	CGO_ENABLED=0 $(GO) test -count=1 ./...

gorace:
	CGO_ENABLED=1 $(GO) test -race -count=1 ./...

# The client suite, all 101 scripts, with no browser.
clienttest:
	PATH=$(NODEBIN):$$PATH npm --prefix client test

# Type check the client source.
typecheck:
	PATH=$(NODEBIN):$$PATH client/node_modules/.bin/tsc -p client/tsconfig.json

lint:
	PATH=$(NODEBIN):$$PATH client/node_modules/.bin/eslint client

# The invariants of the generated-artifact shape: none tracked, all ignored, the
# embed placeholder present. Needs no toolchain and no artifacts, and it is what
# replaced the drift check: an artifact that is not in git cannot be stale, so
# what is left to check is that it stays out.
artifacts-check:
	tools/artifacts-check.sh

# Known advisories against a dependency this tree calls. Not in `check`: it
# reads vuln.go.dev live, and a check that needs the network is one a
# contributor offline cannot run. CI runs it on every push, which is where the
# gate belongs; this target is the same script, so the local answer and the
# pipeline's answer cannot differ.
vuln:
	tools/govulncheck.sh

# Refresh the line counts in client/README.md; a module that is missing from
# the table is named and the target fails.
readme:
	PATH=$(NODEBIN):$$PATH node client/tools/overview.mjs --write

# Fail if a count is stale or a module has no row yet. Runs in `check`.
readme-check:
	PATH=$(NODEBIN):$$PATH node client/tools/overview.mjs --check

# Report dev dependencies that are behind the registry. Versions in
# client/package.json are exact and take the update from this output.
deps:
	PATH=$(NODEBIN):$$PATH npm --prefix client outdated || true

format:
	PATH=$(NODEBIN):$$PATH client/node_modules/.bin/prettier --write "client/src/**/*.ts" client/build.mjs client/eslint.config.mjs

# --- the browser suites -----------------------------------------------------
#
# Every suite lives in tools/e2e/, and every suite has a target here. The
# targets share one body (`e2e` below, which fills E2E and runs it through the
# runner), so a single target and `e2e-all` can not drift into two commands and
# a suite's name is written once, in tools/e2e/run-all.js.
#
# `make e2e-all` runs the whole folder one after another and does not stop at
# the first red: `tools/e2e/run-all.js` prints a SUITE / RESULT / TIME line per
# suite and a summary, and exits nonzero if any failed. A subset by name is
# `node tools/e2e/run-all.js whisper world`; the single-suite targets below are
# one make invocation each (two in one invocation would disagree about which
# suite the shared body runs).

E2E := PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) \
	WORLD_ROOM=$(WORLD_ROOM) CHROME=$(CHROME)

# e2e is the one body every suite target calls. It refuses to run without PW
# rather than launching without the browser this tree is testing.
e2e:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	$(E2E) node tools/e2e/run-all.js $(E2E_SUITES)

# One real browser, one real join. Fails on the first uncaught exception.
smoke: E2E_SUITES = smoke
smoke: e2e

# The passphrase attempt budget is not a free reset on reload.
budget: E2E_SUITES = budget
budget: e2e

# The identity, the pin and the handle survive a reload in a real browser.
identity: E2E_SUITES = identity
identity: e2e

# The homepage, one join, from every window size that counts.
join: E2E_SUITES = join
join: e2e

# The microphone on a hidden tab: the gain, the button, the peer's view, the return.
tabmute: E2E_SUITES = tabmute
tabmute: e2e

# Two browsers, a mask and a blur on: a hidden tab keeps sending the drawn
# (masked) track and never hands the raw camera to peers, while the microphone
# on a hidden tab still mutes. Not in `check`: it is a media-timing suite, and
# the node gate below carries its logic half.
tabeffects: E2E_SUITES = tabeffects
tabeffects: e2e

# The meter over the map counts from the join, the drink resets it, it fits 360 px.
water: E2E_SUITES = water
water: e2e

# Two users, one room: tiles, media frames, mute, volume, stats, reconnect.
browser: E2E_SUITES = browser
browser: e2e

# One room joined from two engines: two Firefox guests and one Chromium guest.
mixed-browser: E2E_SUITES = mixed-browser
mixed-browser: e2e

# Four guests in one room, all at once: six links.
quartet: E2E_SUITES = quartet
quartet: e2e

# The same four guests with every link through the relay.
relay-quartet: E2E_SUITES = relay-quartet
relay-quartet: e2e

# A room with no camera and no microphone at all still holds every pair.
relay-nodev: E2E_SUITES = relay-nodev
relay-nodev: e2e

# The join/boot race: simultaneous, staggered, and a guest that leaves mid-handshake.
join-race: E2E_SUITES = join-race
join-race: e2e

# The presence line keeps its box: the right column never jumps.
presence-box: E2E_SUITES = presence-box
presence-box: e2e

# How often a remote avatar is actually drawn moving.
pos-rate: E2E_SUITES = pos-rate
pos-rate: e2e

# Screen share: the sharer's tile, and the other guest's copy of it.
screen: E2E_SUITES = screen
screen: e2e

# Raised hands: the button, the queue order and the host command.
hand: E2E_SUITES = hand
hand: e2e

# Deafen closes the microphone, the outgoing camera and every incoming picture.
deafen: E2E_SUITES = deafen
deafen: e2e

# Freeze frame: a still picture reaches a guest who joins afterwards.
freeze-late: E2E_SUITES = freeze-late
freeze-late: e2e

# Phone and tablet: the page fits the screen and a finger can use it.
mobile: E2E_SUITES = mobile
mobile: e2e

# A whisper: a private side conversation a third guest never sees.
whisper: E2E_SUITES = whisper
whisper: e2e

# Two browsers in a sealed room: handshake, media frames, sealed chat, audit.
sealed: E2E_SUITES = sealed
sealed: e2e

# Three guests sealed: unsigned peer, unpinned key, stripped identity refused.
pq-mesh: E2E_SUITES = pq-mesh
pq-mesh: e2e

# Sealed file transfer: offers, chunks, cancel, refuse, SHA-256 match.
pq-file: E2E_SUITES = pq-file
pq-file: e2e

# Two browsers, one room, the passphrase changed mid call.
gate: E2E_SUITES = gate
gate: e2e

# One browser, a room saved as a .wam world: the tmj it names is drawn.
wam: E2E_SUITES = wam
wam: e2e

# Two browsers on one map: the world contract, case by case.
world: E2E_SUITES = world
world: e2e

# The map behaviours a ported WorkAdventure map relies on, one fixture room to a
# case: the floorLayer split, animated tiles, a scroll factor, an ellipse area.
maps: E2E_SUITES = maps
maps: e2e

# A door carries a guest to another room and lands them on its start area.
door: E2E_SUITES = door
door: e2e

# A tap on a guest follows them; a second tap lets go; a guest on another part is
# not followed (#18).
follow: E2E_SUITES = follow
follow: e2e

# The podium is a place: a guest on a map's speaker zone is heard by the room,
# the seats hear it at any distance, and a silent area wins over it.
megaphone: E2E_SUITES = megaphone
megaphone: e2e

# The host gives a raised hand the floor; every page reads the same holder, and
# the hand coming down frees it.
floor: E2E_SUITES = floor
floor: e2e

# A room opened as a call: the grid and no map, and a guest who joins mid-call.
callroom: E2E_SUITES = callroom
callroom: e2e

# Transcription through the fake microphone. Needs static/omni, which this tree
# does not ship: without the model the suite is red, and says so.
omni: E2E_SUITES = omni
omni: e2e

# Every suite in tools/e2e/, one after another, none hidden behind a red.
e2e-all:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	$(E2E) node tools/e2e/run-all.js

# What a normal check runs: the artifact invariants, the types, the lint, the
# readme table, then the browser. The invariants first: if an artifact is back
# in git, nothing below proves what it looks like it proves.
check: artifacts-check typecheck lint readme-check gotest clienttest smoke

# The whole gate: what `check` runs, plus the race leg, the build and the
# selftest that drives a real server. This is the one to run before a commit
# that touches the protocol, the media path or the runtime, and the one a fresh
# agent should run once to know the tree it has.
#
# A red here is only readable on an idle box: the browser suites and the
# client's timing tests both fail under load, and `reports/navigator.md` §7 says
# which suites are environmental on a shared machine.
verify: artifacts-check typecheck lint readme-check gotest gorace clienttest build selftest
	@$(BIN)/stanze -listen 127.0.0.1:8171 -turn-port 0 -static-dir static >/tmp/stanze-gate.log 2>&1 & \
	 pid=$$!; sleep 2; $(BIN)/selftest -addr http://127.0.0.1:8171; rc=$$?; \
	 kill $$pid 2>/dev/null; wait $$pid 2>/dev/null; exit $$rc

# bin/ and the five artifacts. The artifacts are generated, so this is a real
# clean: what is left is what git holds, and the next build remakes everything.
clean:
	rm -rf $(BIN) static/app.js static/pq.wasm static/pq.wasm.sha256 \
		static/fe.wasm static/fe.q8 static/fe.tier packed/static.tgz
