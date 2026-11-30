package main

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// packCommand is the real packer: `cmd/pack` as `build.sh pack` runs it, with
// the fixture directory and the output in place of static/ and packed/.
func packCommand(t *testing.T, src, out string) *exec.Cmd {
	t.Helper()
	goBin, err := exec.LookPath("go")
	if err != nil {
		t.Skipf("skip: no go on PATH to run the packer: %v", err)
	}
	cmd := exec.Command(goBin, "run", "-trimpath", "-buildvcs=false", "./cmd/pack", "-src", src, "-out", out)
	return cmd
}

// sha256Hex is the digest a record names.
func sha256Hex(data []byte) string {
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

// The one place an artifact can be swapped for another is between the build
// step that made it and the step that packs it: `build.sh wasm` writes
// static/pq.wasm and `build.sh pack` puts every file under static/ into the
// archive, and until now pack checked only that pq.wasm was not empty (the blue
// report's F3). A stale module left by an older build, or one edited in place,
// shipped without a word, and that module is the key agreement.
//
// The fix is a record beside the module: `build.sh wasm` writes
// static/pq.wasm.sha256, `build.sh pack` and `loadAssets` refuse a module whose
// hash is not the recorded one, and these tests drive the real packer and the
// real loader to prove both refusals and that an honest pair still ships.

// packDir packs a fixture directory with the real packer. It returns its
// combined output and whether it succeeded.
func packDir(t *testing.T, src, out string) (string, bool) {
	t.Helper()
	cmd := packCommand(t, src, out)
	combined, err := cmd.CombinedOutput()
	return string(combined), err == nil
}

// sha256File is the record's own format: the hex digest and two spaces before
// the name, the shape `sha256sum static/pq.wasm` writes.
func sha256File(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return sha256Hex(data)
}

// fixtureStatic copies the tree's own static/ into a temporary directory: the
// packer and the loader name every file of the client, so the fixture is the
// client and not a stub of it. pq.wasm is replaced by a small stand-in with the
// wasm magic, which is enough for every check here (none of them runs it) and
// keeps the copy cheap. The test skips on a tree that never built the client,
// the way the artifact-gated tests do.
func fixtureStatic(t *testing.T) string {
	t.Helper()
	needPack(t)
	src := t.TempDir()
	err := filepath.WalkDir("static", func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel("static", p)
		if err != nil {
			return err
		}
		if rel == "pq.wasm" || rel == "pq.wasm.sha256" || rel == "fe.tier" {
			return nil
		}
		to := filepath.Join(src, rel)
		if d.IsDir() {
			return os.MkdirAll(to, 0o755)
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(to, data, 0o644)
	})
	if err != nil {
		t.Fatalf("copy static/: %v", err)
	}
	if err := os.WriteFile(filepath.Join(src, "pq.wasm"), []byte("\x00asm\x01\x00\x00\x00honest\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	writeRecord(t, src)
	return src
}

// writeRecord writes the module's record the way build.sh wasm does.
func writeRecord(t *testing.T, src string) {
	t.Helper()
	rec := sha256File(t, filepath.Join(src, "pq.wasm")) + "  pq.wasm\n"
	if err := os.WriteFile(filepath.Join(src, "pq.wasm.sha256"), []byte(rec), 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestPackRefusesAModuleTheRecordDoesNotName is the F3 refusal. An honest
// directory packs; a module edited after its record was written does not, and
// the packer says which file and why, with the archive left absent so a build
// cannot step around the refusal with an older one.
func TestPackRefusesAModuleTheRecordDoesNotName(t *testing.T) {
	src := fixtureStatic(t)
	out := filepath.Join(t.TempDir(), "static.tgz")
	if log, ok := packDir(t, src, out); !ok {
		t.Fatalf("an honest directory was refused: %s", log)
	}
	if st, err := os.Stat(out); err != nil || st.Size() == 0 {
		t.Fatalf("the honest pack wrote no archive: %v", err)
	}

	// The edit a poisoned cache step or a stale build makes: the module is not
	// the one the record names.
	if err := os.WriteFile(filepath.Join(src, "pq.wasm"), []byte("\x00asm\x01\x00\x00\x00poisoned\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	out2 := filepath.Join(t.TempDir(), "static.tgz")
	log, ok := packDir(t, src, out2)
	if ok {
		t.Fatalf("a module the record does not name was packed")
	}
	if !strings.Contains(log, "pq.wasm") || !strings.Contains(log, "sha256") {
		t.Fatalf("the refusal does not name the module and the record: %q", log)
	}
	if _, err := os.Stat(out2); err == nil {
		t.Fatalf("a refused pack left an archive behind at %s", out2)
	}
}

// TestPackRefusesAModuleWithNoRecord is the stale-tree case: a module from a
// build before the record existed, or one whose record was deleted. Packing it
// would be the same silent ship, so a missing record is refused the same way.
func TestPackRefusesAModuleWithNoRecord(t *testing.T) {
	src := fixtureStatic(t)
	if err := os.Remove(filepath.Join(src, "pq.wasm.sha256")); err != nil {
		t.Fatal(err)
	}
	out := filepath.Join(t.TempDir(), "static.tgz")
	log, ok := packDir(t, src, out)
	if ok {
		t.Fatal("a module with no record was packed")
	}
	if !strings.Contains(log, "pq.wasm.sha256") {
		t.Fatalf("the refusal does not name the missing record: %q", log)
	}
}

// TestPackRefusesAMalformedRecord keeps the record itself a check: a record
// that is not a digest (a human note, a truncated write, a digest for another
// name) is not an excuse to skip the comparison.
func TestPackRefusesAMalformedRecord(t *testing.T) {
	for _, rec := range []string{
		"",
		"not a digest  pq.wasm\n",
		strings.Repeat("0", 64) + "  another.wasm\n",
		strings.Repeat("0", 12) + "  pq.wasm\n",
	} {
		src := fixtureStatic(t)
		if err := os.WriteFile(filepath.Join(src, "pq.wasm.sha256"), []byte(rec), 0o644); err != nil {
			t.Fatal(err)
		}
		out := filepath.Join(t.TempDir(), "static.tgz")
		if log, ok := packDir(t, src, out); ok {
			t.Fatalf("a malformed record %q was accepted: %s", rec, log)
		}
	}
}

// TestLoadAssetsRefusesAModuleTheRecordDoesNotName is the serving half, for a
// deployment that runs -static-dir against a directory somebody edited: the
// directory loader reads the record beside the module and refuses to load a
// module it does not name, so the server does not start with a swapped key
// agreement in the page.
func TestLoadAssetsRefusesAModuleTheRecordDoesNotName(t *testing.T) {
	src := fixtureStatic(t)
	if _, err := loadAssets(src); err != nil {
		t.Fatalf("an honest directory did not load: %v", err)
	}
	if err := os.WriteFile(filepath.Join(src, "pq.wasm"), []byte("\x00asm\x01\x00\x00\x00poisoned\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := loadAssets(src); err == nil {
		t.Fatal("the directory loader served a module the record does not name")
	}
	// And a directory with no record is refused too: the module is the one
	// file whose honesty cannot be assumed.
	if err := os.Remove(filepath.Join(src, "pq.wasm.sha256")); err != nil {
		t.Fatal(err)
	}
	if _, err := loadAssets(src); err == nil || !strings.Contains(err.Error(), "pq.wasm.sha256") {
		t.Fatalf("a directory with no record loaded (%v), want a refusal naming the record", err)
	}
}
