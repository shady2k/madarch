# Render database documentation with upstream Archify ERD

Change: madarch-47vw.21
Base: 6d7f549cdeb7a9658248641721bf5a15d465f597
Tasks: madarch-47vw.21
Kind: no-behavior

## Intent

The database and table pages keep their declared schema and foreign key views.
Archify renders the same graph facts as typed entity and relationship diagrams
through the existing diagram route. The table's named list keeps the exact
foreign key pairs, their declaration order, and retained source evidence.
Decision 0036 describes the rendering and template inheritance contracts.

## Preserved contracts

- product-wiki/views: the templates still choose each kind’s view, and the diagram and its links come from declared graph data.

## Coverage

- product-wiki/views: test

## Out of scope

Catalog and page layout changes in ALX-2789, static gates in ALX-2788, and the
deployment and visual acceptance in ALX-2790.

## Rationale

Use the existing diagram section and the pinned Archify renderer. Resolve the
render section from published templates and read it in one graph snapshot so
the ERD and the foreign key list agree across cursor windows.

## Where it is seen

Kind: request
Place: GET /render/diagram for the published database or table diagram section

1. Open a database page and follow a table from its ERD.
2. Open the table's diagram and follow a foreign key constraint to its column
   pairs and source evidence.

## Blocking questions

None.

## DONE WHEN

- Both published ERD sections draw complete projections with graph types and
  exact constraint pairs, including incoming and self-referencing foreign keys.
- The index has no diagram and the existing architecture diagram still draws.
