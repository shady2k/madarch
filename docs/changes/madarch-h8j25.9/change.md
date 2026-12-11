# Open confined ACP sessions with OMP

Change: madarch-h8j25.9
Base: 543103359efa4aae2a3f2d26051c0e5f26159db4
Tasks: madarch-h8j25.9
Kind: no-behavior

## Intent

OMP 19.4.4 rejects an ACP session request that omits the server list. Send the
required empty list when opening or restoring a session. A refusal explains
which adapter and model were requested and keeps the ACP diagnostic beside
the run.

## Out of scope

Paid model acceptance and macOS confinement verification are tracked on the
parent C2 stage.

## Rationale

An empty array matches the ACP v1 request shape and the CLI-only fill
contract. The existing journal and exchange record carry the refusal
without a new endpoint or data format.

## Changes to requirements

None.

## Preserved contracts

- product-wiki/acp-agent: ACP v1 sessions carry a working directory and the required server-list field. Under C2, the list is empty and the confined agent uses the fill and graph CLI.
- product-wiki/logs: failed agent exchanges keep the session failure. The diagnostic includes the method, adapter, executable path and adapter response. The run page uses source locations a reader can open.

## Coverage

- product-wiki/acp-agent: acp-handshake, acp-session-recovery
- product-wiki/logs: acp-refusal-exchange, packaged-run-journal

## Where it is seen

Kind: log
Place: A fill run's journal and its agent exchange

1. Open a confined fill session with OMP 19.4.4.
2. When an adapter refuses session creation, open the run. Its journal names the adapter, requested model and next action. The exchange includes the ACP error code and the adapter's diagnostic.

## Blocking questions

None.

## DONE WHEN

OMP opens a confined ACP session without a model request. Session creation
and recovery send an empty server list. A failed session is readable in the
run journal and has its ACP diagnostic in the agent exchange.
