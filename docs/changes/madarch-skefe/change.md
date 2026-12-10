# Each HTTP MCP session of a fill turn owns its own transport and server

Change: madarch-skefe
Base: 29f35880afd473e13458619c525b603db5baa8b5
Tasks: madarch-skefe
Kind: no-behavior

## Intent
The fill's HTTP MCP endpoint served every request through one streamable
transport with one session id, so a second connection — a client's probe, a
second `initialize`, or a `DELETE` — closed or mismatched the only transport and
every later request of the turn answered `HTTP 404 {"code":-32001,"message":
"Session not found"}`. The MCP client the fill hands to an agent (`omp`, GigaChat
4) therefore received no madarch tool at all and read `catalog.yaml` from disk
instead; `codex` next to it was one probe away from the same refusal.

The endpoint now follows the SDK's contract for a stateful HTTP server serving
more than one connection: a transport and a server per session, keyed by
`Mcp-Session-Id`; `initialize` opens a session, later requests join theirs, a
`DELETE` closes only that one, a closed session never refuses a new one, and a
`GET` stream belongs to its own session. The turn's own state — breaker, budget,
journal sinks and read sinks — stays bound to the turn: every session's server
is built from the same turn options, and the tool calls of the turn are
serialized across its sessions, as the single session's were before.

## Out of scope
Which tools the fill's MCP serves, their arguments, answers, bounds and
refusals. The stdio endpoint and the `madarch mcp` server of a person's own
checkout. Authentication and origin checks are unchanged. The client side of
`omp` and `codex` is not installed in this repository, so no acceptance here
runs those programs; the regression drives the official SDK's own client.

## Rationale
One transport was chosen when a turn had one client; the SDK's contract allows
any number of connections to one endpoint, and a client that probes before it
uses the endpoint is not misbehaving. Keying a server per session keeps the
turn's state (which the endpoint owns, not the client) in one place while the
protocol half — the session, its id and its lifetime — becomes the client's, as
the SDK defines it. Serializing calls across the turn's sessions keeps the
existing guarantee that one unit's tool calls do not interleave.

## Preserved contracts
- product-wiki/acp-agent: the unit's MCP servers are still the ones a session is created with, and every madarch tool a client sees, its answer and its refusal are the ones this endpoint served before; only the session lifecycle, which the protocol defines, belongs to each connection.

## Coverage
- product-wiki/acp-agent: test, static

## Where it is seen
Kind: internal
Place: the fill's HTTP MCP endpoint, at the URL a fill hands to its agent turn
Reason: no page or command of the product shows a session; the endpoint is reached by the agent's MCP client and its effect is a turn that receives madarch's tools.

1. A fill starts an agent turn; its MCP client initializes against the run's endpoint and receives the session id.
2. A second client — or the same client's probe — initializes or deletes its own session; the first client still lists the tools and calls `finish_fill`, and a fresh client after a `DELETE` connects and lists tools again.
