# Applicability marks and their cascade read the sets once and write in batches

Change: applicability-marks
Base: 64cf044e240eeaa7ecbbbc660c58e73951a74bad
Tasks: madarch-59r08
Kind: no-behavior

## Intent
Marks and the cascade re-read the whole mark, kind and link sets, the cascade re-entered the whole mark
path once per dependent, and the writer resolved an evidence target it already held by uid with a statement
of its own. The answers were right; their cost grew with the number of marks and dependents rather than with
the pass.

This change reads and indexes those sets once at a boundary (`MarkSets` in `src/graph/applicability.ts`),
states every mark of a pass in one call of the existing multi-input writer (`writeAssertions`), writes the
derived marks of one dependency level together instead of one at a time, and lets the writer's batch read
resolve a target named by its uid alone, as `publishBatch`'s `collect` already did.

`no-behavior`: every mark, its evidence, its lineage, its freshness and the absence it propagates are the
ones the previous code answered; only the statements and rows that produce them move.

## Rationale
Audit P1, item 4, row 2 of ALX-3156. Measured on one fixture of a small catalogue with the statement counter
of `test/sql-statements.ts` (before → after, statements):

- a batch of M marks with its cascade: M = 1 → 122 → 110, M = 5 → 274 → 110;
- a cascade over K dependents: K = 1 → 122 → 109, K = 6 → 287 → 132, K = 8 over two levels → 132.

A per-mark read and mark path cost about 38 statements a mark, a per-dependent one about 33 a dependent. What
remains under the cascade is the writer's own admission of each derived mark's vertex and one state
assertion (about 3 statements a derived mark), not a read of the sets: five more marks in the same pass cost
no statement at all.

## Out of scope
- The choice of the existence assertion a positive observation cites: it stays the first one the producer's
  source states for the kind, whatever pass wrote it, so the answer is unchanged. A cheaper lookup that
  narrows that choice is a behaviour change and needs its own task and the owner's decision.
- Structural resolution and compatible retractions inside the writer (audit item 4, row 3; ALX-3169).
- The fill's completed-unit snapshot read (audit item 4, row 1; ALX-3167).

## Where it is seen
Kind: internal
Place: the applicability marks of a product's kinds, read in the wiki's kind pages, over GraphQL and by the fill's plan
Reason: the change moves the statements a mark, a batch of marks and a cascade send; a person reads the same marks, reasons, evidence and ancestors in the wiki and over GraphQL as before.

1. Open a kind's page in a product's wiki and read its applicability mark: the same state, reason, evidence and ancestor as before.
2. Read the product's catalogue page over GraphQL: the same mark, with the same evidence, answered by the same operation.

## Changes to requirements
None.

## Preserved contracts

- graph-queries/as-of: the pass still reads one `clock_timestamp()` boundary and one batched snapshot read, and a mark's freshness, source-layer choice and `not-searched`/`failed` → `unknown` mapping are the read's own.
- fill-orchestrator/publish: every mark and its evidence still enter through the one writer, in the caller's transaction and the caller's order, one publication of the pass rather than a new admission path.
- compiled-model/presence: a derived mark still cites the exact ancestor assertion it derives from, a different producer still adds a rival assertion instead of overwriting one, and a state that repeats after a new reason or proof still appends its own lineage.

## Coverage
- graph-queries/as-of: test
- fill-orchestrator/publish: test
- compiled-model/presence: test

## Blocking questions
None.

## Acceptance evidence
- Report of the change: `/work/reports/madarch-59r08-round2.md` in the box, with the measured numbers and the
  checks run.

## DONE WHEN
`bun run check` and the applicability tests are green, and the statements of a batch of marks and of a
cascade no longer grow with the number of marks or dependents.
