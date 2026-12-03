# Database schema facts keep foreign keys, table constraints and their source evidence

Change: madarch-47vw.17
Base: dd646130d668e7de8ea1b2a9a7b81634605445c9
Tasks: madarch-47vw.17
Kind: no-behavior

## Intent

ALX-2609 iteration 1, flow A of the contract in ALX-2610: the facts the database pages are built on are the SQL's,
not a guess at it. The `db-schema` plugin now reads a foreign key as the constraint the SQL states:

- **Pairs in the constraint's order.** A single and a composite key are read from the inline, table-level and
  `ALTER TABLE … ADD CONSTRAINT` forms alike, and the pairs keep the order the constraint gives them.
- **A reference that names no column** is proven by the referenced table's own stated primary key, in the order that
  table states it. When that primary key does not pair with the referencing columns, the unit ends `partial` naming the
  constraint's file and line, and no edge puts the first column where the SQL named none.
- **A stable identity and the pair's position.** `code.foreign-key` keeps the constraint's identity as its
  discriminator and states the pair's `position`, so two foreign keys between the same column pair stay two edges and a
  composite key reads back as one constraint. Unnamed constraints use the resolved ordered mapping and its occurrence
  among identical mappings. A composite constraint publishes its edges only after validation of the whole mapping.
- **Table constraints belong to the table.** A table-level `CHECK` and a composite `UNIQUE` are the table's
  `constraint` value, as the SQL writes them; neither is a property of one of its columns (a table `CHECK` used to be
  attached to the column when the table had exactly one).
- **Migrations are stated as unread, never as absent.** The database's new `migrations` value is `not-described`: this
  reader reads the SQL of TypeScript literals and no migration source, so it can never claim `none` without proof.
- **Evidence is the statement, pinned to the source.** Table and column evidence use their declaration even when
  the extractor first found the table through an index or constraint. PostgreSQL byte offsets map to lines in the
  original TypeScript source, including escaped strings, line continuations and multiline substitutions. The extractor
  hashes each file once and carries its digest on every fact's evidence.
- **The viewer can open that exact version.** Pass `AssertionEvidence.targetUid` as `evidenceTarget` to GraphQL
  `source(repository:, path:, from:, to:, evidenceTarget:)`, with the path and inclusive lines from the evidence locator.
  A returned range keeps the stored UTF-8 source and observes the file text byte limit. `null` means that revision or
  path is unavailable. The snapshot's raw content field is private to the reader. Existing `source` requests without
  `evidenceTarget` keep the file viewer's usual behavior.
- **The graph's verdict follows the edge.** `code.foreign-key` joins two `code.column`s with `target_column` and
  `position`, and the verdict rule expected it between two `code.table`s with properties no producer writes.

## Out of scope

The pages that show these facts (flow C owns the database page templates), the reusable ER block (flow B), the
mechanism tables, and any new plugin or stage: this change is the reading of the SQL and the facts it states.

## Rationale

The catalogue already declared the edge between columns (`catalog/catalog.yaml`, `code.foreign-key`), and the plugin
already emitted it, so the verdict rule was the stale half of that pair; it now reads what the graph holds. Everything
else is the smallest change at the place that read the SQL wrongly: one record per constraint instead of one per column
pair, the primary key order kept where the pair needs it, and table constraints kept on the table. The PostgreSQL
lexer's token offsets preserve the text of each `CHECK` expression, including the original Boolean grouping.
Two values are added to the catalogue (`code.table.constraint`, `code.database.migrations`) because the
pages need facts to show where they currently show nothing; no page template changed (flow C owns them).

## Preserved contracts

- product-wiki/extractor-mapping: the plugin emits only the keys its declaration holds — the added values are fields of kinds the mapping already ties and of an edge it already ties, so no unmapped key appears and no mapping row changes.
- product-wiki/catalog: the starter set still holds the whole entity catalog and passes its own check, and the published starter schema is regenerated from the added values byte for byte.
- fill-orchestrator/attempt: a unit still ends complete, or partial with a cause naming every file and line it could not read, and the reading of columns, indexes and defaults is the same.
- fill-orchestrator/publish: the facts still reach the graph through the one writer and one publication per unit generation, with no new table, second writer or fill entry point.

## Coverage

- product-wiki/extractor-mapping: test
- product-wiki/catalog: static, test
- fill-orchestrator/attempt: test
- fill-orchestrator/publish: test

## Where it is seen

Kind: internal
Place: the graph the wiki reads, and the database, table and index pages built on it
Reason: the change is the plugin's reading of the SQL and the shape of the facts it writes; no page, control or
  command changes here, and the database pages that show these facts belong to their own change of the same iteration.

1. A schema with a composite foreign key shows the pair's columns in the constraint's order, and a second foreign key
   between the same columns is a second relation rather than a replacement.
2. A schema whose constraint joins two columns to one names that constraint's file and line as a problem, and no
   relation is shown that the SQL did not state.
3. A table with a composite `UNIQUE` and a table `CHECK` states them once, on the table; its columns are not marked
   unique or checked individually.
4. A column and a foreign key added by `ALTER TABLE` open the `ALTER` statement as their evidence, and the lines they
   name are the file's own even when the SQL holds text of another script.
5. After a schema file changes, opening the earlier evidence still answers the original source range. An excluded
   path or unavailable snapshot returns `null`.

## DONE WHEN

The `db-schema` plugin answers every foreign key as the constraint the SQL states — single, composite, inline,
table-level and `ALTER`, with a proven reference when the SQL names no column and a `partial` problem when it cannot be
proven — keeps two keys between the same columns apart, states table `CHECK` and composite `UNIQUE` on the table,
states migrations as undescribed, and gives every fact the evidence of the statement that states it, pinned to the
source's exact blob.
