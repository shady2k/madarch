# Require the catalogue edit status scenario in CI

Change: madarch-stm0.13
Base: 4d448f207a79f9a8760a0512aced1e89830f2097
Tasks: madarch-stm0.13
Kind: no-behavior

## Intent

Return the catalogue edit scenario to the required status-work job after the graph fill speedups.

## Out of scope

Product runtime behavior and test sharding.

## Rationale

The required job can run the complete file and measure it on the GitHub runner. The test still checks that status exposes the committed catalogue edit after a fill and reads the manifest zero times from the working tree.

## Preserved contracts

- fill-orchestrator/publish: The scenario still drives a real fill before reading the published catalogue through status.

## Coverage

- fill-orchestrator/publish: test

## Where it is seen

Kind: internal
Place: The required status-work slow-file job
Reason: The change affects CI test registration.

1. Open the status-work job in GitHub Actions and check that its complete-file run reports four passes.

## Blocking questions

None.

## DONE WHEN

- The status-work test file passes all four cases under plugin confinement with the ordinary test command.
- The required GitHub Actions job expects four passing cases.
