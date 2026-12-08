# The pinned-text cache stands in the store before anything reads it

Change: pinned-text-index-cache
Base: 5801aedc01e5e6885e285116c3df8d4e589a6cdf
Tasks: madarch-64o5.100
Kind: no-behavior

## Intent
The R3 pinned-text cache is the storage half of the owner's approval of 2026-12-08 19:48 MSK (ALX-3262, decision 0042,
"R3 pinned-text index design"): a fill must be able to search the text Git holds for its pins instead of walking Git at
request time. This change builds the store side of that cache and nothing a reader can see yet.

The three relations are declared by the central store preparation, where the store's other tables are declared, not by
an adapter that creates its own: an immutable payload/outcome keyed by repository identity, blob object format and id,
and index format, with a GIN `pg_trgm` index over the same Unicode fold the graph's search uses; a snapshot membership
keyed by source revision and file uid, carrying the verified repository, commit, path and blob, or a terminal omission
reason; and a publication header keyed by context domain, exact pin set and source revision. One adapter under
`src/adapters/` is the only writer and reader of them.

`no-behavior`: no route, tool or page reads the cache, and `search_entities` still answers `sourceText: unavailable`.
What changes is what a store holds: the three tables and their guards, the extension the trigram index needs, and the
sweep that keeps the projection from growing. Building, publishing and searching the cache, and the merge into
`search_entities`, are step 2 (ALX-3285).

## Rationale
Decision 0042 authorises the cache and the owner's conditions recorded on ALX-3236 fix its shape: an immutable source
revision, an unchanged `(repo_uid, blob_id)` never read twice, a sweep that removes interrupted and superseded revisions
and every orphaned payload, and a build that is lazy. A retention window keeps a cursor alive, and each row's window runs
from the moment it became collectable — a staging row from its birth, a superseded publication from the seal that
superseded it, an orphaned payload from its own write — so a long-lived publication is not deleted two seconds after it
was replaced and a payload written before its staging is not taken for an orphan. This change lands the storage those conditions are made of, so
step 2 composes a cache that already holds its invariants rather than introducing them beside a reader.

## Out of scope
- The queue, the lazy build, reading blobs through the plugin host, publication on readiness, the read-time snapshot
  intersection, the merge into `search_entities`, `coverage`, snippets and the cursor: step 2, ALX-3285.
- Any table, column or adapter beyond the three relations decision 0042 names; the architecture check names them one by
  one and reports a fourth.

## Preserved contracts
- graph-queries/rebuild: the engine stays derived and rebuildable; the cache is one more rebuildable projection and never a fact.
- graph-queries/as-of: the graph's tables, its writer and its schema stamp are untouched, so every answer for a time on both axes is the one it was.
- product-repository/contract: the store's published mechanism schema keeps its version; the cache schema is a module of its own with its own stamp.

## Coverage
- graph-queries/rebuild: test
- graph-queries/as-of: test
- product-repository/contract: test

## Where it is seen

Kind: internal
Place: the product's PostgreSQL store, prepared by `prepareStore`
Reason: no reader is connected in this step; the behaviour is the store's schema and the storage invariants.

1. Prepare a store and read `pg_tables` and `pg_indexes`: the three cache relations and the trigram index stand.
2. Search, stage, seal and sweep through the adapter: an unchanged blob is not read twice, a sealed revision gains no
   member, a ready publication is immutable, and the sweep deletes a superseded revision's members and every payload
   no remaining member references — including after a pin moves or a repository is unlinked, when the domain's new pin
   set retires the publication of the old one.
3. Run `bun run check:architecture`: the three tables pass as the owner decision's named exception, and a fourth table
   in that module is still refused.

## Blocking questions
None.

## Design and decisions
Decision 0042, "R3 pinned-text index design", and its "Owner approval of the cache relations" paragraph. The bound is
1 MiB of text per blob, checked by the database and by the adapter: a larger blob is recorded as an exclusion with its
reason, never truncated. The read's exact predicate is the literal `strpos` of the same fold, with the trigram index as
a candidate prefilter only; `tsvector` is not used for literal code search.
