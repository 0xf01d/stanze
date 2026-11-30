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

.PHONY: all build artifacts artifacts-check binaries stages client wasm fe pack selftest run test typecheck lint deps format readme readme-check smoke tabmute tabeffects sealed wam gate world maps door vuln check clean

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

# One real browser, one real join. Fails on the first uncaught exception.
smoke:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) node tools/smoke.js

# Two browsers in one room, and the microphone on a hidden tab: the gain, the
# button, the peer's view and the return, which the smoke of one page can not see.
tabmute:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) node tools/tabmute-e2e.js

# Two browsers, a mask and a blur on: a hidden tab keeps sending the drawn
# (masked) track and never hands the raw camera to peers, while the microphone
# on a hidden tab still mutes.
tabeffects:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) node tools/tabeffects-e2e.js

# Two browsers in a sealed room: handshake, media frames, sealed chat, audit.
sealed:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) node tools/pq-browser-e2e.js

# One browser, a room saved as a .wam world: the tmj it names is drawn.
wam:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) node tools/wam-e2e.js

# Two browsers, one room, the passphrase changed mid call.
gate:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) node tools/gate-e2e.js

# Two browsers on one map: the world contract, case by case.
world:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) WORLD_ROOM=$(WORLD_ROOM) node tools/world-e2e.js

# The map behaviours a ported WorkAdventure map relies on, one fixture room to a
# case: the floorLayer split, animated tiles, a scroll factor, an ellipse area.
maps:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) node tools/map-e2e.js

# A door carries a guest to another room and lands them on its start area.
door:
	@test -n "$(PW)" || { echo "set PW to the playwright-core directory (see README)"; exit 1; }
	PATH=$(NODEBIN):$$PATH PW=$(PW) ROOMSBASE=$(ROOMSBASE) OUTDIR=$(OUTDIR) node tools/door-e2e.js

# What a normal check runs: the artifact invariants, the types, the lint, the
# readme table, then the browser. The invariants first: if an artifact is back
# in git, nothing below proves what it looks like it proves.
check: artifacts-check typecheck lint readme-check smoke

# bin/ and the five artifacts. The artifacts are generated, so this is a real
# clean: what is left is what git holds, and the next build remakes everything.
clean:
	rm -rf $(BIN) static/app.js static/pq.wasm static/fe.wasm static/fe.q8 \
		static/fe.tier packed/static.tgz
