package main

import (
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"testing"
)

// The signaling vocabulary, pinned across the Go/TS boundary — the Go half.
//
// The plan's item 11 is one wire vocabulary per language with a cross-language
// match test. The end state (a `const` block here, a `client/src/base/protocol.ts`
// table there, and a test that reads both) is a follow-up; see docs/PROTOCOL.md.
// This is the pin that lands first, and it changes no production code: it reads
// the Go sources and the TypeScript sources and asserts they agree, so a rename
// on either side fails a Go test instead of a dropped frame in a browser that may
// not cover the path.
//
// It is the Go twin of client/tools/protocol-wire-test.mjs. The two read the same
// sources and hold the same contract, and each side is run by its own gate
// (`go test ./...` here, `npm --prefix client test` there, and both run in CI).
// Two pins and not one because each runs where its language's tests run; the
// point is that neither can be green while the other side moved, and a reader of
// either file sees the whole vocabulary.
//
// The peer-id shape is the one check the client tool carries alone: it reads
// this package's newPeerID and the client's PEER_ID regex, and there is no Go
// half of it.

// serverFrames reads the frame kinds the server writes. Most are
// `serverMsg{T: "…"}`; `enc` is forwarded by hand in encFrame as
// `{"t":"enc",…}` because the payload is opaque, so both shapes are read.
func serverFrames(t *testing.T) map[string]bool {
	t.Helper()
	src := goSources(t)
	out := map[string]bool{}
	for _, m := range regexp.MustCompile(`\bT: "([a-z-]+)"`).FindAllStringSubmatch(src, -1) {
		out[m[1]] = true
	}
	for _, m := range regexp.MustCompile(`\{"t":"([a-z-]+)"`).FindAllStringSubmatch(src, -1) {
		out[m[1]] = true
	}
	return out
}

