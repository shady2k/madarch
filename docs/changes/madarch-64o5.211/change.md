# Bound edge kind presence reads

Change: madarch-64o5.211
Base: 81e722f69105814a59da9230e36175d9789fc82b
Tasks: madarch-64o5.211
Kind: no-behavior

## Intent

Check whether an edge kind has any edges by seeking in the existing kind-leading index, without scanning unrelated edges.

## Out of scope

- Schema and index changes.

## Rationale

The existing kind-leading index supports an ordered probe without changing the schema or the answer. A direct equality predicate can lead PostgreSQL to scan all unrelated edges when the kind is absent.

## Preserved contracts

- graph-queries/as-of: graph reads retain their existing results, including when an edge kind is absent.

## Coverage

- graph-queries/as-of: test

## Where it is seen

Kind: internal
Place: graph reads used by fill and wiki pages
Reason: The query preserves its boolean answer while bounding the database work.

1. Presence checks return the same answer for present, empty, and unknown kinds.
