# The header's search answers within two seconds on a fifteen-thousand-entity graph, and a search the reader leaves never reaches the console

Change: header-search-throughput
Base: 0ef5e5b0ffbedbcb2d71c915d7240fcd501d290d
Tasks: madarch-header-search-timeout-ov2br
Kind: behavior

## Intent
On the demo stand's real graph (15,505 entities: 5,269 files, 5,263 commits, 1,342 folders) typing
`product.ts` into the wiki's header search — `searchGroups` — answers `The graph read timed out.` after
30.03 s instead of results, and `search_entities` in the graph MCP takes ~7.5 s for the same words. A
reader who navigates away while such an answer is still travelling gets
`Uncaught (in promise) AbortError: signal is aborted without reason` in the console. After this change a
header searches on that graph aim to answer in under two seconds. The shared MCP probe retains
`coverage.sourceText: complete` with the same 16 matches. Leaving a search must not produce an
uncaught rejection.

The measured cause: `searchHits` (`src/graph/graphql-read.ts`) builds one `UNION ALL` branch per
(kind, text field) — 307 on that catalogue — and each branch carries the whole correlated
`assertionExpr` CTE chain, evaluated per candidate row and twice per row (once for `value`, once inside
the `ILIKE` predicate), over every active vertex. The pinned-text index is not the bottleneck: its
statement answers in 81–194 ms with the trigram index.

## Out of scope
The graph's storage layout (one value table per kind and field) and any durable search projection over
it; the source-text index and its build; the wiki's page reads outside search; the search results page's
own design; the two smaller findings of the same walk (a horizontal scrollbar on the product settings at
1425 px, and the empty facet that shows only its count) belong to their own change. Further MCP
latency work on pinned-corpus membership is deferred until after the demo handoff.

## Changes to requirements
The header shows the title and the matched excerpt on separate lines. `searchGroups.results.matched` returns
a bounded excerpt around the first match. The full text remains on the record. See the proposed
`product-wiki/shell` requirement.

## Rationale
A result needs enough context to explain why it matched. A bounded excerpt lets a reader see a match
late in a long field and keeps the grouped result within the response limit.

## Preserved contracts
None.

## Where it is seen
Kind: request
Place: `POST /graphql`, the wiki's header search, and the graph MCP's `search_entities` tool
1. Open the product's wiki on a graph of about fifteen thousand entities and press Ctrl+K.
2. Type `product.ts`; the answers appear while typing, within two seconds, with no `search-error` line.
3. Type `product-pinned-source`; the same.
4. Search for a phrase that occurs after the first line of a long field. The result shows the entity title and an excerpt containing the phrase.
5. Navigate away while an answer is still travelling. The browser console stays empty.

## Coverage
- product-wiki/shell: test

## Blocking questions
None.

## Design and decisions

The typed value tables nominate candidate subject and field pairs. The GraphQL search selects the
authoritative assertion for each pair from all its eligible opinions, including opinions that do
not match the query. A pair becomes a hit only when its selected assertion was among the matching
values. This preserves retractions, context fences, resolution priority, language fallback, and
merge projection. Rank, deduplication, counts, and the result bounds run over those hits. Grouping compares full text
only when an entity has competing matches and fetches the matched values of the displayed rows
in one batch. The literal
ASCII search uses PostgreSQL's substring operator on lowercased text. Patterns and escapes still use
`ILIKE`.

Candidate identities are deduplicated before existence is read. A set of selected existence
assertions supplies membership once, and a membership lookup avoids pairwise comparisons of
hits and active nodes. A broad search can read substantial out-of-line values from small-looking
tables. Only the root search hit statement uses lower parallel scan costs. The snapshot serializes
that statement with its settings and restores the previous values before another resolver runs.
For each displayed hit, `matched` returns up to 240 Unicode characters with up to 60 preceding
the first match and a marker at each truncated end. The excerpt is cut on the server from the
value the search already reads for the row, so the response stays small and the stored value is
untouched. A literal query finds its first match by case-folded position; a query carrying an
`ILIKE` pattern has no single match position and its excerpt starts at the field's beginning.
The label accompanies the excerpt in the header and the existing `line` field stays available,
built from the same full value. Ranking, grouping, counts and result bounds use the original
assertions. On the stand the previous full `matched` selection for `product.ts` serialized
2,120,712 bytes against a 2,097,152-byte budget.

