#!/bin/sh
# The complexity gate: is any one Go function too tangled to read at a glance?
#
#   tools/gocyclo.sh [tree]      # default: the tree this script is in
#
# Exit 0 is the tree inside the budget, 1 is a function over it (gocyclo's own
# status for a non-empty set), and anything else is the scan itself failing. The
# scanner's status is passed through whole for the same reason govulncheck.sh
# does: a gate that cannot tell "found one" from "could not run" is a gate
# someone deletes.
#
# gocyclo counts cyclomatic complexity the usual way: 1 plus one per `if`,
# `for`, `case`, `&&` and `||`. It does not count a nested function literal
# against its parent, which is what the issue's own AST walk did, so the two
# numbers differ a little on the same function (handleWS is 26 there, 30 here).
# The threshold is set on this measure, not the issue's.
#
# Version and threshold come from tools/gocyclo.env, the one place they are
# written. There is no ignore list beyond cmd/pqprobe and test files, and no
# per-line suppression: a function that needs an exemption is a function to
# split, and #209's whole point is that the number is visible.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
env_file="$here/tools/gocyclo.env"
[ -f "$env_file" ] || { echo "no $env_file" >&2; exit 1; }
# shellcheck disable=SC1090
. "$env_file"
: "${GOCYCLO_VERSION:?GOCYCLO_VERSION missing from $env_file}"
: "${GOCYCLO_OVER:?GOCYCLO_OVER missing from $env_file}"

target=${1:-$here}
[ -d "$target" ] || { echo "no such tree: $target" >&2; exit 1; }
cd "$target"

# A Go beside the tree wins over one on the PATH, the same rule build.sh and
# govulncheck.sh use, so the gate builds the scanner with the compiler the tree
# is built with.
if [ -z "${GO:-}" ]; then
	if [ -x "$here/tools/go/bin/go" ]; then
		GO="$here/tools/go/bin/go"
	elif command -v go >/dev/null 2>&1; then
		GO=$(command -v go)
	else
		echo "no go toolchain found; install Go or set GO=/path/to/go" >&2
		exit 1
	fi
fi

# A binary of its own, beside the tree with the pin in its path the way
# tools/govulncheck does: a bump fetches a new one instead of reusing the old,
# and CI can cache on the pin.
bindir=${GOCYCLO_BIN:-$here/tools/gocyclo/$GOCYCLO_VERSION}
bin="$bindir/gocyclo"
if [ ! -x "$bin" ]; then
	echo "installing gocyclo@$GOCYCLO_VERSION" >&2
	mkdir -p "$bindir"
	GOBIN="$bindir" GOFLAGS= "$GO" install "github.com/fzipp/gocyclo/cmd/gocyclo@$GOCYCLO_VERSION"
fi

set +e
"$bin" -over "$GOCYCLO_OVER" -ignore "${GOCYCLO_IGNORE:-}" .
code=$?
set -e
case "$code" in
0) echo "gocyclo: no function over $GOCYCLO_OVER" ;;
1) echo "gocyclo: functions over $GOCYCLO_OVER above; split them or say why in a commit" >&2 ;;
*) echo "gocyclo exited $code: the scan itself failed, and that is not a pass" >&2 ;;
esac
exit "$code"
