# The database read publishes an index's access method, its expression keys and its predicate, at the place it read them

Change: madarch-47vw.46
Base: a66367c313f6a6d382b0d3594d9d64d8bedb87c7
Tasks: madarch-47vw.46
Kind: behavior

## Intent

An index page could say what an index covers only when every key was a plain column, and it said nothing of the
access method PostgreSQL built it with. A reader of the database documentation therefore met an index page with an
empty type and a table-level warning instead of the index: a partial index was a table's problem, an index over
`lower(name)` or `jsonb_hash_extended(key,0)` was "unsupported", and `USING gin` was not shown at all.

The read now publishes an index's `method` and its key expressions in declared order, keeps the plain columns as
`code.index-columns` edges with their positions, and reads the predicate of a partial index from the source text.
What a reader meets changes on the index, table and column pages, and the warning a table still shows names the file,
the line and the reason, so the builder of an unreadable index knows where to look.

## Rationale

An expression index is an ordinary index of PostgreSQL, not an incomplete schema: it belongs on the index page, with
its expression, and it is no reason to warn about a table. The planner's choice of access method is part of what the
index is. The owner's boundary for this card (`madarch-47vw.46`): an index over an expression is a normal index, the
warning plaque is drawn only where the read really failed and names the file, line and reason, and PostgreSQL's default
`btree` is stated rather than left empty.

## Out of scope

- The screen layout that places these values: the index, table and column templates are packages ALX-3051/ALX-3053.
- The `Type` column of the catalogue tables, whose value arrives from this read: ALX-3051 declares it.
- An index this reader still cannot read — an operator class, a key composed at run time, a predicate composed at run
  time — keeps stating a problem at its place; the plugin does not guess.
- Any SQL-specific behaviour outside `db-schema`, its contract and the index page's declaration.

## Preserved contracts

- product-wiki/catalog: the catalog check still validates every bound field, and a new field is declared with its type, its binding and its terms.
- product-wiki/views: a kind's fields still reach its listing and its page through its declaration, and existing index pages keep their key chips, uniqueness and predicate.
- product-wiki/internationalization: the two new facts have English and Russian labels.

## Coverage

- product-wiki/index-facts: test
- product-wiki/catalog: test
- product-wiki/views: test
- product-wiki/internationalization: test

## Where it is seen

Kind: screen
Place: the index page of a served product's wiki, and the table page whose index list links to it
Mockup: docs/prototypes/madarch-47vw.46/index-keys.md

1. Open a table that declares an index over `lower(name)` and a partial index, and read its index list.
2. Open the expression index. Its key table lists `lower(name)`, and its facts state the access method `btree` and the predicate of a partial index.
3. Open an index covering both columns and expressions. The key table follows their order in the DDL.
4. Open a `gin` index and read `gin` in its method fact.

## Blocking questions

None.

## Design and decisions

The extractor publishes `key_parts` with each column or expression at its DDL position. The page reads this list in
order. The existing `code.index-columns` relation supplies column links and the rows for records awaiting a refill.
The predicate and expressions retain their source text, including quoting and operator precedence.

An access method stated by `USING` is published; a statement that states none publishes PostgreSQL's default `btree`.
When a key or predicate overlaps a recorded TypeScript substitution, the table reports the unreadable part with
its file and line. Static SQL strings are preserved. The table also reports an operator class the extractor cannot
place or an access method composed at run time.

The facts component shows a warning row by its own text: the row's value is the message, so a message that the graph
states is drawn rather than the label it was computed under.

## DONE WHEN

- An index over one or more expressions is published with its expressions in declared order, and its table states no `unsupported` value.
- A partial index carries the predicate as the SQL writes it, and a `USING gin`/`hash` index carries its method; an index that states no method carries `btree`.
- An operator class, a run-time key or a run-time predicate keeps the index unpublished and states the reason with the file, the line and the operator class.
- `bun run check` and the changed test files are green, and the index page composes its facts from the published values in both languages.
