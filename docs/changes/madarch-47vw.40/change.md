# Compact database documentation

Change: madarch-47vw.40
Base: b3f561ced9e31d673cbb954b31887e57d1f870f8
Tasks: madarch-47vw.40
Kind: behavior

## Intent

Readers can navigate from the Databases catalogue through a database and a table to a column and its pinned definition. Each screen uses localized labels and the shared wiki components.

- The catalogue has a summary strip, search inside the table header, aligned counts and a DBMS column when a source names one.
- A database puts its repository, whole-database counts and source in the header, followed by the ER diagram, the table list and migration information.
- A table opens with the four-column data dictionary and surfaces available parser warnings. The index table identifies unique and partial indexes and links to indexed columns. The local ER diagram supplies a table of incoming, outgoing and self-referencing constraints with linked endpoints and version-pinned source.
- A column has a type signature, source, properties, linked references and usage, and its pinned definition.

## Rationale

The owner approved the four-screen redesign on 2026-12-06. It reuses the shared table, relation, facts, diagram and source components. The relation rows and the diagram share the same projection and evidence, including composite keys.

## Out of scope

- Database extraction and schema changes, tracked in madarch-47vw.38.
- Entity problem badges, tracked in madarch-qy9q.
- The live stand update and browser acceptance follow the merge.

## Preserved contracts

- product-wiki/views: test — both ER renderers, FK navigation, legacy templates and the index page retain their bindings.
- product-wiki/internationalization: test — new template labels have English and Russian text.
- product-wiki/presentation: test — kinds still choose their own templates and the starter binds all four screens.

## Changes to requirements

- product-wiki/database-screens: add. The database route documents the schema and links to evidence.

## Coverage

- product-wiki/database-screens: test
- product-wiki/views: test
- product-wiki/internationalization: test
- product-wiki/presentation: test

## Where it is seen

Kind: screen
Place: the Databases catalogue, a database, a table and a column in a served product wiki
Mockup: docs/prototypes/madarch-47vw.40/database-screens.md

1. Open Databases and filter using the first table heading.
2. Open a database and follow an ER node to its table.
3. Open the source of a constraint and then open a column from the data dictionary.
4. Read the column definition from its retained source.

## Blocking questions

None.

## Design and decisions

The catalogue reads the kind totals together and pages the table at ten databases to fit the existing 5,000-node GraphQL budget. Row counts for columns and indexes are batched. The links counter names the entity's immediate outgoing links.

The table's constraint table uses the ER projection's ordered endpoints and pinned evidence. The column's full lists handle cases where the header only has room for its first foreign-key reference.

## DONE WHEN

- The published templates compose within the existing query budget.
- The catalogue, database, table and column render in Chromium in both interface languages and themes.
- Existing ER navigation and source links remain usable.
