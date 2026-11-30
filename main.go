package main

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"stanze/internal/artifact"
)

// The client ships as one gzip compressed tar, not as loose files: the page is
// 6.5 MB on disk and 1.7 MB packed, so the binary carries the packed copy and
// unpacks it in memory at start. cmd/pack writes the archive before the build,
// with no timestamps, so two builds of one commit give the same bytes.
//
// The archive is generated, not committed: git cannot merge a binary, and a
// committed one went stale on main every time a branch touched static/ without
// touching it (#100, then #113). Nothing under packed/ is in git but the README,
// so no merge can corrupt it and no clone can hold a stale one.
//
// The whole directory is embedded rather than the one file, and that is what
// makes the failure legible. `//go:embed packed/static.tgz` on a fresh clone is
// a compile error — "pattern packed/static.tgz: no matching files found" — which
// says nothing a reader can act on, and go:embed has no way to print anything
// else because it fails before any code of ours runs. A directory with one
// committed placeholder always compiles; the check that the archive is really
// in there happens at start, in main, and prints one line naming the command.
//
//go:embed packed
var packedFS embed.FS

// packPath is the one file the server needs out of packed/. It is a constant
// because three places name it: the embed above, the readiness check, and the
// unpack.
const packPath = "packed/static.tgz"

// errNoArtifacts is the whole of the legible failure. It is one line, it names
// the one command that fixes it, and it is printed as it is: no panic, no stack
// trace, no 500 from a handler that was already listening.
var errNoArtifacts = errors.New("no client artifacts: run ./build.sh artifacts, then build again")

// packBuilt reports whether this binary was built with the client archive in
// it. A binary built from a clone that never ran ./build.sh artifacts holds the
// README and nothing else, which is the case this answers.
func packBuilt(fsys fs.FS) bool {
	st, err := fs.Stat(fsys, packPath)
	return err == nil && st.Size() > 0
}

func main() {
	cfg, err := loadConfig(os.Args[1:])
	if err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return
		}
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(2)
	}

	// The one legible failure. A binary built before ./build.sh artifacts ran
	// holds the placeholder README and no archive, so it can serve nothing; it
	// says so in one line rather than starting a server whose every page is a
	// 404, and rather than panicking on a nil archive later. A run that serves
	// the client from a directory (-static-dir) needs no archive at all, so it
	// is not asked for one.
	if cfg.StaticDir == "" && !packBuilt(packedFS) {
		fmt.Fprintln(os.Stderr, "stanze:", errNoArtifacts)
		os.Exit(1)
	}

	log := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: cfg.logLevel()}))
	slog.SetDefault(log)

	switch {
	case cfg.turnWanted():
		if cfg.TurnIPAuto {
			log.Info("turn: no address given, using the outbound address", "ip", cfg.TurnPublicIP)
		}
		if cfg.TurnSecretAuto {
			log.Info("turn: no secret given, using a random one for this start")
		}
	case cfg.Turn && cfg.TurnPublicIP == "":
		log.Error("turn is on but no usable address was found: set -turn-public-ip or TURN_PUBLIC_IP")
		os.Exit(2)
	default:
		log.Warn("turn disabled: pass -turn or leave TURN unset to offer the relay fallback")
	}

	hub := newHub(cfg)
	srv := newServer(cfg, hub, log)
	// A warning when the room cap is reached names a count and a cap, never a
	// room, and only once a minute.
	hub.log = func(rooms, limit int) {
		log.Warn("room cap reached: new rooms refused until a room closes", "rooms", rooms, "limit", limit)
	}
	stopSweep := make(chan struct{})
	go hub.runSweeper(stopSweep)

	var turnSrv interface{ Close() error }
	if cfg.turnWanted() {
		t, err := startTURN(cfg, log)
		if err != nil {
			log.Error("turn start failed", "err", err)
			os.Exit(1)
		}
		turnSrv = t
	}

	handler, err := buildHandler(cfg, srv)
	if err != nil {
		log.Error("static assets", "err", err)
		os.Exit(1)
	}

	httpSrv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Info("http listening", "addr", cfg.Listen)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			errCh <- err
		}
	}()

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	select {
	case err := <-errCh:
		log.Error("http server", "err", err)
	case <-ctx.Done():
		log.Info("shutting down")
	}

	shutdownCtx, cancelShutdown := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelShutdown()
	// A websocket is not closed by Shutdown: the handler goroutines are left
	// running until the process exits. Closing the live sockets hands each
	// page a close frame, so a tab notices the call is over instead of finding
	// a dead socket later.
	// The sweeper goes first: a sweep running beside closeAll iterates rooms
	// whose peers are already leaving.
	close(stopSweep)
	hub.waitSweeper()
	srv.closeAll()
	httpSrv.Shutdown(shutdownCtx)
	if turnSrv != nil {
		turnSrv.Close()
	}
}

