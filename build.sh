#!/bin/sh
# The one build sequence. The Makefile, the workflow and a person at a shell all
# call this script; nothing else knows how to make a bundle, a wasm module or
# the packed archive.
#
# The five build artifacts are generated and gitignored: nothing under static/
# but its source, and nothing under packed/ but the README that lets
# `//go:embed packed` compile. That is deliberate. git cannot merge a binary, so
# a committed artifact takes one side of a merge whole, and a branch that
# changes static/ without regenerating it leaves the committed copy stale the
# moment it lands. Out of the tree, neither can happen — and the cost is that
# `go build .` alone is no longer a complete build, which is paid once, in one
# line, by the binary itself (see the README in packed/).
#
#   ./build.sh            everything: the artifacts from source, then
#                         bin/stanze and bin/selftest. Needs Node (and an npm
#                         install), a wasi-sdk clang, and Go. This is `make`.
#   ./build.sh artifacts  the five artifacts only, from source, after a change
#                         to client/, cmd/pqwasm or tools/fewasm.
#   ./build.sh binaries   bin/stanze and bin/selftest from the artifacts that
#                         are already there. Go only; it does not make them, so
#                         it refuses rather than packing a missing client.
#
# One stage can also be run alone:
#
#   ./build.sh client | wasm | fe | pack
#
# A stage never reimplements another: `artifacts` is exactly
# `client wasm fe pack`, and `all` is `artifacts binaries`. Nothing reimplements
# a check either: the filter's own tools/fewasm/build.sh makes the module and
# tools/fe-check.mjs proves the pair, both called from here.
#
# The wasi-sdk the filter is compiled with is pinned in
# tools/fewasm/wasi-sdk.env — one version, one checksum, beside the build.sh
# that consumes them — and tools/fewasm/wasi-sdk.sh fetches it when the tree
# has no local copy. No other file spells that URL. The filter tier is
# tools/fewasm/tier, the one place it is written.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
cd "$here"

# --- toolchains -------------------------------------------------------------
# GO may name a toolchain; a Go beside the tree wins over one on the PATH.
if [ -z "${GO:-}" ]; then
	if [ -x "$here/../tools/go/bin/go" ]; then
		GO="$here/../tools/go/bin/go"
	elif command -v go >/dev/null 2>&1; then
		GO=$(command -v go)
	else
		echo "no go toolchain found; install Go or set GO=/path/to/go" >&2
		exit 1
	fi
fi

export GOFLAGS="${GOFLAGS:--mod=readonly}"
export CGO_ENABLED=0
# A checkout that keeps its module and build caches beside the tree gets them;
# a normal clone uses the Go defaults and never writes outside its own cache.
if [ -d "$here/../tools/gopath" ]; then
	[ -n "${GOPATH:-}" ] || export GOPATH="$here/../tools/gopath"
	[ -n "${GOMODCACHE:-}" ] || export GOMODCACHE="$GOPATH/pkg/mod"
	[ -n "${GOCACHE:-}" ] || export GOCACHE="$here/../tools/gocache"
fi

# find_node sets NODE and succeeds when a node can be found. Every stage but
# `pack` needs one: the bundle is esbuild's and the filter's pair is checked in
# node before it is packed.
find_node() {
	if [ -n "${NODE:-}" ]; then
		return 0
	fi
	if [ -x "$here/../node/bin/node" ]; then
		NODE="$here/../node/bin/node"
	elif command -v node >/dev/null 2>&1; then
		NODE=$(command -v node)
	else
		return 1
	fi
}

# The commit the page reports. GIT_COMMIT overrides; a tree with no git history
# (a release tarball) writes unknown and the label stays hidden.
commit_id() {
	printf '%s\n' "${GIT_COMMIT:-$(git -C "$here" rev-parse --short HEAD 2>/dev/null || echo unknown)}"
}

# --- stages -----------------------------------------------------------------

# static/app.js: the page is one script tag, so the TypeScript tree becomes one
# bundle with esbuild.
stage_client() {
	find_node || { echo "no node found; set NODE=/path/to/node" >&2; exit 1; }
	if [ ! -x "$here/client/node_modules/.bin/esbuild" ]; then
		echo "client dependencies are missing; run: npm --prefix client install" >&2
		exit 1
	fi
	( cd "$here" && "$NODE" client/build.mjs )
}

# static/pq.wasm: the key agreement half of the client, Go built to WebAssembly.
# Its digest is written beside it in the same step, and `pack` and the server's
# -static-dir loader refuse a module the record does not name
# (internal/artifact). Writing the record here and nowhere else is what makes
# it a record of this build: a module left by an older one does not match it,
# and a contributor who rebuilds only the module gets a refusal, not a ship.
# The writer is cmd/record and not sha256sum: the bytes are hashed by the same
# Go code that checks them, so the writer and the reader cannot disagree about
# a record format.
stage_wasm() {
	# The output is rewritten in place, and `go build -o` does not truncate a file
	# it replaces: a build that lands on a larger previous module leaves its tail
	# bytes behind, and the page then refuses to instantiate a module whose bytes
	# are a valid wasm plus a stray tail. Remove first, so the file is exactly
	# what this build emitted.
	rm -f static/pq.wasm
	GOOS=js GOARCH=wasm "$GO" build -trimpath -buildvcs=false -ldflags "-s -w" -o static/pq.wasm ./cmd/pqwasm
	"$GO" run -trimpath -buildvcs=false ./cmd/record static/pq.wasm
}

