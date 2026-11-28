#!/bin/sh
# Fetch and verify the wasi-sdk the packing filter is compiled with.
#
#   tools/fewasm/wasi-sdk.sh [dir]     # default: ../tools/wasi-sdk beside the tree
#
# The version and the checksum come from tools/fewasm/wasi-sdk.env, the one
# file that names them, so the script and the pin cannot disagree. Nothing else
# in the tree carries the URL.
#
# A directory that already has a clang is left alone: the download exists for a
# tree without one, not to replace a good toolchain. Set WASI_SDK_FORCE=1 to
# repack an existing directory.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
env_file="$here/wasi-sdk.env"
[ -f "$env_file" ] || { echo "no $env_file" >&2; exit 1; }
# shellcheck disable=SC1090
. "$env_file"

out=${1:-$here/../../tools/wasi-sdk}
if [ -x "$out/bin/clang" ] && [ "${WASI_SDK_FORCE:-0}" != "1" ]; then
	echo "wasi-sdk already at $out ($("$out/bin/clang" --version | head -1))"
	exit 0
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT INT TERM

echo "fetching $WASI_SDK_TAG ($WASI_SDK_VERSION) from $WASI_SDK_URL" >&2
# The tarball is 190 MB and a transfer can drop, so curl retries instead of
# restarting over one lost connection.
curl -fsSL --retry 5 --retry-all-errors --retry-delay 2 \
	--connect-timeout 20 --max-time 900 -o "$tmp/sdk.tar.gz" "$WASI_SDK_URL"

# A changed download fails here, before anything is unpacked: a module built by
# a clang nobody pinned is the thing this check exists to prevent.
echo "$WASI_SDK_SHA256  $tmp/sdk.tar.gz" | sha256sum -c - >/dev/null
echo "checksum ok ($WASI_SDK_SHA256)" >&2

mkdir -p "$out"
tar -xzf "$tmp/sdk.tar.gz" -C "$out" --strip-components=1
test -x "$out/bin/clang"
echo "$("$out/bin/clang" --version | head -1)" >&2
