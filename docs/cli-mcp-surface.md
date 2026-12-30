# Symmetric CLI and MCP surface

This is the target contract for the seven command pairs. Stage 1 delivers discovery only; the other rows describe the target behavior, not commands available in this release. The CLI delegates to the server and renders its result; MCP exposes the same semantics as structured data. Authentication, project selection, input validation and authorization apply on the server, before returning data or applying changes.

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

## Compatibility and ownership

`status`, `connect`, `connect-mcp`, and `mcp` remain. `ls`, `grep`, and `cat` remain CLI aliases; bare `ls` uses discovery to show all enabled types visible to the caller. Existing `<type>.*`, `list` / `describe` / `invoke`, and `graph.apply-evidence` remain available as the compatible lower layer.

The owning plugins provide type descriptors; the CLI and kernel do not maintain type registries. Graph contracts stay outside the kernel and the operations platform plugin. Graph does not import PostgreSQL or Drizzle implementation details.
