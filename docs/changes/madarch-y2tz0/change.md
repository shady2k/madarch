# Let catalogue fill research, pause, and continue

Change: madarch-y2tz0
Base: 5384c1e0d97aae33536e5349307efdf6244533b7
Tasks: madarch-y2tz0
Kind: no-behavior

## Intent

Two GigaChat domain turns used 24 calls before the first batch and stopped.
The second run reported 201,601 tokens against a 200,000-token pause
threshold. The pause counted 11,841 because it excluded 189,760 cache reads.

## Rationale

Give catalogue agent turns room for 30 research calls and ten calls to
submit or follow up. The planned idle bound has a 40-call floor within the
whole-turn bound. Ask for an evidenced first batch within ten tool calls.
The loop stop records the calls available and the bound that was reached.

Use the provider's reported total for soft pause and added budget. A report
returned while the adapter cancels a turn can still trigger pause. The
scheduler takes the durable pause before it settles the run. Continuing
the same run opens a new generation of each unit interrupted by the pause.

## Out of scope

Live GigaChat acceptance is tracked on ALX-3604. The separate plugin
manifest budget keeps its original accounting.

## Changes to requirements

None.

## Preserved contracts

- fill-orchestrator/cancel: a pause revokes authority before the run reports that it paused.
- fill-orchestrator/publish: accepted facts stand and each generation publishes at most once.

## Coverage

- fill-orchestrator/cancel: fill-run-budget-bound, fill-run-resume, plugin-agent-fill
- fill-orchestrator/publish: plugin-agent-fill

## Where it is seen

Kind: log
Place: The fill run journal and the run card's budget action

1. Press a fixture fill with a 200,000-token pause threshold. The scripted agent reports 201,601 tokens while the loop stop drains. The journal records the budget pause and the call allowance.
2. Add 10,000 tokens and continue the same run. The scripted agent reads 30 times and submits an evidenced batch in the new generation.

## Blocking questions

None.

## DONE WHEN

The fixture records one budget pause when its reported total crosses the
threshold and publishes a batch after continuing the same run.
