package main

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

// The policy has two shapes: with transcription an engine needs eval, without
// it the page can have Trusted Types. Both must stay closed in the same way:
// nothing inline, nothing third party, one origin for everything.
func TestCSPPolicy(t *testing.T) {
	strict := cspPolicy(false, true)
	eval := cspPolicy(true, false)

	for name, policy := range map[string]string{"strict": strict, "eval": eval} {
		for _, want := range []string{
			"default-src 'none'",
			"object-src 'none'",
			"frame-src 'self'",
			"script-src 'self' 'wasm-unsafe-eval'",
			"script-src-attr 'none'",
			"style-src-attr 'none'",
			"connect-src 'self'",
			"frame-ancestors 'none'",
			"base-uri 'none'",
			"form-action 'none'",
		} {
			if !strings.Contains(policy, want) {
				t.Errorf("%s policy misses %q", name, want)
			}
		}
		for _, forbidden := range []string{"'unsafe-inline'", "ws:", "wss:", "*"} {
			if strings.Contains(policy, forbidden) {
				t.Errorf("%s policy still has %q", name, forbidden)
			}
		}
	}

	if strings.Contains(strict, "'unsafe-eval'") {
		t.Error("strict policy carries eval")
	}
	if !strings.Contains(strict, "upgrade-insecure-requests") {
		t.Error("strict policy under a proxy does not upgrade http subresources")
	}
	if strings.Contains(eval, "upgrade-insecure-requests") {
		t.Error("a local http run must not upgrade its own subresources")
	}
	if !strings.Contains(strict, "require-trusted-types-for 'script'") || !strings.Contains(strict, "trusted-types stanze") {
		t.Error("strict policy does not enforce Trusted Types")
	}

	if !strings.Contains(eval, "'unsafe-eval'") {
		t.Error("eval policy misses the transcription exception")
	}
	if strings.Contains(eval, "trusted-types") {
		t.Error("eval policy names Trusted Types, which eval cannot satisfy")
	}
}

// The document carries the policy too. A proxy that strips the header removes
// the only policy this page has, so static/index.html repeats it as a meta tag.
//
// A meta policy cannot say frame-ancestors, report-uri or sandbox, so the
// fallback is the header without those; a browser enforces the intersection of
// every policy, so the meta tag can only narrow what the header allows. The
// tag is split and compared, not searched for, so a directive added or changed
// in one file and not the other fails here and not quietly in a browser.
func TestIndexCarriesThePolicyAsMeta(t *testing.T) {
	page := mustRead(t, "static/index.html")
	re := regexp.MustCompile(`(?is)<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"\s*/?>`)
	m := re.FindStringSubmatch(page)
	if m == nil {
		t.Fatal("static/index.html carries no meta Content-Security-Policy: a proxy that strips the header strips the page's only policy")
	}
	meta := m[1]
	// The two name the same directives in the same order; the header carries one
	// more, frame-ancestors, which a meta tag cannot say at all.
	header := strings.Split(cspPolicy(false, false), "; ")
	head := strings.Split(meta, "; ")
	if extra := header[:len(header)-1]; strings.Join(extra, "; ") != meta {
		t.Errorf("the header and the meta tag disagree\n  header: %s\n  meta:   %s", cspPolicy(false, false), meta)
	} else if last := header[len(header)-1]; last != "frame-ancestors 'none'" {
		t.Errorf("the directive the meta tag leaves out is %q, and a meta tag can only leave out frame-ancestors", last)
	}
	if strings.Join(head, "; ") != indexCSP() {
		t.Errorf("indexCSP() = %q, but the page carries %q", indexCSP(), meta)
	}
	// The meta is the strict shape (a local run, no transcription): the weaker
	// of the two, so the intersection a browser enforces is still the header.
	if strings.Contains(meta, "upgrade-insecure-requests") || strings.Contains(meta, "'unsafe-eval'") {
		t.Error("the meta policy names a source the strict header does not")
	}
	for _, one := range []string{"default-src 'none'", "script-src 'self' 'wasm-unsafe-eval'", "trusted-types stanze"} {
		if !strings.Contains(meta, one) {
			t.Errorf("the meta policy misses %q", one)
		}
	}
}

// The headers reach every answer, and the handler still serves the body.
func TestSecurityHeaders(t *testing.T) {
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	})
	rec := httptest.NewRecorder()
	securityHeaders(next, slog.New(slog.DiscardHandler), false, false).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

	if rec.Code != http.StatusTeapot {
		t.Errorf("status = %d, want %d", rec.Code, http.StatusTeapot)
	}
	h := rec.Header()
	for name, want := range map[string]string{
		"Content-Security-Policy":           cspPolicy(false, false),
		"X-Content-Type-Options":            "nosniff",
		"X-Frame-Options":                   "DENY",
		"X-Permitted-Cross-Domain-Policies": "none",
		"Referrer-Policy":                   "no-referrer",
		"Cross-Origin-Opener-Policy":        "same-origin",
		"Cross-Origin-Embedder-Policy":      "require-corp",
		"Cross-Origin-Resource-Policy":      "same-origin",
	} {
		if got := h.Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	if pp := h.Get("Permissions-Policy"); !strings.Contains(pp, "usb=()") || !strings.Contains(pp, "camera=(self)") {
		t.Errorf("Permissions-Policy = %q", pp)
	}
}

