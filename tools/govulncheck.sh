#!/bin/sh
# The module-vulnerability gate: does anything this tree calls have a known
# advisory against it?
#
#   tools/govulncheck.sh [dir]        # default: the tree this script is in
#
# Exit 0 is nothing to report, 3 is a vulnerability in a symbol this code
# reaches, and anything else is the scan itself failing — a gate that cannot
# tell those apart is a gate someone disables. The scanner's own status is
# returned whole for that reason, rather than folded into 0/1, so CI's log says
# "found" or "could not run" and never leaves a reader guessing which.
#
# The version comes from tools/govulncheck.env, the one place it is written.
# The advisory database does not: govulncheck reads https://vuln.go.dev live,
# because a frozen database reports the advisories that existed on the day
# someone pinned it and nothing after.
#
# A finding is a decision, not a warning. There is no ignore list and no
# -exclude flag here on purpose: silencing an advisory hides the one thing this
# script exists to print, and #68 is explicit that a suppress-to-green gate is
# worse than no gate. If a finding is genuinely not exploitable, say so in a
# commit and bump the dependency, not in a file the next reader never opens.
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
env_file="$here/tools/govulncheck.env"
[ -f "$env_file" ] || { echo "no $env_file" >&2; exit 1; }
# shellcheck disable=SC1090
. "$env_file"
: "${GOVULNCHECK_VERSION:?GOVULNCHECK_VERSION missing from $env_file}"

target=${1:-$here}
[ -d "$target" ] || { echo "no such tree: $target" >&2; exit 1; }
cd "$target"

# GO may name a toolchain; a Go beside the tree wins over one on the PATH, the
# same rule build.sh uses, so the gate runs the compiler the build runs.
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

# The scanner is a binary of its own and not part of go.mod: it is a tool this
# job runs, never something the module requires, so `go mod tidy` cannot add it
# to what ships. It lands beside the tree with the version in its path, the way
# tools/wasi-sdk does, so a bump of the pin fetches a new one instead of
# quietly reusing the old and CI can cache on the pin.
bindir=${GOVULNCHECK_BIN:-$here/tools/govulncheck/$GOVULNCHECK_VERSION}
bin="$bindir/govulncheck"
if [ ! -x "$bin" ]; then
	echo "installing govulncheck@$GOVULNCHECK_VERSION" >&2
	mkdir -p "$bindir"
	GOBIN="$bindir" GOFLAGS= "$GO" install "golang.org/x/vuln/cmd/govulncheck@$GOVULNCHECK_VERSION"
fi

# The real exit status, not one filtered through a pipe: `| tee` would hand back
# tee's, and a scan that found nothing would look exactly like one that crashed.
set +e
"$bin" -version >&2
"$bin" ./...
code=$?
set -e
case "$code" in
0) echo "govulncheck: no vulnerabilities reachable from this tree" ;;
3) echo "govulncheck: findings above; this is a real gate, not a warning" >&2 ;;
*) echo "govulncheck exited $code: the scan itself failed, and that is not a pass" >&2 ;;
esac
exit "$code"
