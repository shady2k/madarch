# How many SQL statements a read sends is measured on fixed fixtures, and a gate refuses a count above its budget

Change: sql-budgets
Base: d159fe7179eaeaa0f7dc3f663fea51a3d00f4c62
Tasks: madarch-uu83n
Kind: no-behavior

## Intent
Nothing measured how many statements the product's read paths send to the store. A batched read that
quietly became a per-item loop passed every gate, because spans count calls and database statements are a
different counter: the checked-in trace of a historical twelve-unit fill records 1,048 spans and 1,488 ms
of summed self time, and the architecture audit could not attribute the cost of a real fill to a phase.

This change adds the measurement and the gate, and no product behaviour:

- `test/sql-statements.ts` wraps the `SqlExecutor` a case hands the product, counts the statements it
  sends and the rows they returned, and labels each statement with the span it ran in, so a count can be
  attributed to planning, a plugin turn's read, a predecessor snapshot, publication, applicability or a
  source read.
- `.architecture/sql-budgets.json` holds one entry per measured counter: the number, what the number
  counts, what fixture measured it and why it is that number. A count above its entry fails, an entry the
  measurement no longer reaches fails, and a measured counter without an entry fails too — the list only
  shrinks, like `.architecture/violations.json` — and CI holds it to the branch's merge base, so raising a
  number in the change that sends the statements fails as well.
- `test/sql-budget.test.ts` and `test/sql-budget-source.test.ts` measure the fixed twelve-unit and
  forty-eight-unit fill fixtures, the predecessor snapshots a turn captures, a catalogue's applicability
  marks and one source-file read, and `bun run check` runs the gate through `check:sql-budget` while CI
  runs `check:sql-budget-base` beside it.

## Rationale
The audit (ALX-3156, item 5) asked for deterministic budgets on fixed fixtures: twelve and forty-eight
units, plus a constant number of statements for reading one file. The four fixes it asks for elsewhere
(a targeted single-file read, one snapshot for the fill's completed units, applicability sets indexed once,
grouped structural resolution and retractions) need a number to move, or their effect cannot be stated and
a regression cannot be caught.

`no-behavior`: a check, its fixtures and its document; no product code path changes and no requirement
moves.

## Out of scope
- The four read-path fixes themselves: they land as their own changes and lower these entries.
- A statement budget for a real plugin fill: the fixtures here run no plugin turn, so nothing here sits
  behind `MADARCH_SKIP_PERF` and no case reads a clock.

## Changes to requirements
None. The gate measures the product as it is; every requirement keeps its behaviour.

## Preserved contracts
- graph-queries/rebuild: the engine is still derived from git alone and the gate only counts the statements a fixture sends, writing no fact
- graph-queries/as-of: the measured reads keep their snapshot and time boundary; the counter wraps the executor and changes neither

## Coverage
- graph-queries/rebuild: test
- graph-queries/as-of: test

## Where it is seen

Kind: internal
Place: `bun run check`'s `check:sql-budget` step, the checks job of CI, and its `check:sql-budget-base` step
Reason: only a gate and its tests are added; nothing a person reads or does in a product changes.

1. A developer changes a read path, runs `bun run check`, and the gate names the counter, its measurement and the budget it exceeded.

## Blocking questions
None.

## Design and decisions
The counter wraps the executor a case already hands the product, so no production code exists to count. It
counts statements and the rows they returned: a per-item loop is a statement count's business, and a
whole-kind hydration where one unit or one file was asked for is the row count's.
Budgets are read from `.architecture/sql-budgets.json` by `scripts/check/sql-budget/budget.ts` through one
`zod` schema — a real `YYYY-MM-DD` day, a whole non-negative number, the literal version, a known unit and
no unknown field, with the refusal naming the field — not by hand-written checks. Exceeded, stale,
unlisted and unmeasured are four separate findings with their own messages, and a skipped counter is not a
finding.
The hot path's real read is measured, not a neighbouring one: three distinct predecessor scopes are
captured through `successfulPluginSnapshot` on the twelve- and forty-eight-unit runs, so a capture per unit
or per predecessor leaves its budget, and the rows of that capture hold today's whole-run hydration until
ALX-3167 lowers it.
CI holds the budgets against the branch's merge base (`scripts/check/sql-budget/base.ts`, the rule
`check:architecture-base` already has): a counter raised in the same change that sends the statements
fails, while lowering, adding and removing a counter do not, and a counter whose unit changed fails as not
comparable. The applicability read is measured on a small declared catalogue with marks the product's own
writer stored, so a read that stops resolving declarations or marks fails instead of measuring nothing.

## Acceptance evidence
`bun run check` in box `alx3151-t0`: exit 0, tsc clean, architecture findings all listed, `check:sql-budget`
green. Measured in three consecutive runs, the same counts every time: planning 10 / 10, the turn's unit
read 13 / 13, three predecessor captures 30 statements / 30 and 402 rows / 1482, publication 31, the
applicability read 6 on a declared catalogue with stored marks, and the source read 11. The single-file
timings of the two new test files are recorded in `.github/workflows/single-file-timings.json`. The gate's
refusal is proven by cases that read fixture budgets, not by hand — above, below, unlisted, unmeasured, a
file refused by its field, and a counter raised together with its entry against the base. A budget raised
in the box fails `check:sql-budget-base` with the counter and both numbers. CI runs the whole suite on the
pull request.

## DONE WHEN
`bun run check` fails on a counter above its budget, on an entry no measurement reaches and on a measured
counter without an entry; the twelve-unit, forty-eight-unit and single-file counters are recorded with the
numbers measured on a fixed fixture; and CI is green on the pushed revision.
