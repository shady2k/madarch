# A fill turn reads its predecessors' completed units from one snapshot of its run, not one snapshot per distinct scope

Change: madarch-khdwz
Base: 373d0e51458df48147d8472c24850a520c00d542
Tasks: madarch-khdwz
Kind: no-behavior

## Intent
Every fill turn reads the published units of its predecessors before it runs. Each distinct
predecessor scope opened its own snapshot transaction, and the read behind it walked the run: the
run's node, its `system.unit-run` edges, its `system.run-inherited-unit` edges, and then every
unit of the run with all seven properties the snapshot may hold — only for the caller to keep the
one unit whose `scope` it had asked for. The cost of a turn therefore followed the number of
distinct scopes it named times the size of the run, and the store returned 402 rows for three
scopes of a twelve-unit run and 1 482 for the same three of a forty-eight-unit run.

This change reads the requested units by run and scope in one snapshot of the run:

- `completedSnapshotsIn` (`src/graph/plugin-turns.ts`) answers every request a turn names — a
  stage scope, or a unit's name and generation for a partition reference — from one read: the run,
  its own and inherited membership, the properties a unit is selected by (`state`, and `scope` or
  `unit_name`, plus `generation` when a request names one) for the run's units, and then only the
  snapshot properties (`outcome`, `end_state`, `problems`) of the units the requests matched.
- `successfulPluginSnapshots` answers a set of scopes from that one snapshot and names the refusal
  per scope in the order the caller asked; `successfulPluginSnapshot` is the same read for one
  scope, so the two cannot drift.
- `captureRunSnapshots` (`src/fill/plugin-turns.ts`) plans every scope a turn reads before the
  first capture, asks for them in one call and primes the run's scope cache with the answers, so a
  turn of several distinct predecessor scopes costs one snapshot of the run and a later turn of
  the same run asks the store nothing for a scope an earlier turn already captured.

## Rationale
The audit (ALX-3156, item 4, row 1) named the multiplier: `captureRunSnapshot` captured one
snapshot per distinct scope and the promise cache only deduplicated the same scope, so a turn
whose predecessors had several scopes paid the whole-run read several times. The answers were
never wrong, only wider than the question.

`no-behavior`: the answers are the ones the caller had before — the same unit for a scope, the
same `expected one completed graph unit, found N` refusal, the same generation filter, the same
`state === 'published'` selection, and `validAt`/`recordedAt` from `transaction_timestamp()` of the
snapshot the read runs in — and no requirement moves.

## Out of scope
- Selecting the run's units by an indexed lookup on `scope`: the system kind's `scope` field
  carries no lookup index, so the selection reads the run's units' properties instead of scanning
  a value table. Making `scope` a lookup field is a schema change of its own.
- The other four reads of the audit: the single-file read (ALX-3165), applicability marks and
  cascades (ALX-3168), structural resolution and retractions (ALX-3169), and the budget gate
  itself (ALX-3166), which landed as PR #536.

## Changes to requirements
None.

## Preserved contracts
- graph-queries/rebuild: the read is still answered from the store alone; nothing is recomputed from a repository
- graph-queries/as-of: the unit, its properties and the clock are read in one snapshot transaction, and the boundary the caller uses is that transaction's `transaction_timestamp()`

## Coverage
- graph-queries/rebuild: test
- graph-queries/as-of: test

## Where it is seen

Kind: internal
Place: `test/completed-snapshot-read.test.ts`, the capture counters of `.architecture/sql-budgets.json`, and a fill's own turn
Reason: a fill turn reads its predecessors' units; nothing a reader of the wiki asks for changes.

1. A fill run whose units have several distinct predecessor scopes reads them from one snapshot, so the statements a turn sends no longer follow the number of scopes.

## Blocking questions
None.

## Design and decisions
One snapshot for a turn's whole set of scopes, not one per scope: the boundaries are the same for
every scope a turn reads (the turn's own read), so splitting the read into several transactions
only multiplies the same answer. `captureRunSnapshots` therefore plans the versioned reads and the
field reads before capturing (the same predecessor resolution, the same refusals, in the same
order) and answers them from one call; the plan is a pure computation over the declaration plan, so
planning before capturing changes no answer.

The selection reads the run's units' `state` and `scope` and not the snapshot properties: a
snapshot's properties are read for the units the selection matched, in the same snapshot. A run of
N units therefore still pays N selection rows, which is what the run's membership costs, but pays
the snapshot properties of the requested units only. The row counters hold the difference: 90 rows
for three scopes of the twelve-unit run where one snapshot per scope returned 402, and 270 for the
forty-eight-unit run where it returned 1 482.

The refusal is raised before the snapshot properties are read, in the caller's order, so a scope
that names no completed unit or two of them still answers
`expected one completed graph unit <run>/<scope>, found N` and sends no property read.

## Acceptance evidence
`bun run check` in box `alx3151-t0`: exit 0 — tsc clean, architecture findings all listed,
`check:sql-budget` green with the lowered entries. 
Measured on the budget's fixed fixtures, three consecutive runs, the same counts every time: three
predecessor captures on the twelve-unit run 13 statements and 90 rows (was 30 and 402), on the
forty-eight-unit run 13 statements and 270 rows (was 30 and 1 482); every other counter unchanged.

Each changed test file ran alone in the box with `--timeout 60000` and `MADARCH_SKIP_PERF=1`, as the
owner's acceptance rule of 2026-12-08 asks (the full suite is CI's, not a box's): green are
`test/completed-snapshot-read.test.ts` (4 cases, the new read), `test/plugin-fill-access.test.ts` (18,
the refusals and the inherited unit), `test/plugin-snapshot-time.test.ts` (4),
`test/fill-state-subject-reads.test.ts` (3) and `test/sql-budget.test.ts` (7).
`test/plugin-output-partitions.test.ts` is red here and was red before this change, for the reason
`test/slow-files.json` keeps for it: its own row read asks for disputable properties without a graph
contract (`src/graph/records.ts:72`). The same case on the untouched base `373d0e5145` fails with
that same error, so this change neither causes nor widens it.

## DONE WHEN
The statement count of a fill whose predecessors have several distinct scopes no longer grows with
the number of scopes; the read hydrates the requested scope's units and no other unit's properties;
the refusal, the generation filter, the scope selection and the snapshot boundary are the ones the
caller had; and the budget entries are lowered in the same change.
