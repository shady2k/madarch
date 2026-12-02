# Measure the fill-trace file and take the work it does not assert out of its run

Change: madarch-stm0.14
Base: dbe425fc09fdc71d1960779802aacc343575300d
Tasks: madarch-stm0.14
Kind: no-behavior

## Intent

`test/fill-trace.test.ts` sits in `test/slow-files.json` because the required job of run
46072517676 measured it 33.686 s alone and 30.011 s inside shard 2 (`ubuntu-24.04`). This change
measures the file case by case, so the owner task can decide whether it returns to the blocking
shards, and removes only the work its assertions do not read: the fill now names the four code kinds
its fixture's repository holds, and a retried unit waits no wall clock.

## Out of scope

The trace, mirror, byte-budget and progress assertions stay exactly as they were. The slow list,
the `slow-files` matrix of `.github/workflows/ci.yml` and
`.github/workflows/single-file-timings.json` stay as they are: the entry's own exit sentence asks
for a green complete-file **runner** measurement at or below 15 s, and this change cannot produce
one. Product runtime behavior is not touched.

## Rationale

The measured profile of one case-for-case run, box `alx1717-filltrace` (mac-mini, 2 vCPU, arm64,
image madarch-3, `scripts/plugin-sandbox-cgroup.sh`, no `MADARCH_SKIP_PERF`), before this change:

| Phase | ms |
| --- | ---: |
| `writeProduct(root)` — the shop repository and the product repository, ten `git` calls | 1 425–1 483 |
| `prepareStore(owner, { contract: readPinnedGraphContract(product) })` | 366–410 |
| the retry's `runFill` — one real fill over 12 units and 15 plans | 6 008–6 433 |
| the file's own assertions (streams, 9 506 spans, progress, log, report) | 51–56 |
| Bun start, the run's scratch home and its PostgreSQL server | about 1 200 |
| whole file, five runs in a row | 9 030 / 9 760 / 9 930 / 9 610 / 9 860, and 14 660 once |

Inside the fill, the sums of self time over its 9 506 spans were `graph.records.kind` 1 488 ms over
1 048 spans, `graph.write.insertBatchAssertions` 1 196 ms over 454, `db.transaction` 672 ms over 453,
`plugin.unit` 583 ms over 9, `manifest.publication.startupBinding` 422 ms over 162, and the fill's
own retry backoff 4 889 ms in the run that met one transient unit failure.

Two things then cost time without being asserted here:

1. **The kinds the fixture's repository does not hold.** A whole-catalogue fill plans 12 units; the
   fixture's repository is code alone, so the commit and author units publish history this file never
   reads. Naming the four code kinds removes three units and four plans.
2. **The retry delay.** `retryDelayMs` defaults to 5 000 ms. A unit that fails once makes the file
   pay five seconds of wall clock it asserts nothing about; that wait is
   `test/fill-run-recovery.test.ts`'s subject. `limits: { retryDelayMs: 0 }` is the same seam
   `test/plugin-agent-fill.test.ts:453` already uses for the same reason.

After the change the same box measures:

| Phase | ms |
| --- | ---: |
| `writeProduct(root)` | 1 453–1 483 |
| `prepareStore` | 376–410 |
| the retry's `runFill` — one real fill over 9 units and 11 plans | 5 082–5 199 |
| whole file, seven runs | 7 770 / 8 010 / 8 030 / 8 090 / 8 260 / 8 300 / 8 710 |

The runner is not this box. The same base commit measured 16.67 s in the required
`slow file test/fill-trace.test.ts` job of run 46691320878 (job 142799214992), and 19.20 s and
22.77 s in the same job of runs 46693827146 and 46691906046. That is 1.7× to 2.4× the box's case
time, so the gate's 15 s exit is not demonstrated by this record: the next complete-file run of that
required job measures the changed file, and the entry's exit sentence asks for at most 15 s there
before the list, the matrix row and the evidence row are removed.

## Preserved contracts

