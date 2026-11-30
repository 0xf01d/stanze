// Package artifact is the integrity check for the client's one load-bearing
// wasm module. It lives here and not in package main so the packer (cmd/pack)
// and the server (loadAssets) run the same code: a check written twice is a
// check that can disagree with itself.
package artifact

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// PQModule is the one file whose honesty this server and its packer check: the
// key agreement the page runs in WebAssembly. The step that builds it
// (build.sh wasm) writes a record beside it, PQModule+RecordSuffix, and both
// the step that packs the client (cmd/pack) and the loader that serves a
// directory (-static-dir, loadAssets) refuse a module the record does not name.
//
// Why a record and not a signature: the threat is a stale or edited artifact
// inside a deployment (a leftover from an older build, a poisoned cache step),
// and the record is written in the same step that makes the bytes, so nothing
// can be older than it and two builds of one source agree. It does not stop a
// build that rewrites both, which is why the archive also carries the module's
// checksum to the page (see docs/ARTIFACT_INTEGRITY.md); what it does stop,
// loudly, is every path where the two got out of step.
const (
	PQModule     = "pq.wasm"
	RecordSuffix = ".sha256"
	// PQRecordName is the record's name inside the client directory. The
	// packer keeps it out of the archive: it is the build's record, not a file
	// the page asks for.
	PQRecordName = PQModule + RecordSuffix
)

// CheckPQModule reads the record beside the module and compares the module's
// digest to it. dir is the client directory. An error is a refusal: the
// caller (cmd/pack, loadAssets) must not continue with the module.
//
// The record is one line, `<hex>  pq.wasm`, the format `sha256sum` writes, so
// an operator can read it and compare it by hand; cmd/record writes it from
// this package's own hasher, so the writer and this check cannot disagree.
func CheckPQModule(dir string) error {
	recordPath := filepath.Join(dir, filepath.FromSlash(PQRecordName))
	raw, err := os.ReadFile(recordPath)
	if err != nil {
		return fmt.Errorf("%s is missing: it is the record %s must match (./build.sh wasm writes it, and ./build.sh artifacts writes both)", PQRecordName, PQModule)
	}
	want, err := ParsePQRecord(string(raw))
	if err != nil {
		return fmt.Errorf("%s: %v (remake it with ./build.sh wasm)", PQRecordName, err)
	}
	data, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(PQModule)))
	if err != nil {
		return fmt.Errorf("%s is missing: build it first (./build.sh wasm)", PQModule)
	}
	sum := sha256.Sum256(data)
	if got := hex.EncodeToString(sum[:]); got != want {
		return fmt.Errorf("%s does not match %s: the module is %s, the record names %s (a stale or edited module; rebuild with ./build.sh wasm)", PQModule, PQRecordName, got[:16], want[:16])
	}
	return nil
}

// ParsePQRecord is one line of the record format: 64 lowercase hex digits, two
// spaces, the module's base name. Anything else is refused, because a record
// that cannot be read is not a record that agrees.
func ParsePQRecord(text string) (string, error) {
	line := strings.TrimSpace(text)
	i := strings.IndexAny(line, " \t")
	if i < 0 {
		return "", fmt.Errorf("no digest and name in %q", line)
	}
	digest := line[:i]
	name := strings.TrimSpace(line[i:])
	if len(digest) != 64 || strings.ToLower(digest) != digest {
		return "", fmt.Errorf("the digest is not 64 lowercase hex digits: %q", digest)
	}
	for _, c := range digest {
		if !strings.ContainsRune("0123456789abcdef", c) {
			return "", fmt.Errorf("the digest is not hex: %q", digest)
		}
	}
	if path.Clean(name) != PQModule {
		return "", fmt.Errorf("the record names %q, not %s", name, PQModule)
	}
	return digest, nil
}

// PQRecordLines is the record's text for a module's bytes, in the format
// ParsePQRecord reads. build.sh wasm writes exactly this.
func PQRecordLines(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:]) + "  " + PQModule + "\n"
}
