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

- fill-orchestrator/plan: a run still plans its units from the declared stages, and the kinds a
  caller asks for still narrow that plan (`RunFillOptions.targets`); this file now asks for the four
  code kinds its repository holds, so its plan is nine units and eleven passes instead of twelve
  units and fifteen passes.
- fill-orchestrator/attempt: a worker still follows one unit through a lease, a draft, a validation
  and a publication, and the run's trace still names `attempt.execute`, `db.transaction`,
  `process.git`, `fill.run`, `fill.step` and `fill.unit` with every unit span's
  `madarch.retriesLeft`.
- fill-orchestrator/completion: a run still finishes with what it covered — the `succeeded` state,
  the published units the progress fold counts and the pass it stands at — and the trace's
  `trace.summary` still reports zero dropped bytes under the 24 MiB bound.
- fill-queue/claim: the file still drives a real queued run: a settled failed attempt is retried by
  the queue's own claim, and the reopened evidence keeps both the store's and the mirror's trace and
  log streams and grows them.

## Coverage

- fill-orchestrator/plan: test
- fill-orchestrator/attempt: test
- fill-orchestrator/completion: test
- fill-queue/claim: test

## Where it is seen

Kind: internal
Place: `test/fill-trace.test.ts`, run by the required `slow file test/fill-trace.test.ts` job
Reason: Only the fixture's plan of work changed; nothing a reader of a product sees moves.

1. Open the `slow file test/fill-trace.test.ts` job of a run of this change and read the
   `Ran 3 tests across 1 file. [X s]` line of its complete-file run.

## Blocking questions

None.

## DONE WHEN

- The three cases of `test/fill-trace.test.ts` pass under plugin confinement with the ordinary test
  command, and the file's own measurement on box `alx1717-filltrace` is at or below 15 s in three
  fresh runs in a row.
- The required complete-file job reports the file's runner measurement against the 15 s exit bound,
  so the list, the matrix row and the evidence row are either removed with that number or kept with
  it recorded.
