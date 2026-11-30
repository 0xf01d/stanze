// Command record writes the digest of one built artifact beside it, so the
// step that packs or serves it can refuse a file this record does not name.
//
// build.sh wasm runs `go run ./cmd/record static/pq.wasm` right after it builds
// the module. The record is `sha256sum`'s own format (`<hex>  pq.wasm`), and
// tools/artifacts-check.sh reads the file's existence and its ignore rule. The
// check itself is internal/artifact, the same code cmd/pack and the server's
// -static-dir loader run, so the writer, the packer and the server share one
// reader.
package main

import (
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"stanze/internal/artifact"
)

func main() {
	flag.Usage = func() {
		fmt.Fprintln(os.Stderr, "usage: record <path/to/pq.wasm>")
		fmt.Fprintln(os.Stderr, "writes <path>.sha256 beside it, the record ./build.sh wasm and the packer read")
	}
	flag.Parse()
	if flag.NArg() != 1 {
		flag.Usage()
		os.Exit(2)
	}
	if err := record(flag.Arg(0)); err != nil {
		fmt.Fprintln(os.Stderr, "record:", err)
		os.Exit(1)
	}
}

// record writes the module's record. The module must be the one artifact the
// name says it is: the record is read by name (artifact.PQRecordName), so a
// record written for a file under another name would check nothing.
func record(module string) error {
	if filepath.Base(module) != artifact.PQModule {
		return fmt.Errorf("the module must be named %s, not %s", artifact.PQModule, filepath.Base(module))
	}
	data, err := os.ReadFile(module)
	if err != nil {
		return err
	}
	if len(data) == 0 {
		return fmt.Errorf("%s is empty: there is no artifact to record", module)
	}
	out := filepath.Join(filepath.Dir(module), artifact.PQRecordName)
	return os.WriteFile(out, []byte(artifact.PQRecordLines(data)), 0o644)
}
