# Keep the wiki's opening reads small

Change: madarch-64o5.213
Base: e881c09cfa60dc281bff23d7bf28e8b2daf58693
Tasks: madarch-64o5.213
Kind: no-behavior

## Intent

Open the overview and catalogue without transferring a fill's journal and
unit history. Display navigation counts and product settings promptly.

## Rationale

The fill history reads the durable run and group totals. Its rows carry unit,
failure, and fact counts. The run page still reads the full journal, unit
generations, publication, and producer data for the named run.

Bootstrap and navigation share a read of the catalogue entry identities
and the home identity inside the operation's snapshot. Navigation counts use
one aggregate of the visible entities. A single identity probe excludes
empty kinds before PostgreSQL binds their existence assertion tables.

Product settings and their save response are independent of the reset
preview. Opening a confirmation reads the plan from the existing reset
route. The confirmation displays what the action removes and keeps, and
starting over submits the complete preview for revalidation.

## Out of scope

Changes to kind visibility, fill scheduling, or the effects of reset commands.

## Preserved contracts

- product-wiki/overview: the overview keeps its run link and progress counts.
- product-wiki/shell: navigation keeps the same visible counts and catalogue entry links.
- product-wiki/logs: the named run still exposes its journal and agent exchanges.

## Coverage

- product-wiki/overview: test
- product-wiki/shell: test
- product-wiki/logs: test

## Where it is seen

Kind: request
Place: the wiki's Bootstrap and FillRuns operations, product settings and reset preview

1. Open the overview after a large fill and check that the history response
   carries aggregate counts. Open that run and check its unit and event
   detail.
2. Open a product created with the everything template and compare its
   navigation counts with the corresponding entity counts.
3. Open product settings and verify that no reset preview is requested.
   Open a reset confirmation, wait for its plan, and inspect the listed
   effects and confirmation control.
