# The database read publishes the product's own tables, folds an idempotent repeat, names PostgreSQL and hands the reader a place

Change: madarch-47vw.38
Base: b25477e6ff350315c2fe5101bc5babf7484e1b16
Tasks: madarch-47vw.38
Kind: behavior

## Intent

The accepted Iteration 1 slice shows a reader what the `db-schema` reader learned of a
repository's SQL (the stage's decision is ALX-2609, beads `madarch-47vw.38`). Four defects in
what it learned stand between that slice and the
documentation it promises, and each is fixed where the fact is read, never on a page. What a
reader meets changes: the published table set, the duplicate-table warnings, a new `dbms`
value, and `origin` stated as a place for every kind, not for `db-schema` alone.

- **A session-local table reaches the published schema.** The graph's own measurement
  writes `CREATE TEMP TABLE madarch_graph_check_trace` in
  `src/adapters/schemas/graph-definition.ts`, and the reader published it as a table of
  the product's database. A `TEMP` table is the measurement of one session; it is now
  skipped, with its index, `ALTER TABLE` and trigger, and the measurement itself is
  untouched. A permanent table and a `TEMP` table may share a name: the permanent one
  keeps its `ALTER TABLE`s and indexes, and only the session-local reads are skipped.
- **An identical idempotent declaration is a warning.** `madarch_meta.schema_stamp` is
  declared by `src/adapters/schema-stamp.ts` and again by `src/adapters/schemas/graph-definition.ts`,
  both `CREATE TABLE IF NOT EXISTS` with the same columns. The reader answered
  `unsupported duplicate table declaration`. Two identical idempotent declarations now
  fold into one table that keeps both places, and every declaring file is a
  `code.declared-in` edge of its own — one edge per file, because the host's edge
  identity carries no line and two identical declarations in one file would otherwise
  lose the whole answer to `duplicate-edge`; a repeat that really differs still names the
  difference, and a pair whose first declaration is not idempotent stays a conflict,
  because a plain `CREATE TABLE` beside it fails the second time a store prepares its
  schema. A repeat is compared with what the first declaration stated, not with the
  columns a later `ALTER TABLE` added.
- **The database names no DBMS.** The catalogue row printed `Not stated` because nothing
  stated a dialect. The reader now names `PostgreSQL` when the SQL, its types or the
  code's driver state it, and nothing otherwise: only PostgreSQL's own markers count —
  its own type names (`jsonb`, `timestamptz`, …), a `pg_catalog` or `pg_temp` function,
  the PL/pgSQL language, and a PostgreSQL client imported by the code. A statement other
  databases share states nothing, so the catalogue never guesses.
- **A provenance is a content digest.** `origin` printed the store's 64-character digest
  for the text. The read now hands the reader the place: `path/to/file:line`, with the
  seven characters of the commit the repository was pinned at when `db-schema` states
  one. The digest stays in the locator for the fragment read, where it belongs. A
  provenance object states the same place and commit from its evidence locator, and a
  reader meets the commit's seven characters in the page's details and facts as well as
  in the header.

## Out of scope

- The template wording and chips that place these values on a page, and the compact
  blocks of the four database screens: packages B and C own the catalogue templates and
  the presentation. The header's chip is a plain `path:line` and a short commit here: a
  clickable place and the source's own name in that chip belong to package C
  (ALX-3018), which rewrites the header and its chips.
- Any SQL-specific behaviour outside `db-schema` and its adapters, and any change to the
  graph's storage, keys, addresses or writer (decision 0033).
- The migration state of a database: this reader of TypeScript SQL literals reads no
  migration source and keeps answering `not-described`.
- The composed statements the reader still cannot resolve, such as a table named by a
  substitution. They stay stated as problems, at their places, as they were.

## Rationale

The four answers the reader gave were wrong in the same way: it published what the
session or the store knew rather than what the source states. A table the source creates
`TEMP` is no table of the product; two idempotent declarations of one table are one table;
a dialect several databases share is no dialect; and a snapshot's digest is not a place a
person opens. Fixing them in the reader keeps the pages, the catalogue and the graph
untouched, and every fix has a regression case whose fixture is the project's own.

## Preserved contracts

- product-wiki/catalog: the database kind keeps its declaration, its fields and its terms, and the catalog check still validates every bound field.
- product-wiki/views: a kind's fields still reach its listing and its page through its declaration, and the database's DBMS row shows what its producer states.

## Coverage

- product-wiki/catalog: test
- product-wiki/views: test

## Where it is seen

Kind: internal
Place: the database route of the graph's own wiki, read through the catalogue's database list and its database, table and index pages
Reason: the values this change fixes reach a page through the catalogue templates that packages B and C rebuild, so no screen's shape changes here; the reader's own answers are what moved.

1. Open the database of the graph's own wiki: its DBMS row reads PostgreSQL, its table list holds no madarch_graph_check_trace, madarch_meta.schema_stamp draws no duplicate-table warning, and an origin reads a source path, its line and the seven characters of the commit it was read at.

## Blocking questions

None.

## DONE WHEN

- A source that creates a `TEMP` table states no table of it, and the graph's own
  `madarch_graph_check_trace` is absent from the tables, the stamp and every page, while
  the check trace keeps measuring.
- Two identical `CREATE TABLE IF NOT EXISTS` declarations of one table publish one table
  carrying both places, with no duplicate-table problem — two such declarations in one
  file state one `code.declared-in` edge and no duplicate edge identity; a differing
  repeat and a repeat whose first declaration is not idempotent stay a conflict naming
  the difference.
- A repeat after an `ALTER TABLE` of the same table is no conflict: it is compared with
  what its own first declaration stated, and the added column stays.
- A permanent table and a `TEMP` table of one name keep their own statements: the
  permanent table keeps its `ALTER TABLE`s and indexes.
- A database whose SQL, types or driver state PostgreSQL carries `dbms: PostgreSQL`; a
  database that states none carries no DBMS rather than `Not stated` invented by the read.
- An entity's `origin` reads `file:line` and, when the read was pinned, the seven
  characters of its commit; the digest is not shown as a place. An origin object's
  evidence locator states the same short commit, and the full revision is never printed.
- `bun run check`, `bun run check:architecture` (no new entry) and the changed test files
  are green, and the small-repository control still answers as before.
