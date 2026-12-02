# Bound the work of the Home GraphQL page

Change: madarch-64o5.212
Base: f84b0a29f7f954109e3e64005825f588b4f9b648
Tasks: madarch-64o5.212
Kind: no-behavior

## Intent

Keep the complete Home operation within five seconds on a populated store.

## Out of scope

- Store schema and GraphQL schema changes.

## Rationale

The page reads its graph snapshot directly. Repository pins and fill progress are loaded by the requests that use them. Identical aggregate counts share one result within the snapshot. Aggregate fields select their typed assertions and retractions in sets before grouping, and relation reads use the existing attachment indexes to check visible endpoints.

## Preserved contracts

- graph-queries/as-of: GraphQL keeps the same visible entities, typed values, and temporal and language selection.
- graph-queries/view: All Home sections retain their filters, totals, groups, buckets, ranks, and labels.

## Coverage

- graph-queries/as-of: test
- graph-queries/view: test

## Where it is seen

Kind: internal
Place: the wiki Home request and the GraphQL read layer
Reason: The same page renders sooner with exact aggregates over its graph snapshot.

1. A page can read its graph data while a fill is recorded.
2. A Home operation receives all seven sections and shares identical file counts.
3. A source selection within a GraphQL fragment still reads pinned text.
