# One registry owns every engine MCP tool definition and the instructions a session receives

Change: madarch-q3ak.3
Base: 8d4f673aa3f6ba83ea36f8d49846d01c054e33da
Tasks: madarch-q3ak.3
Kind: no-behavior

## Intent

Decision 0042 gives one place the definitions of every tool the engine serves over the Model Context
Protocol. Until now they stood where they were first used: the fill's reads in `src/graph/agent-reads.ts`,
its submission in `src/fill/agent-submit.ts`, its question in `src/fill/agent-graph.ts`, the door's tools
in `src/mcp/authored.ts` and the verdict batch in `src/mcp/verdicts.ts`, and each transport built its own
list out of them.

This change puts the definitions in `src/mcp/` — the registry — and makes a session a profile of it:
`fill` (the reads, and `submit_result` or `open_question` only when the turn can answer them), `external`
(the door `madarch mcp` publishes, generated from the same published catalogue it validates against) and
`verdicts` (one batch tool, with no graph read, write, question or person decision beside it). A profile
registers dispatch by tool name over capability ports, so a transport supplies what it answers and builds
no list of its own, and `initialize.result.instructions` is generated from the same definitions, so a
session cannot name a tool it does not list or hold one it does not mention.

## Out of scope

- The official `@modelcontextprotocol/sdk` and its transports, and the removal of the handwritten parser
  and the second server (slices `madarch-q3ak.4` and later): this slice keeps today's transports.
- `src/fill/unit-mcp.ts`: it is a transport and stays as it is.
- The architecture check that refuses a second registry (its own slice).
- Any change to a tool's name, description, input schema, answer, refusal or bound.

## Rationale

The registry lands before the transport replacement so that the SDK work changes one thing at a time: the
definitions move and nothing else does. Every tool keeps the bytes it had — the same name, description and
JSON schema — and the judge keeps its own batch validation, duplicate-id refusal and retry semantics; what
changes is who holds the definition and how a listed name reaches the code that answers it. The
`instructions` field is the contract's own sentence (`docs/system/graph-mcp-contract.md`), generated from
the profile rather than written beside it, which is why it can be derived here without restating a tool.
The door keeps the tools the published catalogue generates, unchanged: this change moves the generator, not
what it generates.

## Preserved contracts

- graph-queries/view: the three reads an agent makes keep their names, descriptions, schemas and answers.
- fill-orchestrator/attempt: the submission and question a turn is given keep their names, schemas, refusals and the meaning of a duplicate or a refused batch.

## Coverage

- graph-queries/view: test
- fill-orchestrator/attempt: test

## Where it is seen

Kind: request
Place: a Model Context Protocol session — the fill's authorized loopback server, `madarch mcp` over standard input and output, and the verdict judge's own client

1. Send `initialize` to a session of one profile: the answer carries `instructions` that name that profile's tools and no other tool of the engine.
2. Send `tools/list`: the list is the profile's — the fill's reads with `submit_result` and `open_question` only where the turn can answer them, the door's tools generated from the catalogue, or the judge's one batch tool.
3. Call a listed tool: the answer, refusal and bound are the ones the tool gave before this change. A name the profile does not list is refused, naming the tools it does list.

## Blocking questions

None.
