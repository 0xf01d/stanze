package main

import (
	"os"
	"path/filepath"
	"testing"

	"stanze/internal/artifact"
)

// cmd/record is what ./build.sh wasm runs after it builds the module. It is the
// writer of the record the packer and the loader read, so the one property that
// matters is that its output is accepted by them: a writer and a reader that
// disagree ship a build that fails at pack, or worse, one that passes.

func TestRecordWritesWhatTheCheckReads(t *testing.T) {
	dir := t.TempDir()
	module := filepath.Join(dir, artifact.PQModule)
	data := []byte("\x00asm\x01\x00\x00\x00a module\n")
	if err := os.WriteFile(module, data, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := record(module); err != nil {
		t.Fatalf("record: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, artifact.PQRecordName))
	if err != nil {
		t.Fatalf("no record beside the module: %v", err)
	}
	// The exact text sha256sum would write, so an operator can compare by eye.
	if want := artifact.PQRecordLines(data); string(raw) != want {
		t.Fatalf("record = %q, want %q", raw, want)
	}
	if err := artifact.CheckPQModule(dir); err != nil {
		t.Fatalf("the check refuses the record its own writer made: %v", err)
	}
}

func TestRecordRefusesWhatItCannotRecord(t *testing.T) {
	dir := t.TempDir()
	empty := filepath.Join(dir, artifact.PQModule)
	if err := os.WriteFile(empty, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := record(empty); err == nil {
		t.Fatal("recorded an empty module")
	}
	other := filepath.Join(dir, "app.wasm")
	if err := os.WriteFile(other, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := record(other); err == nil {
		t.Fatal("recorded a module under a name the check never reads")
	}
	if err := record(filepath.Join(dir, "absent.wasm")); err == nil {
		t.Fatal("recorded a module that is not there")
	}
}