# static/fe.wasm and static/fe.q8: the packing filter. Its builder needs a clang
# with the wasm32-wasip1 target, which is the pinned wasi-sdk and nothing else.
stage_fe() {
	tier=$(cat "$here/tools/fewasm/tier")
	if [ -z "${FE_CC:-}" ]; then
		if [ -x "$here/../tools/wasi-sdk/bin/clang" ]; then
			FE_CC="$here/../tools/wasi-sdk/bin/clang"
		elif [ -n "${WASI_SDK_DIR:-}" ] && [ -x "$WASI_SDK_DIR/bin/clang" ]; then
			FE_CC="$WASI_SDK_DIR/bin/clang"
		else
			# No local sdk: fetch the pin. This is the only step in the whole
			# build that touches the network, and it is skipped when a clang is
			# already there.
			sdk="${WASI_SDK_DIR:-$here/../tools/wasi-sdk}"
			echo "no wasm clang for the filter; fetching the pinned wasi-sdk into $sdk" >&2
			WASI_SDK_DIR="$sdk" "$here/tools/fewasm/wasi-sdk.sh" "$sdk" >&2
			FE_CC="$sdk/bin/clang"
		fi
	fi
	TIER="$tier" CC="$FE_CC" "$here/tools/fewasm/build.sh" "$here/tools/fewasm/out" >/dev/null
	cp "$here/tools/fewasm/out/fe.wasm" static/fe.wasm
	cp "$here/tools/fewasm/engine/weights/fe.q8" static/fe.q8
	# The bake's own record of which tier produced the module goes with it: the
	# page never reads it, but tools/fe-check.mjs does, to prove the module and
	# the tier in tools/fewasm/tier agree. It is generated like the module it
	# describes, and gitignored with it.
	cp "$here/tools/fewasm/out/fe.tier" static/fe.tier
	# The builder leaves the debug and name sections in; the page never reads
	# them and they double the module.
	FE_STRIP="$(dirname "$FE_CC")/llvm-strip"
	[ -x "$FE_STRIP" ] && "$FE_STRIP" --strip-all static/fe.wasm
	# The pair is checked before it is packed: tools/fe-check.mjs proves the
	# module and fe.q8 initialise together and cut the tier that was asked for
	# (a mismatch is one line in a corner of a page and nothing anywhere
	# else), and tools/fe-gain.mjs measures what the pair does to the audio
	# (the voice's level, the bed removed, one frame in per frame out).
	# FE_TIER_FILE points at the bake's own record, which is removed with the
	# rest of out/.
	if find_node; then
		FE_TIER="$tier" FE_TIER_FILE="$here/tools/fewasm/out/fe.tier" \
			"$NODE" "$here/tools/fe-check.mjs" || exit 1
		"$NODE" "$here/tools/fe-gain.mjs" || exit 1
	fi
	rm -rf "$here/tools/fewasm/out"
}

# packed/static.tgz: the client as one deterministic gzip compressed tar that
# the server embeds.
stage_pack() {
	if [ ! -s "$here/static/app.js" ] || [ ! -s "$here/static/fe.wasm" ] || [ ! -s "$here/static/pq.wasm" ]; then
		echo "the client artifacts are missing; run ./build.sh artifacts" >&2
		exit 1
	fi
	"$GO" run -trimpath -buildvcs=false ./cmd/pack
}

# bin/stanze and bin/selftest. The commit stamp is compiled in with -X, so the
# binary says which commit it was built from and no file in the tree has to.
#
# The artifacts are generated and gitignored, so this stage checks for them
# rather than making them: a `binaries` run against a checkout that never ran
# `artifacts` would link the placeholder README in and produce a binary whose
# every start prints one line. Failing here names the command at the point the
# mistake was made. `go build .` on its own still succeeds on purpose — that is
# the promise, and the binary is the thing that explains itself.
stage_binaries() {
	if [ ! -s "$here/packed/static.tgz" ]; then
		echo "no client artifacts in this tree; run ./build.sh artifacts first" >&2
		exit 1
	fi
	id=$(commit_id)
	mkdir -p bin
	"$GO" build -trimpath -buildvcs=false -ldflags "-s -w -X main.commitID=$id" -o bin/stanze .
	"$GO" build -trimpath -buildvcs=false -ldflags "-s -w -X main.commitID=$id" -o bin/selftest ./cmd/selftest
	ls -l bin
}

# Every artifact from source, in dependency order.
stage_artifacts() {
	stage_client
	stage_wasm
	stage_fe
	stage_pack
}

case "${1:-all}" in
client) stage_client ;;
wasm) stage_wasm ;;
fe) stage_fe ;;
pack) stage_pack ;;
binaries) stage_binaries ;;
artifacts) stage_artifacts ;;
all)
	# Artifacts first, always, from source: an artifact is not in git, so a
	# build that skipped this stage would be compiling whatever the last run in
	# this checkout left behind. Regenerating costs a wasm compile and a
	# bundle, and it is the only way `./build.sh` cannot ship a stale page.
	stage_artifacts
	stage_binaries
	;;
*)
	echo "usage: $0 [all|artifacts|client|wasm|fe|pack|binaries]" >&2
	exit 2
	;;
esac
