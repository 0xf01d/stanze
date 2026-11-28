#!/bin/sh
# Drift check: regenerate every build artifact from source and fail on any
# difference from the committed bytes.
#
# This is what makes committed artifacts safe rather than a hazard. #99 was a
# committed static/app.js that disagreed with client/src and shipped anyway: no
# check compared the two. Here they are compared, byte for byte, on every push.
#
# What it proves:
#   - each artifact is what its source produces, today, in this tree, so a
#     hand-edited bundle cannot slip in and a source change that was not
#     rebuilt is red;
#   - packed/static.tgz is the pack of the committed static/, so the archive the
#     server embeds is the archive the tree describes;
#   - every artifact is tracked, so nothing that ships exists on one machine
#     only;
#   - no artifact is tracked and ignored at the same time, which is the
#     contradiction that let #99 through.
#
# It is exactly `./build.sh artifacts` followed by a diff, so the check and the
# build cannot say different things. It needs the toolchains that make the
# artifacts — Go, Node with an install, a wasi-sdk clang — because that is the
# only way to regenerate them. That is the price of committed artifacts, and it
# is paid in CI, never by someone who only runs `go build`.
#
#   tools/drift.sh          check, and print what differs
#   tools/drift.sh --fix    regenerate and leave the result for a commit
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"

fix=0
[ "${1:-}" = "--fix" ] && fix=1

artifacts="static/app.js static/pq.wasm static/fe.wasm static/fe.q8 packed/static.tgz"

# A tree without a node cannot make the comparison honest, so it says so rather
# than passing quietly.
if [ -z "${NODE:-}" ]; then
	if [ -x "$here/../node/bin/node" ]; then
		NODE="$here/../node/bin/node"
	elif command -v node >/dev/null 2>&1; then
		NODE=$(command -v node)
	else
		echo "drift: no node; the client bundle cannot be regenerated" >&2
		exit 2
	fi
fi
export NODE

echo "drift: regenerating $artifacts from source"
./build.sh artifacts

if [ "$fix" = "1" ]; then
	echo "drift: artifacts regenerated; commit them with the source change"
	exit 0
fi

fail=0
for f in $artifacts; do
	if ! git -C "$here" ls-files --error-unmatch "$f" >/dev/null 2>&1; then
		echo "drift: $f is not tracked; the artifacts are committed, so add it" >&2
		fail=1
		continue
	fi
	if ! git -C "$here" diff --quiet -- "$f"; then
		echo "drift: $f differs from its source" >&2
		fail=1
	fi
	# Either state is defensible, both at once is what shipped #99: a stale
	# bundle sat in the index while the rule said it was generated. --no-index
	# is required because git never reports a tracked file as ignored, which is
	# exactly the case that has to be caught here.
	if git -C "$here" check-ignore --no-index -q "$f" 2>/dev/null; then
		echo "drift: $f is tracked and ignored at the same time; remove it from .gitignore" >&2
		fail=1
	fi
done

if [ "$fail" != "0" ]; then
	cat >&2 <<'EOF'

The committed artifacts do not match what their source produces. That is the
#99 mistake: a bundle in the tree that is not the bundle the source makes, so a
build from git is wrong while the deployment is right.

Run ./build.sh artifacts and commit the result with the source change:

    ./build.sh artifacts
    git add static/app.js static/pq.wasm static/fe.wasm static/fe.q8 \
            packed/static.tgz
    git commit

If the diff names an artifact whose source did not change, the artifact was
edited by hand: regenerate it instead of keeping the edit.
EOF
	exit 1
fi

echo "drift: every artifact matches its source"
