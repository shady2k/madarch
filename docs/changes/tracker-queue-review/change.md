# Work queue review corrections

Change: tracker-queue-review
Base: 784dca9f046df98b3333327833b316b4b8f20f68
Tasks: madarch-h8j25.3
Kind: no-behavior

## Intent

Bring the T3 implementation into conformance with the approved tracker decisions
Q1.7, Q1.8, Q1.10, Q-queue.1 and Q-queue.2. Keep reservations and priority
exceptions in the assertion graph, evaluate readiness using the published status
workflow, and apply eligibility before enforcing priority order.

## Out of scope

The T4 work covers tracker commands, wiki pages and roles for end users.

## Rationale

The review found that a write through the general graph API could join two
reserved roots. Graph assertions let the same validator enforce exclusivity
for both reservation and hierarchy writes. Reading the declared workflow
preserves the approved readiness rules across different status vocabularies.

## Changes to requirements

None.

## Preserved contracts

- graph-queries/as-of: a release withdraws the active root link through the graph writer, so retained assertions and the exception record preserve the history of the claim.

## Coverage

- graph-queries/as-of: test

## Where it is seen
Kind: internal
Place: `KnowledgeProduct.workQueue()` and the graph writer
Reason: T3 delivers the queue service consumed by the subsequent tracker surfaces.

1. Claim a ready native task in a product created from the `everything` template.
2. Verify that a competing claim or a parent change would be refused if it overlaps the reservation.
3. Release as the responsible person and verify that the task returns to the queue.

## Blocking questions

None.

## Design and decisions

Granting a queue exception in a running product requires a server-authenticated
product-owner role.

## DONE WHEN

PostgreSQL regression tests cover claim and release, priority inheritance,
visibility, status workflows and overlapping reservations. The sole graph writer
publishes the accompanying assertions as one transaction.
