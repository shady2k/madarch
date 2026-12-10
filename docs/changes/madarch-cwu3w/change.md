# Separate conceptual ordering from required fill parents

Change: madarch-cwu3w
Base: 84f7ca34b81e207b88d3672a812713b07401b6ee
Tasks: madarch-cwu3w
Kind: behavior

## Intent
A conceptual predecessor orders a turn without requiring its success. A declared key-edge parent remains required and is checked against the active graph before admission. A missing parent is recorded with its kind and causal producer generation where known. A role with neither an active parent nor a producer with applicable inputs in the run makes the unit inapplicable, while a role with such a producer still gates admission.

## Out of scope
The problems listing and direct question links are covered by ALX-3472. A live incident walk is stage acceptance, not this change's local test.

## Rationale
A producer's abstention does not prove its dependent is impossible, and a producer's successful completion does not prove that an active required parent exists. Decision 0043 separates these two questions without weakening the graph writer's exact-parent check.

## Where it is seen
Kind: internal
Place: fill planning, admission and the run's wait projection
Reason: the scheduler derives both the ordering and the parent gate from the manifest rather than naming product kinds.

1. A reader starts a fill whose selected kind derives from another and sees it run after that predecessor settles.
2. When a mandatory parent is absent, the run identifies the missing parent and the producer attempt instead of presenting a generic skip.

## Preserved contracts
- fill-orchestrator/publish: the graph writer remains responsible for validating each exact parent.

## Coverage
- fill-orchestrator/admit: test
- fill-orchestrator/publish: test