// buildHandler wires the page, the socket, the two docs and the drawings. Everything else is a 404, so there
// is no path that could list, count or reveal rooms.
//
// It is a list of steps and nothing else: which archive to read, the table of assets and their background
// gzip, the four things the mux answers (the socket, the page, the named files, the folder trees), and the
// two optional transcription folders. The order the mux is fed is the order below and has not moved.
func buildHandler(cfg *Config, srv *server) (http.Handler, error) {
	assets, err := loadAssets(cfg.StaticDir)
	if err != nil {
		return nil, err
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/ws", srv.handleWS)

	files := assetTable(assets)
	warmGzip(files)
	serve := assetServer(files)
	selfHash := binaryHash()
	mux.HandleFunc("/", pageHandler(serve, selfHash))
	for _, name := range assetNames() {
		mux.Handle("/"+name, serve(name))
	}
	for _, name := range folderRoutes() {
		mux.HandleFunc("/"+name+"/", folderHandler(serve))
	}
	mux.HandleFunc("/version.txt", commitHandler(commitID))
	mux.HandleFunc("/vosk/", voskHandler(cfg.VoskDir))
	mux.HandleFunc("/omni/", omniHandler(cfg.OmniDir))

	// A local run is plain http and a local run is never behind the proxy, so
	// BehindProxy is the flag that says the public name is https.
	return securityHeaders(mux, srv.log, cfg.VoskDir != "" || cfg.OmniDir != "", cfg.BehindProxy), nil
}

// assetTable pairs every archived file with the tag and the encoder its serve step needs.
func assetTable(assets map[string][]byte) map[string]*asset {
	files := make(map[string]*asset, len(assets))
	for name, body := range assets {
		files[name] = newAsset(name, body)
	}
	return files
}

// warmGzip makes the gzip copies in the background at start, so the first guest
// does not wait for the wasm to compress. A request that comes first makes
// the copy itself; each asset is compressed once and never under a shared
// lock, so one slow file does not hold up the others.
func warmGzip(files map[string]*asset) {
	go func() {
		for _, a := range files {
			if a.gzTag != "" {
				a.gzip()
			}
		}
	}()
}

// assetServer hands back the per-name handler: the method gate first, then the
// lookup, then the bytes. A POST to a name the archive does not hold is still
// the 405, because the method is refused before anything is looked up.
func assetServer(files map[string]*asset) func(string) http.HandlerFunc {
	return func(name string) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if rejectMethod(w, r) {
				return
			}
			a, ok := files[name]
			if !ok {
				http.NotFound(w, r)
				return
			}
			writeAsset(w, r, name, a)
		}
	}
}

// rejectMethod answers the methods the file routes do not serve and says so.
func rejectMethod(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return true
	}
	return false
}

