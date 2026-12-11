# Run fill commands through the confined madarch CLI

Change: confined-fill-cli
Base: 8e3da2926b
Tasks: madarch-h8j25.5
Kind: behavior

## Intent

Let a fill agent read scoped graph evidence and submit facts with the same
command-line program a person uses. Keep server validation, limits and journal
entries at the existing fill-attempt boundary. The retired agent protocol and
its server leave the product.

## Out of scope

The local graph commands, the root Commander program and the retirement ADR
belong to C1. The model-backed Domains to Terms acceptance belongs to the
parent stage.

## Preserved contracts

- fill-orchestrator/attempt: commands keep the same attempt fence and scoped publication.
- fill-orchestrator/completion: accepted facts still stand when the agent reports partial coverage.

## Coverage

- product-wiki/acp-agent: test
- product-wiki/fill-command-authority: test
- fill-orchestrator/attempt: test
- fill-orchestrator/completion: test

## Where it is seen

Kind: command
Place: madarch graph and madarch fill in a live agent session

1. In the sandbox, send JSON to the graph reader and to the finish command.
2. Read the JSON responses and check that the unit's result appears on its run.
3. Omit the run token and confirm refusal. Check that the agent can write in its workspace and that it cannot read or write a private file outside the allowed paths.
4. Check the compiled command help and confirm the retired MCP command is absent and rejected when invoked.

## Blocking questions

None.

## Design and decisions

Replace the existing loopback listener's transport while retaining its scoped
graph and command ports. The owner chose a single Commander CLI and native OS
confinement in ALX-3555.
