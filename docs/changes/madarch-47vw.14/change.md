# Open kind records first and keep catalogue dependency diagrams readable

Change: madarch-47vw.14
Base: e881c09cfa60dc281bff23d7bf28e8b2daf58693
Tasks: madarch-47vw.14
Kind: no-behavior

## Intent

Open the product records and the fill action when a reader follows a kind in
the sidebar. Make the catalogue dependency diagrams usable on a full catalogue.

## Out of scope

Catalogue definitions, dependency semantics, and plugin execution.

## Rationale

The sidebar opens the records view of the existing kind page. It uses the
product's own templates for the fill action and table, including the columns
and filters on Files. About the kind opens the reference page at its existing
address.

The catalogue draws one area and one dependency diagram at a time. Every
dependency is included with its dependent kind's area, including prerequisites
from other areas. Each Mermaid source has at most 16 nodes and 36 links.

## Preserved contracts

- product-wiki/shell: the sidebar links to the kind page and marks it as current.
- graph-queries/as-of: the catalogue still reads dependencies in the page's graph snapshot.

## Coverage

- product-wiki/shell: test
- graph-queries/as-of: test

## Where it is seen

Kind: screen
Place: the sidebar kind pages and the Entity catalogue
Mockup: docs/prototypes/templates-catalogue.html

1. Open Databases from the sidebar and see the records and the fill action.
2. Open About the kind and see the definition and the dependency diagram of Databases.
3. Open the Entity catalogue, select an area, and move through its dependency diagrams.