Shared MCP uses the same typed tables to nominate vertices and retains each candidate's own label,
even when another field matched. The pinned-text gate uses the manifest already held in the read
snapshot and reads the pin and membership properties it consumes. It resolves the same sealed
publication and then uses the same pinned-text index. Broad dispute reads start with the anchor
index and intersect with the requested subjects after merge projection. The record batch
probes for dispute anchors and resolves their slots before hydrating once, with the selected
assertion IDs supplied to SQL. No storage migration is needed.

A cancelled GraphQL body leaves the connection state unchanged. A lost successful body reports
the link offline. Command reads propagate cancellation and reject lost successful bodies as offline.

## Acceptance evidence

The unmodified demo API returned `TIMEOUT` for `product.ts` in 30.03 s. A read-only
`EXPLAIN (ANALYZE, BUFFERS)` of its SQL also exceeded both the 35-second and 65-second bounds. Restricting the original
query to the file kind let the plan complete in 3,632 ms and return the same file hit for comparison.
On the stand's database, the GraphQL probe returned the same file hit in 7 ms under
`EXPLAIN (ANALYZE, BUFFERS)`. The unfiltered search SQL returned 113 candidates in 934 ms for
`product.ts` and 1,146 ms for `product-pinned-source`. Each dropdown hydrated 14 displayed rows.

Chromium, using the Vite production build and the stand's read-only database, displayed all 14 rows
on each of two trials per query. Time from input to displayed rows was 1,643 and 1,333 ms for
`product.ts`, and 1,658 and 1,140 ms for `product-pinned-source`. There were no search errors or
console errors.

The old graph-only MCP statement took 1,091 ms under `EXPLAIN (ANALYZE, BUFFERS)`. The new one
took 12 ms. The shared MCP stdio probe returned five rows out of the same 16 matches for
`sourceText`, with `coverage.sourceText: complete`. The three calls took 1,998, 1,704, and 1,689 ms
and returned identical hits. A separate direct handler sample took 2,064 ms, and a repeat of the
stdio probe took 2,897, 2,168, and 2,053 ms. The pinned-corpus selection still dominates the
request, with 31,359 assertion rows and 1,155 ms of SQL execution in the captured plan. The coordinator accepted the observed range of 1.59–2.90 s with complete coverage and 16 matches
on 2026-12-09 (ALX-3394), and deferred the remaining pinned-corpus membership cost. The stand remained on
its original binary throughout. The browser and stdio probes used the candidate implementation
with a read-only connection.

The box passed 107 targeted backend tests, the ten toolbar and client tests, the wiki static
check, and the Vite production build. A mutation that ranked title hits below body hits failed
the new ranking test on result order.

The ALX-3406 review follow-up compared read-only PostgreSQL plans for the PR before and after
batching existence. The search statement took 1,361 → 1,286 ms for `product.ts`, 6,982 → 1,942 ms
for `pro`, 2,819 → 1,277 ms for `src`, and 8,543 → 2,026 ms for `ts`. For `pro` the previous
join removed 56,312,964 pairs. The new plan uses a hashed membership subplan and does not evaluate
existence in a correlated subplan per hit.

The proposed excerpt returned 8,227 bytes for the full header selection for `product.ts`. The search
section selection with ten rows per kind returned about 24 KB for each acceptance query in 1,910
and 1,294 ms. In Chromium, the four header samples were 2,557, 1,930, 1,836 and 1,863 ms from input.
Each displayed 14 rows and 13 excerpts, with no search or console errors. The first sample exceeded
the two-second target. The demo API and database data remained untouched by the probes.

## DONE WHEN
On the stand's 15,505-entity graph `searchGroups("product.ts")` and
`searchGroups("product-pinned-source")` answer in under two seconds without a timeout or a console
error. The shared MCP probe for `sourceText` retains 16 matches and
`coverage.sourceText: complete`. The coordinator accepted the measured 1.59–2.90 s range in
ALX-3394.
