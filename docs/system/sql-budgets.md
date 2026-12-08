# SQL-statement budgets

Status: implemented (madarch-uu83n, the audit's P1 item 4 and item 5 on ALX-3156). The
budgets are checked by `bun run check`, held against the branch's merge base by CI, and
the list only shrinks.

## What is measured

A *counter* is a number one phase of the product sends to the store: the statements it
sends, or the rows those statements returned where the counter counts rows. The harness
counts both by wrapping the `SqlExecutor` the case hands the product
(`test/sql-statements.ts`): the owner's `transaction`, `run` and `exec` are wrapped in
place, so the owner keeps its own identity, and the transaction a caller receives is the
store's own object with its `query` counted once. No production code exists only to
count.

One call of the executor is one statement, and the rows it returned are that statement's
rows. A transaction's `BEGIN`, `COMMIT` and `SET`, and the multi-statement text a caller
sends through `exec`, never pass through the executor, so they are not statements here:
the level a repeated read shows at is the call, and a batched read turned into a per-item
loop turns one call into one per item.

Statements answer "how often did the store get asked"; rows answer "how much did the read
hydrate". A read can grow in the second without moving the first — a whole-run hydration
where one unit was asked for sends the same statements — so a path that reads whole kinds
is held by a row counter, and a path that loops per item by a statement counter.

Every statement is labelled with the span it was sent in (`currentSpan()`), so a count
names the work behind it, not only a total; a statement sent outside every span is
labelled `no span` and is never folded away.

## The fixtures

`test/sql-budget-fixture.ts` holds the fixed fixtures, the audit's two sizes:

- one fill run of **twelve** units and one of **forty-eight**, each with its plan recorded
  (units written through the fill-state writer, `putFillVertexIn`, in one transaction);
- one run of twelve and one of forty-eight **published** units, the state a turn reads its
  predecessors' snapshots in;
- one run of one unit for the publication phase, so a publication never moves the state
  the reads are measured in;
- one small product store whose manifest declares three kinds and whose two marks were
  written by the product's own writer, for the applicability read;
- one product store with a repository of forty files, one of them a link, for the source
  read.

A unit is a plugin turn, and the turns are not run for the budget: a turn costs 8.4 s
measured (madarch-uu83n; 48 turns are about 6.7 minutes and would sit far past the 30
seconds a file may run). What the budget holds is the store work of the phases, measured
through the function the product calls for each of them:

| Counter | The product's function |
|---|---|
| `fill.planning.read@12`, `fill.planning.read@48` | `readRunPlans` — a plan read back |
| `fill.turn-read.units@12`, `fill.turn-read.units@48` | `readRunUnitsIn` — the run, its unit edges and its unit records a turn starts with |
| `fill.snapshot.capture@12`, `fill.snapshot.capture@48` | `successfulPluginSnapshots` for three distinct predecessor scopes — the read `captureRunSnapshots` makes once for the turn's whole set of scopes |
| `fill.snapshot.capture.rows@12`, `fill.snapshot.capture.rows@48` | the rows that one snapshot of the run returned for those three scopes |
| `fill.publication.unit-plan` | `recordUnitPlanIn` — one unit's plan publication with three cache versions |
| `fill.applicability.read` | `readApplicability` — the product's marks in one snapshot, on a catalogue whose kinds are declared and whose marks are stored |
| `source.read.one-file` | `KnowledgeProduct.graphFileBlob` — one repository, one path, the read decision 0037 reads a file's text by |

The capture counters are the hot path a turn takes when it reads its predecessors:
`captureRunSnapshots` plans every scope a turn reads and answers them from one snapshot of
the run through `successfulPluginSnapshots`, so a turn's capture costs what one snapshot
costs whatever number of distinct predecessor scopes it names, and the run's scope cache
is primed with the answers. A capture that opens a snapshot per scope, reads a unit per
statement, or hydrates every unit of the run raises the statement counters; a read that
hydrates every unit's every property and filters to the requested scope in the process is
what the row counters hold — ALX-3167 lowered both: thirteen statements and 90 rows for
three scopes of the twelve-unit run, where one snapshot per scope cost thirty statements
and 402 rows.

One number is still a pre-fix baseline its own follow-up card lowers in the change that
lands it, and the budget is the guard until then: `source.read.one-file` (ALX-3165: the
whole file kind hydrated and then filtered in the process). A change that lowers the work
lowers the entry in the same change; the gate refuses a number nobody reaches.

## The budget file

`.architecture/sql-budgets.json` holds one entry per counter: its number, what the number
counts (`unit`, `statements` when left out), and the reason it is that number. It sits
beside `.architecture/violations.json` and follows the same rule:

- a measurement **above** its entry fails — the work grew;
- a measurement **below** its entry fails — the entry is stale, and a budget nobody
  reaches no longer guards anything, so it is lowered in the change that lowers the work;
- a counter the run measured and the file does not hold fails as unlisted;
- an entry the run did not measure fails unless the run names the counter as skipped (the
  file that measures it says so), and a name nobody measures any more is stale.

The file is written by hand, so it is parsed by a `zod` schema in
`scripts/check/sql-budget/budget.ts`: `version` is the literal `1`, `measuredOn` is a real
calendar day in `YYYY-MM-DD`, `statements` is a whole number at least zero, `unit` is
`statements` or `rows`, and `note` states why the number is that number. An unknown field
is refused rather than ignored, and a refusal names the field (`entries[2].statements`) so
the person editing the file knows where to look.

`test/sql-budget.test.ts` proves the failing directions on budgets the case builds itself,
and then holds the measured fixtures against the committed file. It also proves the
schema's refusals and the base guard's findings.

## The base guard

The measurement gate keeps the file honest about the code, which leaves one way to pass
with more statements: raise the number in the same change that sends them. CI closes it
with `bun run check:sql-budget-base` (`scripts/check-sql-budget-base.ts`,
`scripts/check/sql-budget/base.ts`), the rule `.architecture/violations.json` already has:

- the budget file is read at the merge base of `HEAD` and `origin/main` (or at `--base
  <rev>`) and at the branch;
- a counter the branch measures higher than the base fails, naming the counter and both
  numbers;
- lowering a counter, adding one and removing one are not findings;
- a counter whose `unit` changed is not comparable with the base's number, so it fails
  and asks for a counter of its own.

A base that holds no budget file is not a base to compare with — the file is being
introduced by this branch — and nothing is reported as raised from it.

## What runs where

- `bun run check` runs `check:sql-budget`: `test/sql-budget.test.ts` (planning, turn read,
  snapshot capture, publication, applicability on both sizes) and
  `test/sql-budget-source.test.ts` (the one file read), each a file of its own and each
  about 2–4 seconds of case time. It costs the run's PostgreSQL server start, as any test
  run does.
- CI runs the same through `bun run check`, again in the blocking suite, where these files
  are ordinary blocking cases (they assert counts, not elapsed time, and nothing of them
  reads a clock), and the base guard as its own step beside
  `check:architecture-base` — `bun run check:sql-budget-base`.
- No case here is behind `MADARCH_SKIP_PERF`, because no case here runs a fill: the switch
  is for a measurement whose subject is a real fill of plugin turns. The day a budget
  needs such a fill, its cases take the switch the way `test/fill-static-heap.test.ts`
  does, and the file is listed in `test/slow-files.json` with its own measurement.

## Reproducing the numbers

```
box run <box> -- bash -lc 'cd <checkout> && bun test test/sql-budget.test.ts test/sql-budget-source.test.ts'
box run <box> -- bash -lc 'cd <checkout> && bun run check:sql-budget-base --base <rev>'
```

Each measured case prints its counters and the spans they were sent in (`sql budgets …`),
and the stability cases print three consecutive measurements (`sql budget spread …`). They
are equal on one machine: the fixtures are fixed, the reads are batched, and nothing in
the measurement depends on a clock or on the order the cases run in.
