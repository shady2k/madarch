# Reusable wiki table and relation modes

Change: madarch-47vw.41
Base: d043714547a24b77677f9bf25ad582d62e903c2b
Tasks: madarch-47vw.41
Kind: behavior

## Intent

Provide seven reusable template modes for compact statistics, table cells and directed relations, without SQL-specific rendering.

## Out of scope

Entity problem status is tracked separately as madarch-qy9q. Database templates and graph API changes are outside this change.

## Preserved contracts

- product-wiki/views: existing page declarations and relation layouts remain available.
- product-wiki/internationalization: values and labels follow the reader's language.

## Coverage

- product-wiki/table-presentation-modes: navigation-counts, table-cell-modes, directed-relations, header-search
- product-wiki/views: test
- product-wiki/internationalization: test

## Where it is seen

Kind: request
Place: pages whose templates declare the new table, relation and counter modes.

1. Open a page with counters, linked cells, badges and chips.
2. Inspect directed relations and source evidence.
3. Filter a table using the input in its header in both themes.

## DONE WHEN

- All seven modes are selectable in YAML and retain existing declarations.
- Directed relation evidence is never invented.
- Focused tests and browser checks pass in light and dark themes.
