// Command pack turns the client files into one gzip compressed tar that the
// server embeds. The tar is written with no timestamps, no owner names and a
// sorted order, so the same files always give the same bytes and two builds of
// one commit match.
//
// The archive is committed, so it is also a thing git stores once per change.
// One gzip stream over the whole tar gives a diff no common prefix at all: the
// deflate window sits a few bytes into the first file, so a one line change in
// app.js rewrites all ten megabytes and the repository grows by that much per
// client commit. One gzip member per file fixes that: each member holds one
// file's header and data blocks, and gzip concatenates members, so the reader
// still sees a single ordinary tar. A member's bytes depend only on that file,
// so a changed file disturbs its own member and the ones after it in the
// sorted order, and git stores the rest as a delta of a few kilobytes.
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
)

// notClient is the one file under static/ that is not a client file: the
// module's own record of the bake that produced it. It is committed beside the
// module so a clone can say which bake it holds, and tools/fe-check.mjs reads
// it; the page never asks for it, so it is kept out of the archive and out of
// the bundle key.
var notClient = map[string]bool{"fe.tier": true}

func main() {
	src := flag.String("src", "static", "directory of client files")
	out := flag.String("out", "packed/static.tgz", "output archive")
	flag.Parse()

	var names []string
	err := filepath.WalkDir(*src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		rel, err := filepath.Rel(*src, p)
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
	sort.Strings(names)
	if len(names) == 0 {
		fail(fmt.Errorf("no files under %s", *src))
	}
	// The page fetches these at run time and a missing one is a broken feature
	// only the browser notices, so the packer refuses to ship without them.
	for _, must := range []string{"fe.wasm", "fe.q8"} {
		p := filepath.Join(*src, filepath.FromSlash(must))
		st, err := os.Stat(p)
		if err != nil {
			fail(fmt.Errorf("%s is missing: build the filter first (./build.sh)", p))
		}
		if st.Size() == 0 {
			fail(fmt.Errorf("%s is empty: build the filter first (./build.sh)", p))
		}
	}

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
		data, err := os.ReadFile(filepath.Join(*src, filepath.FromSlash(name)))
		if err != nil {
			fail(err)
		}
		if name == "index.html" {
			data = keyIndex(data, key)
		}
		// One member per file. Flush ends the file's blocks on a tar block
		// boundary and Close ends the member; the last file writes the
		// archive end marker instead, so the members concatenate into one
		// continuous tar stream.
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
		if i == len(names)-1 {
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
	if err := bw.Flush(); err != nil {
		fail(err)
	}
	if err := f.Close(); err != nil {
		fail(err)
	}
	fmt.Printf("packed %d files into %s\n", len(names), *out)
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
