# Phase 0 baseline — four branches merged, one gate on a quiet box

Written by the merging agent for `/tmp/opencode/reports/UNFUCK-PLAN.md` "Phase 0
— a baseline anyone can trust". Every line below is a command that was run and
its real output; nothing is inferred.

## The box

- `uptime` before the merges (19:37): `load average: 8.64, 10.04, 8.62` on 12
  cores — other agents' `k3s` and `go test` work, as the brief expected. No
  waiting was done; flakes were expected and none of the known ones fired.
- `uptime` after the gate (20:01): `load average: 5.77, 5.75, 6.67`.
- Stray servers: `ps -eo pid,cmd | grep '[b]in/stanze'` returned no `bin/stanze`
  before starting. `ss -ltnp | grep ':8[01][0-9][0-9]'` showed only
  `docker-proxy` on 8080/8081/8082 — the `k3d` cluster from another project, not
  a stanze server. No stanze listener was found to kill.
- Ports used: 8171 (selftest) and 8095 (smoke’s default `ROOMSBASE`). Both were
  stopped and proven clear afterwards (see "Server / selftest / smoke").

## The four merges

All merged with `git -c user.name=stanze -c user.email=stanze@local merge
--no-ff`, in the order the brief set, on a clean `main` that started at
`014fb37`.

| # | branch | tip | merge commit | what landed |
|---|---|---|---|---|
| 1 | `audit/world-door-map` | `630cc14` | `ed99336` | 21 files, +935/−209. A door that names a map is a room change; `joinedPass`; `acrossWord(null)`; the reworked guard. Clean merge. |
| 2 | `audit/residual-sec` | `161e17e` | `a035218` | 31 files, +1618/−62. Origin/proxy validation, socket ceiling pin, `pq.wasm` hash at pack, `bad-frame` restart, cross-language pins. One conflict in `client/package.json`. |
| 3 | `e2e/wa-features` | `37afc18` | `17b02c6` | 55 files, +1739/−149. `tools/e2e/` move, the runner, four new suites, two dead scripts removed. No textual conflict; `readme:check` caught a stale line count (see below). |
| 4 | `audit/effects-hidden` | `833f3f2` | `1ecba22` | 18 files, +1413/−166. The hidden-tab effects privacy fix, the `look-hold` gate, the `tabeffects` browser suite. Conflicts in `Makefile` and `client/package.json`; two stale-README and one prettier drift fixed. |

The three commits fixed while merging are all *users of the brief's "when a
line-count table conflicts, `readme:check` is the authority"* rule and one
prettier drift — no semantic conflict was invented:

- **#2 `client/package.json`** — both sides had rewritten the same one-line
  `test:list`. HEAD (#1) had added `door-pass-test.mjs`; the branch had appended
  `badframe-test.mjs`. Resolved as the union: 98 members, both tests present.
  `suite-list-test` then passed (below).
- **#3 `client/README.md`** — the branch's own `map.ts` comment change added 3
  lines to `src/room/map.ts` and did not refresh the README. `readme:check` is
  the authority: ran `node client/tools/overview.mjs --write`, which wrote
  `1501 → 1504`; re-check green. Amended into the merge commit.
- **#4 `client/package.json`** — the branch (based on the older `ec30ee5`) still
  listed `curtain-fallback-test.mjs` and `curtain-two-fallback-test.mjs`, files
  that `9a590b5` on `main` had deleted with the no-X25519 fallback. Resolved as
  HEAD’s list plus only the branch-only test that still exists
  (`look-hold-test.mjs`); the two whose files are gone were dropped rather than
  resurrected. 100 members.
- **#4 `Makefile`** — HEAD’s target set (the e2e move, with `e2e`/`e2e-all` and
  one target per suite) plus `tabeffects` added to `.PHONY` and as a target in
  the same `E2E_SUITES`/`e2e` shape as every other suite. The branch’s own
  standalone `tabeffects` recipe (which called `tools/tabeffects-e2e.js`) was
  removed as a duplicate; the suite file was moved to
  `tools/e2e/tabeffects-e2e.js` and registered in `tools/e2e/run-all.js`, so
  `make tabeffects` runs through the one runner like the rest.
- **#4 `client/README.md` and formatting** — the branch changed `look.ts`,
  `devices.ts`, `backdrop.ts`, `hooks.ts` and `boot.ts` without refreshing the
  README counts; `overview.mjs --write` updated 7 rows. It also left two files
  un-prettier-formatted (`src/base/boot.ts`, `src/video/look.ts`; a wrapped line
  and one removed pair of parens in `i * step * 4`) — `prettier --write` fixed
  both, semantics unchanged, and `format:check` is green.

