# The header's search answers within two seconds on a fifteen-thousand-entity graph, and a search the reader leaves never reaches the console

Change: header-search-throughput
Base: 0ef5e5b0ffbedbcb2d71c915d7240fcd501d290d
Tasks: madarch-header-search-timeout-ov2br
Kind: no-behavior

## Intent
On the demo stand's real graph (15,505 entities: 5,269 files, 5,263 commits, 1,342 folders) typing
`product.ts` into the wiki's header search — `searchGroups` — answers `The graph read timed out.` after
30.03 s instead of results, and `search_entities` in the graph MCP takes ~7.5 s for the same words. A
reader who navigates away while such an answer is still travelling gets
`Uncaught (in promise) AbortError: signal is aborted without reason` in the console. After this change a
header search on that graph answers in under two seconds, the MCP's `search_entities` answers in one to
two seconds with `coverage.sourceText: complete`, and a search the reader leaves is an answer of the
transport, never a rejection in the console.

The measured cause: `searchHits` (`src/graph/graphql-read.ts`) builds one `UNION ALL` branch per
(kind, text field) — 307 on that catalogue — and each branch carries the whole correlated
`assertionExpr` CTE chain, evaluated per candidate row and twice per row (once for `value`, once inside
the `ILIKE` predicate), over every active vertex. The pinned-text index is not the bottleneck: its
statement answers in 81–194 ms with the trigram index.

## Out of scope
The graph's storage layout (one value table per kind and field) and any durable search projection over
it; the source-text index and its build; the wiki's page reads outside search; the search results page's
own design; the two smaller findings of the same walk (a horizontal scrollbar on the product settings at
1425 px, and the empty facet that shows only its count) belong to their own change.

## Changes to requirements
None. The search answers the same entities, grouped by the same kinds, with the same ranks, counts and
lines; only the time it takes and the transport's handling of a cancelled read change.

## Rationale
The capabilities say what a search answers, not how long it may take, so this is a defect against them
rather than a new promise: the header's search on a graph of the size the stand holds stops answering at
all, and a read a reader leaves leaves a rejection in the console. The fix restores the answers the
capabilities already state, within a time a person waits for, and adds no requirement.

## Preserved contracts
- product-wiki/shell: the header's search still answers the same entities, grouped by the same kinds, with the same ranking (a label match above a text match, then the shorter value, then the node id), counts and paging; only the time it takes and the handling of a read the reader left change.

## Where it is seen
Kind: internal
Place: the wiki's header search and the graph MCP's `search_entities` tool
Reason: the answers, their grouping, their ranking and their paging stay as they are; only the time they take and the transport's handling of a read the reader left change.
1. Open the product's wiki on a graph of about fifteen thousand entities and press Ctrl+K.
2. Type `product.ts`; the answers appear while typing, within two seconds, with no `search-error` line.
3. Type `product-pinned-source`; the same.
4. Navigate away while an answer is still travelling; the browser console stays empty.

## Coverage
- product-wiki/shell: test

## Blocking questions
None.

## Design and decisions
The graph search stops evaluating the field expression per row: the candidate assertions of the searched
kinds and fields are projected once and matched once, as `developmentMatches` already does for the MCP,
and the value a row shows is read from that projection. The body read in `wiki/app/src/client.ts` is
guarded like the connection itself.

## Acceptance evidence
Pending, and recorded on the tracker task: the stand's `EXPLAIN (ANALYZE)` numbers before and after the
change, the header search and `search_entities` timings, `wiki/app/src/client-abort.test.ts`, and the
graph read's own search cases.

## DONE WHEN
On the stand's 15,505-entity graph `searchGroups("product.ts")` and
`searchGroups("product-pinned-source")` answer in under two seconds without a timeout or a console
error, and `search_entities` answers in under two seconds with `coverage.sourceText: complete`.
