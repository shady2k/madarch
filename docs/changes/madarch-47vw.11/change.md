# Report the facts a retried unit already admitted

Change: madarch-47vw.11
Base: f84b0a29f7f954109e3e64005825f588b4f9b648
Tasks: madarch-47vw.11
Kind: no-behavior

## Intent

The first CI run of `test/plugin-fill-files.test.ts:44` checked all 2,603 Files and their sources in 79.8 s and then
read `unchanged / produced: 0` for `scenarios:Files`. The shape is two transactions, not a lost write: a unit's facts
and its outcome are written apart (`src/graph/operation-host.ts`, `src/fill/orchestrator.ts`), so an attempt that ends
between them leaves the facts and their operation receipts in the graph and no outcome to protect. The retry reads
`ownFacts`, sees every file it would send, sends no delta, and the outcome counted only the facts the last attempt
wrote — nothing. The result is a full graph reported as a producer that produced nothing.

Now the unit's outcome counts the facts its own generation's operation receipts admitted: one batched read of
`system.operation` over the existing `system.operation-unit` links, each receipt counted once, by the accepted operation
body — asserted vertices and edges, never the writer's `written` (which counts retirements too) and never the number of
operations. A grouped final write counts only the groups its recorded answer marked `applied`, so a deferred group is
no fact. The last attempt's own count is not added to the receipts. `end`, `problems` and the confirmed deferred groups
stay the completing attempt's, and the outcome still goes through the existing `complete` transaction with the fence
check and the queue's settlement. A wiring with no graph identity (a conformance probe, a fixture turn) keeps the
attempt's own count. A retry that reaches the token cap publishes the facts its generation already admitted and reports
that count in its progress. The same generation cannot claim inapplicability after admitting facts. A new generation
that reads the prior facts and makes no changes reports `unchanged / produced: 0`.

The applicability scenario added in `53b25f69b` presses four fills. It now has its own test file,
`test/plugin-fill-applicability.test.ts`, so CI runs it and the five remaining plugin scenarios in smaller files.
GitHub job 143075605750 took 32.455 s in its shard and 39.422 s alone for the combined file. On the same arm64 box,
the combined file took 15.78–17.71 s on `f84b0a29f` and 16.06–17.22 s with the original PR patch applied to that
base. The separate files measured 13.212 s for the five scenarios and 7.007 s for applicability with confinement.

## Rationale

Kind `no-behavior`: the producer outcome is the count the turn already keeps — asserted vertices and edges — and the
fill already leaves an earlier attempt's facts visible. What changes is that a retry now states the work the graph
holds under its generation instead of only what its own attempt sent. One snapshot reads the generation's receipt
links and records in batches. The change uses the existing tables, lease and fence.

## Out of scope

- The operation log's own semantics (`src/graph/fill-orchestration.ts`, `system.operation` records) and the fill
  journal: a parallel task owns them.
- Why the CI attempt was retried at all — a skipped claim heartbeat and the ordinary plugin `unit-timeout` remain
  candidates, and the trace that would tell them apart was not kept. `test/plugin-fill-files.test.ts` now prints the
  run's `readProgress` events on any failure after pressing the fill, including an outcome assertion after a successful
  run.
- Lease length, retry allowance, queue behaviour and the finalizer barrier.

## Preserved contracts

- fill-orchestrator/attempt: a stage that raised still spends a retry. Earlier committed facts stay visible. The end state, problems and confirmed deferred groups come from the completing attempt.
- fill-orchestrator/publish: one publication per generation, written under the attempt's fence in the transaction that settles the queue.

## Coverage

- fill-orchestrator/attempt: test
- fill-orchestrator/publish: test

## Where it is seen

Kind: log
Place: The fill run's progress and producer outcome.

1. Open a fill run whose plugin retried after writing facts.
2. Read the published outcome for the unit and its admitted fact count. When the retry crosses its token cap, the run's progress also gives that count.