// writeAsset writes one archived file and its headers.
//
// The copy is a copy, not a transform: the bytes a client gets are the bytes of
// the file, so the sha256 of a download and the sha256 of the file agree. The
// page is 6.5 MB of source and 1.7 MB on the wire, and the wasm alone loses
// 3.9 MB.
//
// The files are public code and carry nothing of a room, so the browser may
// keep them; no-cache makes it ask first, and an unchanged file is a 304 with
// no body. A new binary has new tags.
func writeAsset(w http.ResponseWriter, r *http.Request, name string, a *asset) {
	body, tag, h := a.body, a.tag, w.Header()
	gz := a.gzTag != "" && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip")
	if a.gzTag != "" {
		h.Set("Vary", "Accept-Encoding")
	}
	if gz {
		body, tag = a.gzip(), a.gzTag
	}
	if h.Get("Cache-Control") == "" {
		h.Set("Cache-Control", "no-cache")
	}
	h.Set("ETag", tag)
	if etagMatch(r.Header.Get("If-None-Match"), tag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	// A text file is for reading, not for saving: the build stamp is
	// opened by hand as often as it is fetched, and a default type of
	// octet-stream would turn that into a download.
	if strings.HasSuffix(name, ".txt") {
		h.Set("Content-Disposition", "inline")
	}
	h.Set("Content-Type", a.ctype)
	if gz {
		h.Set("Content-Encoding", "gzip")
	}
	h.Set("Content-Length", strconv.Itoa(len(body)))
	w.Write(body)
}

// pageHandler is the single page, and the only path that is not a file in the
// archive. No SPA fallback: anything that is not "/" is a 404.
func pageHandler(serve func(string) http.HandlerFunc, selfHash string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// No SPA fallback: anything that is not the single page is a 404.
		if r.URL.Path != "/" {
			http.NotFound(w, r)
			return
		}
		// The hash of the file on disk, so a guest compares it with a local
		// build. It is a claim by the running process, not a proof.
		if selfHash != "" {
			w.Header().Set("X-Binary-SHA256", selfHash)
		}
		// The page carries the room in the fragment, so a kept copy is a leak on
		// a shared machine and nothing a reload needs.
		w.Header().Set("Cache-Control", "no-store")
		serve("index.html")(w, r)
	}
}

// folderHandler serves one folder tree out of the same archive, by the path the
// request already carries.
func folderHandler(serve func(string) http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		serve(strings.TrimPrefix(r.URL.Path, "/"))(w, r)
	}
}

// folderRoutes is the folder trees the archive has, plus the drawings of the
// short code, which the archive may hold under its own folder only.
//
// The drawings of the short code, the landmarker, the art a mask wears and the
// sound cues are their own folders. The map holds only the listed names, so any
// other path under a folder is still a 404 and nothing comes from outside
// another folder in the archive.
func folderRoutes() []string {
	routes := folderNames()
	if !slices.Contains(routes, "openmoji") {
		routes = append(routes, "openmoji")
	}
	return routes
}

// asset is one served client file with what a response needs, made once at
// start: the content type and the two entity tags. The gzip copy is made at
// most once, by whoever asks first.
type asset struct {
	body  []byte
	ctype string
	tag   string // entity tag of the plain bytes
	gzTag string // entity tag of the gzip copy; empty for a type that is not compressed

	gzOnce sync.Once
	gz     []byte
}

func newAsset(name string, body []byte) *asset {
	sum := sha256.Sum256(body)
	id := hex.EncodeToString(sum[:16])
	a := &asset{body: body, ctype: contentType(name), tag: `"` + id + `"`}
	if compressible(name) {
		a.gzTag = `"` + id + `-gzip"`
	}
	return a
}

func (a *asset) gzip() []byte {
	a.gzOnce.Do(func() {
		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		zw.Write(a.body)
		zw.Close()
		a.gz = buf.Bytes()
	})
	return a.gz
}

func compressible(name string) bool {
	for _, ext := range [...]string{".wasm", ".js", ".mjs", ".css", ".html", ".svg", ".md"} {
		if strings.HasSuffix(name, ext) {
			return true
		}
	}
	return false
}

// etagMatch reports whether an If-None-Match value names the tag. A weak
// prefix is ignored, as the comparison for this header allows.
func etagMatch(header, tag string) bool {
	for _, t := range strings.Split(header, ",") {
		t = strings.TrimPrefix(strings.TrimSpace(t), "W/")
		if t == tag || t == "*" {
			return true
		}
	}
	return false
}

