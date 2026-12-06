# Correct database documentation screens

Change: madarch-47vw.47
Base: b3f561ced9e31d673cbb954b31887e57d1f870f8
Tasks: madarch-47vw.47
Kind: no-behavior

## Intent

Make source evidence navigation and database catalogue views readable.

## Rationale

The existing database documentation contract requires navigable sources and readable lists.

## Out of scope

Extraction of index methods and new graph facts.

## Preserved contracts

- product-wiki/views: database documentation remains navigable.
- product-wiki/internationalization: labels follow the reader's language.

## Coverage

- product-wiki/views: page contract and browser tests.
- product-wiki/internationalization: database browser test.

## Where it is seen

Kind: request
Place: database documentation pages and catalogues.

1. Open a database table and follow a foreign-key source.
2. Browse database tables, columns and indexes.

## Blocking questions

None.
