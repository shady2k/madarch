# The trace states the order of a run's boundaries, and a poll reads the graph

Change: madarch-stm0.17
Base: 85a46b5eb6c2ebfedd9ccdea4c3343b4d83fb5b0
Tasks: madarch-stm0.17
Kind: no-behavior

## Intent

ALX-2178 / madarch-stm0.17, the third of the stage's three changes. A run's raw trace had become the load it was
meant to explain: one JSON line per statement and per file read, a memory reading on each of them, and a status poll
that read the growing file to say where the fill was. The trace now states the order of a run's *boundaries* — its
requests, transactions, units and steps — with the micro calls folded into the boundary that held them, and the
running fill's progress is read from its own journal in the graph, so a poll reads no byte of a raw trace.

## Out of scope

- The token accounting and the `agent-usage` move of ALX-2178's first change (`madarch-stm0.15`), and the wiki's
  single wake-up of its second (`madarch-stm0.16`): this change reads neither their code nor their rows.
- A new storage layer, a second writer, a new table or a new queue: the journal this reads already stands in the
  graph as `system.progress`, written by the one writer the fill uses.
- The trace format's reader (`src/obs/trace-report.ts`) and the run page's detailed record, which keep reading a
  trace when an engineer asks for it.

## Rationale

Kind `no-behavior`: no capability's words move. The trace is the run's diagnostic record, and the wiki's page still
follows the run through the same journal the orchestrator already writes; what changes is how much a record holds and
where a poll reads it. Without this change a page costs a line per statement and a memory reading per read, and the
status poll reads a file that grows with the run — the load the stage exists to remove.

The aggregates are stated on the boundary that held them, under fixed keys: a count, a total and a maximum time, the
summed rows and bytes, and the failures. The dimensions are the family's name and the numeric attributes its call
sites already set, never a path or a statement's text, so a trace cannot grow a key per call. A failed micro call
keeps its own line, so no error hides inside a count, and `MADARCH_TRACE_DETAIL=1` writes every micro span on its own
for the request an engineer is examining. The byte bound is applied while the run writes — the older records swept,
the run's own lines dropped and counted when even that is not enough, and its summary written regardless, because the
summary is the accounting record. A run's side files (its exchanges and its plugins' standard error, kept beside its trace) weigh in the same bound.

## Preserved contracts

- product-wiki/logs: the run's trace is still written beside the run, still trimmed with the run by the machine's age, byte and run bounds, still read when a page asks for a run's spans, and an agent unit's exchange still stands beside it and goes with it.
- fill-orchestrator/host: the background server still owns the orchestrator, and a running fill's state is still the run's own record in the graph, never a second count kept beside it.

## Coverage

- product-wiki/logs: static, test, review
- fill-orchestrator/host: static, test, review

## Where it is seen

Kind: internal
Place: the run trace kept beside the store and the status poll the wiki's home reads while a fill runs
Reason: a person still sees the same progress and the same run page; what changes is the record's shape and where a poll reads it, both of which an engineer reaches through the trace and the poll rather than a new control.
1. A fill runs and its trace is read: the file holds the run's steps, units and phases, each stating the statements and reads it held as one family with their count, time, rows and bytes, and no line per statement or read.
2. The wiki's home is open while the fill runs: the progress it shows moves as the run publishes units, and no trace file is read to answer it — the same page keeps answering after the run's trace is removed.

## Blocking questions

None.

## DONE WHEN

- A boundary's line states the families it held — count, total and maximum time, summed rows and bytes — and no line
  is written per statement, per file read, per stat, per mkdir, per removal or per readdir.
- A failed micro call keeps its own line with its path and its error, and the boundary counts the failure.
- `MADARCH_TRACE_DETAIL=1` writes every micro span on its own, and the aggregate is absent.
- The machine's byte bound is applied while the run writes: the oldest record goes, the run's own lines past the bound
  are counted as dropped, and the summary states written and dropped bytes and the sweeps.
- A run's side files weigh in the byte bound.
- A running fill's progress is read from its journal in the graph; `readFillProgressOf` no longer exists and the status
  poll answers after the run's trace file is gone.
