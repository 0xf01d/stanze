#!/bin/sh
# The one build sequence. The Makefile, the workflow and a person at a shell all
# call this script; nothing else knows how to make a bundle, a wasm module or
# the packed archive.
#
# The four build artifacts are committed, so `go build .` works on a fresh
# clone with nothing but Go installed. This script has two jobs:
#
#   ./build.sh            build from the committed artifacts: pack, then
#                         bin/stanze and bin/selftest. Needs Go only, and
#                         leaves every tracked file untouched.
#   ./build.sh artifacts  regenerate the artifacts from source, after a change
#                         to client/, cmd/pqwasm or tools/fewasm. Needs Node
#                         (and once, an npm install) and a wasi-sdk clang, and
#                         the result is committed with the change.
#
# One stage can also be run alone:
#
#   ./build.sh client | wasm | fe | pack | binaries
#
# A stage never reimplements another: `artifacts` is exactly
# `client wasm fe pack`, and tools/drift.sh runs `artifacts` and then a diff
# against git, so the check and the build cannot say different things.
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
# GO may name a toolchain; a Go beside the tree wins over one on the PATH. A
# fresh clone needs neither, because nothing below runs for `go build .`.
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

# find_node sets NODE and succeeds when a node can be found; the artifact
# stages need one, the default build does not.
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
stage_wasm() {
	GOOS=js GOARCH=wasm "$GO" build -trimpath -buildvcs=false -ldflags "-s -w" -o static/pq.wasm ./cmd/pqwasm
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
			# build that touches the network, it is skipped when a clang is
			# already there, and it never runs for `go build .`.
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
	# module is committed, so a clone has to be able to say which bake it holds
	# without having run this stage. tools/fe-check.mjs reads it to prove the
	# module and the tier in tools/fewasm/tier agree.
	cp "$here/tools/fewasm/out/fe.tier" static/fe.tier
	# The builder leaves the debug and name sections in; the page never reads
	# them and they double the module.
	FE_STRIP="$(dirname "$FE_CC")/llvm-strip"
	[ -x "$FE_STRIP" ] && "$FE_STRIP" --strip-all static/fe.wasm
	# The pair is checked before it is packed, and against the tier that was
	# asked for: the module and fe.q8 only work together, and a mismatch is one
	# line in a corner of a page and nothing anywhere else. FE_TIER_FILE points
	# at the bake's own record, which is removed with the rest of out/.
	if find_node; then
		FE_TIER="$tier" FE_TIER_FILE="$here/tools/fewasm/out/fe.tier" \
			"$NODE" "$here/tools/fe-check.mjs" || exit 1
	fi
	rm -rf "$here/tools/fewasm/out"
}

# packed/static.tgz: the client as one deterministic gzip compressed tar that
# the server embeds. Only Go is needed, which is why this stage is also the
# whole of the default build.
stage_pack() {
	if [ ! -s "$here/static/app.js" ]; then
		echo "static/app.js is missing; run ./build.sh artifacts" >&2
		exit 1
	fi
	"$GO" run -trimpath -buildvcs=false ./cmd/pack
}

# bin/stanze and bin/selftest. The commit stamp is compiled in with -X, so the
# binary says which commit it was built from and no file in the tree has to.
stage_binaries() {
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
	# The committed artifacts are current — tools/drift.sh is what guarantees
	# that — so the default path is the archive and the binaries: Go only, no
	# download, no toolchain but the one that is already here.
	stage_pack
	stage_binaries
	;;
*)
	echo "usage: $0 [all|artifacts|client|wasm|fe|pack|binaries]" >&2
	exit 2
	;;
esac