// binaryHash returns the sha256 of the executable that is running, or an empty
// string when the file cannot be read, as with a memfd or a deleted image.
// It is computed once, at start, so a later replacement on disk does not change
// the answer the process gives about itself.
func binaryHash() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	f, err := os.Open(exe)
	if err != nil {
		return ""
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

// loadAssets gives the client files as bytes: from the directory override when
// one is set, else from the embedded archive. The audio worklet bundle and the
// drawings are added last, so both paths end with the same map.
func loadAssets(dir string) (map[string][]byte, error) {
	out := make(map[string][]byte)
	if dir != "" {
		// A directory is the one source of the key agreement module that is
		// not the archive this binary built with, so it gets the same check
		// the packer runs: the module must be the one its record names.
		if err := artifact.CheckPQModule(dir); err != nil {
			return nil, err
		}
		for _, name := range assetNames() {
			if name == workletBundle {
				continue
			}
			b, err := os.ReadFile(path.Join(dir, name))
			if err != nil {
				return nil, err
			}
			out[name] = b
		}
		if err := loadOpenmoji(dir, out); err != nil {
			return nil, err
		}
		for _, name := range folderNames() {
			if err := loadFolder(dir, name, out); err != nil {
				return nil, err
			}
		}
		return withWorkletBundle(out), nil
	}
	if err := unpackArchive(out); err != nil {
		return nil, err
	}
	for _, name := range assetNames() {
		if name == workletBundle {
			continue
		}
		if _, ok := out[name]; !ok {
			return nil, fmt.Errorf("client archive has no %s", name)
		}
	}
	return withWorkletBundle(out), nil
}

// unpackArchive fills out with every file of the embedded archive. The packed
// copy is the source of the served bytes, so a name in the archive that is not
// in assetNames() is still kept: the drawings are found by their prefix.
func unpackArchive(out map[string][]byte) error {
	pack, err := packedFS.ReadFile(packPath)
	if err != nil {
		// Only reachable from a caller that skipped the start check, so it
		// carries the same one line rather than the fs error.
		return errNoArtifacts
	}
	zr, err := gzip.NewReader(bytes.NewReader(pack))
	if err != nil {
		return err
	}
	defer zr.Close()
	tr := tar.NewReader(zr)
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if hdr.Typeflag != tar.TypeReg {
			continue
		}
		data := make([]byte, hdr.Size)
		if _, err := io.ReadFull(tr, data); err != nil {
			return err
		}
		out[path.Clean(hdr.Name)] = data
	}
}

// loadOpenmoji reads the drawings of the short code. One directory of small
// SVG files, so a glob is shorter than a second list that could drift from
// the client, and a missing drawing fails the build, not a call.
func loadOpenmoji(dir string, out map[string][]byte) error {
	// With the archive the drawings are already in out, found by their prefix.
	if dir == "" {
		return nil
	}
	names, err := filepath.Glob(filepath.Join(dir, "openmoji", "*.svg"))
	if err != nil {
		return err
	}
	for _, name := range names {
		b, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		out["openmoji/"+filepath.Base(name)] = b
	}
	return nil
}

// loadFolder reads one static subdirectory into the asset map: the landmarker
// files, the drawings a mask wears, the world beside them. They are read by
// name from the one folder, and the folder may be absent: without the
// landmarker the client keeps its colour based face patch, without a drawing a
// mask falls back to its own vector, and without a map a room keeps its call
// grid, so an extra is never a reason to fail.
func loadFolder(dir, name string, out map[string][]byte) error {
	root := filepath.Join(dir, name)
	return filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if entry.IsDir() {
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		// The key is the path under static/ with forward slashes, which is the
		// name the page asks for: world/maps/office.json, never a native
		// separator and never a name outside the one folder.
		out[filepath.ToSlash(rel)] = b
		return nil
	})
}

// commitID is the commit the binary was built from, or "" when the build did
// not say. build.sh and the image pass it as -X; a bare `go build` leaves it
// empty, and the page keeps its label hidden.
var commitID string

// commitHandler serves /version.txt: the commit the page reports, one line, so
// a deploy can be checked at a glance. It comes from the binary rather than
// from a file packed into the client, because an id inside the archive would
// make it differ between two builds of one tree, and the archive is generated
// per build now — the one thing that must not vary with when it ran.
func commitHandler(id string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Disposition", "inline")
		body := id
		if body == "" {
			body = "unknown"
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(body)+1))
		if r.Method == http.MethodHead {
			return
		}
		io.WriteString(w, body+"\n")
	}
}

// folderNames is every static subdirectory the client may load a file from:
// the landmarker, the drawing a mask wears, the sound cues and the world. The
// short code drawings are the fifth, read by a glob of their own.
func folderNames() []string {
	return []string{"facemesh", "miku", "sfx", "world"}
}

