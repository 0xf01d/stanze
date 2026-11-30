package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// clientSrc reads a page module for the source-level tests. The client is grouped
// into concern directories, so a test names a module by its file name and this
// finds it wherever the group put it. Naming the directory in every check is how
// these tests went stale once already: `client/src/bounds.ts` moved to
// `client/src/state/bounds.ts` and thirteen of them only said "no such file".
func clientSrc(t *testing.T, name string) string {
	t.Helper()
	path, err := findClientSrc(name)
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return string(raw)
}

// findClientSrc resolves a bare file name under client/src. It insists on exactly
// one match: two modules with one name is a rename somebody forgot to finish, and
// picking one of them would hide it.
func findClientSrc(name string) (string, error) {
	var hits []string
	root := filepath.Join("client", "src")
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !d.IsDir() && d.Name() == name {
			hits = append(hits, p)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	switch len(hits) {
	case 0:
		return "", os.ErrNotExist
	case 1:
		return hits[0], nil
	default:
		return "", &dupErr{name: name, hits: hits}
	}
}

type dupErr struct {
	name string
	hits []string
}

func (e *dupErr) Error() string {
	return e.name + " matches " + strings.Join(e.hits, ", ") + ": a module name must be unique under client/src"
}