// The debug line names the answer, never the path it was asked for. A path can
// carry anything a proxy or a client wrote, and nothing it could name is worth
// an operator's log: the server only answers fixed names and files of its own
// tree, so the route is all a line needs.
func TestDebugLogNamesTheRouteNotThePath(t *testing.T) {
	for path, want := range map[string]string{
		"/":                          "page",
		"/ws":                        "ws",
		"/version.txt":               "version",
		"/app.js":                    "asset:app.js",
		"/pq.wasm":                   "asset:pq.wasm",
		"/world/":                    "folder:world",
		"/world/maps/lobby.js":       "folder:world",
		"/openmoji/1F3A4.svg":        "folder:openmoji",
		"/nope":                      "other",
		"/app.js/secret":             "other",
		"/../../etc/passwd":          "other",
		"/tom%20s/private-room.html": "other",
	} {
		if got := requestRoute(path); got != want {
			t.Errorf("requestRoute(%q) = %q, want %q", path, got, want)
		}
	}

	// And the line itself: a debug request log carries the route and no path.
	// The route is asserted whole, not as a prefix: a future edit that logs
	// `path=` or `raw=` beside it, or that lets `route=` carry the request's
	// own text, has to fail here, so the line is read to its end for a path
	// an attacker chose, one with a query and a fragment, and the plain page.
	for _, tc := range []struct {
		name   string
		method string
		target string
		want   string
		absent []string
	}{
		{
			"a path a client invented",
			http.MethodGet,
			"/tom%20s/private-room.html",
			"route=other",
			[]string{"private-room", "tom%20s", "tom+s", "path=", "url=", "raw="},
		},
		{
			"a query and a fragment on a served folder",
			http.MethodGet,
			"/world/maps/office.tmj?token=sekrit#frag",
			"route=folder:world",
			[]string{"sekrit", "token", "office", "frag", "path=", "query=", "raw="},
		},
		{
			"the page",
			http.MethodGet,
			"/",
			"route=page",
			[]string{"path=", "raw="},
		},
	} {
		rec := &strings.Builder{}
		log := slog.New(slog.NewTextHandler(rec, &slog.HandlerOptions{Level: slog.LevelDebug}))
		next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
		securityHeaders(next, log, false, false).
			ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(tc.method, tc.target, nil))
		line := rec.String()
		if !strings.Contains(line, tc.want+" ") {
			t.Fatalf("%s: the debug line does not name %q: %q", tc.name, tc.want, line)
		}
		for _, absent := range tc.absent {
			if strings.Contains(line, absent) {
				t.Fatalf("%s: the debug line carries %q: %q", tc.name, absent, line)
			}
		}
	}

	// The vocabulary is closed: every answer requestRoute gives is one of these
	// words, so no edit can widen it to a name taken from the request. A word
	// after a colon is a lookup in a table of this tree's files, never the
	// caller's text.
	assets := map[string]bool{}
	for _, one := range assetNames() {
		assets["asset:"+one] = true
	}
	folders := map[string]bool{}
	for _, one := range folderRoutes() {
		folders["folder:"+one] = true
	}
	for _, path := range []string{
		"/", "/ws", "/version.txt", "/nope", "/app.js", "/app.js/x", "/ws/",
		"/world", "/world/", "/world/x", "/openmoji/x", "/vosk/x", "/omni/x",
		"/%2Fws", "/WS", "/ws?", "/../version.txt", "//ws", "",
	} {
		got := requestRoute(path)
		switch {
		case got == "page" || got == "ws" || got == "version" || got == "other":
		case assets[got], folders[got]:
		default:
			t.Errorf("requestRoute(%q) = %q, outside the documented vocabulary", path, got)
		}
	}
}

// HSTS belongs to a deployment that answers https. A local run over plain
// http must not send it: the browser would pin the name to https for a year and
// lock the operator out of a working server. Behind the proxy the public name
// is https, and the header belongs there.
func TestHSTSOnlyBehindTLS(t *testing.T) {
	for _, tc := range []struct {
		name    string
		tlsOnly bool
		want    string
	}{
		{"a plain http run", false, ""},
		{"behind the https proxy", true, "max-age=31536000; includeSubDomains"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {})
			rec := httptest.NewRecorder()
			securityHeaders(next, slog.New(slog.DiscardHandler), false, tc.tlsOnly).
				ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))
			if got := rec.Header().Get("Strict-Transport-Security"); got != tc.want {
				t.Fatalf("Strict-Transport-Security = %q, want %q", got, tc.want)
			}
		})
	}
}
