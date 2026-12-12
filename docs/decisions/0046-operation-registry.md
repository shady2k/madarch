# 0046. One operation contract for REST, CLI and fill agents

Status: accepted
Date: 2026-12-11
Work: ALX-3693, ALX-3694
Supersedes: [0045](0045-one-madarch-cli.md) and the retired MCP interface of [0042](0042-task-oriented-graph-mcp.md).
Extends: [0036](0036-one-page-mechanism-over-graphql.md) and [0037](0037-file-text-from-git-by-blob-id.md).

## Context

The product CLI opened PostgreSQL itself while a fill agent used an HTTP listener
with different responses, text selectors and discovery. A search for a phrase
found only in repository content answered that the source was unavailable in
the agent's view, even when the product could index the same Git blob. This
made it impossible to diagnose a fill with no output from its result alone.

## Decision

Give each application operation a stable ID and one registry entry in
`src/operations/`. The entry owns the Commander path, Hono method and path,
Zod input, output and error contracts, permission, example and handler.
Generate Commander commands, OpenAPI and scoped discovery from these entries.
Decode transport parameters at the edge. Dispatch checks authority, parses the
input once and validates the serialized result. Machine-readable errors carry
the same code and field path for REST and CLI JSON. The two discovery
operations use one Commander node with an optional operation ID. The ID
selects the detail route, and omitting it selects the list route.

The product API binds the product from the request's route. The terminal
client discovers its products home's daemon or uses an explicit product URL.
The fill role mounts the same Hono adapter on the attempt's loopback listener.
It authenticates the attempt token before dispatch. The host supplies the
product, run and the attempt's authorized reads or writes. State transitions,
evidence, revision checks and transactions remain with the existing services.
Use Commander and Hono for routing. GraphQL serves composition of published
wiki templates under ADR 0036.

Authored entities and work use the product API's configured Git author. The
attempt scope has neither permission. Use `graph show` and `graph schema` for
entity discovery, `work list --ready` for the queue, and `work status` with a
declared closed status. The wiki's search box and results page use
`GET /api/graph/search` with the product's declared kinds. Work reservations,
requests and comments remain in the shared graph.

For source search, a product reader resolves published pins. A fill reader
uses the repositories and path scope of the attempt, and accepts a source
projection only for the exact pins granted to it. Resolve the publication
inside the graph snapshot, intersect its file membership before matching,
and request a missing build after the snapshot. The response says
`PINNED_TEXT_INDEX_LAGGING` until the build seals. The fill role can serve
that request during a running fill. A cursor is bound to the Graph and index
revision. Text selection follows the catalogue, preferring the pinned source,
then the first populated text field in code-point order.

## Delivery and evaluation

Start with graph reads and discovery. Migrate fill lifecycle and submission
operations next, followed by entity, work and wiki product queries. Each slice
retires the duplicate commands and routes it replaces.

1. Structural CI reads the assembled Commander routes, Hono routes, OpenAPI
   and scoped discovery by operation ID. It checks schema and permission
   parity, imports and executable bindings to the intended model's rules.
2. Behavioral CI uses REST, the compiled CLI and the CLI inside the native
   fill sandbox against the same fixture and grant. It covers cold and sealed
   pinned text, exact reads, submissions, finish and denied operations.
   Trace events attribute a failure to discovery, reading, writing or finish
   and to the run, unit, generation and attempt. Replay uses a deterministic
   client and consumes no model tokens.
3. Live evaluation uses three fresh runs per provider/model pair on the
   training repository, including the incident pair and a control pair.
   Measure entity and relation precision and recall against the reference
   facts, evidence validity, token spend and the phase of interruption.
   A passing run has zero system-side command failures. Investigate empty
   results with the control client and recorded trace before evaluating model
   behavior.
