// Command pack turns the client files into one gzip compressed tar that the
// server embeds. The tar is written with no timestamps, no owner names and a
// sorted order, so the same files always give the same bytes and two builds of
// one commit match.
//
// The format is one gzip member per file rather than one stream over the whole
// tar. It stopped being about git when the archive left the tree (#125): a
// member's bytes depend only on that file, so a rebuild after a one line change
// in app.js rewrites one member and the ones after it in sorted order, and the
// HTTP layer can still read the whole thing as one ordinary tar. One stream
// would put the deflate window a few bytes into the first file and rewrite all
// ten megabytes for the same change — which cost git a delta per client commit
// when the archive was tracked, and still costs the build and the CI upload.
//
// Nothing else about the format changes: same sorted names, same mode, same no
// timestamps, same key.
package main

import (
	"archive/tar"
	"bufio"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"flag"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"sort"

	"stanze/internal/artifact"
)

// notClient is what under static/ is not a client file: the bake's own record
// of the filter tier (build.sh generates it beside the module and
// tools/fe-check.mjs reads it, and the page never asks for it), and the record
// of the key agreement module's digest, which the packer reads to refuse a
// stale or edited pq.wasm. Neither is served, so neither is packed and neither
// is in the bundle key.
var notClient = map[string]bool{"fe.tier": true, "pq.wasm.sha256": true}

func main() {
	src := flag.String("src", "static", "directory of client files")
	out := flag.String("out", "packed/static.tgz", "output archive")
	flag.Parse()

	names := clientFiles(*src)
	sort.Strings(names)
	if len(names) == 0 {
		fail(fmt.Errorf("no files under %s", *src))
	}
	requireFeatures(*src)
	requirePqModule(*src)

	if err := os.MkdirAll(filepath.Dir(*out), 0o755); err != nil {
		fail(err)
	}
	f, err := os.Create(*out)
	if err != nil {
		fail(err)
	}
	defer f.Close()
	bw := bufio.NewWriterSize(f, 1<<20)

	// The bundle key is made here, from the bytes that ship: the client files
	// are hashed and index.html names the hash in its script and style query.
	// A deploy never needs a key commit, and a browser never keeps a bundle
	// from a build before it.
	key := assetKey(*src, names)
	fmt.Printf("key %s\n", key)

	for i, name := range names {
		writeMember(bw, *src, name, key, i == len(names)-1)
	}
	if err := bw.Flush(); err != nil {
		fail(err)
	}
	if err := f.Close(); err != nil {
		fail(err)
	}
	fmt.Printf("packed %d files into %s\n", len(names), *out)
}

// clientFiles lists what goes in the archive: every regular file under src,
// by slash separated name relative to it, with the module's own record of the
// bake left out. The order is the caller's to sort; this only decides the set.
func clientFiles(src string) []string {
	var names []string
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if notClient[rel] {
			return nil
		}
		names = append(names, rel)
		return nil
	})
	if err != nil {
		fail(err)
	}
	return names
}

// requireFeatures refuses to build an archive that would ship a broken page.
// The page fetches these at run time and a missing one is a broken feature only
// the browser notices, so the packer refuses to ship without them.
func requireFeatures(src string) {
	for _, must := range []string{"fe.wasm", "fe.q8", "facemesh/selfie_segmenter.tflite"} {
		p := filepath.Join(src, filepath.FromSlash(must))
		st, err := os.Stat(p)
		if err != nil {
			fail(fmt.Errorf("%s is missing: build the filter first (./build.sh)", p))
		}
		if st.Size() == 0 {
			fail(fmt.Errorf("%s is empty: build the filter first (./build.sh)", p))
		}
	}
}

// requirePqModule refuses to pack a key agreement module that the record
// beside it does not name. The module is the one artifact whose replacement is
// a key stealer, and the record is written by the build step that made the
// bytes, so two builds of one source agree and a stale or edited module does
// not. The check is this package's own (artifact_integrity.go), the same one
// loadAssets runs when it serves a directory.
func requirePqModule(src string) {
	if err := artifact.CheckPQModule(src); err != nil {
		fail(err)
	}
}

// writeMember appends one file to the archive. Flush ends the file's blocks on
// a tar block boundary and Close ends the member; the last file writes the
// archive end marker instead, so the members concatenate into one continuous
// tar stream.
func writeMember(bw *bufio.Writer, src, name, key string, last bool) {
	data, err := os.ReadFile(filepath.Join(src, filepath.FromSlash(name)))
	if err != nil {
		fail(err)
	}
	if name == "index.html" {
		data = keyIndex(data, key)
	}
	zw, err := gzip.NewWriterLevel(bw, gzip.BestCompression)
	if err != nil {
		fail(err)
	}
	tw := tar.NewWriter(zw)
	hdr := &tar.Header{
		Name:     path.Clean(name),
		Mode:     0o644,
		Size:     int64(len(data)),
		Typeflag: tar.TypeReg,
		Format:   tar.FormatPAX,
	}
	if err := tw.WriteHeader(hdr); err != nil {
		fail(err)
	}
	if _, err := tw.Write(data); err != nil {
		fail(err)
	}
	if last {
		if err := tw.Close(); err != nil {
			fail(err)
		}
	} else if err := tw.Flush(); err != nil {
		fail(err)
	}
	if err := zw.Close(); err != nil {
		fail(err)
	}
}

// assetKey hashes the client files that a page loads, so the key changes with
// any of them and a cached page cannot outlive its bundle.
func assetKey(src string, names []string) string {
	h := sha256.New()
	for _, name := range names {
		if name == "index.html" {
			continue
		}
		data, err := os.ReadFile(filepath.Join(src, filepath.FromSlash(name)))
		if err != nil {
			fail(err)
		}
		fmt.Fprintf(h, "%s\x00%d\x00", name, len(data))
		h.Write(data)
	}
	return hex.EncodeToString(h.Sum(nil))[:12]
}

var keyPat = regexp.MustCompile(`\?v=[0-9A-Za-z._-]+`)

// keyIndex writes the key into every versioned reference of the page.
func keyIndex(data []byte, key string) []byte {
	return keyPat.ReplaceAll(data, []byte("?v="+key))
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "pack:", err)
	os.Exit(1)
}
