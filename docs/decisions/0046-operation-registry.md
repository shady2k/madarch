# 0046. One operation contract for REST, CLI, fill agents, and extraction plugins

Status: accepted (partially Superseded by [0047](0047-pinned-path-reads-and-file-submission-for-fill.md))
Date: 2026-12-11
Work: ALX-3693, ALX-3694, ALX-3717
Supersedes: [0045](0045-one-madarch-cli.md) and the retired MCP interface of [0042](0042-task-oriented-graph-mcp.md).
Extends: [0036](0036-one-page-mechanism-over-graphql.md), [0037](0037-file-text-from-git-by-blob-id.md), and [0035](0035-extraction-plugins.md).

> **Superseded by [0047](0047-pinned-path-reads-and-file-submission-for-fill.md) for the fill-agent audience only:** scoped
> `describe` and `graph schema` as agent discovery, revision-bound cursors and
> indexed text on the agent path, and live submission and `finish` (including
> those cases in the behavioral gate). The one operation registry, published
> and local discovery, published Graph reads and plugin stdio remain.

## Context

The product CLI opened PostgreSQL itself while a fill agent used an HTTP listener
with different responses, text selectors and discovery. A search for a phrase
found only in repository content answered that the source was unavailable in
the agent's view, even when the product could index the same Git blob. This
made it impossible to diagnose a fill with no output from its result alone.

## Decision

Give each application operation a stable ID and one registry entry in
`src/operations/`. The entry owns its HTTP, CLI and stdio projections,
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

The original contract used the product API's configured Git author for authored
entities and work. The amendment below replaces it for network entity mutations.
The attempt scope has neither permission. Use `graph show` and `graph schema` for
entity discovery, `work list --ready` for the queue, and `work status` with a
declared closed status. The wiki's search box and results page use
`GET /api/graph/search` with the product's declared kinds. Work reservations,
requests and comments remain in the shared graph.

An extraction plugin calls the same dispatcher through bounded JSON-RPC
over stdio. Its verified closure grants `PluginRights`. The host binds each
request to a live unit in the session and supplies its graph bindings,
repository pins, and write authority. Planning may read and discover its
allowed operations. Only extraction may submit facts, and final
reconciliation also requires the planned barrier. Lifecycle and the reverse
Git blob provider call remain on the versioned plugin protocol. Network
access stays at `none`, including loopback.

`madarch plugin check` and `madarch plugin run` are local operator operations.
Commander resolves their arguments and dispatches them locally, without a
daemon. `madarch describe --local --json` lists their contracts. The
published API and the fill attempt expose only their registered projections.

Protocol `madarch.plugins/4` ships with the matching SDK. The SDK contributes
to every plugin closure digest. To upgrade an existing product, keep a
recoverable copy of its plugin sources and `madarch/plugins.lock` and merge
the new release's plugin sources and matching lock together. A separate
product initialized with the same template on the new release supplies
the bundled sources and lock entries. Retain product-local edits and
review each resulting third-party or edited closure before approval.
A lock mismatch reports both digests. Rollback restores the previous binary,
plugin sources and lock as a set.

For source search, a product reader resolves published pins. A fill reader
uses the repositories and path scope of the attempt, and accepts a source
projection only for the exact pins granted to it. Resolve the publication
inside the graph snapshot, intersect its file membership before matching,
and request a missing build after the snapshot. The response says
`PINNED_TEXT_INDEX_LAGGING` until the build seals. The fill role can serve
that request during a running fill. A cursor is bound to the Graph and index
revision. Text selection follows the catalogue, preferring the pinned source,
then the first populated text field in code-point order.

### Amendment accepted on 2026-12-13 (ALX-3977)

`entity.create` accepts declared key-edge roles mapped to parent UIDs. The
published catalogue defines the roles and their permitted endpoint kinds. The
graph writer commits the entity and its key edges together. The parent identities
participate in the new entity's natural key.

For network entity mutations, the approved contract replaces the configured Git
author with a verified principal. A local installation administrator issues and
revokes an OpenBot credential for one product. Its grant covers creating
`doc.use-case` entities and adding `use-case-step` entities to scenarios created
by that product's delegated OpenBot author. The server accepts the credential
in the Authorization header and refuses missing, unknown or revoked credentials.
The input schema rejects fields that try to select an author or initiator.

The owner's identity is the installation's retained `person` vertex, identified
by its operating-system account and home. `ownerName` in the installation's
`settings.json` supplies its label. The retained OpenBot `agent` is the assertion
author. Its `source-principal` edge identifies the person acting as the delegating
initiator. The grant tracks delegation and conveys no approval of individual
changes. Revocation ends the authority to make new writes and preserves historical
attribution. Published reads and fill-attempt permissions are outside this
amendment.

The local commands are `madarch openbot issue <product-folder> --owner-name <name>`
and `madarch openbot revoke <fingerprint>`. The first issuance requires an owner
name. The installation stores the grant under the SHA-256 fingerprint in
`settings.json`. Issuance writes the secret once to
`${XDG_CONFIG_HOME:-$HOME/.config}/madarch/openbot.key` or the path in
`MADARCH_OPENBOT_KEY_FILE`. The containing directory is mode 0700 and the file
is mode 0600. The command prints the path and fingerprint. The CLI reads that
file for `entity create` and sends the bearer over HTTPS or loopback HTTP.
The API reads the installation settings for verification. After revocation the
administrator can remove the old local key file before issuing its replacement.

## Delivery and evaluation

Start with graph reads and discovery. Migrate fill lifecycle and submission
operations next, followed by entity, work and wiki product queries. Each slice
retires the duplicate commands and routes it replaces.

1. Structural CI reads the assembled Commander routes, Hono routes, OpenAPI
   and scoped discovery by operation ID. It checks schema and permission
   parity for each declared projection, imports and executable bindings to the intended model's rules.
2. Behavioral CI uses REST, the compiled CLI and the CLI inside the native
   fill sandbox against the same fixture and grant. It covers cold and sealed
   pinned text, exact reads, submissions, finish and denied operations.
   It also checks actual stdio results and errors in a network-isolated plugin
   and exercises the local operations through the compiled CLI.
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
