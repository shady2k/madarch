# Recheck a kind's applicability when its producer changes

Change: madarch-eh8wm
Base: 640f429cbbf02762e21a1555a682277ab20e7874
Tasks: madarch-eh8wm
Kind: no-behavior

## Intent

A producer that is disabled or relocked can no longer keep a kind marked
inapplicable. A selected agent turn that is skipped because of a current mark
records that outcome and its reason in the fill run.

## Rationale

The engine used the latest stored mark without checking whether the pinned
catalogue and lock still authorized its source. A dependent mark could outlive
its evidence, and the planner could omit an agent turn before the run recorded
what happened.

## Out of scope

Changes to the plugin protocol, the graph schema or the persisted history.

## Changes to requirements

None. This restores the source and evidence rules of [decision 0039, item 35](../../decisions/0039-core-graph-model.md).

## Preserved contracts

- fill-stages/snapshot: the catalogue and plugin lock used to qualify a claim come from the same product commit.
- fill-orchestrator/staleness: a prior observation stops informing current selection when its producer's pinned inputs no longer match.
- fill-orchestrator/completion: the run counts a selected turn as covered after its own outcome is published.

## Coverage

- fill-stages/snapshot: test
- fill-orchestrator/staleness: test
- fill-orchestrator/completion: test

## Where it is seen

Kind: request
Place: The product wiki's named fill run, requested by ID from `GET /api/fill-runs`, and the selected kind in the catalogue.

1. Run a fill that records a whole-kind absence. Request the named run and check for an explicit `inapplicable` result with zero produced records for the skipped turn.
2. Commit a producer removal or a relocked closure and repeat the fill. The stale observation leaves the current catalogue selection, and the agent can publish entities when no current absence stands.

## Blocking questions

None.
