# A field the published schema shows always has its assertion value table

Change: madarch-q3ak.2
Base: 6a4945695d9e51bac518a1f8559f03332a70da1f
Tasks: madarch-q3ak.2
Kind: no-behavior

## Intent

A product that takes a plugin's kind can read that kind's details. The GraphQL schema and a page's details, filters and
projections read a kind's fields and an edge's attributes from the published manifest, which is the product's
declaration plus the fields each installed plugin's contract declares for that kind (`src/graphql/manifest.ts`). The
store prepared a value table for each field of the graph contract, which took only the manifest's own field
declarations. A plugin field the product did not bind — `doc.term.code`, declared by the bundled glossary plugin's
contract for a kind the starter catalogue binds to the agent — was published as a field of the kind and had no table.
Reading a term's details then failed with `relation "a_ea4870df0e3e2a7813bd7f3884e5c2df" does not exist`, through
`/graphql` and through MCP `graph_query` alike, and the glossary plugin could not state its own declared field.

After this change one declaration answers both sides: `declaredKindFields` and `declaredEdgeFields` in
`src/product/manifest/kinds.ts` merge a declaration's fields with the ones its plugins' contracts declare, a name
stated once, and both the published schema and the graph contract the store prepares read that list. Every field or
attribute a page can show therefore has its value table, and a plugin's declared fields are storable in any product
that takes the plugin. The graph schema stamp changes with the contract, so the next preparation of an existing store
adds the missing tables; nothing is dropped.

## Out of scope

- The key a plugin declares for a kind the manifest also declares: `doc.term` stays keyed by `identifier` in the
  starter catalogue while the glossary plugin states `name`, so the plugin still cannot state that kind there. That
  declaration conflict belongs to the contract work of `madarch-64o5.147`, not to this fix.
- Judgement, visibility or temporal selection of the values: the fix only prepares the tables the reads already named.
- The starter catalogue's own declarations, its templates and the shape of its SDL.

## Rationale

The published manifest is what the schema generator, the page contract, the MCP `graph_schema` answer and the reads
already consume, and both sides must name the same fields. Restricting the published fields to the manifest's own
declarations the other way round would take the glossary plugin's `code` away from every product that takes it — a
field the reader already sees — and would move the golden starter SDL. Growing the storage contract is additive: new
tables only, no column removed, no value rewritten. No requirement text changes: the writes and reads the engine
already promises keep their shape, and the fix brings the store's tables back to them.

## Preserved contracts

- graph-queries/view: a page's details, filters and projections answer the same fields, now with their tables.
- product-repository/manifest: a manifest declares its kinds and fields, and a plugin's contract supplies the fields it fills beside them.

## Coverage

- graph-queries/view: test
- product-repository/manifest: test

## Where it is seen

Kind: command
Place: `bun test test/graphql-published-fields.test.ts`

1. Read a product whose kind is filled by a plugin that declares one more field than the manifest binds.
2. Check that every field and attribute the published schema shows has its assertion value table in the prepared store.
3. Write a term through the MCP host's write path and read it back with `details`, source and author included.
