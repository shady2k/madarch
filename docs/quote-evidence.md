# Requirements from reported quotes

ALX-5770: A `quote` is an immutable record of what an agent reports a person said, not a verified transcript. `author` and `context` (include the date, when known) are reported by the client; `captureVia` and `reportedBy` come from the call audit. A future chat integration must supply its own trusted message binding rather than treating free-text context as one.

For a single draft requirement, send the same JSON to `madarch_write` in MCP or to `madarch write --stdin`:

```sh
madarch write --stdin --json <<'JSON'
{
  "key": "saved-receipt",
  "create": {
    "type": "requirement",
    "input": { "statement": "After saving, show a receipt.", "status": "draft" },
    "grounding": { "kind": "quote", "text": "I need a receipt when I save.", "author": "Reporter", "context": "Interview" }
  }
}
JSON
```

Omit `input.identifier` to allocate the next workspace code for types with an `idPrefix`. The result labeled `entity` identifies the new record. To reuse a quote, set `grounding` to `{ "kind": "quote-ref", "id": "<quote-id>" }`. A verified file or document excerpt instead takes `kind: "citation"`, the existing source node `id`, and its `source`, `path`, `commitSha`, `lineStart`, `lineEnd`, and `digest`. `create.field` is only needed to disambiguate multiple populated groundable text fields. Use a batch for multiple fragments or for updates.

For advanced changes, submit these ordered entries in one `graph.write` request with a batch `key`:

| `type`        | `action`        | Input and label                                                                                                                                                         |
| ------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quote`       | `create`        | Exact `text`, `author`, `context`; label `quote`.                                                                                                                       |
| `statement`   | `create`        | Agent-authored, `proposed` interpretation; label `interpretation`. Set the entry's `binding` to `{ "target": "requirement", "field": "statement", "id": "statement" }`. |
| `statement`   | `relation.link` | `grounded-in` from `@local:interpretation:statement` to `@local:quote:quote`, with `evidence: "quote"`.                                                                 |
| `requirement` | `create`        | `status: draft`, matching `statement` text, `evidence: "@local:interpretation:statement"`; label `requirement`.                                                         |
| `requirement` | `relation.link` | `has-statement` from `@local:requirement:requirement` to `@local:interpretation:statement`, with that statement as evidence.                                            |

The server computes the fragment digest and manages individual request IDs. After commit, the entry in `results` with `ref: "requirement"` contains the requirement ID and version. Later statements can use the existing quote ID. The quote does not establish unrelated facts.

If confirmation of the commit is lost, retry the same entries with the same batch key. A successful replay returns the stored result IDs and versions. Use a new key for a changed batch.

Before updating the requirement, read its current version with `graph.show`. If the update changes the bound `statement` field, read that field with `graph.text` and pass its current fragment digests in the update entry's `fragments`. Include the version as `input.expectedVersion`. A version or fragment conflict rolls back the batch. Read the record again before preparing a retry.

A principal with requirement write access can move the requirement to `active` through the ordinary write path without an owner approval click. The interpretation still reads `proposed` and the quote remains a report, not a verified transcript. Other publication constraints (for example `partOf`) still apply. Explicit approval, where used, is separate; CLI and MCP cannot set it. The original report never changes, and it is not proof for unrelated facts.