`git diff --name-status 17b02c6 1ecba22` contains **0** `D` rows: the merge lost
none of `main`’s files (checked because `audit/effects-hidden` is based on
`ec30ee5`, an ancestor of `014fb37`, so a tree-diff against it shows phantom
deletions; the real merge-base is `ec30ee5` and only the branch’s 10 commits
applied).

## The untracked `client/tools/pos-burst-wasm-test.mjs`

It was **`audit/perf2-sealed-frames` work in the wrong worktree**, not a
residual-sec file. Evidence:

- `head -40` shows a position-burst-over-the-real-wasm test
  (`static/pq.wasm` through `wasm_exec.js`, real `posSend`, real `openBody`).
- `grep` of its imports: only `node:fs`, `node:path`, `node:vm`,
  `node:url`, and `./pair-harness.mjs`.
- `git log --all --oneline -- '*pos-burst-wasm-test.mjs'` shows it last
  touched by `eb5f95c` on `audit/perf2-sealed-frames`; and the copy on
  `audit/perf2-sealed-frames` is a *different, older* 188-line version, while
  the untracked file in the residual worktree was a 213-line later variant
  (imports `posWorded`/`posSendSettled`, "the word" section). So it was a
  half-finished perf2 edit left behind.

What was done: **moved out of the tree** to
`/tmp/opencode/leftovers/perf2-pos-burst-wasm-test.mjs`, not committed on any
branch. It is untracked (gitignored `static/pq.wasm` aside, `client/package.json`
does not list it), so leaving it in place would have failed `suite-list-test`
("every client/tools/*-test.mjs is in test:list") and blocked
`git worktree remove`. After the move, `npm --prefix client test -- suite-list`
is **green** (below). perf2’s own tracked copy is untouched.

## The known red recorded for `tabeffects`

`docs/E2E.md`, in the Verification section beside the other suite entries,
now carries a short paragraph: `make tabeffects` is proven red-on-old /
green-on-new at the node level (`client/tools/look-hold-test.mjs` fails three
checks against `ac4d236` — proven below — and passes here), and the browser
suite has **one unproven case on a loaded box**, named exactly:
`the new peer decodes a picture at the canvas size, not the camera size`
(`C decoded no frame from A within 60 s`). It is not weakened or skipped. The
note also records that `tabeffects` is **not** in `make check` (that target is
`artifacts-check typecheck lint readme-check smoke`), so the baseline gate is
unaffected.

Proof of the red-on-old half (run against the base tree, not the branch):

```
$ PAIR_SRC=/tmp/opencode/base-ac4d236/client/src node client/tools/look-hold-test.mjs
FAIL  a camera switch under an effect hands the camera to no sender, at any point  [{"samples":["drawn","drawn","camera(B)"]}]
FAIL  and the switch ends with the drawing or nothing, never the new camera  [{"ended":"camera(B)"}]
FAIL  a raw camera handed to the publication under an effect is answered the drawing  [{"sent":"camera"}]
3 check(s) failed
EXIT=1
```

On HEAD the same test passes (`1 ok · 0 skipped · 0 failed`).

## The baseline gate (final `main` = `1ecba22`)

Run in the brief’s order. All green.

| gate | PASS/FAIL | exit | evidence (one line) |
|---|---|---|---|
| `go vet ./...` | **PASS** | 0 | no output |
| `go test -count=1 ./...` | **PASS** | 0 | `ok stanze 28.022s`, all packages ok, no `FAIL` |
| `CGO_ENABLED=1 GOFLAGS=-race go test -json ./...` + `go run ./cmd/goskipcount -log race.json -v` | **PASS** | 0 / 0 | race exit 0; `goskipcount: 1137 events, no test skipped` |
| `make artifacts-check` | **PASS** | 0 | `artifacts: none tracked, all ignored, embed placeholder present` |
| `make readme-check` | **PASS** | 0 | `overview ok: 80 modules` |
| `npm --prefix client run check` | **PASS** | 0 | `tsc -p tsconfig.json`, no errors |
| `npm --prefix client run lint` | **PASS** | 0 | `eslint .`, empty |
| `npm --prefix client run format:check` | **PASS** | 0 | `All matched files use Prettier code style!` |
| `npm --prefix client test` | **PASS** | 0 | `summary: 100 ok · 0 skipped · 0 failed · 100 run · 145.8 s` (log `/tmp/opencode/phase0-client-test.log`) |
| `./build.sh all` | **PASS** | 0 | `packed 183 files into packed/static.tgz`; `bin/stanze` 18735264, `bin/selftest` 11763872 |
| `bin/stanze -listen 127.0.0.1:8171 -turn-port 0 -static-dir static` + `bin/selftest` | **PASS** | 0 | `47 checks, 0 failed` / `RESULT: PASS`; listener stopped, none left |
| `make smoke PW=/opt/pw/node_modules/playwright-core` | **PASS** | 0 | `summary: 1/1 passed, 0 failed, 3.3s` |

