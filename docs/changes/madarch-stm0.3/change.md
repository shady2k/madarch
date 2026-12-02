# Keep agent fill sessions recoverable

Change: madarch-stm0.3
Base: 32e0d009120a610866b010a29aba7cbaa3e5981b
Tasks: madarch-stm0.3
Kind: behavior

## Intent
A person can restart the server during a queued agent turn and follow the same
run through its saved identity. The fill role keeps the existing queue claim
and the tools for the active turn until the run settles. The replacement
server follows the same claim and sends control requests through the store.

When an ACP connection fails, the host gives a replacement adapter the saved
session id and the current unit's tools using `session/load`. A stop signals
`session/cancel` first and ends an unresponsive adapter's process tree after a
grace period. The host saves the reason when an adapter crashes repeatedly
or reports a provider rate limit. A provider reset permits recovery under the
same run's controls and limits. If the adapter cannot load the context, the
host saves a bounded recap for inspection.

## Out of scope
- Provider calls in acceptance tests.
- A screen for examining or clearing the host's parked agent state.

## Preserved contracts
- fill-orchestrator/cancel: cancellation still revokes the unit's authority before settling its run.
- fill-orchestrator/publish: the queue claim and unit generation still fence each publication.

## Coverage
- fill-orchestrator/agent-session-recovery: test
- fill-orchestrator/cancel: test
- fill-orchestrator/publish: test

## Design and decisions
The queue claim already fences the running fill, so keeping that worker also
keeps its live MCP endpoint, unit authorities and token accounting. The API and
fill role use their parent channel to coordinate a graceful stop. A replacement
API reads the run and writes its controls through the existing store interface.

ACP v1 session loading is optional and replays conversation history. The host
loads only the saved session with the current scoped tools and excludes replay
from live turn metering. The worker permits three crash restarts per plugin and
adapter in a rolling minute. A fourth parks the plugin until an administrator
clears its state. A cancelled turn has one second to finish and report usage
before the host ends an unresponsive process tree.
[ACP v1 session setup](https://agentclientprotocol.com/protocol/v1/session-setup)

## Where it is seen
Kind: command
Place: `madarch serve` and the existing fill run page
1. Start a queued fill with an agent and restart the server during a prompt.
2. Open the same run again. Its active agent turn continues under the existing claim.
3. Stop a run during a prompt. The host sends the ACP cancellation and ends the adapter tree if it stays unresponsive.
4. Inspect the agent state in the product store when the adapter repeatedly fails, reaches a rate limit, or cannot reload its session.
