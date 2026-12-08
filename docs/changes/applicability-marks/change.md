# Applicability marks and their cascade read the sets once and write in batches

Change: applicability-marks
Base: f5487003e2a51de711e35aded3a9fdbbb7b6d766
Tasks: madarch-59r08
Kind: no-behavior

## Intent
Marks and the cascade re-read the whole mark, kind and link sets, the cascade read them again after publishing every
dependency level, the writer resolved an evidence target it already held by uid with a statement of its own, and a
positive observation loaded every record of its output kind to pick one assertion. The answers were right; their cost
grew with the number of marks, dependents, levels and instances rather than with the pass.

This change reads and indexes the sets once per boundary (`MarkSets` in `src/graph/applicability.ts`), states every
mark of a pass in one call of the existing multi-input writer (`writeAssertions`), refreshes a cascade level's own
marks after publishing that level instead of reading the whole set again, lets the writer's batch read resolve a
reference named by its uid alone — while keeping the identity and the writer's scope check that `refUid` makes, so a
scoped author cannot cite evidence outside its scope — and seeks a positive observation's confirmation with one
targeted statement instead of hydrating the kind (`readSourceExistenceIn` in `src/graph/records.ts`).

`no-behavior`: every mark, its evidence, its lineage, its freshness and the absence it propagates are the ones the
previous code answered — including which existence assertion a positive observation cites — and a reference outside
the writer's scope is refused with `SOURCE_FORBIDDEN` exactly as before; only the statements and rows that produce
them move.

## Rationale
Audit P1, item 4, row 2 of ALX-3156, and the review ALX-3203. Measured on one fixture of a small catalogue with the
statement counter of `test/sql-statements.ts` (before → after):

- a batch of M marks with its cascade: M = 1, 122 → 110 statements; M = 5, 274 → 110;
- a cascade over K dependents: K = 1, 122 → 109; K = 6, 287 → 132; K = 8 over two levels → 132;
- a cascade of a seven-level chain: 265 → 279 statements and 1216 → 446 rows — the six extra levels cost 162 rows
  instead of 840, because a level refreshes only its own marks (about 27 rows a level), while the statements of a
  level are the writer's own publication and admission of that level's mark;
- a positive observation on a kind of 2 and of 8 instances: 52 statements in both, and rows that no longer follow the
  kind's size — the store answers the one chosen record, the same one the kind read chose.

A per-mark read and mark path cost about 38 statements a mark, a per-dependent one about 33 a dependent. No budget
entry changed: `fill.applicability.read` still measures 6.

## Out of scope
- The choice of the existence assertion a positive observation cites: it stays the first one the producer's
  source states for the kind, whatever pass wrote it; this change only asks the store for it instead of the kind's
  records. A lookup that narrowed that choice would be a behaviour change and needs its own task and the owner's
  decision.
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