func assetNames() []string {
	return []string{
		"index.html", "app.js", "brand.js", "style.css", "favicon.svg",
		// The frame a map's script runs in. It is a page of this origin, framed
		// with sandbox="allow-scripts", so the script it loads has an opaque
		// origin and the page it speaks to reads only messages it checked.
		"script-host.html", "script-host.js",
		// The house typeface: Arial metrics, shipped with the page so every
		// browser puts the same letters on the same pixels.
		"lsans.woff2", "lsans-bold.woff2",
		"gtcrn.js", "gtcrn-worklet.js", "gtcrn.wasm", workletBundle,
		// The incoming stream filter: the wasm engine, its weights, and the
		// node and worker that run it.
		"fe.wasm", "fe.q8", "fe-NOTICE.txt",
		// Every third-party thing this ships and the licence it carries. Linked
		// from the page footer beside the emoji attribution.
		"LICENSES.txt",
		"fastenhancer-worklet.js", "fastenhancer-worker.js",
		// The sealed half of the one client: the frame worker, the off-thread
		// derivation of the room key, and the WebAssembly build of the key
		// agreement. The old e2e page is gone.
		"e2e-transform.js", "wasm-derive.js", "wasm_exec.js", "pq.wasm",
		// The cues are Opus in the two containers the lobby admits, and there
		// is no third copy: a browser that decodes neither Ogg Opus nor WebM
		// Opus never reaches a room to hear one (#256). The first seven are the
		// Jitsi Meet sounds, the rest are this page's own.
		"sfx/joined.webm", "sfx/joined.ogg",
		"sfx/left.webm", "sfx/left.ogg",
		"sfx/knock.webm", "sfx/knock.ogg",
		"sfx/raisehand.webm", "sfx/raisehand.ogg",
		"sfx/msg.webm", "sfx/msg.ogg",
		"sfx/unmuted.webm", "sfx/unmuted.ogg",
		"sfx/muted.webm", "sfx/muted.ogg",
		"sfx/timp.webm", "sfx/hammer.webm", "sfx/lost.webm",
		"sfx/timp.ogg", "sfx/hammer.ogg", "sfx/lost.ogg",
		"sfx-NOTICE.txt",
	}
}

// workletBundle is the one module the audio worklet loads. A worklet module
// has its own scope, so a second module can not share its globals: the wasm
// bundle and the processor must be served as a single file.
const workletBundle = "gtcrn-node.js"

// withWorkletBundle glues the module loader and the processor into the single
// module that /gtcrn-node.js serves. The loader defines `Module` in that same
// scope, so the processor can call it.
func withWorkletBundle(in map[string][]byte) map[string][]byte {
	// The loader looks for `self` in a worker scope, which a worklet still
	// treats as an alias of the global object; set it first.
	shim := []byte("var self = globalThis;\n")
	joined := make([]byte, 0, len(shim)+len(in["gtcrn.js"])+len(in["gtcrn-worklet.js"]))
	joined = append(joined, shim...)
	joined = append(joined, in["gtcrn.js"]...)
	joined = append(joined, in["gtcrn-worklet.js"]...)
	in[workletBundle] = joined
	return in
}

func contentType(name string) string {
	switch {
	case strings.HasSuffix(name, ".html"):
		return "text/html; charset=utf-8"
	case strings.HasSuffix(name, ".js"):
		return "text/javascript; charset=utf-8"
	case strings.HasSuffix(name, ".mjs"):
		return "text/javascript; charset=utf-8"
	case strings.HasSuffix(name, ".css"):
		return "text/css; charset=utf-8"
	case strings.HasSuffix(name, ".txt"):
		return "text/plain; charset=utf-8"
	case strings.HasSuffix(name, ".svg"):
		return "image/svg+xml"
	case strings.HasSuffix(name, ".woff2"):
		return "font/woff2"
	case strings.HasSuffix(name, ".wasm"):
		return "application/wasm"
	case strings.HasSuffix(name, ".webm"):
		return "audio/webm"
	case strings.HasSuffix(name, ".ogg"):
		return "audio/ogg"
	}
	return "application/octet-stream"
}

