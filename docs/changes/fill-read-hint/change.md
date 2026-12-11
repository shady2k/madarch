# A refused read points at the command that answers

Change: fill-read-hint
Base: 5fb486b6466b5968b3e2fae32e3facaaa1dbd1ad
Tasks: madarch-yzsoi
Kind: no-behavior

## Intent

A fill agent that sends a read with the wrong arguments is refused with a hint
that names what is accepted. Since C2 removed the MCP server, that hint still
said `tools/list`, a call madarch no longer answers: a live free model followed
it and spent calls looking for a tool that does not exist. The hint now names the
CLI the agent actually has.

## Out of scope

The fill transport (`madarch fill`, `run-http`, the sandbox), the run's token
bound, its soft pause and the unit share, and the shape of the agent's task: this
change corrects one refusal message and nothing the message describes.

## Rationale

The behaviour a refusal describes is unchanged; only the name of the command it
names moves to one the product serves. A fill agent has the CLI and no MCP client,
so an answer that tells it to use `tools/list` sends it nowhere.

## Preserved contracts

- server/explains: a refused read still names the fields at fault and what to do; only the name of the answer moves from the removed MCP call to `madarch graph describe --json`, which the fill guide already tells an agent to run.

## Coverage

- server/explains: test

## Where it is seen

Kind: log
Place: the refusal a fill agent reads when a graph read carries an argument the read does not declare

1. Run a fill whose agent sends `madarch graph search` with an undeclared field.
2. Read the refused answer: it names `INVALID_ARGUMENT`, the pointer at the bad field, and the hint `Run madarch graph describe --json for the required fields and bounds.`
3. Run `madarch graph describe --json` in the same attempt and find the field and its bounds.

## Blocking questions

None.

## Design and decisions

The hint has one source, `src/graph/shared-reads.ts`, shared by every reader of
the fill's read port, so no surface can keep a copy of the old name.

## Acceptance evidence

`test/shared-read-refusal.test.ts` builds the read port, sends a search with an
undeclared field and reads the whole refusal.

## DONE WHEN

A read refused for its arguments sends the agent to `madarch graph describe
--json`, and no refusal names a tool the product no longer serves.
