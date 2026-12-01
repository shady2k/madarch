# Bound producer reconciliation reference reads by partition

Change: madarch-64o5.159
Base: c0b9f318355e224541c001fd815f2c5ce0fe48e7
Tasks: madarch-64o5.159
Kind: no-behavior

## Intent

Keep the cost of reconstructing references for one producer partition tied to
its selected facts and their key edges. Batch the references across kinds and
follow key edges from those roots. A stored revision follows the original key
edges so it can still identify a retracted subject.

## Out of scope

Write admission, plugin protocol, and the scheduler's partition plan.

## Rationale

The contract already defines which facts and revisions a partition receives.
Restricting the reference lookups to those identities changes the database work
needed to produce that answer.

## Preserved contracts

- graph-queries/as-of: active key edges use the same valid and recorded times as the fact read. The source, key and repository scope still determine the facts the plugin receives.

## Coverage

- graph-queries/as-of: test.producer-facts, test.alx-1098-reconciliation, test.plugin-reconciliation-host

## Where it is seen

Kind: internal
Place: `ownFacts` during partitioned fills
Reason: a small partition reads the same references as unrelated files are added to the graph.

1. Repeat a deterministic fill after adding files outside one existing partition. That partition's unchanged facts produce an empty reconciliation plan.

## Blocking questions

None.
