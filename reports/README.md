# Where the reports live

Everything an agent wrote about this tree in the audit cycle is under `reports/`.
Read `navigator.md` first: it is the guide to changing the code, built from all
of these.

| File | What it is |
|---|---|
| `navigator.md` | **Start here.** How to work in this tree: the 20 files that matter, 22 traps, the non-obvious rules, the gates, what is verified clean. |
| `plan.md` | The agreed repair plan (phases 0–5) and the ranked defects it was written from. |
| `baseline.md` | Phase 0: the four merges and the first full green gate on a quiet box. |
| `aggregate.md` | All sixteen sweeps in one place: 117 deduplicated rows, 71 proven, the clusters, the repair order. |
| `race-triage.md` | Verdicts on the eight race reports: 30 confirmed, 10 confirmed-but, 2 false. |
| `quality-triage.md` | Verdicts on the eight quality reports: 77 confirmed, 16 confirmed-but, 2 false. |
| `sweep-triage.md` | Verdicts on the first ten cursory sweeps: 46 true, 16 true-but-wrong-consequence, 1 false. |
| `e2e-ownership.md` | The 33 browser suites classified: pass / environment-only / test bug / branch conflict / real. |
| `code-flow.md` | How the system works, with `file:line` throughout. The reference the others build on. |
| `sweeps/quality-q{1..8}.md` | Eight quality sweeps: state, sealed, world, media, UI, worky, comments, tests. |
| `sweeps/race{1..8}.md` | Eight race hunts: handshake, room, world, media, positions, identity, script/UI, sockets. |
| `audits/test-t{2,3,4,5,7,8}.md` | Six test audits, mutation-proven: world, identity, media, UI, Go, harness. `t1`, `t6` did not finish. |

## How to read a claim

The status a report gives a finding is not the status the code has. Where a
report and a triage disagree, the triage opened the line and the report
inferred; `race-triage.md` and `quality-triage.md` say which rows they refuted
and why. The two refutations worth remembering: `state.w` never crosses rooms
(`deriveRoomW` is a singleton, so the probe proved a path the product cannot
reach), and an illegal position cannot come from this build (`posFrame` clamps).

## The live work list

`../QUEUE.md`. It carries every finding worth acting on, one line each, with the
report that produced it and the status the evidence supports. Ten items are
decisions already answered; the rest are ordered so the things that make other
fixes verifiable come first.
