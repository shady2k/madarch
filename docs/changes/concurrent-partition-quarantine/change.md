# Quarantine the intermittent concurrent partition fill case

Change: concurrent-partition-quarantine
Base: 4c3a28046
Tasks: madarch-pxh9y
Kind: no-behavior

## Intent

Move only the disk concurrent regroup case to the existing quarantine runner after its intermittent CI refusal. The case body and its concurrency and reconciliation assertions remain unchanged. The required slow-file job continues to run the other fifteen cases. The repair task remains open; the underlying failure is not fixed.

## Rationale

The existing quarantine runner preserves the failing case and reports it independently while the tracked repair remains open. No production code changes.

## Out of scope

- Product behaviour and the git variant of the case.
- Attribution or repair of the underlying refusal, which requires evidence from a failing receipt.

## Changes to requirements

None. Product behaviour is unchanged.

## Preserved contracts

- fill-orchestrator/attempt: the worker and its validation are unchanged.

## Coverage

- fill-orchestrator/attempt: test

## Where it is seen

Kind: internal
Place: `test/ordinary-plugin-partition.test.ts` and the quarantine job
Reason: only the CI placement of one test changes; the fill implementation does not.

1. The required slow-file job runs fifteen cases and skips the disk regroup case.
2. The quarantine job runs that case under its repair task.

## Blocking questions

None.