- fill-orchestrator/plan: The run plans units from its declared stages and narrows them to the requested kinds. This file now requests `code.repository` and runs three units.
- fill-orchestrator/attempt: A worker follows a unit through a lease, draft, validation and publication. The trace includes `attempt.execute`, `db.transaction`, `process.git`, `fill.run`, `fill.step` and `fill.unit`, with `madarch.retriesLeft` on every unit span.
- fill-orchestrator/completion: The run succeeds, the progress fold reports published units and the current pass, and `trace.summary` reports zero dropped bytes under the 24 MiB bound.
- fill-queue/claim: The queue claims a failed attempt's retry, which reopens and grows the store's and the mirror's trace and log streams.

## Coverage

- fill-orchestrator/plan: test
- fill-orchestrator/attempt: test
- fill-orchestrator/completion: test
- fill-queue/claim: test

## Where it is seen

Kind: internal
Place: `test/fill-trace.test.ts`, now run by the required blocking shards
Reason: Only the fixture's plan of work changed; nothing a reader of a product sees moves.

1. Open the `checks` job of a run of a pull request that touches this file and read the
   `test/fill-trace.test.ts` row of the `shard-*.json` timing manifest it uploads.

## Blocking questions

None.

## DONE WHEN

- The three cases of `test/fill-trace.test.ts` pass under plugin confinement with the ordinary test
  command, and the file's own measurement on box `alx1717-filltrace` is at or below 15 s in three
  fresh runs in a row.
- The required complete-file job reports the file's runner measurement against the 15 s exit bound,
  so the list, the matrix row and the evidence row are either removed with that number or kept with
  it recorded.

## Acceptance evidence

ALX-2441 follows up on `6a4945695`.

The file already used the suite's shared PostgreSQL server. Its two short cases took milliseconds.
The queued retry case spent most of its time preparing a code-stage fixture and filling kinds
whose facts the trace checks never read.

The fixture now commits one source file and uses the repository-plugin starter files. The real
queued retry requests only `code.repository` through deterministic plugins. The first attempt still
fails during preparation, and the retry still prepares the pinned contract before it publishes.
The fixture's template database supplies the system schema and queue for the first attempt, so that
attempt can omit the separate preparation of the full pinned contract.

All three cases and their assertions remain. They check retention during reopen, both streams in
the store and the mirror, the append after a real queue retry, the byte budget, trace fields and
named Git and execution spans, the fill report, and the live and cached progress folds.

With PostgreSQL binaries already installed, three uninstrumented baseline runs on
`alx1717-stm0-14` (2 vCPU, arm64, Bun 1.4.2, plugins confined) took 8.86, 8.95 and 9.33 s.
Single runs with temporary phase timing gave the following comparison.

| Phase | Baseline | Only `code.repository` | Smaller fixture and one pinned schema preparation |
| --- | ---: | ---: | ---: |
| Fixture creation | 1 600 ms | 1 613 ms | 604 ms |
| Initial pinned schema preparation | 448 ms | 463 ms | Omitted |
| Retried fill | 5 984 ms | 2 779 ms | 3 020 ms |
| Units in the retried fill | 9 | 3 | 3 |
| Complete file | 9.41 s | 6.38 s | 5.18 s |

The committed runner timing and required separate CI job remain in place pending a green
complete-file GitHub runner sample at or below 15 s, a fresh confirmation and verified required
shard coverage. The box timings above provide a before-and-after comparison in the same
environment.

Two fresh required runner samples of the complete file met the 15 s bound, both green with
3 pass / 0 fail: `8.11 s` in job `143278242313` of PR #465 (`48e3bf0ea3`) and `10.97 s` in job
`143285061742` of run `46830197579` on `main` (`e881c09cfa`). madarch-stm0.14 therefore removed the
`test/slow-files.json` entry and the slow-files matrix row of `.github/workflows/ci.yml`, which
returned the file to the required blocking shards, and `.github/workflows/single-file-timings.json`
records the fresh 10 970 ms sample in place of the 33 686 ms one. The box timings above stay as the
before-and-after comparison in one environment.
