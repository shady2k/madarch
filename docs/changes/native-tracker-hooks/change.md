# Read repository gates from the product tracker

Change: native-tracker-hooks
Base: 1541d91f14c8bf0d969a76847b3e38c973d5b509
Tasks: madarch-7dihq
Kind: behavior

## Intent

Let a contributor file work and commit against its short product identifier.
The repository gates read the same live PostgreSQL tracker as the CLI.

## Out of scope

Importing or removing the beads export belongs to M2.

## Changes to requirements

See the proposed capability beside this record.

## Preserved contracts

None.

## Coverage

- native-tracker-hooks/task-links: test
- native-tracker-hooks/claim: test

## Where it is seen
Kind: command
Place: `madarch work` and the repository's Git hooks

1. Create a task with its milestone and area labels.
2. Commit documentation with the task's short identifier in its trailer.
3. Claim a dependent task through the adapter after it verifies a prerequisite's integration revision.

## Blocking questions

None.
