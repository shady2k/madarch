# Compact wiki sections and readable relationship diagrams

Change: madarch-47vw.39
Base: c4ffe172974e3e664f965120e7de27cfbca44561
Tasks: madarch-47vw.39
Kind: behavior

## Intent

Give templates compact graph-backed provenance, header metadata, counters, table badges and relation chips. Improve readability and control of the ER projection in Mermaid and Archify. The database page layouts consume these options in their own change.

## Out of scope

The database page templates, data extraction and stand refresh belong to other tasks in the iteration.

## Preserved contracts

- product-wiki/views: test — existing declarations and unfiltered relationships remain available to both diagram renderers.
- product-wiki/internationalization: test — presentation follows the reader's language.

## Coverage

- product-wiki/compact-sections: compact-sections-use-the-answer, shared-and-contested-evidence
- product-wiki/readable-er: readable-er-in-both-themes, filtered-er-retains-self-reference
- product-wiki/views: test
- product-wiki/internationalization: test

## Where it is seen

Kind: request
Place: a wiki page read through a template that uses the compact options, and the diagram render route

1. Open a fixture page with metadata, counters, badges and links and check the values against the graph answer.
2. Switch an ER diagram between both renderers and change the browser theme.
3. Hide isolated entities and check that a self-reference remains.

## DONE WHEN

- Templates can use the compact modes with ordinary graph answers, including linked evidence, empty optional values and zero counts.
- Both Mermaid themes have readable attribute rows, and the existing embedded Archify frame settles.
- The isolated-entity controls preserve self-references and apply to both renderers.
