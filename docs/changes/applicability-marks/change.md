# Applicability marks and their cascade read the sets once and write in batches

Change: applicability-marks
Base: 816a8f40c00d44e28e1e4e92b03fbd27c45a097a
Tasks: madarch-59r08
Kind: behavior

## Intent
Marks, the cascade and a produced turn's positive observation each re-read the whole mark, kind and link
sets, and re-entered the whole mark path once per dependent. The answers were right; their cost grew with
the number of marks and dependents rather than with the pass.

This change reads and indexes those sets once at a boundary (`MarkSets` in `src/graph/applicability.ts`),
states every mark of a pass in one call of the existing multi-input writer (`writeAssertions`), and writes
the derived marks of one dependency level together instead of one at a time.

## Rationale
Audit P1, item 4, row 2 of ALX-3156. Measured on one fixture of a small catalogue with the statement
counter of `test/sql-statements.ts` (before → after, statements):

- a batch of M marks with its cascade: M = 1 → 122 → 110, M = 5 → 274 → 110; a per-mark read and mark path
  cost about 38 statements a mark;
- a cascade over K dependents: K = 1 → 122 → 109, K = 6 → 287 → 132; a per-dependent read and mark path
  cost about 33 statements a dependent;
- a positive observation on a kind of N instances: N = 4 → 98 rows, N = 24 → 138 rows → 119 rows for a kind
  of 4 and 119 for one of 16: the read follows the instance the turn accepted instead of the kind's rows.

The remaining per-dependent statements are the writer's own admission of that mark's vertex and state
assertion; no read of the sets remains on the derived path.

## Out of scope
- Structural resolution and compatible retractions inside the writer (audit item 4, row 3; ALX-3169).
- The fill's completed-unit snapshot read (audit item 4, row 1; ALX-3167).

## Changes to requirements
A positive observation cites an instance the turn itself accepted. A turn that accepted no vertex of its
output kind states no positive mark, where it could before cite any existence assertion of the kind its own
source had written in an earlier pass. No other answer changes.

## Preserved contracts
- graph-queries/as-of: the pass still reads at one `clock_timestamp()` boundary, and a mark's freshness,
  source ownership, contested resolution and the `not-searched`/`failed` → `unknown` mapping are unchanged.
- graph-writes/single-writer: marks enter through `publishGraphDrafts` and `writeAssertions` in the caller's
  transaction, in the caller's order; a different producer still adds a rival assertion rather than
  overwriting one, and an ancestor chain still cites the exact ancestor assertion.
- A mark whose state repeats after a new reason or a new proof still appends its own lineage
  (`test/kind-applicability.test.ts` holds that case).
