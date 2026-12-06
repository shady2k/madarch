# The database route's four screens stated from their dense headers down

Change: madarch-47vw.40
Base: b25477e6ff350315c2fe5101bc5babf7484e1b16
Tasks: madarch-47vw.40
Kind: behavior

## Intent

The database route is documentation of the data, not of the graph. Four page templates state it that way, using the
compact section modes package B (madarch-47vw.39) gave the UI kit: the header's `metadata-line` and provenance chip,
badges on a table cell and on a column's name, linked cells, relation chips, a facts grid that omits what the source
states nothing about, and a diagram that states a single unconnected entity instead of drawing an empty frame.

- The catalogue (`catalogue-code-database.yaml`) stops naming the list twice, aligns its counts and states the DBMS only
  while some database states one.
- A database (`code-database.yaml`) states its repository and its whole-database table, column and index counts in the
  header's metadata line; the duplicated «Сведения» grid is gone, so the schema follows the header on the first screen;
  the tables list keeps its counts and the migrations row states the source's own words.
- A table (`code-table.yaml`) opens with its columns: a key is a badge beside the column's name, a foreign key is the
  column it reaches as a link rather than the number one, and the indexes a column belongs to are links. The indexes
  table carries a unique badge, and a table with no relationship says so instead of drawing an empty picture.
- A column is a page of its own (`code-column.yaml`, new): its type, its table and the column it references under the
  title with one provenance chip, its properties without empty rows, its three link lists as chips, and the statement it
  was read from at the bottom.

## Rationale

The owner rejected the first iteration's presentation on 2026-12-06: the pages repeated the graph's own record beside
the documentation, spread one value over a column of dashes, and put a 40-character digest and a second heading where a
reader expects the subject. Package A fixes the data; package B gives the kit the compact modes; this change is the
composition layer that spends them, so every screen states its subject once, in the reader's words, and every reachable
page is one press away.

## Out of scope

- The data `db-schema` publishes (temporary tables, duplicate collapse, DBMS values, readable provenance): package A,
  `madarch-47vw.38`.
- New UI kit modes. Where this package needs a mode the kit does not have — one cell holding a type together with its
  `NOT NULL`/`DEFAULT`/`CHECK` words, a direction word that differs per row of one foreign-key list, a `PARTIAL` badge
  from a condition's presence, chips inside a table cell, per-kind counts in a stats strip, a problem badge on an
  entity, and an inline search inside the table's own header — the template does not work around it: the report names
  each one, with the file and line of the mode's absence, for its own card.
- Rebuilding the stand on `vm-agents` and the browser walk of the four screens in both themes: those follow the merge,
  because the stand is built from `main`.

## Preserved contracts

- product-wiki/views: test — the database's ER projection, its foreign-key links and the index page's own reads are unchanged, and the index template is untouched.
- product-wiki/internationalization: test — every word this change adds is stated in both interface languages.
- product-wiki/presentation: test — a kind's declaration still chooses its card and its page, and the starter set's record templates still bind their kinds.

## Changes to requirements

- product-wiki/database-screens: add. The catalogue, database, table and column pages state their subject from their
  dense headers down, as the proposed capability states.

## Coverage

- product-wiki/database-screens: test
- product-wiki/views: test
- product-wiki/internationalization: test
- product-wiki/presentation: test

## Where it is seen

Kind: screen
Place: the Databases catalogue, a database, a table and a column in a served product's wiki
Mockup: docs/prototypes/madarch-47vw.40/database-screens.md

1. Open the catalogue of databases: one heading, the counts in their own aligned columns, the list's search, and the DBMS column only while some database states one.
2. Open a database: the repository and the whole-database counts stand under the title, the schema follows on the first screen, then the tables with their counts and the migrations in the source's words.
3. Open a table: the columns come first, each key a badge, a foreign key the column it reaches as a link and the indexes the column belongs to as links; the indexes table carries the unique badge; a table with no relationship states so instead of an empty picture.
4. Open a column from that table: the type, the table and the referenced column stand under the title with one provenance chip; the properties omit what the source states nothing about; the three link lists are chips; the definition opens at the line the column's name was read from.
5. Switch the browser to dark and to Russian: the same pages state the same words, with no untranslated key and no layout broken.

## Blocking questions

None.

## Design and decisions

The four templates compose the kit's compact modes rather than introducing a component: the header builds its metadata
line from `metadata-line`, the table draws a key as a badge beside a cell's value and a reachable page as a link, the
relations component draws a short list as chips once it holds the whole answer, and the facts grid omits an empty row.
The column page extends `entity`, excludes the graph record, the details dump and the neighbourhood picture, and asks
only what a data dictionary states of one field.

The database page's header counts columns through `relationCountAggregate` (the database's tables, then each table's
columns), the same read the index count already used. The catalogue keeps its table and index counts and does not add a
column count: two multi-hop aggregates on one row of a 20-row page cost 8 232 nodes against the 5 000 the page may ask,
so the list stays at 4 232; a batched per-kind count is a read the graph does not have and stands in the report.

## DONE WHEN

- The catalogue, a database, a table and a column state their subject once, from a dense header down, and no page
  repeats the graph's own record beside it.
- Every value that names a page — a repository, a table, a referenced column, an index — is a link to that page.
- The migrations and the DBMS state what the source said in words, never a raw token and never an empty heading.
- A column has a page of its own that states its type, its table, its references, its properties, its links and its
  definition.
- `bun run check`, `bun run check:architecture`, the database route's own tests, and the wiki app's own check, tests and
  build are clean.
