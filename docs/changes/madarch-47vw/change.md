# A filled store's pages read what they show, and the Problems listing is bounded

Change: madarch-47vw
Base: d681d78fc21424cf597891594a120d100ca9feeb
Tasks: madarch-47vw
Kind: bug

## Intent

ALX-2096 / ALX-2081: after a deterministic fill, wiki pages timed out at 30 s and `/api/problems` never answered.
ALX-2081 measured two causes on a restored copy of the filled stand (127k nodes, 586k edges, 112k assertions),
and this change answers both where the measurement put them.

- **The code records are the product's, not one repository's.** `repositoryFactsAll` asked the graph for every
  repository's facts one repository at a time, so each repository read the whole contains tree, every file and
  every directory — twice per page frame, because both `loadPins` and `repositoryCounts` read them. The new
  `repositoryFactsAll` in `src/graph/records.ts` reads the records once and states every repository from them, and
  `src/knowledge/graph-read.ts` builds each page's answer from that one read. Measured on the stand copy: the code
  record statement fell from 6 calls / 26 341 ms / 53 676 rows to 2 calls / 9 952 ms / 17 892 rows for the same
  three page requests.
- **A current-value read asks for the rows a current-value answer is made of.** `assertionSelectionSql` sorted a
  kind's whole history through its picking windows even when the caller reads `currentValues`; it now narrows to the
  stream candidates before those windows (`src/graph/assertion-read.ts`), and the semantic record reads that only
  read values say `currentValues: true` (`src/graph/records.ts`), as the selector's own contract already allowed.
  The policy of decision 0039 item 25 is unchanged: context layers, `parent_recorded_seq` cutoffs,
  `contextRecordedThrough` fences, valid/recorded time, retractions, merged subjects, resolved assertions, unit and
  source filters, and code-point tie-breaking are the same windows, over the rows that can win.
- **A product read outside the page path carries the page's bound.** `boundedReadOwner`
  (`src/adapters/database-owner.ts`) gives a read a deadline over every statement, a share of the pool's connections
  and the caller's abort, and `collectProblems` (`src/knowledge/product.ts`) reads through it. The budget starts where
  the request does, not where the store does (`problemListing` passes its start to `collectProblems`), so the
  manifest, the revision and the open of the store are inside it, and the wait for a pool connection is spent against
  what is left of it (`transactionWork`'s `connectWork`); a connection the pool grants after the read gave up is
  released at once. The connections are the **product's** two, not each walk's (`connectionShare`), a walk's readers
  are counted (`src/knowledge/shared-read.ts`: one reader leaving ends that wait, the last one ends the walk), and a
  read's close aborts its own branches, refuses new ones and waits for every branch it started before giving up the
  clock. `GET /api/problems` passes the request's own signal (`src/server/knowledge.ts`).
- **A Problems read that met its deadline says so.** It used to answer an empty listing with `open: 0`, so the
  sidebar said nothing waits, the page said there are no problems, and «Не проблема»/«Создать задачу» answered a
  problem the page had just listed with a 404. `problemListing` now throws the read's outcome (504, its own sentence
  in the body), and the three paths say the timeout: the count draws no badge, the full page shows the message, the
  two presses say it instead of 404 (`src/knowledge/product.ts`, `src/server/knowledge.ts`).
- **A merged subject's streams are decided before the pick.** `activeSubjectsSql` (`src/graph/assertion-read.ts`)
  partitions by the subject an assertion is read at — the projection `graph_assertion_target` that
  `activeExistenceSql` applies before its own streams — so a subject an unmerge split away with an allocation keeps
  the stream the correlated test gives it instead of losing it to the other member's later row.
- **The test owner no longer drops a transaction's options.** `test/test-database.ts` forwarded `kind` and `work`
  but not the `TransactionOptions`, so every abort a case passed never reached the owner it borrowed.

Nothing here is a new selection rule, a new write path or a new table: one writer, one fill entry point and every
entity as a vertex are untouched.

## Rationale

The measurement is the argument: the frame's reads were state no page shows, read once per repository, and the
Problems listing had no bound at all while a page's operation had both a statement timeout and one connection
(decision 0036). Each fix is the smallest one at the place the measurement named.

## Out of scope

The remaining cost of the frame is **not** fixed here and is reported as its own finding: with a read deadline of
180 s, the bootstrap+navigation operation answers fully in 107.0 s, of which 64 076 ms is one statement —
`vertexCounts` (`src/knowledge/graph-read.ts`, `SELECT en.name, count(*) … WHERE active existence`), which evaluates
the active-existence predicate for every declared kind over every node. That needs its own design decision about the
sidebar's counts, not a rushed patch in this one.