// serverAccepts reads the client→server kinds the server reads: the `case` arms
// of the room router (the refused kinds included) and the `m.T != "…"` gates of
// joinFirst and handleIce.
func serverAccepts(t *testing.T) map[string]bool {
	t.Helper()
	src := goSources(t)
	out := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^\s*case ((?:"[a-z-]+"(?:, )?)+):`).FindAllStringSubmatch(src, -1) {
		for _, w := range regexp.MustCompile(`"([a-z-]+)"`).FindAllStringSubmatch(m[1], -1) {
			out[w[1]] = true
		}
	}
	for _, m := range regexp.MustCompile(`m\.T != "([a-z-]+)"`).FindAllStringSubmatch(src, -1) {
		out[m[1]] = true
	}
	return out
}

// serverCodes reads the error codes the server can put on an error frame: the
// `Code: "…"` fields and the literals handed to tooBig(p, "…"), which writes the
// code it is given. Missing the second shape is how bad-frame hides.
func serverCodes(t *testing.T) map[string]bool {
	t.Helper()
	src := goSources(t)
	out := map[string]bool{}
	for _, m := range regexp.MustCompile(`\bCode: "([a-z-]+)"`).FindAllStringSubmatch(src, -1) {
		out[m[1]] = true
	}
	for _, m := range regexp.MustCompile(`\btooBig\(\s*[^,]+,\s*"([a-z-]+)"\s*\)`).FindAllStringSubmatch(src, -1) {
		out[m[1]] = true
	}
	return out
}

// goSources is every non-test Go file of the root package, joined. The wire lives
// in signaling.go and peer.go today, but reading the whole package means a frame
// moved to another file is not a silent miss.
func goSources(t *testing.T) string {
	t.Helper()
	names, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatalf("glob: %v", err)
	}
	var b strings.Builder
	for _, name := range names {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		raw, err := os.ReadFile(name)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		b.Write(raw)
		b.WriteByte('\n')
	}
	return b.String()
}

// clientLogWords are the two sides of the client's signaling vocabulary, read in
// one walk of client/src so the two reads cannot disagree about which files are
// signaling.
type clientLogWords struct {
	send    map[string]bool // `send({ t: '…' })`, anywhere in the tree
	recv    map[string]bool // `case '…'` and `msg.t === '…'`, in a msg.t dispatcher
	codes   map[string]bool // ERROR_LINES keys
	special map[string]bool // `msg.code === '…'` handled by name
}

func readClientWire(t *testing.T) clientLogWords {
	t.Helper()
	w := clientLogWords{
		send:    map[string]bool{},
		recv:    map[string]bool{},
		codes:   map[string]bool{},
		special: map[string]bool{},
	}
	sendRe := regexp.MustCompile(`\bsend\(\s*\{\s*t:\s*'([a-z-]+)'`)
	caseRe := regexp.MustCompile(`case '([a-z-]+)':`)
	mtRe := regexp.MustCompile(`msg\.t\s*===\s*'([a-z-]+)'`)
	dispatches := regexp.MustCompile(`switch\s*\(\s*msg\.t\s*\)`)
	root := filepath.Join("client", "src")
	err := filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".ts") {
			return err
		}
		raw, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		text := string(raw)
		for _, m := range sendRe.FindAllStringSubmatch(text, -1) {
			w.send[m[1]] = true
		}
		// A case in a sealed-message handler or a data-channel frame handler is a
		// different channel, so receive words are read only from the module that
		// dispatches on msg.t.
		if dispatches.MatchString(text) {
			for _, m := range caseRe.FindAllStringSubmatch(text, -1) {
				w.recv[m[1]] = true
			}
			for _, m := range mtRe.FindAllStringSubmatch(text, -1) {
				w.recv[m[1]] = true
			}
			// The error vocabulary is in the dispatcher's own module.
			if block := errorLinesRe.FindStringSubmatch(text); block != nil {
				for _, m := range errorKeyRe.FindAllStringSubmatch(block[1], -1) {
					w.codes[m[1]] = true
				}
			}
			for _, m := range codeRe.FindAllStringSubmatch(text, -1) {
				w.special[m[1]] = true
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk client/src: %v", err)
	}
	return w
}

var (
	errorLinesRe = regexp.MustCompile(`(?s)const ERROR_LINES[^=]*=\s*\{(.*?)\n\};`)
	errorKeyRe   = regexp.MustCompile(`'([a-z-]+)':`)
	codeRe       = regexp.MustCompile(`msg\.code\s*===\s*'([a-z-]+)'`)
)

func keys(m map[string]bool) []string {
	out := make([]string, 0, len(m))
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// TestWireVocabularyMatches is the cross-language pin: the kinds the server reads
// and writes agree with the kinds the client sends and dispatches. A name in the
// server set that the client does not use is fine (ping, pong, leave and the
// refused kinds are the server's); a name the client uses that the server does
// not read or write is the silent drop this test exists to catch.
func TestWireVocabularyMatches(t *testing.T) {
	client := readClientWire(t)
	accepts := serverAccepts(t)
	writes := serverFrames(t)

	if len(accepts) < 5 || len(writes) < 5 {
		t.Fatalf("the Go vocabulary was not read (accepts %d, writes %d): a moved or renamed file", len(accepts), len(writes))
	}
	if len(client.send) < 5 || len(client.recv) < 5 {
		t.Fatalf("the client vocabulary was not read (sent %d, received %d): a moved or renamed file", len(client.send), len(client.recv))
	}

	for _, kind := range keys(client.send) {
		if !accepts[kind] {
			t.Errorf("the client sends %q and the server does not accept it (accepts %v)", kind, keys(accepts))
		}
	}
	for _, kind := range keys(client.recv) {
		if !writes[kind] {
			t.Errorf("the client dispatches %q and the server does not write it (writes %v)", kind, keys(writes))
		}
	}
}

// TestErrorCodesAreHandled is the second pin: every code the server can emit has
// a line or a named case on the client, and every line names a code the server
// emits. It is the twin of the client tool's "every error code the server emits
// is handled by the client" and "every client error line is a code the server
// emits" checks; see docs/PROTOCOL.md.
func TestErrorCodesAreHandled(t *testing.T) {
	emitted := serverCodes(t)
	client := readClientWire(t)
	handled := map[string]bool{}
	for k := range client.codes {
		handled[k] = true
	}
	for k := range client.special {
		handled[k] = true
	}

	if len(emitted) < 4 {
		t.Fatalf("the server codes were not read (%v): a moved or renamed file", keys(emitted))
	}
	if len(client.codes) == 0 {
		t.Fatalf("the client ERROR_LINES was not read: a moved or renamed file")
	}

	// The explained drift, keyed by the code the client does not handle today.
	// It is empty: bad-frame was the first entry, and the ERROR_LINES line in
	// signaling.ts resolved it in the same change that deleted the entry. An
	// entry stays worthwhile because a new gap should be named with its reason
	// and then fail the moment it stops being true.
	unhandled := map[string]string{}

	for _, code := range keys(emitted) {
		if handled[code] || unhandled[code] != "" {
			continue
		}
		t.Errorf("the server emits code %q and the client handles neither it nor a special case (client has %v)", code, keys(handled))
	}
	for _, code := range keys(client.codes) {
		if !emitted[code] {
			t.Errorf("the client's ERROR_LINES has %q and the server emits no such code (emits %v)", code, keys(emitted))
		}
	}

	// The recorded drift must still be drift. A code recorded as unhandled that
	// the client now handles, or that the server no longer emits, is stale: the
	// fix deletes the record in the same change rather than leaving an excuse
	// behind. This is the client tool's `staleUnhandled`, on this side.
	for _, code := range keys(boolSet(unhandled)) {
		if !emitted[code] || handled[code] {
			t.Errorf("the %q drift is recorded but no longer holds (emitted %v, handled %v): delete it", code, emitted[code], handled[code])
		}
	}
}

// boolSet is the key set of a string-keyed map, so the drift check above can be
// read in code order like every other set in this file.
func boolSet(m map[string]string) map[string]bool {
	out := make(map[string]bool, len(m))
	for k := range m {
		out[k] = true
	}
	return out
}
