# Relations and mentions on database pages

Change: madarch-47vw.50
Base: 16cf602f14cd652fbd99c22db92c0db83ec1166e
Tasks: madarch-47vw.50
Kind: behavior

## Intent

Show links between database documentation and the rest of the graph without repeating database structure already shown.

## Out of scope

Extracting new relations or refilling an existing product.

## Preserved contracts

- product-wiki/views: page templates choose their sections and their ordering.
- product-wiki/internationalization: the new section and directions have English and Russian words.

## Coverage

- product-wiki/database-mentions: test
- product-wiki/views: test
- product-wiki/internationalization: test

## Where it is seen

Kind: screen
Place: the bottom of database, table, column and index pages.
Mockup: docs/prototypes/madarch-47vw.50/relations.md

1. Open a table mentioned by a document and follow the incoming link.
2. Open a table with only structural relations and see no empty section.

## Blocking questions

None.
