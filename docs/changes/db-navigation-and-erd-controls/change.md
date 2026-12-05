# Database navigation order and embedded ERD controls

Change: db-navigation-and-erd-controls
Base: 65855d10c8bbc7c3ce518b1ca7f3b689cfc2a1c0
Tasks: madarch-47vw.33
Kind: behavior

## Intent

Readers can find database records in the expected order and enlarge the ER
diagram to read and open entities on a phone as well as a desktop.

## Rationale

Database stand acceptance (ALX-2790, ALX-2872, and ALX-2949) found that
catalogue filename order put Columns first and that the Archify toolbar
clipped the zoom-in button at 390 × 844.

## Out of scope

Graph regeneration, diagram rendering changes, and changes to existing
products' custom catalogue declarations.

## Preserved contracts

None.

## Coverage

- product-wiki/shell: test

## Where it is seen

Kind: screen
Place: The wiki sidebar and the ER diagrams on database and table pages
Mockup: docs/prototypes/madarch-47vw.33/db-navigation-and-erd-controls.md

1. Open the wiki sidebar and find Databases, Tables, Columns, and Indexes in order.
2. Open a database and then a table at phone and desktop widths.
3. Use the diagram's zoom controls, drag the enlarged view, and open a linked entity.

## Blocking questions

None.
