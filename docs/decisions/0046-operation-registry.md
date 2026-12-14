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

Direct authored entity and work writes use the local signed-in person's
configured Git identity. The attempt scope has neither permission. Use
`graph show` and `graph schema` for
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

## Delegated credentials

An installation owner can issue, list and revoke delegated tokens through
`access.create`, `access.list` and `access.revoke`. The wiki's existing product
settings call those operations. The CLI exposes them at `madarch access`.
Creation returns the secret once and sets `Cache-Control: no-store`.
The installation database keeps its hash and the grant. The public listener
reloads the active grant and the current local owner's authority on each
Bearer request. Fill attempts keep their separate credential.

Delegated access defaults to refusal. Product routing checks the product before
forwarding to its graph. A registered operation that supports delegation
declares an action and resolves its kind scope from validated input. Full
graph projections, including GraphQL, source reads and diagrams, require a
grant for all kinds. System administration and access management require
person sign-in. Product and kind restrictions also apply to requests sent
from a script without the wiki.

Registered entity writes use the existing graph writer with the issuing
person's authority. For both direct and delegated entity operations, the
server reads the display name from the authenticated installation principal
described in [decision 0031](0031-madarch-wiki-first-roles-and-identity.md).
The request schema offers no author field. Each delegated operation retains the client label,
the stable installation principal, the token identifier and its confirmation
method in graph history. In the wiki that history displays the client acting
on behalf of the person. Renaming the owner changes the label the history
resolves from the retained person vertex. Assertion history and delegated
attribution keep their original IDs.

`entity.create` accepts `keyEdges` as a map of published role names to existing
parent UIDs. It validates the roles and their endpoint kinds in the product
catalogue and writes the vertex and its identity edges in one graph
transaction. The operation's create permission covers the child and its
identity edges. The creator of the parent has no bearing on that permission.
A delegated delete may retract the issuing source's existence assertion on
the child's key edges. The parent and other relations retain their existing
permissions. A cardinality violation returns a conflict, and deleting a
parent with active restricted children returns a parent-delete conflict.
The graph write is fenced against catalogue publication. A caller can also
pin the revision with `catalogueRevision` from `graph schema`'s
`_meta.catalogueRevision` and receives a revision conflict if it has changed.

`entity.create`, `entity.update`, `entity.delete`, `entity.import` and the work
mutations write to the graph. They do not create Git commits. A retired
object may still stand under an independent source. That case refuses the
delegated deletion and rolls back its tentative assertions.

The wiki's Problems dismissal writes and commits a file under the signed-in
person's identity. It requires a person credential. The shared commit writer
uses the person as Git Author and madarch as Git Committer. When called by an
operation authorized to commit on behalf of a person, it uses that person
as Author and the authenticated client label as Committer, with no duplicate
co-author trailer. Git-specific normalization keeps stored client labels
usable as commit identities. The published token grant currently allows graph
operations and offers no delegated Git-writing operation.

## Deterministic release checks

`bun run check` compares the installation's PostgreSQL table inventory to ADR
0039 §33 and exercises the authenticated surface over both HTTP modes. The
surface check reads the Commander registrations and verifies that each
published or fill operation command has a route in its credential's audience.

The public repository runs `sh .githooks/privacy-range.sh --neutrality` on
every push, including documentation, with no repository secret required.
Locally, `bun run check:privacy -- origin/main` reads the same external
pattern files as the pre-commit hook. The range check scans the index, working
tree, untracked files and individual commits since the base, including a
private addition removed by a later commit.

## Amendment — client pairing

Pairing approvals and rejections use the published operation registry with
the `access` permission. The wiki uses three person-only HTTP operations
to list, approve and reject requests. The two exact pre-login endpoints and
the `madarch connect` command serve the installation before a client holds
any product credential. See [0031](0031-madarch-wiki-first-roles-and-identity.md).