## Preserved contracts

- Decision 0039 item 25 is the selection policy still: the same windows, over a narrowed row set, and the history
  read (no `currentValues`) still returns every row with its flags, diagnostics included.
- A repository's counts are its own contains tree, as 0039 item 1 states.
- The graph's one writer, the fill's one entry point and the single storage layer are unchanged.

## Coverage

- graph/records/repository: test
- graph/assertion-selection: test
- storage/read-bound: test
- knowledge/problems: test

## Where it is seen

Kind: internal
Place: the wiki's pages of a filled product and its Problems page
Reason: what a reader opens is unchanged in content; a filled product's frame reads less of the store, and the
Problems page answers within its bound instead of hanging.

## Blocking questions

None.

## DONE WHEN

- Every repository's facts are one read, and a product of two repositories reads its code records once.
- A current-value read returns exactly the rows the history read returns once filtered to selected/active, and the
  history read and its diagnostics are unchanged.
- A Problems listing holds at most two of the pool's connections, ends every statement at the read deadline, and
  answers with a sentence when it does not finish; a caller that leaves cancels its own statements.

## Measurements

The stand: `/home/box/diag`, a restored copy of the filled product (128 013 nodes, 588 494 edges, 112 987
assertions, 162 kinds with a value table), built binary, default read deadline (30 s, `MADARCH_READ_DEADLINE_MS`
unset), `bun scripts/build-binary.ts`, the fill child of `madarch serve` started with it.

| Read | BEFORE (`d60945c6`) | AFTER |
|---|---|---|
| `POST /graphql` `bootstrap + navigation`, alone, HTTP 200 + full data | 107.0 s at a 180 s deadline, 30 s TIMEOUT at the default | **11.9-12.5 s**, HTTP 200, full data |
| the same frame beside `/api/problems` | 30.0 s TIMEOUT | **25.3 s**, HTTP 200, full data (the listing itself ends at its 30 s bound) |
| the same frame with the fill child running (past its start-up reconcile) | 30.0 s TIMEOUT | **14.6 s**, HTTP 200, full data |
| the **first** frame right after `serve`, fill child starting | 30.0 s TIMEOUT (39.0 s wall) | 30.0 s TIMEOUT (39.0 s wall) — see the finding below |
| `/e/code.file` | 30.0 s TIMEOUT | **3.7-3.8 s**, HTTP 200, all 14 sections |
| `/e/code.repository` | 30.0 s TIMEOUT | **5.9-6.1 s**, HTTP 200, all 13 sections |
| `/api/problems` | 30.9 s, HTTP 200 with a fabricated empty listing (`open: 0`) | 30.2 s, **HTTP 504** with its own sentence, no count |
| `/api/problems?count=1` | 30 s, HTTP 200 `{ open: 0, ... }` | **HTTP 504**, no `open` |

The frame's own statements, two frames alone (pg_stat_statements): 2 calls / 11 110 ms for the kind counts
(`activeSubjectsSql` over the published kinds) and 2 calls / 8 649 ms for the catalogue's manifest dependencies; the
remaining 57 statements total 1 855 ms.

## Finding: the cold first frame is the fill's start-up reconcile, not a frame statement

`EXPLAIN (ANALYZE, BUFFERS)` on the two statements (measured on the stand, plans kept with the ALX-2100 record) puts
them at ~4 s each warm, and each is dominated by work that is inherent to the answer rather than by a missing index:
the per-kind pass over all 112 987 `$exists` assertions (162 value tables drive one join each), and the structural
header set — `SELECT header.assertion_id FROM assertion header JOIN node header_node … WHERE
header_node.entity_id = system.assertion` returns 113 492 rows for a query whose caller filters them away, and costs
1.1-1.3 s per scoped call. Driving the walk from a materialised attachment set of the requested kinds was measured at
162 s on the same stand for the dependencies statement (34× worse), so it was not kept. The first frame after
`serve` answers 39.0 s because the fill child's start-up reconcile holds the box's two vCPUs and the store while the
frame's ~20 s of SQL runs; the same frame answers 14.6 s with that child running past its reconcile and 11.9 s alone.
Cutting it below the 30 s bound needs the counts and the structural header set redesigned (or the reconcile deferred),
which is a decision about the sidebar's counts and the fill's start order, not a patch in this change.