// cspPolicy is the policy of the page. It is one document and one policy: a
// worker inherits the policy of the document that starts it, so a per path
// header would not reach the transcription engines.
//
// Every source is 'self' or a blob of 'self'. There is no third party script,
// style, font, image, frame or connection: signaling is same origin /ws, and a
// socket to that host is what 'self' matches. A wide ws: or wss: source would
// let an injected line open a socket anywhere, so it is not there.
//
// 'wasm-unsafe-eval' is always on: the key agreement and the noise filter are
// wasm modules. 'unsafe-eval' is on only when an operator offers transcription,
// because the emscripten wrappers of both engines are made with new Function.
// A deployment without those directories gets no eval at all, and then
// Trusted Types, which stops a string from reaching a script sink. The two
// cannot hold together: eval itself is a Trusted Types sink.
//
// The parts are in one list and joined once, because the document carries the
// same policy as a meta tag (indexCSP below) and a check in csp_test.go pins
// the two against each other. A directive added here is in both or in neither.
func cspPolicy(asr, tlsOnly bool) string {
	return strings.Join(cspDirectives(asr, tlsOnly), "; ")
}

// cspDirectives is the policy as directives, in the order it ships. Only this
// file and csp_test.go name it: the header, the meta fallback and the check
// that pins them are its whole audience.
func cspDirectives(asr, tlsOnly bool) []string {
	script := "script-src 'self' 'wasm-unsafe-eval'"
	if asr {
		script += " 'unsafe-eval'"
	}
	// frame-src names the one document this origin frames: the bridge a map's
	// script runs in. It is a file of our own origin, so this is narrower than a
	// 'self' and far narrower than the 'none' it replaces would have been if a
	// script host had needed a third party frame.
	list := []string{
		"default-src 'none'",
		"object-src 'none'",
		"frame-src 'self'",
		"child-src 'none'",
		script,
		"script-src-attr 'none'",
		"worker-src 'self' blob:",
		"style-src 'self'",
		"style-src-attr 'none'",
		"img-src 'self' data: blob:",
		"media-src 'self' blob:",
		"font-src 'self'",
		"manifest-src 'self'",
		"connect-src 'self'",
		"base-uri 'none'",
		"form-action 'none'",
	}
	if !asr {
		list = append(list, "require-trusted-types-for 'script'", "trusted-types stanze")
	}
	// Behind a proxy the public name is https, and a plain http subresource is a
	// mistake to repair, not to load. A local run over http keeps it off, or the
	// browser would ask for https on a port that has no certificate.
	if tlsOnly {
		list = append(list, "upgrade-insecure-requests")
	}
	// Last, and the only directive a meta tag can not repeat: it is an answer
	// header and nothing else, which is why indexCSP drops it from the end.
	return append(list, "frame-ancestors 'none'")
}

// indexCSP is the policy static/index.html carries as a meta tag: a copy of the
// no-transcription, no-proxy policy the header sends. A proxy that drops the
// header is a proxy that silently removes the only policy this page has, and a
// page with a meta copy keeps the strict rules either way. The meta policy is
// the weaker one on purpose: a browser enforces the intersection of every
// policy it is sent, so this shape can only ever narrow the header, and a meta
// tag cannot say frame-ancestors, report-uri or sandbox at all.
//
// csp_test.go reads the tag out of static/index.html and fails if this function
// and the file disagree, so the two are one edit.
func indexCSP() string {
	list := cspDirectives(false, false)
	return strings.Join(list[:len(list)-1], "; ")
}

