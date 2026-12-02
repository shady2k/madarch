# Batch outgoing relation visibility in the agent journal

Change: madarch-47vw.13
Base: 6a4945695d9e51bac518a1f8559f03332a70da1f
Tasks: madarch-47vw.13
Kind: no-behavior

## Intent

Keep the work of checking outgoing relation visibility proportional to the page's targets and their merge memberships.

## Out of scope

General GraphQL entity lookup and graph merge rules.

## Rationale

The journal batches the targets' existence assertions using the same indexed attachments as its file-path read.
It follows merge memberships from the targets and selects existence in the journal's GraphQL snapshot.
The regression checks visible, merged and retired targets, the statement count, and the indexed execution plan.

## Preserved contracts

- graph-queries/as-of: Relation history is shown on the source page while its target is visible in the same snapshot.

## Coverage

- graph-queries/as-of: test

## Where it is seen

Kind: internal
Place: the agent journal on a wiki entity page
Reason: The same relation history uses a bounded assertion lookup when the graph contains merges.

1. Open the journal on a page with outgoing relations to merged and retired entities.
2. Read the relation changes for the targets visible in the page's snapshot.
