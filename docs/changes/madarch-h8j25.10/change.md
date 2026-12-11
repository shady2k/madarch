# Resume paused fills in a fresh ACP session

Change: madarch-h8j25.10
Base: 1541d91f14c8bf0d969a76847b3e38c973d5b509
Tasks: madarch-h8j25.10
Kind: no-behavior

## Intent

Continue a paused fill on the same run after its worker restarts. The replacement
generation opens a new ACP session and works from its admitted task and the
graph. A failed restore within one generation names the adapter in the run
journal and preserves its diagnostic in the agent exchange.

## Rationale

OMP 19.4.4 refused `session/load` with JSON-RPC error -32603 even though the
request carried the required working directory and empty server list.
The fill already gives the continued unit a new generation and its own
command receipts. The unit can derive the work it still needs from the graph
with a new conversation. Recovery within one generation still loads the
saved session following an interrupted process or a provider reset.

## Out of scope

Live GigaChat acceptance belongs to C2. The fill CLI, HTTP transport,
confinement and budget policy are outside this fix.

## Changes to requirements

None.

## Preserved contracts

- fill-orchestrator/cancel: the run continues its paused scope with the same run identity.
- fill-orchestrator/publish: earlier publications remain visible in the graph.
- product-wiki/acp-agent: ACP can restore an interrupted session within its unit generation.
- product-wiki/logs: the run journal and agent exchange show a refused restore.

## Coverage

- fill-orchestrator/cancel: plugin-agent-fill, run-budget-pause
- fill-orchestrator/publish: plugin-agent-fill
- product-wiki/acp-agent: fill-acp-recovery
- product-wiki/logs: fill-acp-recovery, command-pages

## Where it is seen

Kind: log
Place: A fill run's journal and its agent exchange

1. Pause an agent fill, then resume it with the same store and run identity.
2. Read the new generation's published result on the same run.
3. If a restore is refused within one generation, read the next action in
   the journal and the ACP method and error in its exchange.

## DONE WHEN

An adapter that refuses `session/load` opens a new session when a paused
fill advances to a new generation. A refused restore in the same generation
ends the unit with an actionable reason and records the adapter's diagnostic.
