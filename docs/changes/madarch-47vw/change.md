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
  and the caller's abort, and `collectProblems` (`src/knowledge/product.ts`) reads through it: the Problems listing
  runs at most `PROBLEMS_CONNECTIONS` (two of the pool's eight) transactions at once, and every statement of it ends
  at the product's read deadline. A listing that meets the deadline answers with its own sentence instead of hanging
  the page. `GET /api/problems` passes the request's own signal (`src/server/knowledge.ts`).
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