// securityHeaders keeps the client dependency-free and locked down. Room ids
// live only in the URL fragment, so no path or query ever carries them.
//
// The omnilingual engine is a pthread wasm build and allocates a
// SharedArrayBuffer, which a page only gets when it is cross-origin isolated:
// that is COOP same-origin plus COEP require-corp. Everything the page loads is
// its own origin or a blob of it (no third party script, font, image or frame),
// so require-corp costs nothing here; the browser suites still join, seal and
// play a call with it on. CORP same-origin names the rule on our own answers,
// so a resource of this page is not embedded elsewhere either.
func securityHeaders(next http.Handler, log *slog.Logger, asr, tlsOnly bool) http.Handler {
	csp := cspPolicy(asr, tlsOnly)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("X-Permitted-Cross-Domain-Policies", "none")
		h.Set("X-XSS-Protection", "0")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Permissions-Policy", "camera=(self), microphone=(self), display-capture=(self), "+
			"geolocation=(), usb=(), serial=(), hid=(), bluetooth=(), payment=(), "+
			"idle-detection=(), xr-spatial-tracking=(), midi=(), accelerometer=(), gyroscope=(), magnetometer=()")
		h.Set("Origin-Agent-Cluster", "?1")
		h.Set("X-Robots-Tag", "noindex, nofollow")
		h.Set("Cross-Origin-Opener-Policy", "same-origin")
		h.Set("Cross-Origin-Embedder-Policy", "require-corp")
		h.Set("Cross-Origin-Resource-Policy", "same-origin")
		// The bridge a map's script runs in is the one document this origin is
		// allowed to frame, by itself. Every other answer keeps
		// frame-ancestors 'none' and X-Frame-Options DENY, so nothing of this
		// page can be put inside somebody else's page, and the frame itself is
		// sandboxed to allow-scripts, which is what keeps the script on an
		// opaque origin.
		if r.URL.Path == "/script-host.html" {
			h.Del("X-Frame-Options")
			h.Set(
				"Content-Security-Policy",
				strings.Replace(csp, "frame-ancestors 'none'", "frame-ancestors 'self'", 1),
			)
		}
		// A sandboxed frame has an opaque origin, so the two files it loads are
		// cross-origin to it and a module script is refused without CORS. Both
		// are public code with nothing of a room in them, and the frame is the
		// only thing that asks for them from an opaque origin, so the grant is
		// to any origin and the resource is the one file.
		// A map's own script is imported by the same opaque-origin frame, so the
		// module grant covers the world folder's JS as well. These are public map
		// files with nothing of a room in them, and the frame that reads them can
		// do nothing with one but run it inside its own sandbox.
		isScript := r.URL.Path == "/script-host.js" || r.URL.Path == "/script-host.html" ||
			(strings.HasPrefix(r.URL.Path, "/world/") && strings.HasSuffix(r.URL.Path, ".js"))
		if isScript {
			h.Set("Access-Control-Allow-Origin", "*")
			h.Set("Cross-Origin-Resource-Policy", "cross-origin")
		}
		// A local run is plain http: an HSTS header on it would pin a name to
		// https that the server cannot answer. Behind the https proxy the
		// public name is https, and the header belongs there.
		if tlsOnly {
			h.Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
		}

		if log.Enabled(r.Context(), slog.LevelDebug) {
			start := time.Now()
			rec := &statusRecorder{ResponseWriter: w, status: 200}
			next.ServeHTTP(rec, r)
			log.Debug("request", "method", r.Method, "route", requestRoute(r.URL.Path), "status", rec.status, "dur", time.Since(start).String())
			return
		}
		next.ServeHTTP(w, r)
	})
}

// requestRoute names the answer a path is about in one word for the debug
// line. The path itself is never logged: every path this server answers is
// fixed or looked up in a list of this tree's own files, so the name of the
// answer is all a debug line needs, and a path a proxy or a client invents is
// counted as "other" rather than copied into an operator's log as it arrived.
//
// A folder answer is the folder and not the file, /world/ included: that
// granularity is the one this line is for. A guest's 404 inside a folder is a
// map or a sound the client asked for and the server does not have, and the
// fix is always the folder's contents, so "folder:world/json" or a file name
// would put a client-chosen string back into the line (a map is world data,
// not this tree's, so the name is not in any table of ours) to say what the
// folder already says. Counts per folder are what a debug session needs; which
// file is a question the server's own log of misses, not this line, answers.
func requestRoute(path string) string {
	if path == "/ws" {
		return "ws"
	}
	if path == "/version.txt" {
		return "version"
	}
	if path == "/" {
		return "page"
	}
	name := strings.TrimPrefix(path, "/")
	for _, one := range assetNames() {
		if name == one {
			return "asset:" + one
		}
	}
	dir, _, ok := strings.Cut(name, "/")
	if !ok {
		return "other"
	}
	for _, one := range folderRoutes() {
		if dir == one {
			return "folder:" + dir
		}
	}
	return "other"
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	h, ok := s.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, errors.New("hijack unsupported")
	}
	return h.Hijack()
}

func (s *statusRecorder) Flush() {
	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}
