# Correct database documentation navigation and presentation

Change: madarch-47vw.45
Base: b3f561ced9e31d673cbb954b31887e57d1f870f8
Tasks: madarch-47vw.45
Kind: no-behavior

## Intent

Keep database documentation readable and source evidence accessible through client navigation.

## Rationale

The existing documented navigation and page presentation should work correctly without changing their contract.

## Out of scope

Changes to the graph's data and extraction rules.

## Preserved contracts

- product-wiki/views: existing page declarations and navigation remain available.
- product-wiki/internationalization: labels follow the reader's language.

## Coverage

- product-wiki/views: test
- product-wiki/internationalization: test

## Where it is seen

Kind: request
Place: database documentation pages.

1. Open a database table and follow its source evidence.
2. Read the linked source and the qualified foreign-key names.

## Blocking questions

None.
