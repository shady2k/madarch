# Render table diagrams with parallel foreign keys

Change: madarch-47vw.36
Base: 05f0cde393d2d46d24043adfbf5c6be512e6dc4f
Tasks: madarch-47vw.36
Kind: no-behavior

## Intent

Opening a table can fail when the local ER diagram routes several foreign
keys vertically between two tables. A reader should see the diagram and
follow its table links.

## Out of scope

Archify releases, the graph schema and foreign-key semantics.

## Rationale

Give the busiest same-column group an adjacent column when this reduces the
number of parallel routes that share the selected table's column. Archify
routes and validates the resulting grid.

## Preserved contracts

- product-wiki/views: the declared ER view still reads the same graph facts and preserves each foreign-key constraint, its ordered column pairs and links.

## Coverage

- product-wiki/views: static, test, mutation, review

## Where it is seen

Kind: request
Place: GET /render/diagram?format=archify for a table's declared ER section

1. Open a table whose local ER diagram has parallel and composite foreign keys.
2. Check that the diagram loads, the labels are legible and its links open the related tables.

## DONE WHEN

The reproduced table's Archify request returns HTTP 200 and its rendered
diagram shows all five relationships with separate labels and working links.
