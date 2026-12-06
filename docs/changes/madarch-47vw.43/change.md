# Read standing facts after an incremental plugin publication

Change: madarch-47vw.43
Base: b3f561ced9e31d673cbb954b31887e57d1f870f8
Tasks: madarch-47vw.43
Kind: no-behavior

## Intent

A plugins-only fill keeps the database schema current when the source repository
changes. A schema source that still belongs to the pinned tree remains readable
when its file and blob were published in an earlier generation. A removed source
leaves the reader's input before the fill finalizes its retirements.

## Rationale

Plugin reconciliation publishes changed facts. An ordinary dependency read uses
the facts standing at the captured publication boundary, including values that
did not need another write. File reads also use the pinned tree to exclude
removed paths and verify blob identities.

## Out of scope

The producers' extraction rules and the retirement barrier's admission rules.

## Preserved contracts

- fill-orchestrator/staleness: graph reads use the captured publication boundary and still go through tracked read validation.
- fill-orchestrator/completion: the retirement barrier still requires complete producer coverage.

## Coverage

- fill-orchestrator/staleness: test
- fill-orchestrator/completion: test

## Where it is seen

Kind: internal
Place: plugins-only fill history and the database table list
Reason: the fill's producer outcomes and the published schema expose the behavior.

1. Fill a repository with two schema source files, then edit one file so its table becomes session-local.
2. Fill again. The schema producer completes without problems, the retirement barrier completes, and the database lists the remaining table.

## Blocking questions

None.
