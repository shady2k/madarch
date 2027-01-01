# Universal operations and their CLI and MCP commands

The seven universal operations are the single server-side layer for entity workflows in the web UI, CLI, MCP, fill, and automations. Each surface calls the same implementation; adapters only translate inputs and render results. Plugins can still expose genuinely custom operations, such as starting a fill, managing an automation, or using the marketplace. Authentication, project selection, input validation, and authorization apply on the server before returning data or applying changes.

Root CLI help lists the seven commands below, their CLI shortcuts, and the lifecycle commands. MCP tools/list advertises the permitted subset of the seven tools.

| CLI                                      | MCP tool            | Contract                                                                                                             |
| ---------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `madarch types [type] [--query <query>]` | `madarch_types`     | List enabled types, filter by query, or describe an exact type. The type and query selectors are mutually exclusive. |
| `madarch search [query] [--type <type>]` | `madarch_search`    | Search readable entities and return references to matching results.                                                  |
| `madarch show <id>`                      | `madarch_show`      | Read the structured fields of an entity by reference.                                                                |
| `madarch text <id> [--field <field>]`    | `madarch_text`      | Read an entity's text or selected fragment, including its `fragmentDigest` when it can be written back.              |
| `madarch neighbors <id>`                 | `madarch_neighbors` | Traverse permitted direct links from an entity, preserving direction and relation type.                              |
| `madarch impact <id> [--to <id>]`        | `madarch_impact`    | Preview the impact of a proposed change without mutating state. A preview is not an authorization to write.          |
| `madarch write`                          | `madarch_write`     | Validate and apply the requested change under the current write permissions and preconditions.                       |

Arguments and result schemas outside discovery are defined by the stages implementing those pairs.

## Discovery

- No selector: return the enabled, authorized type catalog independently of entity counts. A type with zero instances is still present; a caller with no visible types gets an empty catalog.
- `--query` / MCP `query`: match the type identifier, ID prefix, or display name and return compact matches plus `next`. With one match `next` is the exact CLI command; otherwise replace `<type>` with a match.
- Exact type / MCP `type`: return create fields with required and generated-on-create flags, creation `prerequisites`, and declared relations with their direction and permitted `targetTypes`. CLI renders these as sections unless `--json` is passed. Denied types disclose none of this metadata. The web and internal consumers retain their presentation and planning metadata.
- Creation prerequisites form a directed acyclic graph: each dependency declares `targetTypes`, `minCount`, and `requiredWhen`, distinguishing unconditional dependencies from conditions on the proposed input. This is metadata for planning creation, not a substitute for validation during writes.
- For a requirement, when the current grant can perform the full write, exact discovery includes a copy/paste `madarch write --stdin --json` example and its `writeExample` JSON payload for `madarch_write`. Omit a generated identifier to allocate the next code. Use a new `key` when adapting the example to a different change.
- An outdated token grant caused by enabling a plugin is distinct from an ordinary denial. Return a stable machine-readable reconnect hint for a stale grant without disclosing the newly enabled type's metadata. Reconnecting must issue grants under the current policy, not widen privileges as a side effect of discovery.

## Fragment precondition

`fragmentDigest` is an opaque, server-issued precondition tied to the fragment as read. A client must pass it back unchanged to replace that fragment. The server compares it to the current fragment in the same atomic operation that applies the write; a missing or stale precondition does not modify state. On conflict, re-read the text and reconcile the proposed change before retrying. A matching digest is not authentication, authorization, or a substitute for matching the entity and fragment selectors.

## Write pilot

`madarch write --key <key> --writes '<JSON array>' [--dry-run] --json` and `madarch_write({key, writes, dryRun?})` use one server transaction. Each entry has `type`, `action`, and `input`. Use `create` or `update` for requirements; quotes are create-only. Statement creation and the corresponding relation links support grounding a requirement on a quote. The caller needs each participating type's write permission and its delegated action grant; reading a grounding source also requires its read grant.

Use `madarch write --stdin --json < change.json` to pass a `{key, create}` grounded change or `{key, writes}` batch without shell escaping. A bare JSON array on stdin requires `--key`. Run `madarch types <type> --json` to see the available inputs and an example where supported.

- `label` names an entity created or updated earlier in the batch. Supported ID and evidence fields can refer to it as `@local:<label>:<type>`. Use `binding: {target, field, id}` on a new proposed statement to derive its digest from a labeled entity write in the same batch. Include the corresponding `has-statement` link. This does not transfer an approval or promote a quote.
- Updates require `input.expectedVersion`. When they change declared fragment fields, also pass `fragments`, the `{field, id, digest}` entries from `madarch text <id> --field <field> --json` or `madarch_text`. Read all fields you intend to replace. The server checks the version and digests inside the transaction.
- A valid dry run rolls back graph data and the idempotency receipt and returns `dryRun: true, valid: true, written: false`. Retrying a committed key with the same input returns `replayed: true`; reusing it for different input is a conflict. After an unknown commit result, retry with the same key and batch.
- Schema and permission problems from independent entries are collected before applying anything. A failed state-dependent write aborts the batch; its `problems` contain a code, path, reason, and next action. Failure does not promote a quote or write a partial batch.

## Compatibility and ownership

`madarch serve --no-open` starts a local server. `madarch --version` prints the local build SHA (or `unknown` if it was not recorded), without reaching the server. `madarch status` reports the selected server origin, liveness, readiness, local and server builds, authorization and the workspace ID visible to the accepted credential. It does not print credentials. With an older server that cannot verify authorization via status, a configured credential reports `unknown` and no workspace ID. If liveness cannot be established, status still prints diagnostics and exits nonzero.

`connect`, `connect-mcp`, and `mcp` remain lifecycle commands. Bare `ls` uses `types`, and `ls <type>` uses `search --type <type>`. The `grep` and `cat` aliases use `search` and `text` respectively. Existing clients can explicitly call generic operation tooling for permitted plugin operations.

Existing generated `<type>.*` operations and `graph.apply-evidence` are migration dependencies only, not a permanent compatibility layer. After all surfaces have switched to the universal operations, Stage 4 removes those legacy operations entirely. No surface retains a fallback to them after removal.

The owning plugins provide type descriptors; the CLI and kernel do not maintain type registries. Graph contracts stay outside the kernel and the operations platform plugin. Graph does not import PostgreSQL or Drizzle implementation details.
