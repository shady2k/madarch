# Declare work states and links in the kind manifest

Change: madarch-lk4r.3
Base: d6c81d00be0f8e4f586f370b3d7d8ad036f9954b
Tasks: madarch-lk4r.3
Kind: behavior

## Intent

Apply the tracker decisions Q1.3 and Q1.6 when authors and agents write work
items through the graph. A kind defines its own statuses and transition pairs
in a status detail. The catalogue defines each work link's endpoints,
cardinality and behaviour. The graph writer checks both against the
current transaction before publishing assertions.

## Out of scope

Work commands and pages, queue priority and reservation, changes to existing
statuses at manifest installation, and migration from other trackers.

## Preserved contracts

None.

## Coverage

- work-rules/status-transitions: test
- work-rules/work-links: test
- work-rules/refused-manifest: test

## Where it is seen

Kind: command
Place: madarch entity update

1. Request a status change for an item in a kind with declared transitions.
2. Read the new status after an allowed change or the reason for refusal after
   a forbidden change.
