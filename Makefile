# Thin wrapper. Every target that builds something calls ./build.sh, which is
# the one copy of the build sequence: nothing here knows how a bundle, a wasm
# module or the archive is made.
#
# `make` is optional. `go build .` needs neither make nor this file, and neither
# does `./build.sh`.

GO ?= go
BIN ?= bin
# node's directory, for the targets that put it on the PATH for a tool.
NODEBIN ?= $(patsubst %/node,%,$(shell command -v node 2>/dev/null))
PW ?=
ROOMSBASE ?= http://127.0.0.1:8095

.PHONY: all build artifacts binaries stages client wasm fe pack selftest run test typecheck lint deps format readme readme-check drift smoke tabmute sealed wam gate world maps door check clean

all: build selftest

# From the committed artifacts: Go only, nothing downloaded, no tracked file
# touched. This is `go build .` plus the self test binary.
build:
	./build.sh binaries

# Regenerate the artifacts from source after a change to client/, cmd/pqwasm or
# tools/fewasm. Needs Node and a wasi-sdk clang; commit the result.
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

# The committed artifacts against their source: the check CI runs on every
# push, and the one that makes committed artifacts trustworthy.
drift:
	tools/drift.sh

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

# What a normal check runs: the artifacts against their source, the types, the
# lint, the readme table, then the browser. Drift first: if the committed
# artifacts are wrong, nothing below them proves anything.
check: drift typecheck lint readme-check smoke

# bin/ only. The artifacts are tracked, so deleting them is not a clean, it is
# a checkout away from being able to build.
clean:
	rm -rf $(BIN)
