# Universal operations and their CLI and MCP commands

The seven universal operations are the single server-side layer for entity workflows in the web UI, CLI, MCP, fill, and automations. Each surface calls the same implementation; adapters only translate inputs and render results. Plugins can still expose genuinely custom operations, such as starting a fill, managing an automation, or using the marketplace. Authentication, project selection, input validation, and authorization apply on the server before returning data or applying changes.

Stage 1 delivers discovery only. The remaining rows describe the target contract, not additional commands delivered by Stage 1. CLI and MCP adopt the seven commands directly, without a second family of equivalent commands.

| CLI                                      | MCP tool            | Contract                                                                                                             |
| ---------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `madarch types [type] [--query <query>]` | `madarch_types`     | List enabled types, filter by query, or describe an exact type. The type and query selectors are mutually exclusive. |
| `madarch search`                         | `madarch_search`    | Search readable entities and return references to matching results.                                                  |
| `madarch show`                           | `madarch_show`      | Read the structured fields of an entity by reference.                                                                |
| `madarch text`                           | `madarch_text`      | Read an entity's text or selected fragment, including its `fragmentDigest` when it can be written back.              |
| `madarch neighbors`                      | `madarch_neighbors` | Traverse permitted direct links from an entity, preserving direction and relation type.                              |
| `madarch impact`                         | `madarch_impact`    | Preview the impact of a proposed change without mutating state. A preview is not an authorization to write.          |
| `madarch write`                          | `madarch_write`     | Validate and apply the requested change under the current write permissions and preconditions.                       |

Arguments and result schemas outside discovery are defined by the stages implementing those pairs.

## Discovery

- No selector: return the enabled, authorized type catalog independently of entity counts. A type with zero instances is still present; a caller with no visible types gets an empty catalog.
- `--query` / MCP `query`: filter that same catalog by type identifier or display name. Filtering must not expose types excluded from the catalog.
- Exact type / MCP `type`: return the registered schema, creation `prerequisites`, and allowed relations with their directions relative to the selected type. Denied types must not disclose their schema, prerequisites, relations, or examples. Related type identifiers must not bypass discovery permissions.
- Creation prerequisites form a directed acyclic graph: each dependency declares `targetTypes`, `minCount`, and `requiredWhen`, distinguishing unconditional dependencies from conditions on the proposed input. This is metadata for planning creation, not a substitute for validation during writes.
- The exact-type response includes copy/paste discovery examples generated from the registered identifier for both transports. Contract tests should execute both examples against the same fixture and verify the same exact-type response, in addition to checking empty, allowed, and denied catalogs.
- An outdated token grant caused by enabling a plugin is distinct from an ordinary denial. Return a stable machine-readable reconnect hint for a stale grant without disclosing the newly enabled type's metadata. Reconnecting must issue grants under the current policy, not widen privileges as a side effect of discovery.

## Fragment precondition

`fragmentDigest` is an opaque, server-issued precondition tied to the fragment as read. A client must pass it back unchanged to replace that fragment. The server compares it to the current fragment in the same atomic operation that applies the write; a missing or stale precondition does not modify state. On conflict, re-read the text and reconcile the proposed change before retrying. A matching digest is not authentication, authorization, or a substitute for matching the entity and fragment selectors.

## Write pilot

`madarch write --key <key> --writes '<JSON array>' [--dry-run] --json` and `madarch_write({key, writes, dryRun?})` use one server transaction. Each entry has `type`, `action`, and `input`. Use `create` or `update` for requirements; quotes are create-only. Statement creation and the corresponding relation links support grounding a requirement on a quote. The caller needs each participating type's write permission and its delegated action grant; reading a grounding source also requires its read grant.

- `label` names an entity created or updated earlier in the batch. Supported ID and evidence fields can refer to it as `@local:<label>:<type>`. Use `binding: {target, field, id}` on a new proposed statement to derive its digest from a labeled entity write in the same batch. Include the corresponding `has-statement` link. This does not transfer an approval or promote a quote.
- Updates require `input.expectedVersion`. When they change declared fragment fields, also pass `fragments`, the `{field, id, digest}` entries from `madarch cat <id> --field <field> --json` or `graph.text`. Read all fields you intend to replace. The server checks the version and digests inside the transaction.
- A valid dry run rolls back graph data and the idempotency receipt and returns `dryRun: true, valid: true, written: false`. Retrying a committed key with the same input returns `replayed: true`; reusing it for different input is a conflict. After an unknown commit result, retry with the same key and batch.
- Schema and permission problems from independent entries are collected before applying anything. A failed state-dependent write aborts the batch; its `problems` contain a code, path, reason, and next action. Failure does not promote a quote or write a partial batch.

## Compatibility and ownership

`status`, `connect`, `connect-mcp`, and `mcp` remain lifecycle commands. The CLI may retain `ls`, `grep`, and `cat` as shortcuts into the same server operations; bare `ls` uses `types`. Generic `list` / `describe` / `invoke` are tooling for allowed operations, not another implementation of entity workflows.

Existing generated `<type>.*` operations and `graph.apply-evidence` are migration dependencies only, not a permanent compatibility layer. After all surfaces have switched to the universal operations, Stage 4 removes those legacy operations entirely. No surface retains a fallback to them after removal.

The owning plugins provide type descriptors; the CLI and kernel do not maintain type registries. Graph contracts stay outside the kernel and the operations platform plugin. Graph does not import PostgreSQL or Drizzle implementation details.
