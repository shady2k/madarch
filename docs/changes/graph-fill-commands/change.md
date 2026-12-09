# Task-oriented graph fill commands

Change: graph-fill-commands
Base: 783d5611992d04cf75c64586943329959fad1a34
Tasks: madarch-q3ak.3.3
Kind: behavior

## Intent

Give the fill agent a bounded discovery surface, cite the immutable source that
the shared graph reader found, and record its coverage explicitly. Publish a
new entity and the ordinary relations required by the catalogue in one
operation. Ask people about unsupported decisions while preserving their
answers. Give the operator a reproducible unit and retry bound.

## Out of scope

External MCP profile retirement, source-text indexing and changes to the graph
storage schema.

## Preserved contracts

- fill-orchestrator/attempt: the writer checks the generation, authority and stream revision under the existing operation fence.
- fill-orchestrator/completion: the result reports coverage and leaves visible facts in place on a partial answer.

## Coverage

- graph-fill-mcp/publication: test
- graph-fill-mcp/questions: test
- graph-fill-mcp/acceptance-bounds: test
- fill-orchestrator/attempt: test
- fill-orchestrator/completion: test

## Where it is seen

Kind: request
Place: The fill agent's graph MCP session and the madarch fill command

1. List the tools for the selected unit and follow the unit's granted schema.
2. Read a pinned file, cite its lines, and publish an entity with the mandatory relations named by the catalogue.
3. Ask a readable entity a question and finish with the coverage reached.
4. Run a fill with a unit bound and zero retries and inspect its planned work and attempts.

## Blocking questions

None.

## Design and decisions

ADR 0042 and the graph MCP contract govern the session. The owner approved
atomic publication of mandatory non-key relations on both endpoint sides in
ALX-3260.