The `-race` leg is CI’s form exactly (`build.yml:379-387`):
`CGO_ENABLED=1 GOFLAGS=-race go test -json ./...`, then
`go run ./cmd/goskipcount -log … -v`, failing on a nonzero status **or** any
skip. Here: status 0, no skip.

### Flaky / known-red re-runs

None of the three named flakes fired: two-browser smoke
"timeout waiting for a connected remote peer", `gate-async-test`, and
`internal/pq TestRelaySeesOnlyCiphertext` all passed first run (smoke
`1/1 passed`; `gate-async 1 ok`; `internal/pq ok`). No re-run was needed. The
`tabeffects` red above is not in this gate.

## One real build defect found while gating (recorded, not fixed here)

`static/pq.wasm` in the working tree was **corrupt on arrival** — it is
gitignored, dated 17:46, and `WebAssembly.instantiate` refused it:
`reached end while decoding section length @+6264576`. That made five client
tests fail on the *first* full client run (`identity-reload`, `pad-ladder`,
`seal-burst`, `gate-async`, `identity-bundle`), all with the same wasm decode
error; the source and the merges were not at fault.

Cause, reproduced: `build.sh` `stage_wasm` runs
`go build … -ldflags "-s -w" -o static/pq.wasm ./cmd/pqwasm` **without removing
the old file first**. When the target is larger than the new module,
`go build -o` over an existing file left exactly **one stale trailing byte**
(6,264,576 on disk vs the valid 6,264,575 module); the extra byte breaks the
decoder. `cmp` confirmed the file was the valid module plus a trailing `0x78`.
Removing the file first reproduces the valid 6,264,575 module
(`WebAssembly.compile` → `VALID`), and `./build.sh all` from that state stays
valid (its rebuilds no longer have a larger file to overwrite). The baseline was
gated on the valid module; after the fix the full client suite is
`100 ok · 0 failed`. This is a `build.sh` hardening item for a later phase, not
a Phase-0 merge.

## Cleanup after the green gate

```
$ git worktree remove …/{audit-world-maps,audit-residual,audit-e2e}   # removed
$ git worktree remove …/audit-efeat
  fatal: contains modified or untracked files, use --force to delete it
$ git status --short   (in audit-efeat)   →  ?? client/node_modules   (no tracked change)
$ git worktree remove --force …/audit-efeat   # removed
$ git branch -d audit/world-door-map audit/residual-sec e2e/wa-features audit/effects-hidden
Deleted branch audit/world-door-map (was 630cc14).
Deleted branch audit/residual-sec (was 161e17e).
Deleted branch e2e/wa-features (was 37afc18).
Deleted branch audit/effects-hidden (was 833f3f2).
```

`git branch -vv` after: `main 1ecba22`, plus the untouched
`audit/perf2-sealed-frames` (`eb5f95c`), `t1` (`e67cc9f`), `t6` (`dd2b5ac`,
checked out on `audit-sech`), and `perf/phase1-quick-wins`,
`perf2-review-a`, `perf2-review-b`. `git worktree list` after:
`/root/stanze [main]`, `audit-perf2 [audit/perf2-sealed-frames]`,
`audit-sech [t6]`, and three detached `/tmp/opencode` verification copies. The
four merged worktrees are gone; the protected branches were not touched.

## What was not verified here

- `make e2e-all` and `make tabeffects` were not run in this baseline (neither is
  in `make check`). The brief scopes the baseline to the gate above; the suites’
  known state is in `e2e-ownership.md` and the new `docs/E2E.md` paragraph.
- The live-decode media suite reds (`browser`, `join-race`, `deafen`), the
  firefox suite, `freeze-late` and `omni` remain unverified for the reasons
  `e2e-ownership.md` records (media timing under load, missing engine/model).
