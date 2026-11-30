#!/bin/sh
# The invariants that replaced the drift check.
#
# Under option C (#125) the build artifacts are generated and gitignored, so an
# artifact cannot be stale in git: there is nothing in git to be stale. What can
# still go wrong is the shape itself, and each of those is silent:
#
#   - someone force-adds an artifact back (git add -f static/app.js), which
#     returns the tree to the state where a merge takes one side of a binary
#     whole and main ships a bundle nobody regenerated;
#   - someone deletes a .gitignore entry, so the next ordinary `git add .` picks
#     an artifact up;
#   - someone adds an artifact to the image or the build by path, which is the
#     same mistake wearing a hat;
#   - the embed is turned back into a file pattern (`//go:embed
#     packed/static.tgz`), which is a compile error on a fresh clone and
#     therefore no message at all.
#
# This checks all four and nothing else. It needs no Node, no wasi-sdk and no
# artifacts: it reads the index and the ignore rules, so it runs in CI in
# seconds and at a shell before a commit. The proof that the artifacts are what
# their source makes is now `./build.sh artifacts && go build .`, which the
# fresh-clone job runs from a real clone — that is where a byte comparison
# belongs, and it is no longer a comparison against git.
#
#   tools/artifacts-check.sh          check
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
cd "$here"

artifacts="static/app.js static/pq.wasm static/pq.wasm.sha256 static/fe.wasm static/fe.q8 static/fe.tier packed/static.tgz"

fail=0

for f in $artifacts; do
	if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then
		echo "artifacts: $f is tracked; the artifacts are generated, so remove it from the index:" >&2
		echo "    git rm --cached $f" >&2
		fail=1
	fi
	# --no-index because git never reports a tracked file as ignored, which is
	# exactly the contradiction this line has to catch.
	if ! git check-ignore --no-index -q "$f"; then
		echo "artifacts: $f is not ignored; .gitignore has to keep it out of the tree" >&2
		fail=1
	fi
done

# The placeholder is what lets `//go:embed packed` compile in a clone with no
# artifacts, and the compile is what lets the binary print its one line. Losing
# it turns the legible failure back into "no matching files found".
if ! git ls-files --error-unmatch packed/README >/dev/null 2>&1; then
	echo "artifacts: packed/README is not tracked; it is the file that lets //go:embed packed compile" >&2
	fail=1
fi

# The embed must name the directory and not a file. A file pattern is a compile
# error before any of our code runs, so a "clear message" cannot be printed by
# it however the rest of the tree changes. DONE.md is embedded as a file and is
# tracked, so a file pattern is not wrong in itself: what is wrong is one that
# names an artifact.
embeds=$(grep -rhn '^//go:embed' --include=*.go . | sed 's/^[0-9]*://; s/^\/\/go:embed *//')
if printf '%s\n' "$embeds" | grep -qE 'static/|\.tgz|^packed/.+'; then
	echo "artifacts: a //go:embed names a generated artifact:" >&2
	printf '%s\n' "$embeds" | sed 's/^/    /' >&2
	echo "    the client archive is embedded as the directory packed/, whose README keeps the pattern matching" >&2
	fail=1
fi

if [ "$fail" != "0" ]; then
	cat >&2 <<'EOF'

The artifacts are generated and gitignored. Nothing that ships may be in git,
because git cannot merge a binary: a committed artifact takes one side of a
merge whole, and a branch that changes static/ without regenerating it leaves it
stale the moment it lands.

    ./build.sh artifacts     make all five from source
    go build .               then this works
EOF
	exit 1
fi

echo "artifacts: none tracked, all ignored, embed placeholder present"
