# Document database triggers

Change: madarch-47vw.49
Base: a66367c313f6a6d382b0d3594d9d64d8bedb87c7
Tasks: madarch-47vw.49
Kind: behavior

## Intent

Expose the triggers a table's SQL declares so readers can tell when they fire, which function they call
and where they are defined.

## Out of scope

- Evaluating SQL assembled by runtime code, resolving a database's runtime search path, and rendering function body excerpts.
- Deploying the updated catalogue or refilling an existing product's published wiki.

## Preserved contracts

- product-wiki/catalog: the catalogue declares the trigger fields and their producer.
- product-wiki/views: the table's own template places the trigger section.

## Coverage

- product-wiki/table-triggers: test
- product-wiki/catalog: test
- product-wiki/views: test

## Where it is seen

Kind: screen
Place: the Triggers section of a database table page.
Mockup: docs/prototypes/madarch-47vw.49/triggers.md

1. Open a table with a trigger and read its timing, events and function.
2. Follow the file and line to open the retained declaration.
3. Open a table without triggers and read the empty state.

## Blocking questions

None.

## DONE WHEN

- The parser and graph retain the known trigger facts, the declaration's source and any unavailable-body reason.
- The table page shows the compact link and states when it has no trigger rows.
