# Artifact integrity for `/pq.wasm` and `/app.js`

Status: **B is implemented, A is not.** The record (`static/pq.wasm.sha256`,
written by `./build.sh wasm`, checked by `cmd/pack` and by `loadAssets` for
`-static-dir`) is below (`internal/artifact/artifact.go`,
`artifact_integrity_test.go`). SRI on `/app.js` is not implemented, because it
needs a build-time rewrite of `index.html` (whose bytes `pack` also hashes into
the bundle key) and the page would still trust the build that wrote the
attribute; option A below says why that is a weaker control than it looks. What
the record does not catch is a build that rewrites the module *and* the record,
which is the remaining gap option A closes for a page that did not build its own
bundle. The page's own half of A (a digest substituted at pack time and checked
in `wasm.ts`) is the next step, not this one. This note was the blue report's
F3 (`/tmp/opencode/reports/blue-security.md`, item 3 of the P1 batch in
`PLAN.md`).

## What ships today

- `static/index.html` loads the page with one script tag, `/app.js?v=<key>`
  (`static/index.html`, last line). The key is not hand written: `./build.sh
  pack` (`cmd/pack/main.go` `assetKey`) hashes every client file that goes into
  the archive and rewrites every `?v=` on the page to that 12 hex digit key
  (`keyIndex`).
- The page fetches the key agreement module with the same query:
  `client/src/state/sealed.ts` reads the query off its own script tag
  (`document.currentScript.src`) into `BUILD_Q`, and `client/src/p2p/wasm.ts`
  fetches `/pq.wasm` + `BUILD_Q` (`wasm.ts:35,41`).
- The server serves every asset from one embedded archive with a content
  `ETag` that is `sha256(bytes)[:16]` (`main.go` `newAsset`) and
  `Cache-Control: no-cache`; an unchanged file is a 304 (`writeAsset`).
  `X-Binary-SHA256` names the *server* binary only (`pageHandler`,
  `binaryHash`).
- Nothing checks that a file served as `/pq.wasm` is the module the page was
  built against. The query key proves *freshness* (a new build has a new key,
  so an old cached pair cannot meet a new page) but not *authenticity*.

## The threat, and what each shape actually buys

The attack is not a network attacker between browser and server: that is what
TLS is for, and this server expects a TLS terminator. The attack is a bad
artifact *inside* the deployment:

1. a stale `pq.wasm` left over from an older build that ends up in the image
   (the Dockerfile and `build.sh` check only that the file exists and is not
   empty, `build.sh:151`, `Dockerfile` `test -s`), or
2. a poisoned CI cache / build step that ships a modified `pq.wasm` or
   `app.js`.

In both cases the server is the one that serves the file, so the question is
where the *expected* digest comes from — something that is not the same build
step that produced the file. That is the only real choice below; everything
else is how it is exposed.

## Options

### A. Subresource Integrity (SRI) on the script tags + a hash the page checks for the wasm

Shape: `./build.sh pack` writes `integrity="sha384-…"` (and, for preloads,
`crossorigin`) onto `<script src="/app.js?v=…">`; `app.js` learns the expected
`pq.wasm` digest (e.g. a `__PQ_SHA256__` substituted at pack time, or a
`<meta name="pq-wasm-sha256">`) and recomputes it over the response body
(`crypto.subtle.digest`) before `WebAssembly.instantiate`.

- Bans tampering with `/app.js` by anyone who rewrites it but not the
  attribute; and with `/pq.wasm` by anyone who rewrites it but not the page.
- The browser enforces the SRI part natively. The wasm part is a few lines of
  page code and works with a streaming `instantiateStreaming` fallback.
- Cost: `pack` must hash before it rewrites `index.html` (it already hashes
  every file for the key, so the digests are free); `index.html` grows; the
  wasm check adds one full read of a multi-MB body (it is already buffered by
  the page's fetch path).
- Caveat: a *determined* poisoned build step can rewrite the attribute too.
  SRI protects the artifact against accidental drift and partial tampering, not
  against the build itself.

### B. Build-time manifest with digests, checked by the server at startup and exposed to the client

Shape: the build writes `packed/static.sha256` (or extends the archive with a
manifest member) listing every asset and its `sha256`. The server checks each
archive member against the manifest while it loads the archive
(`loadAssets`) and refuses to start if one differs — the same stance
`X-Binary-SHA256` already takes for the process. Optionally `/version.txt`
carries `pq.wasm <sha256>` so the page can verify what it fetched against a
second answer.

- Catches (1) stale artifacts and (2) a modified artifact in the archive
  deterministically, with a startup failure instead of a browser that
  misbehaves. This is the strongest *deployment* control.
- The client half (page verifies against `/version.txt`) still trusts the
  server: a server that lies about both is consistent. It only helps when the
  manifest is pinned out of band (a release note, a signature).
- Cost: one new generated file or archive member, a startup check, a
  Dockerfile/CI step that regenerates it *with* the artifacts (and refuses a
  pre-existing `static/*` file it did not just build, which closes the
  Dockerfile hole directly).

### C. ETag-only

Already the case: `newAsset` sends a strong `ETag` per file, `no-cache`.
This is enough for revalidation and for not mixing a cached old wasm with a new
page (the `?v=` key). It does **not** detect a modification at build or
deployment time, because the ETag is computed from the served bytes.

## Recommendation

**B first, then A if the client-side check is wanted.** They compose:

1. Make the pack step produce `sha256` digests for every artifact and refuse to
   pack an artifact whose digest is not the one the build just produced (B,
   server-side, startup/`pack` failure). This is where the real bug is: a
   stale or edited `pq.wasm` reaching the image. It costs no page bytes and
   turns "silently different artifact" into "server did not start".
2. Add SRI to `/app.js` and the digest check to the `pq.wasm` fetch (A). It
   costs a few lines in `pack` and in `wasm.ts`, keeps a proxy from swapping
   the page script, and is the only part a *client* can enforce.
3. Leave ETag as it is (C) — it is doing its job, and it does not belong in the
   integrity argument.

If only one shape is affordable: **B**, because it is checked at the place the
artifact actually enters the deployment.

Tests a follow-up would add: a fixture archive with one member
edited and a `loadAssets` that must fail (B); a `static_refs_test.go` case that
every `assetNames()` entry has a manifest line; and a `client/tools` check that
the built `app.js` carries the wasm digest it fetches (A).
