# Reserve ready work in the shared store

Change: madarch-h8j25.3
Base: d6c81d00be0f8e4f586f370b3d7d8ad036f9954b
Tasks: madarch-h8j25.3
Kind: behavior

## Intent

Compute the work queue from the published graph. Serialize the eligibility
check with graph writes, store exclusive reservation membership in PostgreSQL,
and publish status changes through the graph writer in the same transaction.

## Out of scope

CLI and wiki commands, account role assignment, and tracker import. The
server grants the product owner's override through its existing trusted
producer binding. Work suitability supplied by the host also applies when
checking queue order.

## Preserved contracts

None.

## Coverage

- work-queue/priority: test
- work-queue/reservation: test
- work-queue/override: test

## Where it is seen

Kind: command
Place: bun test test/work-queue.test.ts

1. Run the store scenarios against PostgreSQL.
2. Inspect the queue, the winning reservation, and the recorded exception.
